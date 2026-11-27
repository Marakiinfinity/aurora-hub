import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues } from '../../src/db/schema.js';
import type { GitHubApi } from '../../src/github/client.js';
import { operationName } from '../../src/github/queries.js';
import { type GqlIssue, requestIssueRefresh } from '../../src/sync/repo-store.js';
import { syncOpenIssues, syncQaIssues } from '../../src/sync/repo-sync.js';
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
    expect(rows.map((r) => [r.number, r.refreshRequestedAt === null])).toEqual([
      [1, true],
      [2, false],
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
