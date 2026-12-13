// The Showcase's backfill and usage (src/showcase/drafter.ts, usage.ts):
// the older releases' auto entries drafted in one batch at an owner's ask,
// read once it has ended; and every call's tokens kept for Settings.

import Anthropic from '@anthropic-ai/sdk';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import {
  pullRequests,
  releases,
  showcaseBackfills,
  showcaseDrafts,
  showcaseEntries,
  showcaseEntryPrs,
  showcasePrMarks,
} from '../../src/db/schema.js';
import { type DraftInput, draftHash } from '../../src/showcase/draft.js';
import {
  type Batches,
  type BatchRequest,
  type BatchResult,
  batchId,
  claudeBatches,
  type Drafted,
  loadDrafts,
  ShowcaseDrafter,
} from '../../src/showcase/drafter.js';
import { loadUsage, recordUsage } from '../../src/showcase/usage.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { costOf, usageMonths } from '../../src/widgets/showcase-usage.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-12-09T12:00:00.000Z');
const USAGE = { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0 };

let db: Db;
let close: () => Promise<void>;
let sent: BatchRequest[][];
let state: 'running' | 'ended' | 'gone';
let results: (requests: BatchRequest[]) => BatchResult[];
let submitFails: boolean;
let unreadable: unknown;

const pr = (number: number, title: string, mergedAt: string, over: object = {}) => ({
  repoId: REPO.id,
  number,
  title,
  body: `## What it is for\n\nWhat #${number} does.`,
  url: `https://github.com/x/pull/${number}`,
  state: 'merged' as const,
  authorLogin: 'dana',
  mergedAt,
  updatedAt: mergedAt,
  ...over,
});

const batches: Batches = {
  async submit(requests) {
    if (submitFails) throw new Error('down');
    sent.push([...requests]);
    return `batch-${sent.length}`;
  },
  async state() {
    return state;
  },
  async *results(id) {
    if (unreadable) throw unreadable;
    const requests = sent[Number(id.slice('batch-'.length)) - 1] ?? [];
    yield* results(requests);
  },
};

const drafter = (o: { batches?: Batches; complete?: (p: DraftInput) => Promise<Drafted> } = {}) =>
  new ShowcaseDrafter({
    db,
    repo: REPO,
    bots: ['release-bot'],
    complete: o.complete ?? (async () => ({ error: 'not in these tests', outage: true })),
    batches: 'batches' in o ? o.batches : batches,
  });

const drafted = (r: BatchRequest): BatchResult => ({
  id: r.id,
  answer: { title: `Title ${r.input.number}`, blurb: `Blurb ${r.input.number}.`, usage: USAGE },
});

beforeEach(async () => {
  ({ db, close } = await testDb());
  sent = [];
  state = 'running';
  results = (requests) => requests.map(drafted);
  submitFails = false;
  unreadable = undefined;
  await upsertRepoInfo(db, REPO);
  // Six stable releases: the timer drafts what merged since the oldest, v1.0; the backfill what came before.
  await db.insert(releases).values(
    [1, 2, 3, 4, 5, 6].map((n) => ({
      id: n,
      repoId: REPO.id,
      tag: `v1.${n - 1}`,
      name: `v1.${n - 1}`,
      url: `https://github.com/x/releases/tag/v1.${n - 1}`,
      publishedAt: `2026-0${n + 3}-01T00:00:00.000Z`,
    })),
  );
  await db.insert(pullRequests).values([
    pr(1, 'feat(ui): a dark theme', '2026-01-10T00:00:00.000Z'),
    pr(2, 'fix(net): a crash on teleport', '2026-02-10T00:00:00.000Z'),
    pr(3, 'ci: cache the build', '2026-02-11T00:00:00.000Z'),
    pr(4, 'feat: by a bot', '2026-02-12T00:00:00.000Z', { authorLogin: 'release-bot' }),
    pr(5, 'feat(ui): written by hand', '2026-02-13T00:00:00.000Z'),
    pr(6, 'feat(ui): hidden', '2026-02-14T00:00:00.000Z'),
    pr(7, 'fix(ui): already drafted', '2026-02-15T00:00:00.000Z'),
    // Since v1.0: the timer's.
    pr(8, 'feat(ui): a recent one', '2026-05-10T00:00:00.000Z'),
  ]);
  const [e] = await db
    .insert(showcaseEntries)
    .values({ kind: 'new', title: 'Written', createdBy: 'cm', updatedBy: 'cm' })
    .returning();
  await db.insert(showcaseEntryPrs).values({ prNumber: 5, entryId: e.id });
  await db.insert(showcasePrMarks).values({ prNumber: 6, mark: 'hidden', by: 'cm' });
  const [seven] = await db.select().from(pullRequests).where(eq(pullRequests.number, 7));
  await db.insert(showcaseDrafts).values({
    prNumber: 7,
    inputHash: draftHash({ number: 7, title: seven.title, body: seven.body, labels: [], issues: [] }),
    state: 'drafted',
    title: 'Drafted before',
    blurb: 'Kept.',
    model: 'claude-haiku-5-5',
  });
});
afterEach(async () => {
  await close();
});

const backfills = () => db.select().from(showcaseBackfills);

describe('the Showcase backfill', () => {
  it('counts the older releases’ auto entries with no draft, and what they would cost', async () => {
    const overview = await drafter().backfillOverview();
    // Not #3 (internal), #4 (a bot's), #5 (written), #6 (hidden), #7 (drafted), #8 (the timer's).
    expect(overview?.waiting).toBe(2);
    expect(overview?.estimate).toBeGreaterThan(0);
    expect(overview?.estimate).toBeLessThan(0.01);
    expect(await drafter({ batches: undefined }).backfillOverview()).toBeNull();
  });

  it('sends them in one batch, the newest first, each named by its PR and its words; one at a time', async () => {
    expect(await drafter().startBackfill('PM', NOW)).toEqual({ prs: 2 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.map((r) => r.input.number)).toEqual([2, 1]);
    expect(sent[0]?.[0]?.id).toMatch(/^pr-2-[0-9a-f]{16}$/);
    expect(sent[0]?.[0]?.input.examples).toEqual([]);
    expect(await backfills()).toEqual([
      expect.objectContaining({ batchId: 'batch-1', state: 'running', prs: 2, by: 'pm' }),
    ]);
    expect(await drafter().startBackfill('pm', NOW)).toBe('running');
    expect(sent).toHaveLength(1);
    expect(await drafter({ batches: undefined }).startBackfill('pm', NOW)).toBe('off');
  });

  it('keeps the drafts once the batch has ended, and their tokens at the batch’s price', async () => {
    await drafter().startBackfill('pm', NOW);
    // Still running: nothing read.
    await drafter().round(NOW);
    expect((await loadDrafts(db)).has(1)).toBe(false);
    state = 'ended';
    const later = new Date(NOW.getTime() + 3_600_000);
    await drafter().round(later);
    const drafts = await loadDrafts(db);
    expect(drafts.get(1)).toEqual({ title: 'Title 1', blurb: 'Blurb 1.', hint: null, by: null });
    expect(drafts.get(2)).toEqual({ title: 'Title 2', blurb: 'Blurb 2.', hint: null, by: null });
    expect(drafts.get(7)?.title).toBe('Drafted before');
    expect(await backfills()).toEqual([expect.objectContaining({ state: 'ended', drafted: 2, failed: 0 })]);
    const [month] = await loadUsage(db, later);
    expect(month?.lines).toEqual([
      {
        kind: 'backfill',
        calls: 2,
        tokens: { input: 2000, output: 400, cacheRead: 0, cacheWrite: 0 },
        cost: costOf('claude-haiku-5-5', { input: 2000, output: 400, cacheRead: 0, cacheWrite: 0 }, true),
      },
    ]);
    // Read once: the next round sends nothing again, and nothing is left to backfill.
    await drafter().round(later);
    expect(await backfills()).toHaveLength(1);
    expect(await drafter().startBackfill('pm', later)).toBe('none');
  });

  it('keeps no draft of words changed since, of an entry written since, nor over an editor’s redraft', async () => {
    await db.insert(pullRequests).values(pr(9, 'fix(ui): redrafted meanwhile', '2026-02-16T00:00:00.000Z'));
    await drafter().startBackfill('pm', NOW);
    expect(sent[0]?.map((r) => r.input.number)).toEqual([9, 2, 1]);
    await db.update(pullRequests).set({ title: 'feat(ui): a darker theme' }).where(eq(pullRequests.number, 1));
    const [e] = await db
      .insert(showcaseEntries)
      .values({ kind: 'fixed', title: 'Written since', createdBy: 'cm', updatedBy: 'cm' })
      .returning();
    await db.insert(showcaseEntryPrs).values({ prNumber: 2, entryId: e.id });
    await db.insert(showcaseDrafts).values({
      prNumber: 9,
      // Of its words now: the timer's round, before, drops a draft of words it no longer has.
      inputHash: draftHash({
        number: 9,
        title: 'fix(ui): redrafted meanwhile',
        body: '## What it is for\n\nWhat #9 does.',
        labels: [],
        issues: [],
      }),
      state: 'drafted',
      title: 'An editor’s',
      blurb: 'Kept.',
      model: 'claude-haiku-5-5',
      by: 'sky',
      hint: 'shorter',
    });
    results = (requests) => [
      ...requests.map(drafted),
      { id: batchId(99, 'f'.repeat(64)), answer: { error: 'the model declined' } },
    ];
    state = 'ended';
    await drafter().round(NOW);
    const drafts = await loadDrafts(db);
    expect(drafts.has(1)).toBe(false);
    expect(drafts.has(2)).toBe(false);
    expect(drafts.get(9)).toEqual({ title: 'An editor’s', blurb: 'Kept.', hint: 'shorter', by: 'sky' });
    // The one declined is counted; the three dropped are neither drafted nor failed.
    expect(await backfills()).toEqual([expect.objectContaining({ state: 'ended', drafted: 0, failed: 1 })]);
  });

  it('sends again a draft the API didn’t bill, never one it billed with no draft until its words change', async () => {
    await drafter().startBackfill('pm', NOW);
    results = (requests) =>
      requests.map((r) =>
        r.input.number === 2
          ? { id: r.id, answer: { error: 'the model declined', usage: USAGE } }
          : { id: r.id, answer: { error: 'the API answered an error' } },
      );
    state = 'ended';
    await drafter().round(NOW);
    expect(await backfills()).toEqual([expect.objectContaining({ state: 'ended', drafted: 0, failed: 2 })]);
    const [row] = await db.select().from(showcaseDrafts).where(eq(showcaseDrafts.prNumber, 2));
    expect(row).toEqual(expect.objectContaining({ state: 'failed', error: 'the model declined', attempts: 3 }));
    expect((await loadDrafts(db)).has(2)).toBe(false);
    // Paid for: offered no more, nor sent; the errored one is.
    expect((await drafter().backfillOverview())?.waiting).toBe(1);
    const later = new Date(NOW.getTime() + 3_600_000);
    expect(await drafter().startBackfill('pm', later)).toEqual({ prs: 1 });
    expect(sent[1]?.map((r) => r.input.number)).toEqual([1]);
    // Nor drafted again by the timer, whose first round checks the drafts kept.
    const asked: number[] = [];
    await drafter({
      complete: async (p) => {
        asked.push(p.number);
        // Not an outage: the round goes on to the next.
        return { error: 'not in these tests' };
      },
    }).round(new Date(later.getTime() + 2 * 3_600_000));
    expect(asked).toEqual([8]);
    // Its words changed: offered again, with #1 still waiting.
    await db.update(pullRequests).set({ body: '## What it is for\n\nNew words.' }).where(eq(pullRequests.number, 2));
    expect((await drafter().backfillOverview())?.waiting).toBe(2);
    // The kept round drops its failed row, as it drops a draft of old words; the API down, it gets no
    // further than #8 that round. Then #2 waits for the next batch: no full-price retry every hour.
    const down = async (p: DraftInput): Promise<Drafted> => {
      asked.push(p.number);
      return { error: 'down', outage: true };
    };
    asked.length = 0;
    await drafter({ complete: down }).round(new Date(later.getTime() + 4 * 3_600_000));
    expect(asked).toEqual([8]);
    expect(await db.select().from(showcaseDrafts).where(eq(showcaseDrafts.prNumber, 2))).toEqual([]);
    asked.length = 0;
    await drafter({
      complete: async (p) => {
        asked.push(p.number);
        return { error: 'not in these tests' };
      },
    }).round(new Date(later.getTime() + 6 * 3_600_000));
    expect(asked).not.toContain(2);
  });

  it('frees the slot when the batch isn’t sent, is gone, or was never sent', async () => {
    submitFails = true;
    expect(await drafter().startBackfill('pm', NOW)).toEqual({ error: 'the batch could not be sent' });
    expect(await backfills()).toEqual([
      expect.objectContaining({ state: 'failed', error: 'the batch could not be sent' }),
    ]);
    submitFails = false;
    expect(await drafter().startBackfill('pm', NOW)).toEqual({ prs: 2 });
    state = 'gone';
    await drafter().round(NOW);
    expect((await backfills()).map((b) => b.state)).toEqual(['failed', 'failed']);
    // A start the Hub stopped before it sent its batch: freed after half an hour.
    await db
      .insert(showcaseBackfills)
      .values({ batchId: '', state: 'running', prs: 2, by: 'pm', startedAt: NOW.toISOString() });
    await drafter().round(new Date(NOW.getTime() + 10 * 60_000));
    expect((await backfills()).at(-1)?.state).toBe('running');
    await drafter().round(new Date(NOW.getTime() + 30 * 60_000));
    expect((await backfills()).at(-1)).toMatchObject({
      state: 'failed',
      error: "stopped while sending: it may have been sent, check Anthropic's console before starting another",
    });
  });

  it('gives up a batch whose drafts are gone, or can’t be read for three days', async () => {
    await drafter().startBackfill('pm', NOW);
    state = 'ended';
    unreadable = new Error('a decode error');
    const errors: string[] = [];
    const logging = new ShowcaseDrafter({
      db,
      repo: REPO,
      bots: [],
      complete: async () => ({ error: 'not here', outage: true }),
      batches,
      onError: (msg) => errors.push(msg),
    });
    // Tried again each round meanwhile, the timer's drafts still written.
    await logging.round(new Date(NOW.getTime() + 3_600_000));
    expect(errors).toContain('the showcase backfill could not be read');
    expect((await backfills())[0]?.state).toBe('running');
    await logging.round(new Date(NOW.getTime() + 3 * 24 * 3_600_000));
    expect((await backfills())[0]).toMatchObject({ state: 'failed', error: 'its drafts could not be read' });
    // Results the API no longer keeps: given up at once.
    unreadable = new Anthropic.NotFoundError(404, { type: 'error' }, 'not found', new Headers());
    await drafter().startBackfill('pm', NOW);
    await drafter().round(NOW);
    expect((await backfills())[1]).toMatchObject({ state: 'failed', error: 'the API no longer has its drafts' });
  });

  it('checks the older drafts kept once an hour, not every round', async () => {
    const d = drafter();
    await d.round(NOW);
    await db.update(pullRequests).set({ title: 'fix(ui): its words changed' }).where(eq(pullRequests.number, 7));
    // Rounds 1 to 29: #7's draft of its old words is still there.
    for (let n = 1; n < 30; n++) await d.round(NOW);
    expect((await loadDrafts(db)).get(7)?.title).toBe('Drafted before');
    // Round 30, an hour on: dropped.
    await d.round(NOW);
    expect((await loadDrafts(db)).has(7)).toBe(false);
  });

  it('says a batch whose answer was lost may have been sent', async () => {
    const lost: Batches = {
      ...batches,
      submit: async () => {
        throw new Anthropic.APIConnectionError({ message: 'socket hang up' });
      },
    };
    expect(await drafter({ batches: lost }).startBackfill('pm', NOW)).toEqual({
      error: "no answer: the batch may have been sent, check Anthropic's console before starting another",
    });
  });

  it('estimates the cost from the timer’s drafts once it has written a few', async () => {
    const before = (await drafter().backfillOverview())?.estimate;
    // Five drafts of 10,000 tokens in and 1,000 out each: 2 waiting cost twice that, at half price.
    await recordUsage(
      db,
      'draft',
      'claude-haiku-5-5',
      { input: 50_000, output: 5_000, cacheRead: 0, cacheWrite: 0 },
      NOW,
      5,
    );
    const after = (await drafter().backfillOverview())?.estimate;
    expect(after).toBeCloseTo(
      costOf('claude-haiku-5-5', { input: 20_000, output: 2_000, cacheRead: 0, cacheWrite: 0 }, true) ?? 0,
      10,
    );
    expect(after).not.toBe(before);
  });
});

describe('the Showcase drafts’ usage', () => {
  it('keeps each call’s tokens by day, kind and model, and sums them by month', async () => {
    const used = drafter({
      complete: async (p) => ({ title: `Title ${p.number}`, blurb: 'Blurb.', usage: USAGE }),
    });
    expect(await used.round(new Date('2026-12-01T00:00:00.000Z'))).toBe(1);
    await used.redraft(8, 'shorter', 'sky', new Date('2026-12-02T00:00:00.000Z'));
    await recordUsage(db, 'draft', 'claude-haiku-5-5', USAGE, new Date('2026-11-30T23:59:00.000Z'));
    await recordUsage(db, 'plan', 'a-model-with-no-price', USAGE, new Date('2026-10-01T00:00:00.000Z'));
    const months = await loadUsage(db, NOW);
    expect(months.map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    expect(months[0]?.lines.map((l) => [l.kind, l.calls, l.tokens.input])).toEqual([
      ['draft', 1, 1000],
      ['redraft', 1, 1000],
    ]);
    expect(months[0]?.cost).toBeCloseTo((2 * (1000 * 0.1 + 200 * 0.5)) / 1_000_000, 10);
    // October is older than last month: left out.
    expect(months[1]?.lines.map((l) => l.kind)).toEqual(['draft']);
  });

  it('prices a batch at half, and a model with no price at none', () => {
    const t = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    expect(costOf('claude-haiku-5-5', t)).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125, 10);
    expect(costOf('claude-haiku-5-5', t, true)).toBeCloseTo((0.1 + 0.5 + 0.01 + 0.125) / 2, 10);
    expect(costOf('unknown', t)).toBeNull();
    const [month] = usageMonths(
      [
        { day: '2026-12-01', kind: 'plan', model: 'claude-haiku-5-5', calls: 1, tokens: t },
        { day: '2026-12-02', kind: 'plan', model: 'unknown', calls: 1, tokens: t },
      ],
      ['2026-12'],
    );
    expect(month).toMatchObject({ lines: [{ kind: 'plan', calls: 2, cost: null }], cost: null });
  });
});

describe('the Batch API', () => {
  const answer = (text: string, over: object = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...over,
  });
  const batch = (over: object) => ({
    id: 'msgbatch_1',
    type: 'message_batch',
    processing_status: 'in_progress',
    request_counts: { processing: 1, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
    results_url: null,
    created_at: '2026-12-09T12:00:00Z',
    expires_at: '2026-12-10T12:00:00Z',
    ended_at: null,
    archived_at: null,
    cancel_initiated_at: null,
    ...over,
  });

  it('sends the drafts’ requests, and reads their answers as the timer’s are read', async () => {
    const requests: { method: string; url: string; body: unknown }[] = [];
    const lines = [
      {
        custom_id: 'pr-1-a',
        result: { type: 'succeeded', message: answer('{"title":"fix: Shadows","blurb":"Clouds cast them."}') },
      },
      {
        custom_id: 'pr-2-b',
        result: { type: 'succeeded', message: answer('', { content: [], stop_reason: 'refusal' }) },
      },
      { custom_id: 'pr-3-c', result: { type: 'succeeded', message: answer('{"title": 3}') } },
      {
        custom_id: 'pr-4-d',
        result: { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'x' } } },
      },
      { custom_id: 'pr-5-e', result: { type: 'expired' } },
    ];
    const fetch = (async (url: string, init: RequestInit) => {
      requests.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body as string) : null });
      const json = (body: object, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/v1/messages/batches') && init.method === 'POST') return json(batch({}));
      if (url.endsWith('/msgbatch_1/results'))
        return new Response(lines.map((l) => JSON.stringify(l)).join('\n'), {
          headers: { 'content-type': 'application/binary' },
        });
      if (url.endsWith('/msgbatch_1'))
        return json(
          batch({
            processing_status: 'ended',
            results_url: 'https://api.anthropic.com/v1/messages/batches/msgbatch_1/results',
          }),
        );
      return json({ type: 'error', error: { type: 'not_found_error', message: 'no' } }, 404);
    }) as unknown as typeof globalThis.fetch;
    const api = claudeBatches('test-key', { fetch });
    const input: DraftInput = { number: 1, title: 'fix(render): cloud shadows', body: null, labels: [], issues: [] };
    expect(await api.submit([{ id: 'pr-1-a', input }])).toBe('msgbatch_1');
    expect(requests[0]?.body).toMatchObject({
      requests: [
        {
          custom_id: 'pr-1-a',
          params: {
            model: 'claude-haiku-5-5',
            output_config: { effort: 'low', format: { type: 'json_schema' } },
            messages: [{ role: 'user', content: expect.stringContaining('<title>fix(render): cloud shadows</title>') }],
          },
        },
      ],
    });
    expect(await api.state('msgbatch_1')).toBe('ended');
    // Its upload is paid: an error is never sent again on its own.
    let creates = 0;
    const failing = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/v1/messages/batches') && init.method === 'POST') creates++;
      return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'x' } }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    await expect(claudeBatches('test-key', { fetch: failing }).submit([{ id: 'pr-1-a', input }])).rejects.toThrow();
    expect(creates).toBe(1);
    expect(await api.state('msgbatch_gone')).toBe('gone');
    const got: BatchResult[] = [];
    for await (const r of api.results('msgbatch_1')) got.push(r);
    const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
    expect(got).toEqual([
      { id: 'pr-1-a', answer: { title: 'Shadows', blurb: 'Clouds cast them.', usage } },
      { id: 'pr-2-b', answer: { error: 'the model declined', usage } },
      { id: 'pr-3-c', answer: { error: 'the answer could not be read', usage } },
      { id: 'pr-4-d', answer: { error: 'the API answered an error' } },
      { id: 'pr-5-e', answer: { error: 'not drafted within a day' } },
    ]);
  });
});
