// Keeping the database in step with GitHub, on the App's own quota:
// - backfill: on first start (and `npm run backfill`), open PRs and issues
//   the last 30 merged PRs, and the history (./history.ts: every merged PR
//   and release, for the Releases page);
// - refresh: PRs a webhook marked are fetched by number, batched and
//   debounced, so many check_run deliveries cost one query;
// - reconcile: every 10 minutes, every open PR again, which corrects any
//   missed webhook (PRs that left the open list are refreshed by number);
// - redelivery: on start, failed deliveries of the last day are requested again.
// The non-PR parts (issues and the board, milestones, releases, main's CI,
// TASKS.md) are in ./repo-sync.ts.

import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { mergeQueueEntries, pullRequests, repos, syncMeta, webhookDeliveries } from '../db/schema.js';
import type { GqlPullRequest } from '../domain/pr-input.js';
import { type AppClient, type GitHubApi, GitHubRateLimitError, paginate } from '../github/client.js';
import { MERGED_PRS, OPEN_PRS, prsByNumber } from '../github/queries.js';
import { recomputePrStates } from '../state/pr-state-store.js';
import { syncHistory } from './history.js';
import {
  refreshIssues,
  refreshMain,
  refreshTasksIfAsked,
  syncCrashes,
  syncOpenIssues,
  syncQaIssues,
  syncRepoState,
} from './repo-sync.js';
import { type RepoInfo, storePrNode, upsertRepoInfo } from './store.js';

export interface SyncContext {
  db: Db;
  gh: GitHubApi;
  owner: string;
  name: string;
  hiddenLabels: string[];
  /** The project board whose Status the issues carry (hub.config.yaml `project.name`). */
  projectName: string;
  /** Called with the PRs whose state may have changed, or [] after other changes: the widgets recompute. */
  onPrsChanged?: (repoId: number, numbers: number[]) => Promise<void> | void;
  log?: (msg: string, extra?: unknown) => void;
}

interface OpenPrsPage {
  rateLimit?: { cost: number; remaining: number };
  repository: {
    databaseId: number;
    name: string;
    owner: { login: string };
    defaultBranchRef: { name: string } | null;
    pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlPullRequest[] };
  };
}

export async function setMeta(db: Db, key: string, value: unknown) {
  const now = new Date().toISOString();
  await db
    .insert(syncMeta)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: syncMeta.key, set: { value, updatedAt: now } });
}

export async function getMeta(db: Db, key: string): Promise<unknown> {
  const [row] = await db.select().from(syncMeta).where(eq(syncMeta.key, key));
  return row?.value ?? null;
}

/** Fetches every open PR; stores them and returns the repo, their numbers and when the list was asked for. */
async function syncOpenPrs(ctx: SyncContext): Promise<{ repo: RepoInfo; numbers: number[]; listedAt: string }> {
  const fetchedAt = new Date().toISOString();
  let repo: RepoInfo | null = null;
  let quota: OpenPrsPage['rateLimit'];
  const nodes = await paginate<OpenPrsPage, GqlPullRequest>(
    ctx.gh,
    OPEN_PRS,
    { owner: ctx.owner, name: ctx.name },
    (d) => d.repository.pullRequests,
    (d) => {
      quota = d.rateLimit ?? quota;
      const r = d.repository;
      repo ??= {
        id: r.databaseId,
        owner: r.owner.login,
        name: r.name,
        defaultBranch: r.defaultBranchRef?.name ?? 'main',
      };
    },
  );
  if (!repo) throw new Error('repository not found');
  // What is left of the GitHub quota this hour (the App's, or the token owner's).
  if (quota) await setMeta(ctx.db, 'quota', { remaining: quota.remaining, at: fetchedAt });
  const info: RepoInfo = repo;
  await upsertRepoInfo(ctx.db, info);
  // One PR per transaction: the rows of a few hundred PRs stay locked for
  // moments, not for the whole sync, while webhooks write the same ones.
  for (const n of nodes) await ctx.db.transaction((tx) => storePrNode(tx, info.id, n, fetchedAt));
  return { repo: info, numbers: nodes.map((n) => n.number), listedAt: fetchedAt };
}

/**
 * Open PRs in the database that GitHub no longer lists as open get refreshed
 * by number; one GitHub then says it doesn't have is closed. Not one a
 * webhook touched after the list was asked for: just opened, it may not be
 * found by number yet, and the next reconcile decides.
 */
async function markVanished(ctx: SyncContext, repoId: number, openNow: number[], listedAt: string) {
  const stale = await ctx.db
    .select({
      number: pullRequests.number,
      touched: sql<boolean>`coalesce(${pullRequests.refreshRequestedAt} >= ${listedAt}::timestamptz, false)`,
    })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open')));
  const left = stale.filter((r) => !openNow.includes(r.number));
  const gone = left.map((r) => r.number);
  if (gone.length)
    await refreshPrs(ctx, repoId, gone, { closeIfGone: left.filter((r) => !r.touched).map((r) => r.number) });
  return gone;
}

/**
 * The crash reports and the QA issues, each on its own: a failure is logged
 * and the next sync reads them again, without stopping the rest. Not past the
 * quota, which stops every read.
 */
async function readApart(ctx: SyncContext, repoId: number) {
  for (const [what, read] of [
    ['crash reports', syncCrashes],
    ['QA issues', syncQaIssues],
  ] as const) {
    try {
      await read(ctx, repoId);
    } catch (err) {
      if (err instanceof GitHubRateLimitError) throw err;
      ctx.log?.(`${what} not read`, err);
    }
  }
}

export async function backfill(ctx: SyncContext) {
  const started = Date.now();
  const { repo, numbers, listedAt } = await syncOpenPrs(ctx);

  const fetchedAt = new Date().toISOString();
  const merged = await ctx.gh.graphql<{ repository: { pullRequests: { nodes: GqlPullRequest[] } } }>(MERGED_PRS, {
    owner: ctx.owner,
    name: ctx.name,
  });
  await ctx.db.transaction(async (tx) => {
    for (const n of merged.repository.pullRequests.nodes) await storePrNode(tx, repo.id, n, fetchedAt);
  });

  const openIssues = await syncOpenIssues(ctx, repo.id);
  await syncRepoState(ctx, repo.id);
  await readApart(ctx, repo.id);
  // Every merged PR and release, for the Releases page: the backfill's alone, as it costs ~50
  // queries; a failure is logged, and the next backfill reads it again. Not past the quota.
  let history: { mergedPrs: number; releases: number } | null = null;
  try {
    history = await syncHistory(ctx, repo.id);
  } catch (err) {
    if (err instanceof GitHubRateLimitError) throw err;
    ctx.log?.('history not read', err);
  }

  const gone = await markVanished(ctx, repo.id, numbers, listedAt);
  await recomputePrStates(ctx.db, repo.id, ctx.hiddenLabels);
  await ctx.onPrsChanged?.(repo.id, [...numbers, ...gone]);
  const summary = {
    openPrs: numbers.length,
    mergedPrs: merged.repository.pullRequests.nodes.length,
    openIssues,
    history,
    ms: Date.now() - started,
  };
  await setMeta(ctx.db, 'backfill', { ...summary, at: new Date().toISOString() });
  ctx.log?.('backfill done', summary);
  return summary;
}

export async function reconcile(ctx: SyncContext) {
  const { repo, numbers, listedAt } = await syncOpenPrs(ctx);
  const gone = await markVanished(ctx, repo.id, numbers, listedAt);
  await recomputePrStates(ctx.db, repo.id, ctx.hiddenLabels);
  await ctx.onPrsChanged?.(repo.id, [...numbers, ...gone]);
  await syncRepoState(ctx, repo.id);
  await readApart(ctx, repo.id);
  await setMeta(ctx.db, 'reconcile', { openPrs: numbers.length, closedSince: gone, at: new Date().toISOString() });
  return { openPrs: numbers.length, closedSince: gone };
}

/**
 * Fetches PRs by number, 25 per query, stores and recomputes them. Those of
 * `closeIfGone` GitHub says it doesn't have are closed, if open.
 */
export async function refreshPrs(
  ctx: SyncContext,
  repoId: number,
  numbers: number[],
  { closeIfGone = [] }: { closeIfGone?: number[] } = {},
) {
  for (let i = 0; i < numbers.length; i += 25) {
    const batch = numbers.slice(i, i + 25);
    const fetchedAt = new Date().toISOString();
    const missing: number[] = [];
    const data = await ctx.gh.graphql<{ repository: Record<string, GqlPullRequest | null> }>(
      prsByNumber(batch),
      { owner: ctx.owner, name: ctx.name },
      { onMissing: ([, alias]) => missing.push(Number(String(alias).slice(1))) },
    );
    await ctx.db.transaction(async (tx) => {
      // A PR GitHub doesn't return still counts as refreshed, so a deleted
      // one isn't asked for every 2 seconds. One just opened and not found
      // yet waits for its next webhook or the reconcile instead.
      await tx
        .update(pullRequests)
        .set({ refreshedAt: fetchedAt })
        .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, batch)));
      for (const n of batch) {
        const node = data.repository[`p${n}`];
        if (node) await storePrNode(tx, repoId, node, fetchedAt);
      }
      // Deleted on GitHub: left open, it would stay on the board and be asked
      // for at every reconcile (markVanished says which may be closed).
      const gone = missing.filter((n) => batch.includes(n) && closeIfGone.includes(n));
      if (gone.length) {
        await tx
          .update(pullRequests)
          .set({ state: 'closed', closedAt: fetchedAt })
          .where(
            and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open'), inArray(pullRequests.number, gone)),
          );
        await tx
          .delete(mergeQueueEntries)
          .where(and(eq(mergeQueueEntries.repoId, repoId), inArray(mergeQueueEntries.prNumber, gone)));
      }
    });
    await recomputePrStates(ctx.db, repoId, ctx.hiddenLabels, batch);
    await ctx.onPrsChanged?.(repoId, batch);
  }
}

/** PRs a webhook asked to refresh, quiet for `debounceMs` (a burst of check runs settles first). */
export async function duePrRefreshes(db: Db, debounceMs: number) {
  const before = new Date(Date.now() - debounceMs).toISOString();
  return db
    .select({ repoId: pullRequests.repoId, number: pullRequests.number })
    .from(pullRequests)
    .where(
      and(
        isNotNull(pullRequests.refreshRequestedAt),
        lt(pullRequests.refreshRequestedAt, before),
        or(isNull(pullRequests.refreshedAt), gt(pullRequests.refreshRequestedAt, pullRequests.refreshedAt)),
      ),
    )
    .orderBy(pullRequests.refreshRequestedAt)
    .limit(100);
}

interface HookDelivery {
  id: number;
  guid: string;
  delivered_at: string;
  redelivery: boolean;
  status_code: number;
  event: string;
}

/**
 * Asks GitHub to redeliver what failed in the last `hours` and never reached
 * the Hub (the Hub was down, or a proxy refused it).
 */
export async function redeliverFailed(db: Db, app: AppClient, hours = 24, log?: SyncContext['log']) {
  const since = Date.now() - hours * 3600_000;
  // The newest 100 attempts: plenty for a restart, and one request.
  const list = await app.appGet<HookDelivery[]>('/app/hook/deliveries', { per_page: 100 });
  const byGuid = new Map<string, HookDelivery[]>();
  for (const d of list) byGuid.set(d.guid, [...(byGuid.get(d.guid) ?? []), d]);
  let asked = 0;
  for (const [guid, attempts] of byGuid) {
    if (attempts.some((a) => a.status_code >= 200 && a.status_code < 300)) continue;
    const latest = attempts.reduce((a, b) => (Date.parse(a.delivered_at) > Date.parse(b.delivered_at) ? a : b));
    if (Date.parse(latest.delivered_at) < since) continue;
    const [seen] = await db
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, guid));
    if (seen) continue;
    await app.redeliver(latest.id);
    asked++;
  }
  if (asked) log?.('requested redelivery of failed webhooks', { count: asked });
  return asked;
}

export interface SyncJobOptions {
  refreshEveryMs: number;
  debounceMs: number;
  reconcileEveryMs: number;
  /** Open issues and their board Status: 3 points per 100 issues. */
  issuesEveryMs: number;
  /** The default branch's CI is read again once its checks are quiet this long. */
  mainDebounceMs: number;
}

export class SyncJobs {
  private timers: NodeJS.Timeout[] = [];
  private busy = false;
  /** Jobs that came while another ran, to run once it is done. */
  private waiting = new Set<'reconcile' | 'issues'>();
  /** A refresh tick came while another job ran. */
  private refreshWaits = false;
  /** The job running now. */
  private running: 'refresh' | 'reconcile' | 'issues' | null = null;
  /** The end of the GitHub rate-limit pause last logged. */
  private pausedUntil = 0;
  private opts: SyncJobOptions;

  constructor(
    private ctx: SyncContext,
    opts: Partial<SyncJobOptions> = {},
  ) {
    this.opts = {
      refreshEveryMs: 2000,
      debounceMs: 2000,
      reconcileEveryMs: 10 * 60_000,
      issuesEveryMs: 10 * 60_000,
      mainDebounceMs: 15_000,
      ...opts,
    };
  }

  start() {
    this.timers.push(setInterval(() => void this.tick('refresh'), this.opts.refreshEveryMs));
    this.timers.push(setInterval(() => void this.tick('reconcile'), this.opts.reconcileEveryMs));
    this.timers.push(setInterval(() => void this.tick('issues'), this.opts.issuesEveryMs));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.waiting.clear();
    this.refreshWaits = false;
  }

  private async repoId(): Promise<number | null> {
    const [r] = await this.ctx.db
      .select({ id: repos.id })
      .from(repos)
      .where(
        and(
          sql`lower(${repos.owner}) = ${this.ctx.owner.toLowerCase()}`,
          sql`lower(${repos.name}) = ${this.ctx.name.toLowerCase()}`,
        ),
      );
    return r?.id ?? null;
  }

  /**
   * One job at a time: a reconcile and a refresh never write the same rows
   * together. A job that comes while another runs runs right after it, not
   * an interval later; a waiting refresh first.
   */
  private async tick(kind: 'refresh' | 'reconcile' | 'issues') {
    if (this.busy) {
      // Not the job running now: when it takes longer than its interval, it
      // would otherwise run again and again, the refresh never between.
      if (kind === 'refresh') this.refreshWaits = true;
      else if (kind !== this.running) this.waiting.add(kind);
      return;
    }
    this.busy = true;
    this.running = kind;
    try {
      // A first fill that failed at start (GitHub down, a cut answer) is done
      // by the next reconcile instead: issues, milestones and releases with it.
      if (kind === 'reconcile') {
        if (await getMeta(this.ctx.db, 'backfill')) await reconcile(this.ctx);
        else await backfill(this.ctx);
      } else {
        const repoId = await this.repoId();
        if (kind === 'issues') {
          if (repoId) await syncOpenIssues(this.ctx, repoId);
        } else {
          const due = await duePrRefreshes(this.ctx.db, this.opts.debounceMs);
          const byRepo = new Map<number, number[]>();
          for (const r of due) byRepo.set(r.repoId, [...(byRepo.get(r.repoId) ?? []), r.number]);
          for (const [id, numbers] of byRepo) await refreshPrs(this.ctx, id, numbers);
          if (repoId) {
            await refreshIssues(this.ctx, repoId, this.opts.debounceMs);
            await refreshMain(this.ctx, repoId, this.opts.mainDebounceMs);
            await refreshTasksIfAsked(this.ctx, repoId);
          }
        }
      }
    } catch (e) {
      if (e instanceof GitHubRateLimitError) {
        // Every tick fails the same way until then, without asking GitHub: said once per pause.
        if (e.until.getTime() !== this.pausedUntil) this.ctx.log?.(`${kind} paused`, e);
        this.pausedUntil = e.until.getTime();
      } else this.ctx.log?.(`${kind} failed`, e);
    } finally {
      this.busy = false;
      this.running = null;
      if (this.timers.length) {
        // A refresh that had to wait goes between two other jobs, so webhooks
        // are never answered last.
        if (kind !== 'refresh' && this.refreshWaits) {
          this.refreshWaits = false;
          void this.tick('refresh');
        } else {
          const next = [...this.waiting][0];
          if (next) {
            this.waiting.delete(next);
            void this.tick(next);
          }
        }
      }
    }
  }
}
