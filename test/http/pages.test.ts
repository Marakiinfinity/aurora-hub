import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import { claimIssue } from '../../src/contribute/store.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode, storeMilestoneNode, storeReleaseNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const NOW = '2026-11-26T12:00:00Z';

function issue(
  n: number,
  o: {
    type?: string;
    parent?: number;
    milestone?: number;
    closed?: boolean;
    status?: string;
    assignees?: string[];
    bot?: boolean;
    sub?: [number, number];
    labels?: string[];
    qa?: string;
    reason?: string;
  } = {},
) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: o.closed ? ('CLOSED' as const) : ('OPEN' as const),
    stateReason: o.reason ?? (o.closed ? 'COMPLETED' : null),
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: o.closed ? '2026-11-22T00:00:00Z' : null,
    author: o.bot ? { login: 'renovate[bot]', __typename: 'Bot' } : { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: o.milestone ? { number: o.milestone } : null,
    issueType: o.type ? { name: o.type } : null,
    parent: o.parent ? { number: o.parent } : null,
    subIssuesSummary: o.sub ? { total: o.sub[0], completed: o.sub[1] } : { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: o.status
        ? [
            {
              createdAt: '2026-11-01T00:00:00Z',
              project: { title: 'Aurora Team Planning' },
              status: { name: o.status },
              qa: o.qa ? { name: o.qa } : null,
            },
          ]
        : [],
    },
  };
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let token: string;
let cookie: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  // Read as a dev who sees every PR and issue and no QA work, as a planner can set the role: the rule itself is tested in test/access.
  await setAccessRule(db, { role: 'dev' }, { ...EVERYTHING, qa: 'none' }, 'pm');
  await upsertRepoInfo(db, REPO);
  const nodes = [
    {
      ...pr(42, { rollup: 'SUCCESS' }),
      author: { login: 'alice' },
      closingIssuesReferences: { nodes: [{ number: 21 }] },
    },
    { ...pr(43), state: 'MERGED' as const, author: { login: 'Alice' }, mergedAt: '2026-11-25T10:00:00Z' },
  ];
  for (const n of nodes) await db.transaction((tx) => storePrNode(tx, REPO.id, n, NOW));
  await recomputePrStates(db, REPO.id, []);
  await storeMilestoneNode(db, REPO.id, {
    number: 3,
    title: '1.0 Release',
    state: 'OPEN',
    url: 'https://github.com/x/milestone/3',
    dueOn: '2026-12-31T00:00:00Z',
    closedAt: null,
    updatedAt: NOW,
    openIssues: { totalCount: 2 },
    closedIssues: { totalCount: 1 },
  });
  for (const i of [
    issue(20, { type: 'Epic', sub: [3, 1], milestone: 3 }),
    issue(21, { parent: 20, status: 'In progress', assignees: ['alice'], milestone: 3 }),
    issue(22, { parent: 20, closed: true, milestone: 3 }),
    issue(23, { parent: 20, bot: true }),
    issue(24, { status: 'Todo' }),
    issue(30, { status: 'In progress', labels: ['QA-Assigned'], qa: 'bob' }),
    issue(31, { status: 'Todo', labels: ['qa-assigned'] }),
    issue(32, { status: 'Done', labels: ['qa-assigned'], qa: 'Bob', closed: true }),
    // Closed, not done: not planned, though the board's automation moved it to Done.
    issue(33, { status: 'Done', labels: ['qa-assigned'], qa: 'bob', closed: true, reason: 'NOT_PLANNED' }),
    issue(34, { status: 'Todo', qa: 'carol' }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    // GitHub says alice is a maintainer now, though she signed in as a dev only.
    teamMembers: async () => [{ login: 'alice', roles: ['dev', 'maintainer'] }],
    auth: {
      publicUrl: 'https://hub.example.test',
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
    },
  });
  cookie = await createSession(db, ALICE, new Date(), ['dev']);
  token = (await createApiToken(db, ALICE.id, 'read', new Date()))?.token as string;
});
afterEach(async () => {
  await app.close();
  await close();
});

const get = (url: string) => app.inject({ url, headers: { authorization: `Bearer ${token}` } });
/** As the page reads it, with her session: what she may do on it comes with it. */
const read = (url: string) => app.inject({ url, cookies: { [SESSION_COOKIE]: cookie } });

describe('the page routes', () => {
  it('give a person: their PRs with lanes, their issues, their merges, in any case', async () => {
    const res = await get('/api/people/ALICE');
    expect(res.statusCode).toBe(200);
    const m = res.json();
    // Their work as their own Today has it: their PR in review, their issue In progress with it.
    expect(m.myWork.items.map((i: { key: string; stage: string }) => [i.key, i.stage])).toEqual([
      ['issue-21', 'flight'],
      ['pr-42', 'others'],
    ]);
    expect(m.myWork.items[0]).toMatchObject({ issue: { number: 21, prs: [42] } });
    // Her roles as GitHub gives them now, not as she last signed in.
    expect(m.myWork).toMatchObject({ maintainer: true, roles: ['dev', 'maintainer'] });
    expect(m.merged).toEqual([
      {
        number: 43,
        title: 'PR 43',
        url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/pull/43',
        at: '2026-11-25T10:00:00.000Z',
      },
    ]);
    expect((await get('/api/people/no--such')).statusCode).toBe(400);
    // Someone with nothing open: an empty page, not an error.
    const nobody = (await get('/api/people/nobody')).json();
    expect(nobody).toMatchObject({ epics: [], merged: [] });
    // Nothing of their own: only the PRs anyone could review next.
    expect(nobody.myWork.items.map((i: { reason: string }) => i.reason)).toEqual(['next-review']);
  });

  it('give an issue for its side panel: its column, people, epic, milestone and the PRs closing it', async () => {
    const res = await get('/api/issues/21');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      number: 21,
      title: 'Issue 21',
      state: 'open',
      status: 'In progress',
      assignees: ['alice'],
      claimedBy: null,
      epic: { number: 20, title: 'Issue 20' },
      milestone: { number: 3, title: '1.0 Release' },
      sub: null,
      prs: [{ pr: { number: 42 }, lane: 'review', onHold: false }],
      merged: [],
    });
    // An epic shows its progress.
    expect((await get('/api/issues/20')).json()).toMatchObject({ type: 'Epic', sub: { total: 3, done: 1 } });
    // A bot's, unknown, or not a number.
    expect((await get('/api/issues/23')).statusCode).toBe(404);
    expect((await get('/api/issues/999')).statusCode).toBe(404);
    expect((await get('/api/issues/x')).statusCode).toBe(400);
  });

  it('give an issue only as the rule shows it: its QA, its merged PRs, a claim', async () => {
    // Two merged PRs close #24: someone's, and a bot's, which never shows.
    for (const n of [
      { ...pr(50), state: 'MERGED' as const, author: { login: 'bob' }, mergedAt: '2026-11-24T10:00:00Z' },
      {
        ...pr(51),
        state: 'MERGED' as const,
        author: { login: 'renovate[bot]', __typename: 'Bot' },
        mergedAt: '2026-11-25T10:00:00Z',
      },
    ])
      await db.transaction((tx) =>
        storePrNode(tx, REPO.id, { ...n, closingIssuesReferences: { nodes: [{ number: 24 }] } }, NOW),
      );
    await claimIssue(db, 24, 'alice');
    await widgets.refresh();
    const i24 = (await get('/api/issues/24')).json();
    expect(i24.merged.map((m: { number: number }) => m.number)).toEqual([50]);
    // Nobody on it on GitHub: her claim counts, and says so.
    expect(i24).toMatchObject({ assignees: ['alice'], claimedBy: 'alice' });
    // A dev sees no QA work (the rule the Hub starts with): #30's QA isn't named to her.
    expect((await get('/api/issues/30')).json().qa).toBeNull();
    await setAccessRule(db, { role: 'dev' }, EVERYTHING, 'pm');
    await widgets.refresh();
    expect((await get('/api/issues/30')).json().qa).toBe('bob');
    // Only her own issues: someone else's is as if it weren't there.
    await setAccessRule(
      db,
      { role: 'dev' },
      { prs: { level: 'mine', labels: [] }, issues: { level: 'mine', labels: [] }, qa: 'none' },
      'pm',
    );
    await widgets.refresh();
    expect((await get('/api/issues/21')).statusCode).toBe(200);
    expect((await get('/api/issues/34')).statusCode).toBe(404);
    // Bob's merged PR isn't hers to see.
    expect((await get('/api/issues/24')).json().merged).toEqual([]);
  });

  it('give an epic: its sub-issues by column, the closed ones, bots left out', async () => {
    const m = (await get('/api/epics/20')).json();
    expect(m.epic).toMatchObject({ number: 20, type: 'Epic', sub: { total: 3, done: 1 } });
    expect(m.open).toMatchObject([{ status: 'In progress', items: [{ number: 21 }] }]);
    expect(m.closed.map((i: { number: number }) => i.number)).toEqual([22]);
    // #21 is alice's: nothing to claim.
    expect(m.claimable).toEqual([]);
    expect((await get('/api/epics/24')).statusCode).toBe(404); // not an epic
    expect((await get('/api/epics/999')).statusCode).toBe(404);
    expect((await get('/api/epics/0')).statusCode).toBe(400);
  });

  it("say which of an epic's issues the reader may claim: free, in Todo or In progress", async () => {
    for (const i of [
      issue(25, { parent: 20, status: 'Todo' }),
      issue(26, { parent: 20, status: 'In progress' }),
      issue(27, { parent: 20, status: 'Triage' }),
    ])
      await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
    await widgets.refresh();
    expect([...(await get('/api/epics/20')).json().claimable].sort()).toEqual([25, 26]);
    // Claimed: hers now, no longer free.
    await claimIssue(db, 25, 'alice');
    await widgets.refresh();
    expect((await get('/api/epics/20')).json().claimable).toEqual([26]);
  });

  it("say on an issue's panel whether the reader may claim it, and so start it on a PC", async () => {
    for (const i of [
      issue(25, { parent: 20, status: 'Todo' }),
      issue(26, { parent: 20, status: 'Todo' }),
      issue(27, { parent: 20, status: 'Triage' }),
      issue(28, { parent: 20, status: 'Todo', closed: true }),
    ])
      await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
    await widgets.refresh();
    // Free under an epic, as its page's Claim.
    expect((await read('/api/issues/25')).json().claimable).toBe(true);
    // A token's read claims nothing.
    expect((await get('/api/issues/25')).json().claimable).toBe(false);
    // Hers on GitHub, in Triage, closed, an epic, or offered to nobody: nothing to claim.
    for (const n of [21, 27, 28, 20, 24])
      expect((await read(`/api/issues/${n}`)).json().claimable, `#${n}`).toBe(false);
    // Bob's claim: his, not hers to take.
    await claimIssue(db, 26, 'bob');
    await widgets.refresh();
    expect((await read('/api/issues/26')).json().claimable).toBe(false);
    // Hers once claimed: the panel's Start on my PC, no Claim.
    await claimIssue(db, 25, 'alice');
    await widgets.refresh();
    expect((await read('/api/issues/25')).json().claimable).toBe(false);
  });

  it('give a milestone: its issues by column, its epics apart', async () => {
    const m = (await get('/api/milestones/3')).json();
    expect(m.milestone).toMatchObject({ title: '1.0 Release', overdue: false, open: 2, closed: 1 });
    expect(m.open).toMatchObject([{ status: 'In progress', items: [{ number: 21 }] }]);
    expect(m.closed.map((i: { number: number }) => i.number)).toEqual([22]);
    expect(m.epics.map((i: { number: number }) => i.number)).toEqual([20]);
    expect((await get('/api/milestones/9')).statusCode).toBe(404);
  });

  it('give the QA page: open issues by QA, none named first, and what each has done', async () => {
    // The devs don't see QA work (the rule the Hub starts with): a planner lets them here.
    expect((await get('/api/qa')).statusCode).toBe(403);
    await setAccessRule(db, { role: 'dev' }, EVERYTHING, 'pm');
    await widgets.refresh();
    const m = (await get('/api/qa')).json();
    expect(
      m.open.map((g: { qa: string | null; items: { number: number }[] }) => [g.qa, g.items.map((i) => i.number)]),
    ).toEqual([
      [null, [31]],
      ['bob', [30]],
      ['carol', [34]],
    ]);
    expect(m.open[2].items[0].unlabelled).toBe(true);
    expect(m.people).toContainEqual(
      expect.objectContaining({ login: 'bob', open: 1, doneAll: 1, lastDoneAt: '2026-11-22T00:00:00.000Z' }),
    );
    expect(m.people).toContainEqual(expect.objectContaining({ login: 'carol', open: 0 }));
    expect(m.totals).toMatchObject({ open: 2, unnamed: 1, doneAll: 1 });
  });

  it("give a QA's Test bench: their issue with its fix, which their PR level wouldn't show", async () => {
    await storeIssueNode(
      db,
      REPO.id,
      issue(35, { status: 'Waiting Review', labels: ['qa-assigned'], qa: 'alice' }),
      'Aurora Team Planning',
    );
    await db.transaction((tx) =>
      storePrNode(
        tx,
        REPO.id,
        {
          ...pr(52),
          state: 'MERGED' as const,
          author: { login: 'bob' },
          mergedAt: '2026-11-26T10:00:00Z',
          closingIssuesReferences: { nodes: [{ number: 35 }] },
        },
        NOW,
      ),
    );
    // An older open PR closing it too: the merged fix is the one shown.
    await db.transaction((tx) =>
      storePrNode(
        tx,
        REPO.id,
        { ...pr(53), author: { login: 'bob' }, closingIssuesReferences: { nodes: [{ number: 35 }] } },
        NOW,
      ),
    );
    // QA work of her own, and no PR or issue otherwise.
    await setAccessRule(
      db,
      { role: 'dev' },
      { prs: { level: 'none', labels: [] }, issues: { level: 'none', labels: [] }, qa: 'mine' },
      'pm',
    );
    await widgets.refresh();
    const bench = (await get('/api/qa')).json().bench;
    // No nightly since the merge (no release stored): not in a build yet, with the PR that fixes it.
    expect(bench.notInBuild).toMatchObject([{ number: 35, fix: { number: 52, title: expect.any(String) } }]);
    expect(bench.ready).toEqual([]);
    // Shown on the bench only: her PR level still keeps the PRs out of everything else.
    const { snap } = await widgets.view({ login: 'alice', roles: ['dev', 'maintainer'] });
    expect(snap.prs.map((p) => p.number)).not.toContain(53);
  });

  it('give the releases: the PRs merged in each stable release, who made and who merged each', async () => {
    for (const [id, tag, at, prerelease] of [
      [1, 'v0.9.0', '2026-11-20T00:00:00Z', false],
      // A nightly and a pack of files split nothing.
      [2, 'v0.9.1-beta.1', '2026-11-24T00:00:00Z', true],
      [3, 'ffmpeg-1', '2026-11-24T06:00:00Z', false],
      [4, 'v0.9.1', '2026-11-24T12:00:00Z', false],
    ] as const)
      await storeReleaseNode(db, REPO.id, {
        databaseId: id,
        tagName: tag,
        name: `Aurora Viewer ${tag}`,
        isPrerelease: prerelease,
        isDraft: false,
        url: `https://github.com/x/releases/tag/${tag}`,
        publishedAt: at,
        updatedAt: at,
      });
    const merges = [
      // Before the first release, and in v0.9.1.
      { ...pr(60), author: { login: 'bob' }, mergedAt: '2026-11-19T10:00:00Z', mergedBy: { login: 'pm' } },
      { ...pr(61), author: { login: 'bob' }, mergedAt: '2026-11-22T10:00:00Z', mergedBy: { login: 'alice' } },
      // Since v0.9.1, with #43 (merged by nobody known: read before the Hub kept it): hers, and a bot's,
      // which never shows.
      { ...pr(62), author: { login: 'alice' }, mergedAt: '2026-11-25T12:00:00Z', mergedBy: { login: 'pm' } },
      {
        ...pr(63),
        author: { login: 'renovate[bot]', __typename: 'Bot' },
        mergedAt: '2026-11-25T11:00:00Z',
        mergedBy: { login: 'pm' },
      },
    ];
    for (const n of merges)
      await db.transaction((tx) => storePrNode(tx, REPO.id, { ...n, state: 'MERGED' as const }, NOW));
    await widgets.refresh();
    const m = (await get('/api/releases')).json();
    expect(m.unreleased).toEqual({
      prs: [
        {
          number: 62,
          title: 'PR 62',
          url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/pull/62',
          author: 'alice',
          mergedBy: 'pm',
          mergedAt: '2026-11-25T12:00:00.000Z',
        },
        expect.objectContaining({ number: 43, author: 'Alice', mergedBy: null }),
      ],
      total: 2,
    });
    expect(
      m.releases.map((r: { tag: string; prs: { number: number }[] }) => [r.tag, r.prs.map((p) => p.number)]),
    ).toEqual([
      ['v0.9.1', [61]],
      ['v0.9.0', [60]],
    ]);
    expect(m.releases[0]).toMatchObject({
      name: 'Aurora Viewer v0.9.1',
      publishedAt: '2026-11-24T12:00:00.000Z',
      prs: [{ number: 61, author: 'bob', mergedBy: 'alice', mergedAt: '2026-11-22T10:00:00.000Z' }],
    });
    expect(m.older).toBe(0);
    // Pulse's tile: the counts, not the rows.
    const brief = (await get('/api/releases?brief=1')).json();
    expect(brief.unreleased).toEqual({ prs: [], total: 2 });
    expect(brief.releases.map((r: { prs: unknown[]; total: number }) => [r.prs.length, r.total])).toEqual([
      [0, 1],
      [0, 1],
    ]);
    // One at a time: the older one counted, not read.
    const one = (await get('/api/releases?count=1')).json();
    expect(one.releases.map((r: { tag: string }) => r.tag)).toEqual(['v0.9.1']);
    expect(one.older).toBe(1);
    expect(
      m.releases
        .flatMap((r: { prs: { githubOnly?: true }[] }) => r.prs)
        .some((p: { githubOnly?: true }) => p.githubOnly),
    ).toBe(false);
    // Every merged PR, whatever her access (the owner's choice): bob's too, marked to open on GitHub.
    await setAccessRule(
      db,
      { role: 'dev' },
      { prs: { level: 'mine', labels: [] }, issues: { level: 'mine', labels: [] }, qa: 'none' },
      'pm',
    );
    await widgets.refresh();
    const mine = (await get('/api/releases')).json();
    expect(mine.unreleased.total).toBe(2);
    expect(
      mine.releases.map((r: { tag: string; total: number; prs: { githubOnly?: true }[] }) => [
        r.tag,
        r.total,
        r.prs.map((p) => !!p.githubOnly),
      ]),
    ).toEqual([
      ['v0.9.1', 1, [true]],
      ['v0.9.0', 1, [true]],
    ]);
  });

  it('need a sign-in', async () => {
    for (const url of [
      '/api/people/alice',
      '/api/issues/21',
      '/api/epics/20',
      '/api/milestones/3',
      '/api/qa',
      '/api/releases',
    ])
      expect((await app.inject({ url })).statusCode).toBe(401);
  });
});
