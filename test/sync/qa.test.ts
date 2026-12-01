import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues } from '../../src/db/schema.js';
import type { GitHubApi } from '../../src/github/client.js';
import { operationName } from '../../src/github/queries.js';
import { type GqlIssue, requestIssueRefresh } from '../../src/sync/repo-store.js';
import { refreshIssues, syncOpenIssues, syncQaIssues } from '../../src/sync/repo-sync.js';
import { getMeta, type SyncContext } from '../../src/sync/sync.js';
import { handlers } from '../../src/webhooks/handlers.js';
import { testDb } from '../helpers/db.js';

const REPO = 1000001;
let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

const item = (project: string, status: string, qa: string | null) => ({
  createdAt: '2026-11-01T00:00:00Z',
  project: { title: project },
  status: { name: status },
  qa: qa ? { name: qa } : null,
});

const node = (number: number, o: Partial<GqlIssue> = {}): GqlIssue => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/x/issues/${number}`,
  state: 'OPEN',
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: `2026-11-2${number % 10}T00:00:00Z`,
  closedAt: null,
  labels: { nodes: [{ name: 'qa-assigned' }] },
  projectItems: { nodes: [item('Board', 'Todo', 'bob')] },
  ...o,
});

/** GitHub answering QaIssues with these pages in turn. */
function github(pages: { nodes: GqlIssue[]; hasNextPage: boolean }[]) {
  const calls: Record<string, unknown>[] = [];
  const gh: GitHubApi = {
    async graphql<T>(q: string, v: Record<string, unknown>) {
      if (operationName(q) !== 'QaIssues') throw new Error(`unexpected ${operationName(q)}`);
      calls.push(v);
      const page = pages[calls.length - 1] ?? { nodes: [], hasNextPage: false };
      const endCursor = page.hasNextPage ? `c${calls.length}` : null;
      return {
        repository: { issues: { pageInfo: { hasNextPage: page.hasNextPage, endCursor }, nodes: page.nodes } },
      } as T;
    },
    async get() {
      throw new Error('no REST');
    },
    async getFile() {
      return '';
    },
  };
  const ctx: SyncContext = { db, gh, owner: 'x', name: 'y', hiddenLabels: [], projectName: 'Board' };
  return { ctx, calls };
}

describe('QA issues read from GitHub', () => {
  it('keeps the closed ones too, with the QA the configured board names, then reads what changed since', async () => {
    const { ctx, calls } = github([
      {
        nodes: [
          node(1),
          node(2, {
            state: 'CLOSED',
            stateReason: 'NOT_PLANNED',
            closedAt: '2026-11-22T00:00:00Z',
            // Another board's QA is not ours.
            projectItems: { nodes: [item('Other', 'Done', 'mallory'), item('Board', 'Done', 'carol')] },
          }),
        ],
        hasNextPage: true,
      },
      { nodes: [node(3, { projectItems: { nodes: [item('Other', 'Todo', 'mallory')] } })], hasNextPage: false },
    ]);
    expect(await syncQaIssues(ctx, REPO)).toBe(3);
    expect(calls.map((c) => [c.qaSince, c.endCursor])).toEqual([
      [null, null],
      [null, 'c1'],
    ]);
    const rows = await db.select().from(issues).where(eq(issues.repoId, REPO)).orderBy(issues.number);
    expect(rows.map((r) => [r.number, r.state, r.stateReason, r.boardStatus, r.qa])).toEqual([
      [1, 'open', null, 'Todo', 'bob'],
      [2, 'closed', 'not_planned', 'Done', 'carol'],
      [3, 'open', null, null, null],
    ]);
    const since = ((await getMeta(db, 'qa-issues')) as { since: string }).since;
    await syncQaIssues(ctx, REPO);
    expect(calls[2]?.qaSince).toBe(since);
  });
});

describe('a board change on a closed issue', () => {
  it('waits for the refresh: the open issues list, which never holds it, does not drop it', async () => {
    const { ctx } = github([
      { nodes: [node(1, { id: 'I_1' }), node(2, { id: 'I_2', state: 'CLOSED' })], hasNextPage: false },
    ]);
    await syncQaIssues(ctx, REPO);
    // The PM sets Done on both after the QA's note: the webhook asks for each to be read again.
    await requestIssueRefresh(db, 'I_1');
    await requestIssueRefresh(db, 'I_2');
    await new Promise((r) => setTimeout(r, 5));
    ctx.gh.graphql = async <T>(q: string) => {
      if (operationName(q) !== 'OpenIssues') throw new Error(`unexpected ${operationName(q)}`);
      return {
        repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(1, { id: 'I_1' })] } },
      } as T;
    };
    await syncOpenIssues(ctx, REPO);
    const rows = await db.select().from(issues).where(eq(issues.repoId, REPO)).orderBy(issues.number);
    // Both still to read: a QA's issue keeps its request (a comment may have asked, see below).
    expect(rows.map((r) => [r.number, r.refreshRequestedAt === null])).toEqual([
      [1, false],
      [2, false],
    ]);
  });
});

describe('a comment asked for an issue to be read again', () => {
  it('waits for the refresh on a QA issue and one waiting for its reporter: the open issues list reads no comments', async () => {
    const { ctx } = github([]);
    const plain = { labels: { nodes: [] } };
    const listed = [
      node(1, { id: 'I_1' }), // a QA's
      node(2, { id: 'I_2', ...plain, projectItems: { nodes: [item('Board', 'Waiting for user response', null)] } }),
      node(3, { id: 'I_3', ...plain }), // neither: a board change, which the list holds
    ];
    ctx.gh.graphql = async <T>(q: string) => {
      if (operationName(q) !== 'OpenIssues') throw new Error(`unexpected ${operationName(q)}`);
      return { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: listed } } } as T;
    };
    await syncOpenIssues(ctx, REPO);
    await db.update(issues).set({ refreshRequestedAt: null });
    for (const id of ['I_1', 'I_2', 'I_3']) await requestIssueRefresh(db, id);
    await new Promise((r) => setTimeout(r, 5));
    await syncOpenIssues(ctx, REPO);
    const rows = await db.select().from(issues).where(eq(issues.repoId, REPO)).orderBy(issues.number);
    expect(rows.map((r) => [r.number, r.refreshRequestedAt === null])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
  });
});

describe('what tells a QA has had their say', () => {
  it("keeps when the board's Status last changed and the QA's latest comment, and leaves them alone otherwise", async () => {
    const { ctx } = github([
      {
        nodes: [
          node(1, {
            statusChanges: {
              nodes: [
                { createdAt: '2026-11-20T00:00:00Z', project: { title: 'Board' } },
                { createdAt: '2026-11-25T00:00:00Z', project: { title: 'Board' } },
                // Another board's Status is not ours.
                { createdAt: '2026-11-26T00:00:00Z', project: { title: 'Other' } },
              ],
            },
            comments: {
              nodes: [
                { author: { login: 'Bob' }, createdAt: '2026-11-24T00:00:00Z' },
                { author: { login: 'bob' }, createdAt: '2026-11-26T00:00:00Z' },
                { author: { login: 'carol' }, createdAt: '2026-11-27T00:00:00Z' },
                { author: null, createdAt: '2026-11-27T01:00:00Z' },
              ],
            },
          }),
        ],
        hasNextPage: false,
      },
    ]);
    await syncQaIssues(ctx, REPO);
    const at = (t: string | null | undefined) => (t ? new Date(t).toISOString() : t);
    const read = async () => {
      const r = (await db.select().from(issues).where(eq(issues.repoId, REPO)))[0];
      return { qa: r?.qa, statusSince: at(r?.statusSince), qaCommentedAt: at(r?.qaCommentedAt) };
    };
    expect(await read()).toMatchObject({
      qa: 'bob',
      statusSince: '2026-11-25T00:00:00.000Z',
      qaCommentedAt: '2026-11-26T00:00:00.000Z',
    });
    // The open issues list doesn't read them: kept.
    ctx.gh.graphql = async <T>() =>
      ({ repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(1)] } } }) as T;
    await syncOpenIssues(ctx, REPO);
    expect(await read()).toMatchObject({
      statusSince: '2026-11-25T00:00:00.000Z',
      qaCommentedAt: '2026-11-26T00:00:00.000Z',
    });
  });
});

describe('a comment on an issue', () => {
  it("asks a QA's issue to be read again, and no other plain issue", async () => {
    const { ctx } = github([
      { nodes: [node(1, { id: 'I_1' }), node(2, { id: 'I_2', labels: { nodes: [] } })], hasNextPage: false },
    ]);
    await syncQaIssues(ctx, REPO);
    const comment = (n: number, labels: string[]) => ({
      action: 'created',
      repository: { id: REPO, name: 'y', owner: { login: 'x' } },
      issue: { number: n, node_id: `I_${n}`, labels: labels.map((name) => ({ name })) },
      comment: { id: n, user: { login: 'bob' }, body: 'All good', created_at: '2026-11-27T00:00:00Z' },
    });
    await db.transaction((tx) => handlers.issue_comment(tx, comment(1, ['QA-assigned'])));
    await db.transaction((tx) => handlers.issue_comment(tx, comment(2, ['bug'])));
    const rows = await db.select().from(issues).where(eq(issues.repoId, REPO)).orderBy(issues.number);
    expect(rows.map((r) => [r.number, r.refreshRequestedAt !== null])).toEqual([
      [1, true],
      [2, false],
    ]);
  });
});

describe('what tells a reporter has answered', () => {
  it('keeps the reporter’s latest comment, never an older one', async () => {
    const comments = (...list: [string, string][]) => ({
      nodes: list.map(([login, createdAt]) => ({ author: { login }, createdAt })),
    });
    const { ctx } = github([
      {
        nodes: [
          node(1, {
            author: { login: 'Rita' },
            labels: { nodes: [] },
            projectItems: { nodes: [item('Board', 'Waiting for user response', null)] },
            statusChanges: { nodes: [{ createdAt: '2026-11-20T00:00:00Z', project: { title: 'Board' } }] },
            comments: comments(['rita', '2026-11-22T00:00:00Z'], ['dev', '2026-11-23T00:00:00Z']),
          }),
        ],
        hasNextPage: false,
      },
    ]);
    await syncQaIssues(ctx, REPO);
    const read = async () => {
      const r = (await db.select().from(issues).where(eq(issues.repoId, REPO)))[0];
      return r?.reporterCommentedAt ? new Date(r.reporterCommentedAt).toISOString() : null;
    };
    expect(await read()).toBe('2026-11-22T00:00:00.000Z');
    // Read again with her comment gone from the latest 20: kept.
    ctx.gh.graphql = async <T>() =>
      ({
        repository: {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              node(1, {
                author: { login: 'Rita' },
                labels: { nodes: [] },
                updatedAt: '2026-11-29T00:00:00Z',
                projectItems: { nodes: [item('Board', 'Waiting for user response', null)] },
                statusChanges: { nodes: [] },
                comments: comments(['dev', '2026-11-24T00:00:00Z']),
              }),
            ],
          },
        },
      }) as T;
    await syncQaIssues(ctx, REPO);
    expect(await read()).toBe('2026-11-22T00:00:00.000Z');
  });

  it('asks an issue waiting for its reporter to be read again when the reporter comments, and only then', async () => {
    const waiting = { nodes: [item('Board', 'Waiting for user response', null)] };
    const { ctx } = github([
      {
        nodes: [
          node(1, { id: 'I_1', labels: { nodes: [] }, projectItems: waiting }),
          node(2, { id: 'I_2', labels: { nodes: [] }, projectItems: waiting }),
          node(3, { id: 'I_3', labels: { nodes: [] }, projectItems: { nodes: [item('Board', 'Todo', null)] } }),
        ],
        hasNextPage: false,
      },
    ]);
    await syncQaIssues(ctx, REPO);
    await db.update(issues).set({ refreshRequestedAt: null });
    const comment = (n: number, by: string) => ({
      action: 'created',
      repository: { id: REPO, name: 'y', owner: { login: 'x' } },
      issue: { number: n, node_id: `I_${n}`, labels: [], user: { login: 'rita' } },
      comment: { id: n, user: { login: by }, body: 'Here are my logs', created_at: '2026-11-27T00:00:00Z' },
    });
    await db.transaction((tx) => handlers.issue_comment(tx, comment(1, 'rita'))); // her answer
    await db.transaction((tx) => handlers.issue_comment(tx, comment(2, 'dev'))); // someone else
    await db.transaction((tx) => handlers.issue_comment(tx, comment(3, 'rita'))); // not waiting for her
    const rows = await db.select().from(issues).where(eq(issues.repoId, REPO)).orderBy(issues.number);
    expect(rows.map((r) => [r.number, r.refreshRequestedAt !== null])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ]);
  });
});

describe('a QA issue changed where its Status changes and comments are not read', () => {
  const qaRead = (o: Partial<GqlIssue> = {}) =>
    node(1, {
      id: 'I_1',
      projectItems: { nodes: [item('Board', 'Waiting Review', 'ann')] },
      statusChanges: { nodes: [{ createdAt: '2026-11-20T00:00:00Z', project: { title: 'Board' } }] },
      comments: { nodes: [{ author: { login: 'ann' }, createdAt: '2026-11-21T00:00:00Z' }] },
      ...o,
    });
  const at = (t: string | null | undefined) => (t ? new Date(t).toISOString() : (t ?? null));
  const row = async () => (await db.select().from(issues).where(eq(issues.repoId, REPO)))[0];
  /** GitHub answering the open issues list with this node, and the refresh by node id with that one. */
  const answering = (ctx: SyncContext, listed: GqlIssue, byNode: GqlIssue) => {
    ctx.gh.graphql = async <T>(q: string) => {
      const op = operationName(q);
      if (op === 'OpenIssues')
        return { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [listed] } } } as T;
      if (op === 'IssuesByNode') return { nodes: [{ ...byNode, repository: { databaseId: REPO } }] } as T;
      throw new Error(`unexpected ${op}`);
    };
  };

  it('is read again with them: back in Waiting Review after its QA said it failed, it is theirs again', async () => {
    const { ctx } = github([{ nodes: [qaRead()], hasNextPage: false }]);
    await syncQaIssues(ctx, REPO);
    expect((await row())?.refreshRequestedAt).toBeNull();
    // Moved to In progress then back, seen only by the open issues list (no board webhook).
    const back = qaRead({
      statusChanges: { nodes: [{ createdAt: '2026-11-25T00:00:00Z', project: { title: 'Board' } }] },
    });
    answering(ctx, node(1, { id: 'I_1', projectItems: { nodes: [item('Board', 'In progress', 'ann')] } }), back);
    await syncOpenIssues(ctx, REPO);
    // The list's own clear doesn't take it back.
    expect((await row())?.refreshRequestedAt).not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    expect(await refreshIssues(ctx, REPO, 0)).toBe(1);
    const r = await row();
    expect([at(r?.statusSince), at(r?.qaCommentedAt), r?.refreshRequestedAt]).toEqual([
      '2026-11-25T00:00:00.000Z',
      '2026-11-21T00:00:00.000Z',
      null,
    ]);
    // Unchanged on the next list: not asked again.
    answering(ctx, node(1, { id: 'I_1', projectItems: { nodes: [item('Board', 'Waiting Review', 'ann')] } }), back);
    await syncOpenIssues(ctx, REPO);
    await syncOpenIssues(ctx, REPO);
    expect((await row())?.refreshRequestedAt).toBeNull();
  });

  it("forgets the last QA's note when another is named, and keeps a note older than the comments read", async () => {
    const { ctx } = github([{ nodes: [qaRead()], hasNextPage: false }]);
    await syncQaIssues(ctx, REPO);
    answering(ctx, node(1, { id: 'I_1', projectItems: { nodes: [item('Board', 'Waiting Review', 'ben')] } }), qaRead());
    await syncOpenIssues(ctx, REPO);
    const r = await row();
    expect([r?.qa, r?.qaCommentedAt, r?.refreshRequestedAt !== null]).toEqual(['ben', null, true]);

    // Ann again; her note now past the 20 comments read: kept.
    const { ctx: again } = github([
      { nodes: [qaRead()], hasNextPage: false },
      { nodes: [qaRead({ comments: { nodes: [] } })], hasNextPage: false },
    ]);
    await syncQaIssues(again, REPO);
    await syncQaIssues(again, REPO);
    expect(at((await row())?.qaCommentedAt)).toBe('2026-11-21T00:00:00.000Z');
  });

  it('counts from when it was added to the board when the timeline shows no Status change', async () => {
    const { ctx } = github([{ nodes: [qaRead({ statusChanges: { nodes: [] } })], hasNextPage: false }]);
    await syncQaIssues(ctx, REPO);
    expect(at((await row())?.statusSince)).toBe('2026-11-01T00:00:00.000Z');
  });
});
