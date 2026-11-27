// Keeping the non-PR parts in step with GitHub:
// - repo state (backfill, every reconcile; 1 point): the default branch's
//   head and GitHub's rollup of its CI, milestones, the latest releases,
//   and TASKS.md's blob id, re-reading the 2.7 MB file only when it changed;
//   plus the latest merge-queue runs (one REST request);
// - open issues and their board Status (backfill, then on their own timer:
//   3 points per 100 issues);
// - refreshes asked by webhooks: issues a board change named (by node id),
//   the default branch's rollup after checks on it, TASKS.md after a push.

import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { issues, repos } from '../db/schema.js';
import { parseTaskLines, parseTasks } from '../domain/tasks.js';
import { paginate } from '../github/client.js';
import { CRASH_ISSUES, ISSUES_BY_NODE, MAIN_HEAD, OPEN_ISSUES, REPO_STATE } from '../github/queries.js';
import {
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
    /** Absent from older recordings. */
    crashes?: { pageInfo?: { hasNextPage: boolean }; nodes: GqlCrashIssue[] };
  };
}

export async function syncRepoState(ctx: SyncContext, repoId: number) {
  // Crash reports changed since the last read: all of them the first time.
  const crashes = (await getMeta(ctx.db, 'crashes')) as { since?: string } | null;
  const askedAt = new Date().toISOString();
  const data = await ctx.gh.graphql<RepoStateData>(REPO_STATE, {
    owner: ctx.owner,
    name: ctx.name,
    crashesSince: crashes?.since ?? null,
  });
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
    for (const c of r.crashes?.nodes ?? []) await storeCrashNode(tx, repoId, c);
  });
  if (r.crashes) await syncMoreCrashes(ctx, repoId, r.crashes, askedAt);
  const stored = (await getMeta(ctx.db, 'tasks')) as { oid?: string } | null;
  // Also when the lines were never stored (a Hub updated from before they were).
  if (r.tasks?.oid && (r.tasks.oid !== stored?.oid || !(await hasTaskLines(ctx.db, repoId))))
    await syncTasks(ctx, repoId, r.tasks.oid);
  await syncQueueRuns(ctx, repoId);
  await syncRunnerJobs(ctx, repoId);
  await ctx.onPrsChanged?.(repoId, []);
}

type CrashPage = NonNullable<RepoStateData['repository']['crashes']>;
/** Pages read after RepoState's in one sync: enough for a first read of a few thousand reports. */
const MAX_CRASH_PAGES = 30;

/**
 * Past RepoState's first 100 crash reports (the first read of a
 * repository), the next ones, oldest change first, each page from the last
 * change read. Then the next sync reads from `askedAt`: every change before
 * it has been read. Stopped early (too many pages, or a page of reports all
 * changed at the same second), it goes on from the last change read.
 */
async function syncMoreCrashes(ctx: SyncContext, repoId: number, first: CrashPage, askedAt: string) {
  let page = first;
  let count = page.nodes.length;
  let since: string | null = null;
  for (let n = 0; page.pageInfo?.hasNextPage; n++) {
    const last = page.nodes.at(-1)?.updatedAt ?? null;
    if (!last || last === since || n >= MAX_CRASH_PAGES) {
      since = last ?? since;
      break;
    }
    since = last;
    const data = await ctx.gh.graphql<{ repository: { crashes: CrashPage } }>(CRASH_ISSUES, {
      owner: ctx.owner,
      name: ctx.name,
      crashesSince: since,
    });
    page = data.repository.crashes;
    const nodes = page.nodes;
    await ctx.db.transaction(async (tx) => {
      for (const c of nodes) await storeCrashNode(tx, repoId, c);
    });
    count += nodes.length;
  }
  const done = !page.pageInfo?.hasNextPage;
  await setMeta(ctx.db, 'crashes', { since: done ? askedAt : since, count, at: new Date().toISOString() });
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
    // Board changes asked before the list was read are in it; later ones wait.
    await tx
      .update(issues)
      .set({ refreshRequestedAt: null })
      .where(and(eq(issues.repoId, repoId), lt(issues.refreshRequestedAt, listedAt)));
    await closeIssuesNotIn(
      tx,
      repoId,
      nodes.map((i) => i.number),
      listedAt,
    );
  });
  await ctx.onPrsChanged?.(repoId, []);
  await setMeta(ctx.db, 'issues', { count: nodes.length, at: new Date().toISOString() });
  return nodes.length;
}

/** Issues a board change asked for, by node id, 50 per request. */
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
