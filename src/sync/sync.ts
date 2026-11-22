// Keeping the database in step with GitHub, on the App's own quota:
// - backfill: on first start (and `npm run backfill`), open PRs and issues
//   and the last 30 merged PRs;
// - refresh: PRs a webhook marked are fetched by number, batched and
//   debounced, so many check_run deliveries cost one query;
// - reconcile: every 10 minutes, every open PR again, which corrects any
//   missed webhook (PRs that left the open list are refreshed by number);
// - redelivery: on start, failed deliveries of the last day are requested again.

import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pullRequests, syncMeta, webhookDeliveries } from '../db/schema.js';
import type { GqlPullRequest } from '../domain/pr-input.js';
import { type AppClient, type GitHubApi, paginate } from '../github/client.js';
import { MERGED_PRS, OPEN_ISSUES, OPEN_PRS, prsByNumber } from '../github/queries.js';
import { recomputePrStates } from '../state/pr-state-store.js';
import { type GqlIssue, type RepoInfo, storeIssueNode, storePrNode, upsertRepoInfo } from './store.js';

export interface SyncContext {
  db: Db;
  gh: GitHubApi;
  owner: string;
  name: string;
  hiddenLabels: string[];
  /** Called with the PRs whose state may have changed (step 6 pushes widgets). */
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

async function setMeta(db: Db, key: string, value: unknown) {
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

/** Fetches every open PR; stores them and returns the repo and their numbers. */
async function syncOpenPrs(ctx: SyncContext): Promise<{ repo: RepoInfo; numbers: number[] }> {
  const fetchedAt = new Date().toISOString();
  let repo: RepoInfo | null = null;
  const nodes = await paginate<OpenPrsPage, GqlPullRequest>(
    ctx.gh,
    OPEN_PRS,
    { owner: ctx.owner, name: ctx.name },
    (d) => d.repository.pullRequests,
    (d) => {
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
  const info: RepoInfo = repo;
  await upsertRepoInfo(ctx.db, info);
  await ctx.db.transaction(async (tx) => {
    for (const n of nodes) await storePrNode(tx, info.id, n, fetchedAt);
  });
  return { repo: info, numbers: nodes.map((n) => n.number) };
}

/** Open PRs in the database that GitHub no longer lists as open get refreshed by number. */
async function markVanished(ctx: SyncContext, repoId: number, openNow: number[]) {
  const stale = await ctx.db
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open')));
  const gone = stale.map((r) => r.number).filter((n) => !openNow.includes(n));
  if (gone.length) await refreshPrs(ctx, repoId, gone);
  return gone;
}

export async function backfill(ctx: SyncContext) {
  const started = Date.now();
  const { repo, numbers } = await syncOpenPrs(ctx);

  const fetchedAt = new Date().toISOString();
  const merged = await ctx.gh.graphql<{ repository: { pullRequests: { nodes: GqlPullRequest[] } } }>(MERGED_PRS, {
    owner: ctx.owner,
    name: ctx.name,
  });
  await ctx.db.transaction(async (tx) => {
    for (const n of merged.repository.pullRequests.nodes) await storePrNode(tx, repo.id, n, fetchedAt);
  });

  type IssuesPage = {
    repository: { issues: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlIssue[] } };
  };
  const issues = await paginate<IssuesPage, GqlIssue>(
    ctx.gh,
    OPEN_ISSUES,
    { owner: ctx.owner, name: ctx.name },
    (d) => d.repository.issues,
  );
  for (const i of issues) await storeIssueNode(ctx.db, repo.id, i);

  const gone = await markVanished(ctx, repo.id, numbers);
  await recomputePrStates(ctx.db, repo.id, ctx.hiddenLabels);
  await ctx.onPrsChanged?.(repo.id, [...numbers, ...gone]);
  const summary = {
    openPrs: numbers.length,
    mergedPrs: merged.repository.pullRequests.nodes.length,
    openIssues: issues.length,
    ms: Date.now() - started,
  };
  await setMeta(ctx.db, 'backfill', { ...summary, at: new Date().toISOString() });
  ctx.log?.('backfill done', summary);
  return summary;
}

export async function reconcile(ctx: SyncContext) {
  const { repo, numbers } = await syncOpenPrs(ctx);
  const gone = await markVanished(ctx, repo.id, numbers);
  await recomputePrStates(ctx.db, repo.id, ctx.hiddenLabels);
  await ctx.onPrsChanged?.(repo.id, [...numbers, ...gone]);
  await setMeta(ctx.db, 'reconcile', { openPrs: numbers.length, closedSince: gone, at: new Date().toISOString() });
  return { openPrs: numbers.length, closedSince: gone };
}

/** Fetches PRs by number, 25 per query, stores and recomputes them. */
export async function refreshPrs(ctx: SyncContext, repoId: number, numbers: number[]) {
  for (let i = 0; i < numbers.length; i += 25) {
    const batch = numbers.slice(i, i + 25);
    const fetchedAt = new Date().toISOString();
    const data = await ctx.gh.graphql<{ repository: Record<string, GqlPullRequest | null> }>(prsByNumber(batch), {
      owner: ctx.owner,
      name: ctx.name,
    });
    await ctx.db.transaction(async (tx) => {
      // A PR GitHub no longer returns (deleted, transferred) still counts as refreshed.
      await tx
        .update(pullRequests)
        .set({ refreshedAt: fetchedAt })
        .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, batch)));
      for (const n of batch) {
        const node = data.repository[`p${n}`];
        if (node) await storePrNode(tx, repoId, node, fetchedAt);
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

export class SyncJobs {
  private timers: NodeJS.Timeout[] = [];
  private busy = false;

  constructor(
    private ctx: SyncContext,
    private opts = { refreshEveryMs: 2000, debounceMs: 2000, reconcileEveryMs: 10 * 60_000 },
  ) {}

  start() {
    this.timers.push(setInterval(() => void this.tick('refresh'), this.opts.refreshEveryMs));
    this.timers.push(setInterval(() => void this.tick('reconcile'), this.opts.reconcileEveryMs));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** One job at a time: a reconcile and a refresh never write the same PR together. */
  private async tick(kind: 'refresh' | 'reconcile') {
    if (this.busy) return;
    this.busy = true;
    try {
      if (kind === 'reconcile') await reconcile(this.ctx);
      else {
        const due = await duePrRefreshes(this.ctx.db, this.opts.debounceMs);
        const byRepo = new Map<number, number[]>();
        for (const r of due) byRepo.set(r.repoId, [...(byRepo.get(r.repoId) ?? []), r.number]);
        for (const [repoId, numbers] of byRepo) await refreshPrs(this.ctx, repoId, numbers);
      }
    } catch (e) {
      this.ctx.log?.(`${kind} failed`, e);
    } finally {
      this.busy = false;
    }
  }
}
