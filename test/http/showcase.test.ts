// The Showcase's routes (#146): everyone signed in reads it; the planners
// and the community managers write entries and mark PRs, from the Hub's own
// page, the devs and the maintainers only highlight; an entry tells only of
// merged PRs, each in one entry.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import {
  featureIdeas,
  ideaVotes,
  issues,
  pullRequests,
  releases,
  showcaseDrafts,
  showcaseHighlights,
} from '../../src/db/schema.js';
import { MAX_HIGHLIGHT_NOTE } from '../../src/domain/priorities.js';

import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import type { DraftInput } from '../../src/showcase/draft.js';
import { ShowcaseDrafter } from '../../src/showcase/drafter.js';
import { recordUsage } from '../../src/showcase/usage.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { ACCEPT_MAX, type ShowcaseGroup, type ShowcaseModel } from '../../src/widgets/showcase.js';
import type { ShowcaseUsage } from '../../src/widgets/showcase-usage.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const PEOPLE = {
  pm: { id: 1, login: 'pm', roles: ['planner'] },
  sky: { id: 2, login: 'Sky', roles: ['community'] },
  bob: { id: 3, login: 'bob', roles: ['dev'] },
  max: { id: 4, login: 'max', roles: ['maintainer'] },
  quinn: { id: 5, login: 'quinn', roles: ['qa'] },
};

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let serverOptions: Parameters<typeof buildServer>[0];
const cookies: Record<string, string> = {};

const pr = (number: number, title: string, state: 'open' | 'merged', mergedAt: string | null, body?: string) => ({
  repoId: REPO.id,
  number,
  title,
  body: body ?? null,
  url: `https://github.com/x/pull/${number}`,
  state,
  authorLogin: 'dana',
  mergedAt,
  updatedAt: '2026-11-30T00:00:00.000Z',
});

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  await db.insert(releases).values({
    id: 1,
    repoId: REPO.id,
    tag: 'v1.0',
    name: 'Aurora Viewer v1.0',
    url: 'https://github.com/x/releases/tag/v1.0',
    publishedAt: '2026-11-20T00:00:00.000Z',
  });
  await db
    .insert(pullRequests)
    .values([
      pr(
        1,
        'feat(ui): a dark theme',
        'merged',
        '2026-11-10T00:00:00.000Z',
        '## What it is for\n\nEasier on the eyes at night.',
      ),
      pr(2, 'fix(net): a crash on teleport', 'merged', '2026-11-25T00:00:00.000Z'),
      pr(3, 'ci: cache the build', 'merged', '2026-11-26T00:00:00.000Z'),
      pr(4, 'feat(ui): not merged yet', 'open', null),
    ]);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  await ownersOf(db, ['pm']).pin('pm', 1);
  serverOptions = {
    db,
    drafter: new ShowcaseDrafter({
      db,
      repo: REPO,
      bots: [],
      complete: async (p: DraftInput) =>
        p.hint === 'fail'
          ? { error: 'the model declined' }
          : { title: `Draft ${p.number}`, blurb: `Hint: ${p.hint ?? 'none'}.` },
      planWith: async (name, entries) =>
        name.includes('fail')
          ? { error: 'the model declined' }
          : {
              headline: `Plan of ${name}`,
              highlights: [entries[0]?.id ?? 0],
              order: entries.map((e) => e.id),
              folds: [],
            },
    }),
    bus,
    widgets,
    webhookSecret: 'x',
    owners: ['pm'],
    repo: { owner: REPO.owner, name: REPO.name },
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ({ ...PEOPLE.pm, name: null, avatarUrl: null }) },
      isMember: async (login) => ({
        state: 'active',
        roles: Object.values(PEOPLE).find((p) => p.login === login)?.roles ?? ['dev'],
      }),
    },
  };
  app = await buildServer(serverOptions);
  for (const [k, p] of Object.entries(PEOPLE))
    cookies[k] = await createSession(
      db,
      { id: p.id, login: p.login, name: null, avatarUrl: null },
      new Date(),
      p.roles,
    );
});
afterEach(async () => {
  widgets?.stop();
  await app?.close();
  await close();
});

const send = (
  who: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
  origin = ORIGIN,
) => app.inject({ method, url, payload, headers: { origin }, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const read = async (who: string) =>
  (
    await app.inject({ url: '/api/showcase', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
  ).json() as ShowcaseModel;
const ENTRY = { kind: 'fixed', title: 'No more crash on teleport', blurb: 'Teleporting home is safe again.', prs: [2] };

/** A group's entries: a written one by its id, an auto one by its PR. */
const keys = (g: ShowcaseGroup) => g.entries.map((e) => (e.auto ? `#${e.prs[0]?.number}` : e.id));

describe('the Showcase routes', () => {
  it('give everyone an auto entry of each PR, its blurb from the description', async () => {
    const bob = await read('bob');
    expect(bob.canEdit).toBe(false);
    // #3 is internal: left out, and only the editors see it.
    expect(keys(bob.next)).toEqual(['#2']);
    expect(bob.next.leftOut).toEqual([]);
    expect(bob.releases[0].entries).toEqual([
      expect.objectContaining({
        auto: true,
        kind: 'new',
        title: 'A dark theme',
        blurb: 'Easier on the eyes at night.',
      }),
    ]);
    const pm = await read('pm');
    expect(pm.canEdit).toBe(true);
    expect(pm.next.leftOut.map((p) => [p.number, p.why])).toEqual([[3, 'internal']]);
  });

  it("give an auto entry's draft to the editors alone, readers seeing it once accepted", async () => {
    await db.insert(showcaseDrafts).values([
      { prNumber: 2, inputHash: 'h', state: 'drafted', title: 'Safe teleports', blurb: 'No more crash.', model: 'm' },
      { prNumber: 1, inputHash: 'h', state: 'failed', error: 'the model declined', model: 'm', attempts: 1 },
    ]);
    const drafts = (m: ShowcaseModel) =>
      [...m.next.entries, ...m.releases.flatMap((r) => r.entries)].map((e) => [e.prs[0]?.number, e.draft]);
    expect(drafts(await read('sky'))).toEqual([
      [2, { title: 'Safe teleports', blurb: 'No more crash.', hint: null, by: null }],
      [1, null],
    ]);
    expect(drafts(await read('bob'))).toEqual([
      [2, null],
      [1, null],
    ]);
    // Drafting off (no key): the drafts kept aren't kept up to date, so not shown.
    const off = await buildServer({ ...serverOptions, drafter: undefined });
    expect(
      (
        (
          await off.inject({ url: '/api/showcase', cookies: { [SESSION_COOKIE]: cookies.sky as string } })
        ).json() as ShowcaseModel
      ).next.entries.map((e) => e.draft),
    ).toEqual([null]);
    await off.close();
    // Accepted from the page: a written entry of the drafted words.
    const made = await send('sky', 'POST', '/api/showcase/entries', {
      kind: 'fixed',
      title: 'Safe teleports',
      blurb: 'No more crash.',
      prs: [2],
    });
    expect(made.statusCode).toBe(201);
    expect((await read('bob')).next.entries).toEqual([
      expect.objectContaining({ auto: false, title: 'Safe teleports', blurb: 'No more crash.', draft: null }),
    ]);
  });

  it('accept drafts in a batch, each its own entry: one taken or not merged is refused and said, the others kept', async () => {
    // Another editor wrote #2 meanwhile; #4 is still open.
    expect((await send('pm', 'POST', '/api/showcase/entries', ENTRY)).statusCode).toBe(201);
    const got = await send('sky', 'POST', '/api/showcase/entries/accept', {
      entries: [
        { kind: 'new', title: 'A dark theme', blurb: 'Easier at night.', held: false, prs: [1] },
        { kind: 'fixed', title: 'Safe teleports', blurb: 'No more crash.', prs: [2] },
        { kind: 'new', title: 'Not yet', blurb: '', prs: [4] },
      ],
    });
    expect(got.statusCode).toBe(200);
    const { accepted, refused } = got.json() as {
      accepted: { prs: number[]; id: number }[];
      refused: { prs: number[]; error: string }[];
    };
    expect(accepted).toEqual([{ prs: [1], id: expect.any(Number) }]);
    expect(refused).toEqual([
      { prs: [2], error: 'another entry tells of #2' },
      { prs: [4], error: 'not merged PRs: #4' },
    ]);
    const bob = await read('bob');
    expect(bob.releases[0].entries).toEqual([
      expect.objectContaining({ auto: false, title: 'A dark theme', blurb: 'Easier at night.', updatedBy: 'sky' }),
    ]);
    expect(bob.next.entries).toEqual([expect.objectContaining({ auto: false, title: ENTRY.title })]);
  });

  it('refuse a batch accept to a reader, from another origin, empty, too long, a bad entry or a PR twice', async () => {
    const one = { kind: 'new', title: 'A dark theme', blurb: '', prs: [1] };
    const accept = (who: string, body: object, origin?: string) =>
      send(who, 'POST', '/api/showcase/entries/accept', body, origin);
    expect((await accept('bob', { entries: [one] })).statusCode).toBe(403);
    expect((await accept('sky', { entries: [one] }, 'https://evil.example')).statusCode).toBe(403);
    expect((await accept('sky', { entries: [] })).statusCode).toBe(400);
    expect((await accept('sky', {})).statusCode).toBe(400);
    expect((await accept('sky', { entries: Array.from({ length: ACCEPT_MAX + 1 }, () => one) })).statusCode).toBe(400);
    const bad = await accept('sky', { entries: [one, { ...one, title: '', prs: [2] }] });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'entry 2: an entry has a title']);
    const twice = await accept('sky', { entries: [one, { ...one, prs: [2, 1] }] });
    expect([twice.statusCode, twice.json().error]).toEqual([400, '#1 is in two entries']);
    // Nothing was written by a refused batch.
    expect((await read('bob')).releases[0].entries).toEqual([expect.objectContaining({ auto: true })]);
  });

  it('redraft an auto entry with an editor’s hint, while the Hub drafts', async () => {
    const sky = await read('sky');
    expect([sky.drafting, (await read('bob')).drafting]).toEqual([true, false]);
    const made = await send('sky', 'POST', '/api/showcase/drafts/2', { hint: '  shorter,\n please ' });
    expect(made.statusCode).toBe(200);
    expect(made.json()).toEqual({
      title: 'Draft 2',
      blurb: 'Hint: shorter, please.',
      hint: 'shorter, please',
      by: 'sky',
    });
    expect((await read('pm')).next.entries[0]?.draft).toEqual({
      title: 'Draft 2',
      blurb: 'Hint: shorter, please.',
      hint: 'shorter, please',
      by: 'sky',
    });
    // No hint: drafted again as the timer would.
    expect((await send('pm', 'POST', '/api/showcase/drafts/2', {})).json()).toMatchObject({ hint: null, by: 'pm' });
    // A failed redraft keeps the draft before.
    const failed = await send('sky', 'POST', '/api/showcase/drafts/2', { hint: 'fail' });
    expect([failed.statusCode, failed.json()]).toEqual([502, { error: 'no draft: the model declined' }]);
    expect((await read('sky')).next.entries[0]?.draft).toMatchObject({ title: 'Draft 2', by: 'pm' });
  });

  it('refuse a redraft to a dev, of no auto entry, with a bad hint, or with no drafting', async () => {
    const code = async (who: string, n: number, body: object = {}) =>
      (await send(who, 'POST', `/api/showcase/drafts/${n}`, body)).statusCode;
    expect(await code('bob', 2)).toBe(403);
    expect(await code('sky', 2, { hint: 'x'.repeat(201) })).toBe(400);
    expect(await code('sky', 2, { hint: 3 })).toBe(400);
    // #3 internal, #4 open, #999 none.
    expect(await code('sky', 3)).toBe(409);
    expect(await code('sky', 4)).toBe(404);
    expect(await code('sky', 999)).toBe(404);
    expect((await send('sky', 'POST', '/api/showcase/drafts/2', {}, 'https://elsewhere.test')).statusCode).toBe(403);
    const off = await buildServer({ ...serverOptions, drafter: undefined });
    const res = await off.inject({
      method: 'POST',
      url: '/api/showcase/drafts/2',
      payload: {},
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.sky as string },
    });
    expect(res.statusCode).toBe(503);
    await off.close();
  });

  it('limit the redrafts one asks a minute: each is a paid call', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await send('sky', 'POST', '/api/showcase/drafts/2', {})).statusCode);
    expect(codes).toEqual([...Array(10).fill(200), 429]);
    // Counted per person: another editor, from the same address, still can.
    expect((await send('pm', 'POST', '/api/showcase/drafts/2', {})).statusCode).toBe(200);
  });

  it('plan a release, use the plan with an edited headline, dismiss a new one, and drop it', async () => {
    const asked = await send('sky', 'POST', '/api/showcase/plans/v1.0');
    expect([asked.statusCode, asked.json()]).toEqual([
      200,
      { headline: 'Plan of Aurora Viewer v1.0', highlights: [1], order: [1], folds: [] },
    ]);
    // Suggested: the editors', nothing for the readers yet.
    expect((await read('pm')).releases[0]?.plan?.suggestion?.headline).toBe('Plan of Aurora Viewer v1.0');
    expect((await read('bob')).releases[0]).toMatchObject({ headline: null, plan: null });
    const suggestedAt = (await read('sky')).releases[0]?.plan?.suggestedAt;
    expect(
      (
        await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', {
          headline: '  A dark theme,\n at last ',
          suggestedAt,
        })
      ).statusCode,
    ).toBe(204);
    const bob = (await read('bob')).releases[0];
    expect(bob?.headline).toBe('A dark theme, at last');
    expect(bob?.entries.map((e) => e.highlight)).toEqual([true]);
    // Planned again: a new suggestion, dismissed, the plan in use kept.
    await send('pm', 'POST', '/api/showcase/plans/v1.0');
    expect((await send('pm', 'DELETE', '/api/showcase/plans/v1.0/suggestion')).statusCode).toBe(204);
    expect((await read('sky')).releases[0]?.plan).toMatchObject({ suggestion: null, acceptedBy: 'sky' });
    expect((await read('bob')).releases[0]?.headline).toBe('A dark theme, at last');
    // Dropped: as before.
    expect((await send('sky', 'DELETE', '/api/showcase/plans/v1.0')).statusCode).toBe(204);
    expect((await read('bob')).releases[0]).toMatchObject({ headline: null });
    expect((await send('sky', 'DELETE', '/api/showcase/plans/v1.0')).statusCode).toBe(404);
    // The next release, by the key it has after the latest release.
    expect((await read('sky')).next.planKey).toBe('next@v1.0');
    expect((await send('sky', 'POST', '/api/showcase/plans/next%40v1.0')).json()).toMatchObject({ highlights: [2] });
  });

  it('refuse to use a plan other than the one read: another asked for meanwhile', async () => {
    await send('sky', 'POST', '/api/showcase/plans/v1.0');
    const read1 = (await read('sky')).releases[0]?.plan?.suggestedAt;
    // Asked again a moment later, by someone else.
    await new Promise((r) => setTimeout(r, 5));
    await send('pm', 'POST', '/api/showcase/plans/v1.0');
    const stale = await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', { headline: 'x', suggestedAt: read1 });
    expect(stale.statusCode).toBe(409);
    expect((await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', { headline: 'x' })).statusCode).toBe(400);
  });

  it('refuse a plan to a dev, of no release, with no headline or suggestion, with no drafting, past 5 a minute', async () => {
    expect((await send('bob', 'POST', '/api/showcase/plans/v1.0')).statusCode).toBe(403);
    expect((await send('sky', 'POST', '/api/showcase/plans/v9.9')).statusCode).toBe(404);
    expect(
      (await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', { headline: 'x', suggestedAt: 'y' })).statusCode,
    ).toBe(409);
    await send('sky', 'POST', '/api/showcase/plans/v1.0');
    const suggestedAt = (await read('sky')).releases[0]?.plan?.suggestedAt;
    expect(
      (await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', { headline: ' ', suggestedAt })).statusCode,
    ).toBe(400);
    expect(
      (await send('sky', 'PUT', '/api/showcase/plans/v1.0/accepted', { headline: 'x'.repeat(121), suggestedAt }))
        .statusCode,
    ).toBe(400);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await send('sky', 'POST', '/api/showcase/plans/v1.0')).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 429]);
    const off = await buildServer({ ...serverOptions, drafter: undefined });
    const res = await off.inject({
      method: 'POST',
      url: '/api/showcase/plans/v1.0',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.sky as string },
    });
    expect(res.statusCode).toBe(503);
    await off.close();
  });

  it('let a community manager write an entry everyone reads, and a dev, a maintainer or a QA only read', async () => {
    const made = await send('sky', 'POST', '/api/showcase/entries', ENTRY);
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: number };
    for (const who of ['bob', 'max', 'quinn']) {
      expect((await send(who, 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1] })).statusCode).toBe(403);
      expect((await send(who, 'PATCH', `/api/showcase/entries/${id}`, ENTRY)).statusCode).toBe(403);
      expect((await send(who, 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(403);
      expect((await send(who, 'PUT', '/api/showcase/prs/1', { mark: 'hidden' })).statusCode).toBe(403);
      expect((await send(who, 'POST', '/api/showcase/plans/v1.0')).statusCode).toBe(403);
      expect(
        (await send(who, 'POST', '/api/showcase/roadmap/901', { kind: 'new', title: 'Maps', blurb: '' })).statusCode,
      ).toBe(403);
      const m = await read(who);
      expect([m.canEdit, m.todo, m.next.leftOut]).toEqual([false, [], []]);
    }
    expect((await read('bob')).next.entries).toEqual([
      expect.objectContaining({
        id,
        auto: false,
        title: ENTRY.title,
        updatedBy: 'sky',
        prs: [expect.objectContaining({ number: 2 })],
      }),
    ]);
  });

  it('fold entries together into one, and refuse a fold of an entry gone meanwhile', async () => {
    const { id } = (await send('sky', 'POST', '/api/showcase/entries', ENTRY)).json() as { id: number };
    // The written entry of #2 and the auto one of #1 folded into one.
    const folded = await send('sky', 'POST', '/api/showcase/entries', {
      kind: 'new',
      title: 'A calmer viewer at night',
      prs: [1, 2],
      replaces: [id],
    });
    expect(folded.statusCode).toBe(201);
    const pm = await read('pm');
    expect(keys(pm.next)).toEqual([(folded.json() as { id: number }).id]);
    expect(pm.next.entries[0].prs.map((p) => p.number)).toEqual([2, 1]);
    expect(pm.releases[0].entries).toEqual([]);
    // Folded again by someone else meanwhile: nothing changes.
    const stale = await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [2], replaces: [id] });
    expect(stale.statusCode).toBe(409);
    expect(keys((await read('pm')).next)).toEqual([(folded.json() as { id: number }).id]);
  });

  it('refuse an open PR, one another entry tells of, a bad draft and another origin', async () => {
    expect((await send('sky', 'POST', '/api/showcase/entries', ENTRY)).statusCode).toBe(201);
    const taken = await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1, 2] });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ taken: [2] });
    const open = await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [4] });
    expect(open.statusCode).toBe(400);
    expect(open.json().error).toMatch(/#4/);
    expect((await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, title: '' })).statusCode).toBe(400);
    expect((await send('pm', 'POST', '/api/showcase/entries', ENTRY, 'https://evil.example')).statusCode).toBe(403);
  });

  it('edit an entry, a PR taken out going back to its auto entry, and delete it', async () => {
    const { id } = (await send('sky', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1, 2] })).json() as {
      id: number;
    };
    expect(
      (await send('pm', 'PATCH', `/api/showcase/entries/${id}`, { ...ENTRY, held: true, prs: [2] })).statusCode,
    ).toBe(204);
    let pm = await read('pm');
    expect(pm.next.entries).toEqual([expect.objectContaining({ id, held: true, updatedBy: 'pm' })]);
    expect(keys(pm.releases[0])).toEqual(['#1']);
    // Held: the readers see neither it nor an auto entry of its PR before its release is out.
    expect((await read('bob')).next.entries).toEqual([]);
    expect((await send('pm', 'PATCH', '/api/showcase/entries/999', ENTRY)).statusCode).toBe(404);
    // Another editor's entry already tells of #2: taken, not a broken insert.
    expect((await send('sky', 'POST', '/api/showcase/entries', ENTRY)).statusCode).toBe(409);

    expect((await send('sky', 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(204);
    pm = await read('pm');
    expect(keys(pm.next)).toEqual(['#2']);
    expect((await send('sky', 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(404);
  });

  it('hide a PR, show an internal one, and let its type decide again', async () => {
    expect((await send('sky', 'PUT', '/api/showcase/prs/2', { mark: 'hidden' })).statusCode).toBe(204);
    expect((await send('sky', 'PUT', '/api/showcase/prs/3', { mark: 'shown' })).statusCode).toBe(204);
    let pm = await read('pm');
    expect(keys(pm.next)).toEqual(['#3']);
    expect(pm.next.leftOut.map((p) => [p.number, p.why])).toEqual([[2, 'hidden']]);
    expect((await send('sky', 'PUT', '/api/showcase/prs/3', { mark: null })).statusCode).toBe(204);
    pm = await read('pm');
    expect(keys(pm.next)).toEqual([]);

    expect((await send('sky', 'PUT', '/api/showcase/prs/4', { mark: 'hidden' })).statusCode).toBe(404);
    expect((await send('sky', 'PUT', '/api/showcase/prs/2', { mark: 'maybe' })).statusCode).toBe(400);
    expect((await send('bob', 'PUT', '/api/showcase/prs/2', { mark: 'shown' })).statusCode).toBe(403);
    // Told of by a written entry: no mark until it is taken out.
    expect((await send('sky', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1] })).statusCode).toBe(201);
    expect((await send('sky', 'PUT', '/api/showcase/prs/1', { mark: 'hidden' })).statusCode).toBe(409);
  });
});

describe('the In the works routes', () => {
  const WORDS = { kind: 'fixed', title: 'Steadier teleports', blurb: 'Home without a crash.' };

  beforeEach(async () => {
    await db
      .insert(pullRequests)
      .values([
        pr(5, 'fix(net): steadier teleports', 'open', null),
        { ...pr(6, 'feat(ui): closed unmerged', 'open', null), state: 'closed' as const },
      ]);
  });

  it('let an editor put an open PR in it, change its words and take it out; a dev reads it', async () => {
    expect((await send('sky', 'POST', '/api/showcase/works/5', WORDS)).statusCode).toBe(201);
    expect(
      (await send('pm', 'PUT', '/api/showcase/works/5', { ...WORDS, title: 'Teleports that land' })).statusCode,
    ).toBe(204);
    expect((await read('pm')).inTheWorks).toEqual([
      expect.objectContaining({ pr: 5, title: 'Teleports that land', status: 'open', updatedBy: 'pm' }),
    ]);
    // A dev whose rule doesn't show dana's PR reads its words, not its number; a maintainer, all of it.
    expect((await read('bob')).inTheWorks).toEqual([
      expect.objectContaining({ pr: null, url: null, title: 'Teleports that land', status: 'open' }),
    ]);
    expect((await read('max')).inTheWorks).toEqual([
      expect.objectContaining({ pr: 5, url: 'https://github.com/x/pull/5' }),
    ]);
    // Added again, by someone else: it is there, its words unchanged.
    expect((await send('sky', 'POST', '/api/showcase/works/5', { ...WORDS, title: 'Overwritten' })).statusCode).toBe(
      409,
    );
    expect((await read('pm')).inTheWorks[0]?.title).toBe('Teleports that land');
    expect((await send('bob', 'POST', '/api/showcase/works/4', WORDS)).statusCode).toBe(403);
    expect((await send('bob', 'DELETE', '/api/showcase/works/5')).statusCode).toBe(403);
    expect((await send('sky', 'DELETE', '/api/showcase/works/5')).statusCode).toBe(204);
    expect((await read('bob')).inTheWorks).toEqual([]);
    expect((await send('sky', 'DELETE', '/api/showcase/works/5')).statusCode).toBe(404);
  });

  it('refuse a merged PR, a closed one, one that does not exist, bad words and another origin', async () => {
    expect((await send('sky', 'POST', '/api/showcase/works/1', WORDS)).statusCode).toBe(409);
    expect((await send('sky', 'POST', '/api/showcase/works/6', WORDS)).statusCode).toBe(409);
    expect((await send('sky', 'POST', '/api/showcase/works/999', WORDS)).statusCode).toBe(404);
    expect((await send('sky', 'PUT', '/api/showcase/works/4', WORDS)).statusCode).toBe(404);
    expect((await send('sky', 'POST', '/api/showcase/works/4', { ...WORDS, title: ' ' })).statusCode).toBe(400);
    expect((await send('sky', 'POST', '/api/showcase/works/4', WORDS, 'https://evil.example')).statusCode).toBe(403);
  });

  it('make it its entry in the next release, in its words, once it merges; closed, the editors see it dropped', async () => {
    expect((await send('sky', 'POST', '/api/showcase/works/5', WORDS)).statusCode).toBe(201);
    expect((await send('sky', 'POST', '/api/showcase/works/4', { ...WORDS, title: 'Darker menus' })).statusCode).toBe(
      201,
    );
    await db
      .update(pullRequests)
      .set({ state: 'merged', mergedAt: '2026-11-28T00:00:00.000Z' })
      .where(eq(pullRequests.number, 5));
    await db.update(pullRequests).set({ state: 'closed' }).where(eq(pullRequests.number, 4));
    const bob = await read('bob');
    expect(bob.inTheWorks).toEqual([]);
    expect(bob.next.entries.find((e) => e.works === 5)).toMatchObject({
      kind: 'fixed',
      title: 'Steadier teleports',
      blurb: 'Home without a crash.',
    });
    const sky = await read('sky');
    expect(sky.inTheWorks.map((w) => [w.pr, w.status])).toEqual([[4, 'dropped']]);
    expect(sky.todo).toContainEqual({ kind: 'works', pr: 4, title: 'Darker menus' });
  });

  it('link an entry whose PR names the issue a Feature idea became, with its score', async () => {
    await db
      .update(pullRequests)
      .set({ closesIssues: [950] })
      .where(eq(pullRequests.number, 2));
    const [idea] = await db
      .insert(featureIdeas)
      .values({ title: 'Safer teleports', author: 'bob', state: 'issued', issueNumber: 950 })
      .returning();
    await db.insert(ideaVotes).values([
      { ideaId: idea.id, login: 'bob', value: 1 },
      { ideaId: idea.id, login: 'max', value: 1 },
      { ideaId: idea.id, login: 'quinn', value: -1 },
    ]);
    // Two ideas became the same issue: the first proposed names it.
    await db
      .insert(featureIdeas)
      .values({ title: 'Teleports, again', author: 'max', state: 'issued', issueNumber: 950 });
    const bob = await read('bob');
    expect(bob.next.entries.find((e) => e.prs[0]?.number === 2)?.idea).toEqual({
      id: idea.id,
      title: 'Safer teleports',
      score: 1,
    });
    expect(bob.next.entries.find((e) => e.prs[0]?.number === 3)?.idea ?? null).toBeNull();
    // In the works: the idea for whoever sees the PR, none for a reader it is hidden from.
    await db
      .update(pullRequests)
      .set({ closesIssues: [950] })
      .where(eq(pullRequests.number, 5));
    expect((await send('sky', 'POST', '/api/showcase/works/5', WORDS)).statusCode).toBe(201);
    expect((await read('max')).inTheWorks[0]?.idea).toEqual(expect.objectContaining({ id: idea.id }));
    expect((await read('bob')).inTheWorks[0]?.idea).toBeNull();
  });
});

describe('the roadmap routes', () => {
  const issue = (number: number, state: 'open' | 'closed', boardStatus: string | null = null) => ({
    repoId: REPO.id,
    number,
    title: `Issue ${number}`,
    url: `https://github.com/x/issues/${number}`,
    state,
    boardStatus,
    updatedAt: '2026-11-30T00:00:00.000Z',
  });
  const PLAN = { kind: 'new', title: 'A map of regions', blurb: 'Find your way.' };

  beforeEach(async () => {
    await db.insert(issues).values([issue(900, 'open', 'In progress'), issue(901, 'closed'), issue(902, 'open')]);
  });

  it('let an editor put an open issue on it, change its words and take it off; a dev reads it', async () => {
    expect((await send('sky', 'POST', '/api/showcase/roadmap/900', PLAN)).statusCode).toBe(201);
    expect(
      (await send('pm', 'PUT', '/api/showcase/roadmap/900', { ...PLAN, title: 'Regions on a map' })).statusCode,
    ).toBe(204);
    expect((await read('pm')).roadmap).toEqual([
      expect.objectContaining({ issue: 900, title: 'Regions on a map', status: 'in-progress', updatedBy: 'pm' }),
    ]);
    // A dev whose rule doesn't show the issue reads its words: not its number, nor its board column.
    expect((await read('bob')).roadmap).toEqual([
      expect.objectContaining({ issue: null, title: 'Regions on a map', status: 'planned', url: null }),
    ]);
    // Added again, by someone else: it is there, its words unchanged.
    const again = await send('sky', 'POST', '/api/showcase/roadmap/900', { ...PLAN, title: 'Overwritten' });
    expect(again.statusCode).toBe(409);
    expect((await read('pm')).roadmap[0]?.title).toBe('Regions on a map');
    expect((await send('bob', 'POST', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(403);
    expect((await send('bob', 'DELETE', '/api/showcase/roadmap/900')).statusCode).toBe(403);
    expect((await send('sky', 'DELETE', '/api/showcase/roadmap/900')).statusCode).toBe(204);
    expect((await read('bob')).roadmap).toEqual([]);
    expect((await send('sky', 'DELETE', '/api/showcase/roadmap/900')).statusCode).toBe(404);
  });

  it('refuse a closed issue, one that does not exist, bad words and another origin', async () => {
    expect((await send('sky', 'POST', '/api/showcase/roadmap/901', PLAN)).statusCode).toBe(409);
    expect((await send('sky', 'POST', '/api/showcase/roadmap/999', PLAN)).statusCode).toBe(404);
    // Words change only on an item there.
    expect((await send('sky', 'PUT', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(404);
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', { ...PLAN, kind: 'soon' })).statusCode).toBe(400);
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', PLAN, 'https://evil.example')).statusCode).toBe(403);
  });

  it('move an item into its release, in its words, once a PR naming its issue merges', async () => {
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(201);
    await db.insert(pullRequests).values({
      ...pr(5, 'feat(ui): the region map', 'merged', '2026-11-27T00:00:00.000Z'),
      closesIssues: [902],
    });
    const bob = await read('bob');
    expect(bob.roadmap).toEqual([]);
    expect(bob.next.entries.find((e) => e.roadmap === 902)).toMatchObject({
      title: 'A map of regions',
      blurb: 'Find your way.',
      prs: [expect.objectContaining({ number: 5 })],
    });
  });

  it('show an item whose issue closed with no merge to the editors alone', async () => {
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(201);
    await db.update(issues).set({ state: 'closed' });
    expect((await read('pm')).roadmap.map((r) => [r.issue, r.status])).toEqual([[902, 'dropped']]);
    expect((await read('bob')).roadmap).toEqual([]);
    // Its words can still change while an editor decides.
    expect((await send('sky', 'PUT', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(204);
  });

  it("count the editors' to-do for the sidebar, and nothing for a reader", async () => {
    const todo = async (who: string) =>
      (
        await app.inject({ url: '/api/showcase/todo', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
      ).json() as { count: number };
    const before = (await read('sky')).todo.length;
    expect(await todo('sky')).toEqual({ count: before });
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(201);
    await db.update(issues).set({ state: 'closed' });
    expect((await read('sky')).todo).toContainEqual({
      kind: 'roadmap',
      issue: 902,
      title: PLAN.title,
      status: 'dropped',
    });
    expect(await todo('sky')).toEqual({ count: before + 1 });
    expect((await read('bob')).todo).toEqual([]);
    expect(await todo('bob')).toEqual({ count: 0 });
    expect((await app.inject({ url: '/api/showcase/todo' })).statusCode).toBe(401);
  });
});

describe('the highlight routes, for the community managers', () => {
  const NOTE = { note: '  Worth a post before the release  ' };

  it('let a planner highlight an entry of the next release, change its note and remove it; a QA sees none', async () => {
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', NOTE)).statusCode).toBe(204);
    const sky = await read('sky');
    expect(sky.canHighlight).toBe(false);
    expect(sky.next.entries[0]?.forCommunity).toMatchObject({
      number: 2,
      note: 'Worth a post before the release',
      setBy: 'pm',
    });
    expect(sky.todo[0]).toEqual({
      kind: 'highlight',
      anchor: 'pr-2',
      number: 2,
      title: 'A crash on teleport',
      note: 'Worth a post before the release',
      setBy: 'pm',
    });
    expect((await read('pm')).canHighlight).toBe(true);
    const quinn = await read('quinn');
    expect(quinn.canHighlight).toBe(false);
    expect(quinn.next.entries[0]?.forCommunity).toBeNull();
    expect(quinn.todo).toEqual([]);
    // A community manager reads it, a QA neither: a planner, a dev or a maintainer sets one.
    expect((await send('sky', 'PUT', '/api/showcase/highlights/2', NOTE)).statusCode).toBe(403);
    expect((await send('quinn', 'DELETE', '/api/showcase/highlights/2')).statusCode).toBe(403);
    // Written in a community manager's words: still highlighted.
    expect((await send('sky', 'POST', '/api/showcase/entries', ENTRY)).statusCode).toBe(201);
    const written = (await read('sky')).next.entries[0];
    expect(written?.auto).toBe(false);
    expect(written?.forCommunity?.number).toBe(2);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', { note: 'Shorter' })).statusCode).toBe(204);
    expect((await read('sky')).next.entries[0]?.forCommunity?.note).toBe('Shorter');
    expect((await send('pm', 'DELETE', '/api/showcase/highlights/2')).statusCode).toBe(204);
    expect((await read('sky')).next.entries[0]?.forCommunity).toBeNull();
    expect((await send('pm', 'DELETE', '/api/showcase/highlights/2')).statusCode).toBe(404);
  });

  it('let a dev and a maintainer highlight too, on the Showcase they read', async () => {
    for (const who of ['bob', 'max']) {
      const m = await read(who);
      expect([m.canEdit, m.canHighlight]).toEqual([false, true]);
      expect((await send(who, 'PUT', '/api/showcase/highlights/2', NOTE)).statusCode).toBe(204);
      // They read the highlights, the newest by whoever set it.
      expect((await read(who)).next.entries[0]?.forCommunity).toMatchObject({ number: 2, setBy: who });
      expect((await read('sky')).todo[0]).toMatchObject({ kind: 'highlight', number: 2, setBy: who });
    }
    // One highlight, whoever set it last; any highlighter removes it.
    expect((await db.select().from(showcaseHighlights)).map((h) => h.number)).toEqual([2]);
    expect((await send('bob', 'DELETE', '/api/showcase/highlights/2')).statusCode).toBe(204);
    expect(await db.select().from(showcaseHighlights)).toEqual([]);
  });

  it('let an editor mark one written: out of the To do and its count, back with a new note', async () => {
    const todo = async () =>
      (
        await app.inject({ url: '/api/showcase/todo', cookies: { [SESSION_COOKIE]: cookies.sky as string } })
      ).json() as { count: number };
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', NOTE)).statusCode).toBe(204);
    const before = (await todo()).count;
    expect((await send('sky', 'PUT', '/api/showcase/highlights/2/written')).statusCode).toBe(204);
    const sky = await read('sky');
    expect(sky.next.entries[0]?.forCommunity).toMatchObject({ number: 2, writtenBy: 'sky' });
    expect(sky.next.entries[0]?.forCommunity?.writtenAt).toEqual(expect.any(String));
    expect(sky.todo.some((t) => t.kind === 'highlight')).toBe(false);
    expect(await todo()).toEqual({ count: before - 1 });
    // The highlighter reads it written; only an editor marks it.
    expect((await read('bob')).next.entries[0]?.forCommunity?.writtenBy).toBe('sky');
    expect((await send('bob', 'PUT', '/api/showcase/highlights/2/written')).statusCode).toBe(403);
    expect((await send('quinn', 'DELETE', '/api/showcase/highlights/2/written')).statusCode).toBe(403);
    // Set again with the same note, written it stays; a new note asks again.
    expect((await send('bob', 'PUT', '/api/showcase/highlights/2', NOTE)).statusCode).toBe(204);
    expect((await read('sky')).next.entries[0]?.forCommunity?.writtenBy).toBe('sky');
    expect((await send('bob', 'PUT', '/api/showcase/highlights/2', { note: 'Also the screenshots' })).statusCode).toBe(
      204,
    );
    expect((await read('sky')).next.entries[0]?.forCommunity?.writtenBy).toBeNull();
    expect(await todo()).toEqual({ count: before });
    // Marked, then not written: back in the To do.
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2/written')).statusCode).toBe(204);
    expect((await send('sky', 'DELETE', '/api/showcase/highlights/2/written')).statusCode).toBe(204);
    expect((await read('sky')).next.entries[0]?.forCommunity).toMatchObject({ writtenBy: null, writtenAt: null });
    expect(await todo()).toEqual({ count: before });
    // None to mark.
    expect((await send('sky', 'PUT', '/api/showcase/highlights/7/written')).statusCode).toBe(404);
  });

  it("refuse a published release's entry, a PR left out or open, a bad note and another origin", async () => {
    expect((await send('pm', 'PUT', '/api/showcase/highlights/1', NOTE)).statusCode).toBe(404);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/3', NOTE)).statusCode).toBe(404);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/4', NOTE)).statusCode).toBe(404);
    const long = { note: 'x'.repeat(MAX_HIGHLIGHT_NOTE + 1) };
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', long)).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', { note: 5 })).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/2', NOTE, 'https://evil.example')).statusCode).toBe(403);
    expect(await db.select().from(showcaseHighlights)).toEqual([]);
  });

  it('highlight a roadmap item, the highlight going with it to the entry it ships as, kept once', async () => {
    await db.insert(issues).values({
      repoId: REPO.id,
      number: 902,
      title: 'Issue 902',
      url: 'https://github.com/x/issues/902',
      state: 'open',
      updatedAt: '2026-11-30T00:00:00.000Z',
    });
    const PLAN = { kind: 'new', title: 'A map of regions', blurb: 'Find your way.' };
    expect((await send('sky', 'POST', '/api/showcase/roadmap/902', PLAN)).statusCode).toBe(201);
    expect((await send('pm', 'PUT', '/api/showcase/highlights/902', {})).statusCode).toBe(204);
    expect((await read('sky')).roadmap[0]?.forCommunity).toMatchObject({ number: 902, note: '' });
    await db.insert(pullRequests).values({
      ...pr(5, 'feat(ui): the region map', 'merged', '2026-11-27T00:00:00.000Z'),
      closesIssues: [902],
    });
    const shipped = () => read('sky').then((m) => m.next.entries.find((e) => e.roadmap === 902));
    expect((await shipped())?.forCommunity?.number).toBe(902);
    // Set again by its PR: one highlight, kept by the PR.
    expect((await send('pm', 'PUT', '/api/showcase/highlights/5', { note: 'Maps!' })).statusCode).toBe(204);
    expect((await db.select().from(showcaseHighlights)).map((h) => h.number)).toEqual([5]);
    expect((await shipped())?.forCommunity).toMatchObject({ number: 5, note: 'Maps!' });
    // Removed by any of its numbers.
    expect((await send('pm', 'DELETE', '/api/showcase/highlights/902')).statusCode).toBe(204);
    expect(await db.select().from(showcaseHighlights)).toEqual([]);
  });
});

describe('the drafts’ usage and backfill routes', () => {
  const usage = async (who: string, on = app) =>
    on.inject({ url: '/api/showcase/usage', cookies: { [SESSION_COOKIE]: cookies[who] as string } });
  const withBatches = () =>
    buildServer({
      ...serverOptions,
      drafter: new ShowcaseDrafter({
        db,
        repo: REPO,
        bots: [],
        complete: async () => ({ error: 'not here', outage: true }),
        batches: {
          submit: async () => 'batch-1',
          state: async () => 'running',
          results: async function* () {},
        },
      }),
    });

  it('show the owners and the editors the usage, a reader nothing', async () => {
    await recordUsage(
      db,
      'draft',
      'claude-haiku-5-5',
      { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
      new Date(),
    );
    const sky = (await usage('sky')).json() as ShowcaseUsage;
    expect(sky).toMatchObject({ drafting: true, backfill: { waiting: 0, last: null, canStart: false } });
    if (!sky.drafting) throw new Error('drafting');
    expect(sky.months[0]?.lines).toEqual([expect.objectContaining({ kind: 'draft', calls: 1 })]);
    expect((await usage('bob')).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/showcase/usage' })).statusCode).toBe(401);
    // No Batch API: no backfill, even for an owner.
    expect(((await usage('pm')).json() as ShowcaseUsage & { drafting: true }).backfill.canStart).toBe(false);
    const batched = await withBatches();
    expect(((await usage('pm', batched)).json() as ShowcaseUsage & { drafting: true }).backfill.canStart).toBe(true);
    expect(((await usage('sky', batched)).json() as ShowcaseUsage & { drafting: true }).backfill.canStart).toBe(false);
    await batched.close();
    const off = await buildServer({ ...serverOptions, drafter: undefined });
    expect((await usage('sky', off)).json()).toEqual({ drafting: false });
    await off.close();
  });

  it('let an owner alone start a backfill, from the Hub’s own page', async () => {
    const batched = await withBatches();
    const start = (who: string, origin = ORIGIN) =>
      batched.inject({
        method: 'POST',
        url: '/api/showcase/backfill',
        headers: { origin },
        cookies: { [SESSION_COOKIE]: cookies[who] as string },
      });
    expect((await start('sky')).statusCode).toBe(403);
    expect((await start('pm', 'https://elsewhere.example.test')).statusCode).toBe(403);
    // One release: no older one to backfill.
    expect((await start('pm')).json()).toEqual({ error: 'every older entry has a draft' });
    // Five more, older: #1 is of a release older than the five shown.
    await db.insert(releases).values(
      [2, 3, 4, 5, 6].map((n) => ({
        id: n,
        repoId: REPO.id,
        tag: `v0.${n}`,
        name: `v0.${n}`,
        url: `https://github.com/x/releases/tag/v0.${n}`,
        publishedAt: `2026-0${n + 2}-01T00:00:00.000Z`,
      })),
    );
    await db.update(pullRequests).set({ mergedAt: '2026-01-10T00:00:00.000Z' }).where(eq(pullRequests.number, 1));
    // An owner who turned their planner access off still starts it.
    await ownersOf(db, ['pm']).setPlanner('pm', 1, false);
    const started = await start('pm');
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ prs: 1 });
    expect((await start('pm')).json()).toEqual({ error: 'a backfill is under way' });
    // Under way: the estimate isn't asked for, and nothing is offered to start.
    expect(((await usage('pm', batched)).json() as ShowcaseUsage & { drafting: true }).backfill).toMatchObject({
      canStart: false,
      last: { state: 'running', prs: 1, by: 'pm' },
    });
    await batched.close();
    expect((await send('pm', 'POST', '/api/showcase/backfill')).json()).toEqual({ error: 'the Hub has no Batch API' });
  });
});
