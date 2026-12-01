// The repository's history, for the Releases page: every merged PR and every
// release (about 100 queries for 2,500 merged PRs, a point each, three
// minutes). The rest of the sync reads the newest only (30 merged PRs, 20
// releases) and webhooks keep them up to date from then on, so without this
// a release older than the Hub lists only what it happened to read. Read
// apart from the backfill, after it, so nothing waits for it: at start-up in
// the background until it has been read once (`history` in sync_meta), and
// by `npm run backfill`.
//
// A history row never overwrites what the Hub already holds of a PR (its
// CI, commits, comments, as the full query read them): it fills who merged
// it when that is unknown (a PR read before the Hub kept it), and marks
// merged one the Hub holds as closed (a missed webhook). One it holds as
// open is left to the reconcile, which refreshes it whole.

import { and, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pullRequests, repos } from '../db/schema.js';
import { refsIssues } from '../domain/issue-refs.js';
import { MERGED_HISTORY, RELEASE_HISTORY } from '../github/queries.js';
import { type GqlRelease, storeReleaseNode } from './repo-store.js';
import { type SyncContext, setMeta } from './sync.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** What the history query reads of a merged PR. */
export interface GqlMergedPr {
  databaseId?: number;
  number: number;
  title: string;
  url: string;
  body?: string | null;
  createdAt?: string | null;
  updatedAt: string;
  closedAt?: string | null;
  mergedAt: string | null;
  mergedBy?: { login: string } | null;
  additions?: number | null;
  deletions?: number | null;
  baseRefName?: string | null;
  headRefName?: string | null;
  author?: { login: string; __typename?: string } | null;
  authorAssociation?: string | null;
  closingIssuesReferences?: { nodes: { number: number }[] } | null;
  labels?: { nodes: { name: string }[] } | null;
}

interface Page<K extends string, N> {
  repository: { [k in K]: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: N[] } } | null;
}

/** Stores merged PRs the Hub doesn't have; of those it has, only who merged them when unknown. */
export async function storeMergedHistory(tx: Tx, repoId: number, nodes: GqlMergedPr[], fetchedAt: string) {
  const rows = nodes.map((p) => ({
    repoId,
    number: p.number,
    githubId: p.databaseId ?? null,
    title: p.title,
    url: p.url,
    body: p.body ?? null,
    refsIssues: refsIssues(p.body ?? null, p.url),
    authorLogin: p.author?.login ?? null,
    authorType: p.author?.__typename ?? null,
    authorAssociation: p.authorAssociation ?? null,
    state: 'merged' as const,
    labels: (p.labels?.nodes ?? []).map((l) => l.name),
    closesIssues: (p.closingIssuesReferences?.nodes ?? []).map((n) => n.number),
    headRef: p.headRefName ?? null,
    baseRef: p.baseRefName ?? null,
    additions: p.additions ?? null,
    deletions: p.deletions ?? null,
    createdAt: p.createdAt ?? null,
    updatedAt: p.updatedAt,
    closedAt: p.closedAt ?? null,
    mergedAt: p.mergedAt,
    mergedBy: p.mergedBy?.login ?? null,
    refreshedAt: fetchedAt,
  }));
  if (!rows.length) return;
  await tx
    .insert(pullRequests)
    .values(rows)
    .onConflictDoUpdate({
      target: [pullRequests.repoId, pullRequests.number],
      set: {
        mergedBy: sql`coalesce(${pullRequests.mergedBy}, excluded.merged_by)`,
        state: sql`case when ${pullRequests.state} = 'closed' then 'merged' else ${pullRequests.state} end`,
        mergedAt: sql`coalesce(${pullRequests.mergedAt}, excluded.merged_at)`,
      },
    });
}

/** Each page of a connection, stored before the next is asked for; how many nodes it stored. */
async function eachPage<K extends string, N>(
  ctx: SyncContext,
  query: string,
  key: K,
  store: (tx: Tx, nodes: N[]) => Promise<number>,
): Promise<number> {
  let count = 0;
  let endCursor: string | null = null;
  for (;;) {
    const data: Page<K, N> = await ctx.gh.graphql<Page<K, N>>(query, { owner: ctx.owner, name: ctx.name, endCursor });
    const conn = data.repository?.[key];
    if (!conn) throw new Error(`no ${key} in the answer: the repository is not readable`);
    count += await ctx.db.transaction((tx) => store(tx, conn.nodes));
    // A next page with no cursor would be the first again.
    if (!conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) return count;
    endCursor = conn.pageInfo.endCursor;
  }
}

/**
 * Every release, then every merged PR, each page stored as it comes, so a
 * failure half way keeps what was read. The releases first: two pages,
 * which a failure of the long PR read then doesn't lose.
 */
export async function syncHistory(ctx: SyncContext, repoId: number) {
  const fetchedAt = new Date().toISOString();
  const releases = await eachPage<'releases', GqlRelease>(ctx, RELEASE_HISTORY, 'releases', async (tx, nodes) => {
    for (const r of nodes) await storeReleaseNode(tx, repoId, r);
    return nodes.length;
  });
  const mergedPrs = await eachPage<'pullRequests', GqlMergedPr>(
    ctx,
    MERGED_HISTORY,
    'pullRequests',
    async (tx, nodes) => {
      const merged = nodes.filter((p) => p.mergedAt);
      await storeMergedHistory(tx, repoId, merged, fetchedAt);
      return merged.length;
    },
  );
  return { releases, mergedPrs };
}

/**
 * The history, recorded once read whole (`history` in sync_meta): until
 * then, each start reads it again. A failure, the quota included, is logged
 * and costs nothing else: the Releases page lists what the Hub has.
 */
export async function readHistory(ctx: SyncContext): Promise<{ releases: number; mergedPrs: number } | null> {
  const [repo] = await ctx.db
    .select({ id: repos.id })
    .from(repos)
    .where(
      and(
        sql`lower(${repos.owner}) = ${ctx.owner.toLowerCase()}`,
        sql`lower(${repos.name}) = ${ctx.name.toLowerCase()}`,
      ),
    );
  if (!repo) return null;
  const started = Date.now();
  try {
    const read = await syncHistory(ctx, repo.id);
    await setMeta(ctx.db, 'history', { ...read, ms: Date.now() - started, at: new Date().toISOString() });
    ctx.log?.('history read', read);
    return read;
  } catch (err) {
    ctx.log?.('history not read', err);
    return null;
  }
}
