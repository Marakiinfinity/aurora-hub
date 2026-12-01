// Keeping the non-PR parts in step with GitHub:
// - repo state (backfill, every reconcile; 1 point): the default branch's
//   head and GitHub's rollup of its CI, milestones, the latest releases,
//   and TASKS.md's blob id, re-reading the 2.7 MB file only when it changed;
//   plus the latest merge-queue runs (one REST request);
// - open issues and their board Status (backfill, then on their own timer:
//   3 points per 100 issues);
// - crash reports the triage labelled, open and closed, changed since the last
//   read (backfill, every reconcile; 1 point per 100);
// - issues given to a QA (`qa-assigned`), open and closed, the same way
//   (backfill, every reconcile; about 4 points a read, as many per 100);
// - refreshes asked by webhooks: issues a board change named (by node id),
//   the default branch's rollup after checks on it, TASKS.md after a push.

import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { issues, repos } from '../db/schema.js';
import { QA_LABEL } from '../domain/qa.js';
import { FOR_REPORTER } from '../domain/reporter.js';
import { parseTaskLines, parseTasks } from '../domain/tasks.js';
import { paginate } from '../github/client.js';
import { CRASH_ISSUES, ISSUES_BY_NODE, MAIN_HEAD, OPEN_ISSUES, QA_ISSUES, REPO_STATE } from '../github/queries.js';
import {
  type Conn,
  closeIssuesNotIn,
  deleteRunnerJob,
  forgetIssueNodes,
  type GqlCrashIssue,
  type GqlHead,
  type GqlIssue,
  type GqlMilestone,
  type GqlRelease,
  hasTaskLines,
  keepOnlyMilestones,
  pruneQueueRuns,
  pruneRunnerJobs,
  staleRunnerJobs,
  storeCrashNode,
  storeHead,
  storeIssueNode,
  storeMilestoneNode,
  storeQueueRun,
  storeReleaseNode,
  storeRunnerJob,
  storeTaskLines,
} from './repo-store.js';
import { getMeta, type SyncContext, setMeta } from './sync.js';

interface RepoStateData {
  repository: {
    databaseId: number;
    defaultBranchRef: { name: string; target: GqlHead | null } | null;
    tasks: { oid: string } | null;
    milestones: { pageInfo?: { hasNextPage: boolean }; nodes: GqlMilestone[] };
    releases: { nodes: GqlRelease[] };
  };
}

export async function syncRepoState(ctx: SyncContext, repoId: number) {
  const data = await ctx.gh.graphql<RepoStateData>(REPO_STATE, { owner: ctx.owner, name: ctx.name });
  const r = data.repository;
  await ctx.db.transaction(async (tx) => {
    await storeHead(tx, repoId, r.defaultBranchRef?.target);
    for (const m of r.milestones.nodes) await storeMilestoneNode(tx, repoId, m);
    // The list holds the newest 100: past them, the older ones are kept as the
    // webhooks left them; among them, one missing is gone.
    const numbers = r.milestones.nodes.map((m) => m.number);
    await keepOnlyMilestones(
      tx,
      repoId,
      numbers,
      r.milestones.pageInfo?.hasNextPage && numbers.length ? Math.min(...numbers) : undefined,
    );
    for (const rel of r.releases.nodes) await storeReleaseNode(tx, repoId, rel);
  });
  const stored = (await getMeta(ctx.db, 'tasks')) as { oid?: string } | null;
  // Also when the lines were never stored (a Hub updated from before they were).
  if (r.tasks?.oid && (r.tasks.oid !== stored?.oid || !(await hasTaskLines(ctx.db, repoId))))
    await syncTasks(ctx, repoId, r.tasks.oid);
  await syncQueueRuns(ctx, repoId);
  await syncRunnerJobs(ctx, repoId);
  await ctx.onPrsChanged?.(repoId, []);
}

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] };

/** Pages read in one sync: a first read of a few thousand issues. */
const MAX_SINCE_PAGES = 30;
/** The next read starts this long before the last one: the Hub's clock and GitHub's differ. */
const SINCE_OVERLAP_MS = 5 * 60_000;

/**
 * Issues changed since the last read (all of them the first time), oldest
 * change first, page after page; where it got to is kept in sync_meta `key`.
 * Read again, an issue is stored again: the next read overlaps the last one.
 * Stopped past MAX_SINCE_PAGES, the next goes on from the last change read;
 * failed midway, from where the last one started.
 */
async function readChangedSince<T extends { updatedAt: string }>(
  ctx: SyncContext,
  repoId: number,
  o: {
    key: string;
    ask: (since: string | null, endCursor: string | null) => Promise<Page<T>>;
    store: (tx: Conn, node: T) => Promise<unknown>;
  },
) {
  const since = ((await getMeta(ctx.db, o.key)) as { since?: string } | null)?.since ?? null;
  const askedAt = Date.now();
  let endCursor: string | null = null;
  let last: string | null = null;
  let count = 0;
  let done = false;
  for (let page = 1; ; page++) {
    const conn = await o.ask(since, endCursor);
    await ctx.db.transaction(async (tx) => {
      for (const n of conn.nodes) await o.store(tx, n);
    });
    count += conn.nodes.length;
    last = conn.nodes.at(-1)?.updatedAt ?? last;
    done = !conn.pageInfo.hasNextPage;
    if (done || page >= MAX_SINCE_PAGES) break;
    endCursor = conn.pageInfo.endCursor;
  }
  const next = done ? new Date(askedAt - SINCE_OVERLAP_MS).toISOString() : (last ?? since);
  await setMeta(ctx.db, o.key, { since: next, count, at: new Date().toISOString() });
  if (count) await ctx.onPrsChanged?.(repoId, []);
  return count;
}

/** The crash reports the triage labelled, open and closed (readChangedSince). */
export function syncCrashes(ctx: SyncContext, repoId: number) {
  return readChangedSince<GqlCrashIssue>(ctx, repoId, {
    key: 'crashes',
    ask: async (crashesSince, endCursor) =>
      (
        await ctx.gh.graphql<{ repository: { crashes: Page<GqlCrashIssue> } }>(CRASH_ISSUES, {
          owner: ctx.owner,
          name: ctx.name,
          crashesSince,
          endCursor,
        })
      ).repository.crashes,
    store: (tx, c) => storeCrashNode(tx, repoId, c),
  });
}

/**
 * The issues given to a QA, open and closed (readChangedSince): the open
 * issues sync has the open ones, not those done before the Hub was there.
 */
export function syncQaIssues(ctx: SyncContext, repoId: number) {
  return readChangedSince<GqlIssue>(ctx, repoId, {
    key: 'qa-issues',
    ask: async (qaSince, endCursor) =>
      (
        await ctx.gh.graphql<{ repository: { issues: Page<GqlIssue> } }>(QA_ISSUES, {
          owner: ctx.owner,
          name: ctx.name,
          qaSince,
          endCursor,
        })
      ).repository.issues,
    store: (tx, i) => storeIssueNode(tx, repoId, i, ctx.projectName),
  });
}

/** Reads TASKS.md and keeps its summary (sync_meta "tasks"). */
export async function syncTasks(ctx: SyncContext, repoId: number, oid: string | null) {
  try {
    const text = await ctx.gh.getFile(ctx.owner, ctx.name, 'TASKS.md');
    await storeTaskLines(ctx.db, repoId, parseTaskLines(text));
    await setMeta(ctx.db, 'tasks', { oid, fetchedAt: new Date().toISOString(), ...parseTasks(text) });
  } catch (err) {
    ctx.log?.('reading TASKS.md failed', String((err as Error).message ?? err));
  }
}

async function syncQueueRuns(ctx: SyncContext, repoId: number) {
  try {
    const res = await ctx.gh.get<{ workflow_runs: Record<string, unknown>[] }>('/repos/{owner}/{repo}/actions/runs', {
      owner: ctx.owner,
      repo: ctx.name,
      event: 'merge_group',
      per_page: 10,
    });
    for (const run of res.workflow_runs ?? []) await storeQueueRun(ctx.db, repoId, run);
    await pruneQueueRuns(ctx.db, repoId);
  } catch (err) {
    ctx.log?.('listing merge-queue runs failed', String((err as Error).message ?? err));
  }
}

/**
 * Self-hosted runner jobs still open that no webhook touched for 15 minutes
 * (a missed delivery): read again, at most 10 per reconcile, one REST
 * request each. A job GitHub no longer has is dropped.
 */
export async function syncRunnerJobs(ctx: SyncContext, repoId: number) {
  try {
    await pruneRunnerJobs(ctx.db, repoId);
    for (const { id } of await staleRunnerJobs(ctx.db, repoId, 15)) {
      try {
        const job = await ctx.gh.get<Record<string, unknown>>('/repos/{owner}/{repo}/actions/jobs/{job_id}', {
          owner: ctx.owner,
          repo: ctx.name,
          job_id: id,
        });
        await storeRunnerJob(ctx.db, repoId, job);
      } catch (err) {
        if ((err as { status?: number }).status === 404) await deleteRunnerJob(ctx.db, id);
        else throw err;
      }
    }
  } catch (err) {
    ctx.log?.('reading runner jobs failed', String((err as Error).message ?? err));
  }
}

type IssuesPage = {
  repository: { issues: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlIssue[] } };
};

/** Every open issue with its board Status; those no longer open are marked closed. */
export async function syncOpenIssues(ctx: SyncContext, repoId: number) {
  const listedAt = new Date().toISOString();
  const nodes = await paginate<IssuesPage, GqlIssue>(
    ctx.gh,
    OPEN_ISSUES,
    { owner: ctx.owner, name: ctx.name },
    (d) => d.repository.issues,
  );
  await ctx.db.transaction(async (tx) => {
    for (const i of nodes) await storeIssueNode(tx, repoId, i, ctx.projectName);
    await closeIssuesNotIn(
      tx,
      repoId,
      nodes.map((i) => i.number),
      listedAt,
    );
    // Board changes asked before the list was read are in it; later ones
    // wait, and so do closed issues' (a QA's issue set Done after closing):
    // the list holds only open ones. A QA's issue and one waiting for its
    // reporter wait too: a comment on them asked for it, and the list reads
    // no comments.
    await tx
      .update(issues)
      .set({ refreshRequestedAt: null })
      .where(
        and(
          eq(issues.repoId, repoId),
          eq(issues.state, 'open'),
          lt(issues.refreshRequestedAt, listedAt),
          sql`${issues.boardStatus} is distinct from ${FOR_REPORTER}`,
          sql`not exists (select 1 from jsonb_array_elements_text(${issues.labels}) l where lower(l) = ${QA_LABEL})`,
        ),
      );
  });
  await ctx.onPrsChanged?.(repoId, []);
  await setMeta(ctx.db, 'issues', { count: nodes.length, at: new Date().toISOString() });
  return nodes.length;
}

/** Issues a board change, a comment on a QA's issue or a QA issue's change asked for, by node id, 50 per request. */
export async function refreshIssues(ctx: SyncContext, repoId: number, debounceMs: number) {
  const before = new Date(Date.now() - debounceMs).toISOString();
  const due = await ctx.db
    .select({ nodeId: issues.nodeId })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), isNotNull(issues.refreshRequestedAt), lt(issues.refreshRequestedAt, before)))
    .limit(200);
  const unknown = ((await getMeta(ctx.db, 'issue-nodes')) as string[] | null) ?? [];
  const ids = [...new Set([...due.map((d) => d.nodeId).filter((x): x is string => !!x), ...unknown])];
  if (!ids.length) return 0;
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    // An id GitHub can't resolve (a deleted issue) comes back null and is
    // skipped like any other node: failing the batch would ask for it, and
    // stop the refresh behind it, forever. The issues sync closes its row.
    const data = await ctx.gh.graphql<{ nodes: (GqlIssue | null)[] }>(
      ISSUES_BY_NODE,
      { ids: batch },
      { onMissing: () => {} },
    );
    await ctx.db.transaction(async (tx) => {
      for (const n of data.nodes) {
        // A board holds other repositories' issues too: only ours are kept.
        if (n?.number && n.repository?.databaseId === repoId) await storeIssueNode(tx, repoId, n, ctx.projectName);
      }
      // Whatever GitHub answered, these were read; only these: a request past
      // the 200 read here, or one made meanwhile, waits for the next tick.
      await tx
        .update(issues)
        .set({ refreshRequestedAt: null })
        .where(and(eq(issues.repoId, repoId), inArray(issues.nodeId, batch), lt(issues.refreshRequestedAt, before)));
      await forgetIssueNodes(tx, batch);
    });
  }
  await ctx.onPrsChanged?.(repoId, []);
  return ids.length;
}

/** The default branch's head after checks on it changed, once they are quiet for `debounceMs`. */
export async function refreshMain(ctx: SyncContext, repoId: number, debounceMs: number) {
  const before = new Date(Date.now() - debounceMs).toISOString();
  const [due] = await ctx.db
    .select({ id: repos.id })
    .from(repos)
    .where(
      and(eq(repos.id, repoId), isNotNull(repos.headRefreshRequestedAt), lt(repos.headRefreshRequestedAt, before)),
    );
  if (!due) return false;
  const data = await ctx.gh.graphql<{ repository: { defaultBranchRef: { target: GqlHead | null } | null } }>(
    MAIN_HEAD,
    {
      owner: ctx.owner,
      name: ctx.name,
    },
  );
  await storeHead(ctx.db, repoId, data.repository.defaultBranchRef?.target);
  await ctx.onPrsChanged?.(repoId, []);
  return true;
}

/** After a push that touched TASKS.md: the repo state, which reads it again (its blob id changed). */
export async function refreshTasksIfAsked(ctx: SyncContext, repoId: number) {
  if (!(await getMeta(ctx.db, 'tasks-requested'))) return false;
  await setMeta(ctx.db, 'tasks-requested', false);
  await syncRepoState(ctx, repoId);
  return true;
}
