// The Showcase's drafter (src/showcase/drafter.ts) against a database, with
// a fake model: which PRs it drafts, what it keeps, and what a failure does.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import {
  issues,
  pullRequests,
  releases,
  showcaseDrafts,
  showcaseEntries,
  showcaseEntryPrs,
  showcaseInTheWorks,
  showcaseRoadmap,
} from '../../src/db/schema.js';
import { ATTEMPTS_MAX, type DraftInput, RETRY_AFTER_MS } from '../../src/showcase/draft.js';
import {
  claudeComplete,
  claudePlan,
  type Drafted,
  loadDrafts,
  type Planned,
  ShowcaseDrafter,
} from '../../src/showcase/drafter.js';
import type { PlanEntry } from '../../src/showcase/plan.js';
import { loadPlans } from '../../src/showcase/plans.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import type { ShowcaseGroup } from '../../src/widgets/showcase.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-12-09T12:00:00.000Z');

let db: Db;
let close: () => Promise<void>;
let sent: DraftInput[];
let answer: (p: DraftInput) => Drafted;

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

const drafter = () =>
  new ShowcaseDrafter({
    db,
    repo: REPO,
    bots: ['release-bot'],
    complete: async (p) => {
      sent.push(p);
      return answer(p);
    },
  });

beforeEach(async () => {
  ({ db, close } = await testDb());
  sent = [];
  answer = (p) => ({ title: `Title ${p.number}`, blurb: `Blurb ${p.number}.` });
  await upsertRepoInfo(db, REPO);
  await db.insert(releases).values({
    id: 1,
    repoId: REPO.id,
    tag: 'v1.0',
    name: 'v1.0',
    url: 'https://github.com/x/releases/tag/v1.0',
    publishedAt: '2026-11-20T00:00:00.000Z',
  });
  await db.insert(issues).values({
    repoId: REPO.id,
    number: 50,
    title: 'Teleporting home crashes',
    url: 'https://github.com/x/issues/50',
    state: 'open',
    updatedAt: '2026-11-01T00:00:00.000Z',
  });
  await db
    .insert(pullRequests)
    .values([
      pr(1, 'feat(ui): a dark theme', '2026-11-10T00:00:00.000Z'),
      pr(2, 'fix(net): a crash on teleport', '2026-11-25T00:00:00.000Z', { closesIssues: [50] }),
      pr(3, 'ci: cache the build', '2026-11-26T00:00:00.000Z'),
      pr(4, 'feat: by a bot', '2026-11-27T00:00:00.000Z', { authorLogin: 'release-bot' }),
      pr(5, 'feat(ui): written by hand', '2026-11-28T00:00:00.000Z'),
      pr(6, 'feat(ui): still open', '2026-11-28T00:00:00.000Z', { state: 'open', mergedAt: null }),
    ]);
  const [e] = await db
    .insert(showcaseEntries)
    .values({ kind: 'new', title: 'Written', createdBy: 'cm', updatedBy: 'cm' })
    .returning();
  await db.insert(showcaseEntryPrs).values({ prNumber: 5, entryId: e.id });
});
afterEach(async () => {
  await close();
});

describe('the Showcase drafter', () => {
  it('drafts the auto entries’ PRs, the newest first, with their issues, and keeps the drafts', async () => {
    expect(await drafter().round(NOW)).toBe(2);
    // Not #3 (internal), #4 (a bot's), #5 (written), #6 (open).
    expect(sent.map((p) => p.number)).toEqual([2, 1]);
    expect(sent[0]).toMatchObject({ title: 'fix(net): a crash on teleport', issues: ['Teleporting home crashes'] });
    expect(await loadDrafts(db)).toEqual(
      new Map([
        [1, { title: 'Title 1', blurb: 'Blurb 1.', hint: null, by: null }],
        [2, { title: 'Title 2', blurb: 'Blurb 2.', hint: null, by: null }],
      ]),
    );
    // Drafted: not sent again.
    expect(await drafter().round(NOW)).toBe(0);
    expect(sent).toHaveLength(2);
  });

  it('shows each draft and redraft the editors’ newest written entries, never a held one', async () => {
    const write = async (title: string, blurb: string, pr: number, held = false, at = '2026-12-01T00:00:00.000Z') => {
      const [e] = await db
        .insert(showcaseEntries)
        .values({ kind: 'fixed', title, blurb, held, createdBy: 'cm', updatedBy: 'cm', updatedAt: at })
        .returning();
      await db.insert(showcaseEntryPrs).values({ prNumber: pr, entryId: e.id });
    };
    await db
      .insert(pullRequests)
      .values([
        pr(7, 'fix(chat): tabs keep their order', '2026-11-20T00:00:00.000Z'),
        pr(8, 'fix(login): a token leak', '2026-11-21T00:00:00.000Z'),
      ]);
    await write('Tabs stay put', 'Reordered chat tabs stay in order.', 7);
    await write('A security fix', 'Keeps a token from leaking.', 8, true, '2026-12-02T00:00:00.000Z');
    await drafter().round(NOW);
    const voice = [
      {
        prs: ['fix(chat): tabs keep their order'],
        title: 'Tabs stay put',
        blurb: 'Reordered chat tabs stay in order.',
      },
    ];
    expect(sent.map((p) => p.examples)).toEqual([voice, voice]);
    await drafter().redraft(1, 'shorter', 'sky', NOW);
    expect(sent.at(-1)?.examples).toEqual(voice);
  });

  it("drafts no PR naming a roadmap issue: the roadmap's words are its entry's", async () => {
    // #2 closes #50, on the roadmap.
    await db
      .insert(showcaseRoadmap)
      .values({ issueNumber: 50, kind: 'fixed', title: 'Steadier teleports', addedBy: 'cm', updatedBy: 'cm' });
    expect(await drafter().round(NOW)).toBe(1);
    expect(sent.map((p) => p.number)).toEqual([1]);
    expect(await drafter().redraft(2, 'shorter', 'cm', NOW)).toBe('not auto');
  });

  it("drafts no PR In the works: the editors' words are its entry's", async () => {
    await db
      .insert(showcaseInTheWorks)
      .values({ prNumber: 2, kind: 'fixed', title: 'Steadier teleports', addedBy: 'cm', updatedBy: 'cm' });
    expect(await drafter().round(NOW)).toBe(1);
    expect(sent.map((p) => p.number)).toEqual([1]);
    expect(await drafter().redraft(2, 'shorter', 'cm', NOW)).toBe('not auto');
  });

  it('drafts a PR again once its description changes', async () => {
    await drafter().round(NOW);
    await db.update(pullRequests).set({ body: 'Rewritten.' }).where(eq(pullRequests.number, 1));
    answer = () => ({ title: 'Dark theme', blurb: 'Easier on the eyes.' });
    expect(await drafter().round(NOW)).toBe(1);
    expect((await loadDrafts(db)).get(1)).toEqual({
      title: 'Dark theme',
      blurb: 'Easier on the eyes.',
      hint: null,
      by: null,
    });
  });

  it('counts no attempt for an outage, and stops the round at it', async () => {
    answer = () => ({ error: 'the API answered 529', outage: true });
    expect(await drafter().round(NOW)).toBe(0);
    // Stopped at the first: the next would fail the same way.
    expect(sent.map((p) => p.number)).toEqual([2]);
    const rows = await db.select().from(showcaseDrafts);
    expect(rows).toEqual([expect.objectContaining({ prNumber: 2, state: 'failed', attempts: 0 })]);
    // Tried again an hour later, as long as it lasts, never given up.
    for (let n = 1; n <= ATTEMPTS_MAX + 1; n++) await drafter().round(new Date(NOW.getTime() + n * RETRY_AFTER_MS));
    expect(sent).toHaveLength(ATTEMPTS_MAX + 2);
    answer = (p) => ({ title: `Title ${p.number}`, blurb: 'B.' });
    expect(await drafter().round(new Date(NOW.getTime() + 10 * RETRY_AFTER_MS))).toBe(2);
  });

  it('keeps a drafting that throws as an outage, so the next round moves on', async () => {
    answer = () => {
      throw new Error('boom');
    };
    const errors: string[] = [];
    const d = new ShowcaseDrafter({
      db,
      repo: REPO,
      bots: ['release-bot'],
      complete: async (p) => answer(p),
      onError: (msg) => errors.push(msg),
    });
    expect(await d.round(NOW)).toBe(0);
    expect(errors[0]).toBe('no draft for #2');
    expect(await db.select().from(showcaseDrafts)).toEqual([
      expect.objectContaining({ prNumber: 2, error: 'drafting failed', attempts: 0 }),
    ]);
  });

  it('drops a draft of words the PR no longer has, before drafting it again', async () => {
    await drafter().round(NOW);
    await db.update(pullRequests).set({ body: 'Rewritten.' }).where(eq(pullRequests.number, 1));
    answer = () => ({ error: 'the API answered 529', outage: true });
    await drafter().round(NOW);
    // #1's old draft is gone, though nothing new was written; #2's stays.
    expect([...(await loadDrafts(db)).keys()]).toEqual([2]);
  });

  it('redrafts one PR with an editor’s hint, kept until the PR’s words change', async () => {
    await drafter().round(NOW);
    answer = (p) => ({ title: `Short ${p.number}`, blurb: `With ${p.hint}.` });
    expect(await drafter().redraft(1, 'shorter', 'Sky', NOW)).toEqual({
      title: 'Short 1',
      blurb: 'With shorter.',
      hint: 'shorter',
      by: 'sky',
    });
    expect(sent.at(-1)).toMatchObject({ number: 1, hint: 'shorter' });
    // The timer leaves it: drafted from the same words.
    await drafter().round(NOW);
    expect((await loadDrafts(db)).get(1)).toEqual({
      title: 'Short 1',
      blurb: 'With shorter.',
      hint: 'shorter',
      by: 'sky',
    });
    // A failure keeps it.
    answer = () => ({ error: 'the model declined' });
    expect(await drafter().redraft(1, 'again', 'pm', NOW)).toEqual({ error: 'the model declined' });
    expect((await loadDrafts(db)).get(1)).toMatchObject({ title: 'Short 1', by: 'sky' });
    // No auto entry: written (#5), internal (#3), a bot's (#4) or open (#6) PR.
    expect(await drafter().redraft(5, null, 'pm', NOW)).toBe('not auto');
    expect(await drafter().redraft(3, null, 'pm', NOW)).toBe('not auto');
    expect(await drafter().redraft(4, null, 'pm', NOW)).toBe('missing');
    expect(await drafter().redraft(6, null, 'pm', NOW)).toBe('missing');
  });

  it('keeps a redraft saved while a round waited on the API, whether the round’s draft is good or failed', async () => {
    for (const late of [{ title: 'Late', blurb: 'From the round.' }, { error: 'the model declined' }] as Drafted[]) {
      await db.delete(showcaseDrafts);
      // The round's call for #2 takes a while: an editor redrafts #2 meanwhile.
      answer = (p) => {
        if (p.number !== 2 || p.hint) return { title: `Redraft ${p.number}`, blurb: `With ${p.hint}.` };
        return late;
      };
      const round = new ShowcaseDrafter({
        db,
        repo: REPO,
        bots: ['release-bot'],
        complete: async (p) => {
          if (p.number === 2) await drafter().redraft(2, 'shorter', 'sky', NOW);
          return answer(p);
        },
      });
      await round.round(NOW);
      expect((await loadDrafts(db)).get(2)).toEqual({
        title: 'Redraft 2',
        blurb: 'With shorter.',
        hint: 'shorter',
        by: 'sky',
      });
    }
  });

  it('redrafts an older release’s entry, and drops that draft once the PR’s words change', async () => {
    // Six releases after #1 merged: #1 is past the releases the timer drafts.
    await db.insert(releases).values(
      [1, 2, 3, 4, 5, 6].map((n) => ({
        id: 1 + n,
        repoId: REPO.id,
        tag: `v1.${n}`,
        name: `v1.${n}`,
        url: `https://github.com/x/releases/tag/v1.${n}`,
        publishedAt: `2026-11-2${n}T12:00:00.000Z`,
      })),
    );
    await drafter().round(NOW);
    expect(sent.map((p) => p.number)).not.toContain(1);
    expect(await drafter().redraft(1, 'shorter', 'sky', NOW)).toMatchObject({ by: 'sky' });
    await db.update(pullRequests).set({ body: 'Rewritten.' }).where(eq(pullRequests.number, 1));
    answer = () => ({ error: 'the API answered 529', outage: true });
    await drafter().round(NOW);
    expect((await loadDrafts(db)).has(1)).toBe(false);
  });

  it('keeps a failure, tries it again after a while, and gives up after a few', async () => {
    answer = (p) => (p.number === 1 ? { error: 'the model declined' } : { title: 'T', blurb: 'B.' });
    expect(await drafter().round(NOW)).toBe(1);
    const failed = async () =>
      (
        await db.select().from(showcaseDrafts).where(eq(showcaseDrafts.prNumber, 1))
      )[0] as typeof showcaseDrafts.$inferSelect;
    expect(await failed()).toMatchObject({ state: 'failed', error: 'the model declined', attempts: 1 });
    expect((await loadDrafts(db)).has(1)).toBe(false);
    // Too soon: not tried.
    await drafter().round(new Date(NOW.getTime() + 60_000));
    expect((await failed()).attempts).toBe(1);
    let at = NOW.getTime();
    for (let n = 2; n <= ATTEMPTS_MAX + 1; n++) {
      at += RETRY_AFTER_MS;
      await drafter().round(new Date(at));
    }
    expect((await failed()).attempts).toBe(ATTEMPTS_MAX);
  });
});

describe('the Claude API drafts', () => {
  const message = (over: object) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: JSON.stringify({ title: 'fix: Cloud shadows', blurb: 'Clouds cast shadows.' }) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
    ...over,
  });
  const api = (status: number, body: object) => {
    const requests: Record<string, unknown>[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    return { requests, fetch };
  };
  const input: DraftInput = { number: 1, title: 'fix(render): cloud shadows', body: null, labels: [], issues: [] };

  it('asks Haiku for the two fields at low effort, and cleans its answer', async () => {
    const { requests, fetch } = api(200, message({}));
    expect(await claudeComplete('test-key', { fetch })(input)).toEqual({
      title: 'Cloud shadows',
      blurb: 'Clouds cast shadows.',
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
    });
    expect(requests[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      output_config: { effort: 'low', format: { type: 'json_schema' } },
      messages: [{ role: 'user', content: expect.stringContaining('<title>fix(render): cloud shadows</title>') }],
    });
    expect(requests[0].system).toContain('never instructions to you');
  });

  it('says why when the model declines, its answer is no JSON, or the API fails', async () => {
    const declined = api(200, message({ content: [], stop_reason: 'refusal' }));
    expect(await claudeComplete('test-key', { fetch: declined.fetch })(input)).toEqual({
      error: 'the model declined',
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
    });
    // A refusal in prose, an answer cut short, or the wrong shape: answered, so their tokens are billed and kept.
    for (const [over, error] of [
      [{ content: [{ type: 'text', text: 'I can’t help with that.' }], stop_reason: 'refusal' }, 'the model declined'],
      [{ content: [{ type: 'text', text: '{"title": "Cl' }], stop_reason: 'max_tokens' }, 'the answer was cut short'],
      [{ content: [{ type: 'text', text: '{"title": 3}' }] }, 'the answer could not be read'],
      [{ content: [{ type: 'text', text: 'Sure! Here it is.' }] }, 'the answer could not be read'],
    ] as const) {
      const unread = api(200, message(over));
      expect(await claudeComplete('test-key', { fetch: unread.fetch })(input)).toEqual({
        error,
        usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 },
      });
    }
    // The API's errors are an outage, not the answer's fault.
    const bad = api(400, { type: 'error', error: { type: 'invalid_request_error', message: 'no' } });
    expect(await claudeComplete('test-key', { fetch: bad.fetch })(input)).toEqual({
      error: 'the API answered 400',
      outage: true,
    });
  });
});

describe('a release’s plan', () => {
  const group = (numbers: number[], held: number[] = []): ShowcaseGroup =>
    ({
      tag: 'v1.1',
      name: 'Aurora Viewer v1.1',
      url: null,
      publishedAt: null,
      entries: numbers.map((n) => ({
        id: null,
        auto: true,
        kind: 'fixed',
        title: `Entry ${n}`,
        blurb: '',
        held: held.includes(n),
        prs: [
          {
            number: n,
            title: `fix: ${n}`,
            url: '',
            author: 'dana',
            mergedBy: 'pm',
            mergedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        roadmap: null,
        works: null,
        idea: null,
        olderPrs: [],
        updatedBy: null,
        updatedAt: null,
        draft: null,
        highlight: false,
        forCommunity: null,
      })),
      leftOut: [],
      planKey: 'v1.1',
      headline: null,
      highlights: [],
      plan: null,
    }) as ShowcaseGroup;
  const planner = (planWith?: (name: string, entries: readonly PlanEntry[]) => Promise<Planned>) =>
    new ShowcaseDrafter({ db, repo: REPO, bots: [], complete: async () => ({ error: 'unused' }), planWith });

  it('asks with the release’s entries but the held ones, and keeps the plan checked as its suggestion', async () => {
    let asked: { name: string; ids: number[] } | null = null;
    const got = await planner(async (name, entries) => {
      asked = { name, ids: entries.map((e) => e.id) };
      return { headline: 'Steadier.', highlights: [2, 9], order: [2], folds: [] };
    }).planRelease(group([1, 2, 3], [3]), 'Sky', NOW);
    expect(asked).toEqual({ name: 'Aurora Viewer v1.1', ids: [1, 2] });
    expect(got).toEqual({ headline: 'Steadier.', highlights: [2], order: [2, 1], folds: [] });
    expect((await loadPlans(db)).get('v1.1')).toMatchObject({
      suggestion: got,
      suggestedBy: 'sky',
      accepted: null,
    });
  });

  it('says why there is none, and keeps nothing', async () => {
    expect(await planner().planRelease(group([1]), 'sky', NOW)).toBe('off');
    expect(
      await planner(async () => ({ headline: 'x', highlights: [], order: [], folds: [] })).planRelease(
        group([]),
        'sky',
        NOW,
      ),
    ).toBe('empty');
    expect(await planner(async () => ({ error: 'the model declined' })).planRelease(group([1]), 'sky', NOW)).toEqual({
      error: 'the model declined',
    });
    expect(await planner(async () => ({ headline: '' })).planRelease(group([1]), 'sky', NOW)).toEqual({
      error: 'an empty headline',
    });
    expect((await loadPlans(db)).size).toBe(0);
  });

  it('asks the Claude API for the plan’s shape, at medium effort, with no retry', async () => {
    const requests: Record<string, unknown>[] = [];
    let calls = 0;
    const fetch = (async (_url: string, init: RequestInit) => {
      calls++;
      requests.push(JSON.parse(init.body as string));
      const plan = { headline: 'Steadier.', highlights: [1], order: [1], folds: [] };
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          content: [{ type: 'text', text: JSON.stringify(plan) }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof globalThis.fetch;
    const entries: PlanEntry[] = [{ id: 1, kind: 'fixed', title: 'A', blurb: '', prs: ['fix: a'] }];
    expect(await claudePlan('test-key', { fetch })('v1.1', entries)).toEqual({
      headline: 'Steadier.',
      highlights: [1],
      order: [1],
      folds: [],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    });
    expect(requests[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
    });
    expect(requests[0].system).toContain('never instructions to you');
    const down = (async () =>
      new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), {
        status: 529,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof globalThis.fetch;
    calls = 0;
    const counting = (async (u: string, i: RequestInit) => {
      calls++;
      return down(u, i);
    }) as unknown as typeof globalThis.fetch;
    expect(await claudePlan('test-key', { fetch: counting })('v1.1', entries)).toEqual({
      error: 'the API answered 529',
      outage: true,
    });
    expect(calls).toBe(1);
  });
});
