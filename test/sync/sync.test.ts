import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues, milestones, prState, pullRequests, releases, repos, syncMeta } from '../../src/db/schema.js';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify, type PrState } from '../../src/domain/pr-state.js';
import type { GitHubApi } from '../../src/github/client.js';
import { operationName } from '../../src/github/queries.js';
import { iso, recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import {
  backfill,
  duePrRefreshes,
  getMeta,
  reconcile,
  refreshPrs,
  type SyncContext,
  SyncJobs,
} from '../../src/sync/sync.js';
import { cases, pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const HIDDEN = ['on-hold', 'waiting-for-slot'];

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => close());

/** Times as ISO with milliseconds, so a value read back from Postgres compares equal. */
function normalise(s: PrState): PrState {
  const t = (v: string | null) => (v ? new Date(v).toISOString() : null);
  return {
    ...s,
    ci: { ...s.ci, since: t(s.ci.since) },
    queue: { ...s.queue, since: t(s.queue.since) },
    lastAuthoredCommitAt: t(s.lastAuthoredCommitAt),
  };
}

/** The default branch, a milestone, a release and the TASKS.md blob id. */
const repoState = () => ({
  repository: {
    databaseId: REPO.id,
    defaultBranchRef: {
      name: 'main',
      target: {
        oid: 'main-1',
        committedDate: '2026-11-21T00:00:00Z',
        messageHeadline: 'a commit',
        statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } },
      },
    },
    tasks: { oid: 'blob-1' },
    milestones: {
      nodes: [
        {
          number: 1,
          title: '1.0 Release',
          state: 'OPEN',
          url: 'm1',
          dueOn: '2026-12-31T00:00:00Z',
          closedAt: null,
          updatedAt: '2026-11-21T00:00:00Z',
          openIssues: { totalCount: 5 },
          closedIssues: { totalCount: 7 },
        },
      ],
    },
    releases: {
      nodes: [
        {
          databaseId: 70,
          tagName: 'v0.9.13',
          name: 'Aurora Viewer 0.9.13',
          isPrerelease: false,
          isDraft: false,
          url: 'r70',
          publishedAt: '2026-11-21T00:00:00Z',
          updatedAt: '2026-11-21T00:00:00Z',
          releaseAssets: { nodes: [{ name: 'a.zip', size: 10, downloadCount: 3, downloadUrl: 'd' }] },
        },
      ],
    },
  },
});

/** A fake GitHub answering by operation name. */
function fakeGitHub(answers: Record<string, (vars: Record<string, unknown>, query: string) => unknown>) {
  const calls: string[] = [];
  const gh: GitHubApi = {
    async graphql<T>(query: string, vars: Record<string, unknown>) {
      const op = operationName(query);
      calls.push(op);
      const answer = answers[op] ?? (op === 'RepoState' ? repoState : undefined);
      if (!answer) throw new Error(`unexpected query ${op}`);
      return answer(vars, query) as T;
    },
    async get() {
      throw new Error('no REST');
    },
    async getFile(_o: string, _r: string, path: string) {
      calls.push(`file:${path}`);
      return '## Priority\n- ⬜ First\n  - ✅ part\n## Rendering\n- 🟡 Fog\n';
    },
  };
  return { gh, calls };
}

const repoBlock = {
  databaseId: REPO.id,
  name: REPO.name,
  owner: { login: REPO.owner },
  defaultBranchRef: { name: 'main' },
};
const page = (nodes: GqlPullRequest[], endCursor: string | null, hasNextPage: boolean) => ({
  repository: { ...repoBlock, pullRequests: { pageInfo: { hasNextPage, endCursor }, nodes } },
});

function ctx(gh: GitHubApi, changed: number[][] = []): SyncContext {
  return {
    db,
    gh,
    owner: REPO.owner,
    name: REPO.name,
    hiddenLabels: HIDDEN,
    projectName: 'Aurora Team Planning',
    onPrsChanged: (_r, n) => {
      changed.push(n);
    },
  };
}

describe('database round trip', () => {
  it('classifies every fixture the same after storing it and reading it back', async () => {
    await upsertRepoInfo(db, REPO);
    await db.transaction(async (tx) => {
      for (const c of cases) await storePrNode(tx, REPO.id, c.node, '2026-11-21T00:00:00Z');
    });
    await recomputePrStates(db, REPO.id, HIDDEN);
    const rows = await db.select().from(prState);
    expect(rows).toHaveLength(cases.length);
    for (const c of cases) {
      // PGlite decodes text with a TextDecoder that drops a leading BOM; the
      // production driver (postgres-js) keeps it, as the live check on a real
      // PR with a BOM-prefixed review confirmed. Only this case depends on it.
      if (c.name === 'review: a byte-order mark is not whitespace') continue;
      const stored = rows.find((r) => r.prNumber === c.node.number)?.state as PrState;
      expect(normalise(stored), c.name).toEqual(normalise(classify(fromGraphQl(c.node), HIDDEN)));
    }
  });

  it('only reports PRs whose state changed', async () => {
    await upsertRepoInfo(db, REPO);
    await db.transaction((tx) => storePrNode(tx, REPO.id, pr(1, { rollup: 'SUCCESS' }), '2026-11-21T00:00:00Z'));
    expect(await recomputePrStates(db, REPO.id, HIDDEN)).toHaveLength(1);
    expect(await recomputePrStates(db, REPO.id, HIDDEN)).toHaveLength(0);
  });
});

describe('backfill', () => {
  it('fills a fresh database: open PRs over two pages, merged PRs, open issues', async () => {
    const { gh, calls } = fakeGitHub({
      OpenPrs: (v) =>
        v.endCursor === 'c1'
          ? page([pr(3, { rollup: 'PENDING' })], null, false)
          : page([pr(1, { rollup: 'SUCCESS' }), pr(2, { draft: true })], 'c1', true),
      MergedPrs: () => ({
        repository: { pullRequests: { nodes: [{ ...pr(9), state: 'MERGED', mergedAt: '2026-11-19T10:00:00Z' }] } },
      }),
      OpenIssues: () => ({
        repository: {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 50,
                title: 'Crash',
                url: 'u',
                state: 'OPEN',
                updatedAt: '2026-11-20T00:00:00Z',
                assignees: { nodes: [{ login: 'dev-a' }] },
                labels: { nodes: [{ name: 'render' }] },
              },
            ],
          },
        },
      }),
    });
    const summary = await backfill(ctx(gh));
    expect(summary).toMatchObject({ openPrs: 3, mergedPrs: 1, openIssues: 1 });
    expect(calls).toEqual(['OpenPrs', 'OpenPrs', 'MergedPrs', 'OpenIssues', 'RepoState', 'file:TASKS.md']);

    const prs = await db.select().from(pullRequests).orderBy(pullRequests.number);
    expect(prs.map((p) => [p.number, p.state])).toEqual([
      [1, 'open'],
      [2, 'open'],
      [3, 'open'],
      [9, 'merged'],
    ]);
    const states = await db.select().from(prState).orderBy(prState.prNumber);
    expect(states.map((s) => s.prNumber)).toEqual([1, 2, 3]); // merged PRs have no state
    expect((states[1].state as PrState).waiting).toBe('DRAFT');
    expect(await db.select().from(issues)).toMatchObject([{ number: 50, assignees: ['dev-a'], labels: ['render'] }]);
    expect(await db.select().from(syncMeta).where(eq(syncMeta.key, 'backfill'))).toHaveLength(1);

    // The repo state: main's head and CI, milestones, releases, TASKS.md.
    const [repo] = await db.select().from(repos);
    expect(repo).toMatchObject({ headSha: 'main-1', headMessage: 'a commit', headRefreshRequestedAt: null });
    expect(await db.select().from(milestones)).toMatchObject([{ number: 1, openIssues: 5, closedIssues: 7 }]);
    expect(await db.select().from(releases)).toMatchObject([{ id: 70, tag: 'v0.9.13', prerelease: false }]);
    const tasks = (await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks')))[0].value;
    expect(tasks).toMatchObject({
      oid: 'blob-1',
      sections: [
        { name: 'Priority', open: 1, done: 1 },
        { name: 'Rendering', toVerify: 1 },
      ],
      priority: [{ marker: '⬜', text: 'First' }],
    });
  });
});

describe('reconcile and refresh', () => {
  it('refreshes a PR that left the open list and drops its state', async () => {
    let open = [pr(1), pr(2)];
    const { gh, calls } = fakeGitHub({
      OpenPrs: () => page(open, null, false),
      PrsByNumber: (_v, q) => {
        expect(q).toContain('p2: pullRequest(number: 2)');
        return { repository: { p2: { ...pr(2), state: 'MERGED', mergedAt: '2026-11-21T00:00:00Z' } } };
      },
    });
    const changed: number[][] = [];
    await reconcile(ctx(gh, changed));
    expect((await db.select().from(prState)).length).toBe(2);

    open = [pr(1)];
    const result = await reconcile(ctx(gh, changed));
    expect(result.closedSince).toEqual([2]);
    expect(calls).toContain('PrsByNumber');
    const [two] = await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, REPO.id), eq(pullRequests.number, 2)));
    expect(two.state).toBe('merged');
    expect((await db.select().from(prState)).map((s) => s.prNumber)).toEqual([1]);
    expect(changed.flat()).toContain(2);
  });

  it('debounces refresh requests and clears them, even for a PR GitHub no longer returns', async () => {
    await upsertRepoInfo(db, REPO);
    await db.transaction((tx) => storePrNode(tx, REPO.id, pr(1), '2026-11-20T00:00:00Z'));
    await db.transaction((tx) => storePrNode(tx, REPO.id, pr(2), '2026-11-20T00:00:00Z'));
    const asked = new Date(Date.now() - 5000).toISOString();
    await db.update(pullRequests).set({ refreshRequestedAt: asked });

    expect(await duePrRefreshes(db, 60_000)).toHaveLength(0); // still inside the quiet period
    const due = await duePrRefreshes(db, 1000);
    expect(due.map((d) => d.number).sort()).toEqual([1, 2]);

    const { gh } = fakeGitHub({
      PrsByNumber: () => ({
        repository: { p1: pr(1, { comments: [['2026-11-21T00:00:00Z', '## Review\n**Verdict: ❌**']] }), p2: null },
      }),
    });
    await refreshPrs(ctx(gh), REPO.id, [1, 2]);
    expect(await duePrRefreshes(db, 1000)).toHaveLength(0);
    const [one] = await db.select().from(prState).where(eq(prState.prNumber, 1));
    expect((one.state as PrState).review.state).toBe('Fail');
  });
});

describe('iso', () => {
  it('reads Postgres text timestamps', () => {
    expect(iso('2026-11-20 10:00:00+00')).toBe('2026-11-20T10:00:00.000Z');
    expect(iso('2026-11-20 12:00:00.5+02')).toBe('2026-11-20T10:00:00.500Z');
    expect(iso('2026-11-20T10:00:00Z')).toBe('2026-11-20T10:00:00.000Z');
    expect(iso(null)).toBeNull();
  });
});

describe('the job runner', () => {
  it('does the first fill at the next reconcile when it failed at start', async () => {
    const { gh, calls } = fakeGitHub({
      OpenPrs: () => page([pr(1)], null, false),
      MergedPrs: () => ({ repository: { pullRequests: { nodes: [] } } }),
      OpenIssues: () => ({ repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }),
    });
    expect(await getMeta(db, 'backfill')).toBeFalsy();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const jobs = new SyncJobs(ctx(gh), { reconcileEveryMs: 1000, refreshEveryMs: 60_000, issuesEveryMs: 60_000 });
    try {
      jobs.start();
      vi.advanceTimersByTime(1000);
      await vi.waitFor(async () => expect(await getMeta(db, 'backfill')).toBeTruthy(), { timeout: 5000 });
      expect(calls).toContain('MergedPrs');
      expect(calls).toContain('OpenIssues');

      // Once filled, the reconcile is the light one again.
      calls.length = 0;
      vi.advanceTimersByTime(1000);
      await vi.waitFor(() => expect(calls).toContain('OpenPrs'), { timeout: 5000 });
      expect(calls).not.toContain('MergedPrs');
    } finally {
      jobs.stop();
      vi.useRealTimers();
    }
  });
});
