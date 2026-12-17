// Writes GraphQL PR nodes into the raw tables. A GraphQL node is
// authoritative at the time it was fetched: it replaces the PR's commits,
// last comments, rollup and queue entry that webhooks wrote before.

import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { mergeQueueEntries, prComments, prCommits, pullRequests, repos, reviewLog } from '../db/schema.js';
import { refsIssues } from '../domain/issue-refs.js';
import { type GqlPullRequest, teamBody } from '../domain/pr-input.js';
import { type ClaimItem, claimItemOf } from '../domain/review-claims.js';
import { queueEventsOf } from '../domain/review-queue.js';
import { type TeamReview, teamReviewsOf } from '../domain/team-reviews.js';
import { REVIEW_RELEVANT } from '../webhooks/handlers.js';
import { storeGraphqlRollup } from './repo-store.js';
import { logReviews } from './review-log.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface RepoInfo {
  id: number;
  owner: string;
  name: string;
  defaultBranch: string;
}

export async function upsertRepoInfo(db: Db | Tx, r: RepoInfo) {
  await db
    .insert(repos)
    .values(r)
    .onConflictDoUpdate({
      target: repos.id,
      set: { owner: r.owner, name: r.name, defaultBranch: r.defaultBranch, updatedAt: new Date().toISOString() },
    });
}

/**
 * Whether a team was asked as code owners is known only while its request is
 * pending (../domain/team-reviews.ts): once GitHub drops it after a
 * member's review, the last known stands.
 */
async function keptCodeOwners(tx: Tx, repoId: number, number: number, reviews: TeamReview[] | undefined) {
  if (!reviews?.some((r) => r.codeOwner === undefined)) return reviews;
  const [stored] = await tx
    .select({ teamReviews: pullRequests.teamReviews })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number)));
  return reviews.map((r) => {
    if (r.codeOwner !== undefined) return r;
    const known = stored?.teamReviews?.find((s) => s.team === r.team)?.codeOwner;
    return known !== undefined ? { ...r, codeOwner: known } : r;
  });
}

const lower = (s: string | undefined) => (s ?? 'OPEN').toLowerCase() as 'open' | 'closed' | 'merged';

/** Stores one PR node. `fetchedAt` marks the refresh as done up to that time. */
export async function storePrNode(tx: Tx, repoId: number, p: GqlPullRequest, fetchedAt: string) {
  const head = p.commits.nodes[0]?.commit;
  const teamReviews = await keptCodeOwners(tx, repoId, p.number, teamReviewsOf(p));
  const row = {
    repoId,
    number: p.number,
    githubId: p.databaseId ?? null,
    title: p.title,
    url: p.url,
    // Absent from older recordings: left as stored.
    ...(p.body !== undefined ? { body: p.body, refsIssues: refsIssues(p.body, p.url) } : {}),
    authorLogin: p.author?.login ?? null,
    authorType: p.author?.__typename ?? null,
    authorAssociation: p.authorAssociation ?? null,
    state: lower(p.state),
    isDraft: p.isDraft,
    labels: (p.labels?.nodes ?? []).map((l) => l.name),
    // Absent from older recordings: left as stored rather than emptied.
    closesIssues: p.closingIssuesReferences ? p.closingIssuesReferences.nodes.map((n) => n.number) : undefined,
    headSha: p.headRefOid ?? head?.oid ?? null,
    headCommittedAt: head?.committedDate ?? null,
    headRef: p.headRefName ?? null,
    headRepoFullName: p.headRepository?.nameWithOwner ?? null,
    baseRef: p.baseRefName ?? null,
    autoMerge: !!p.autoMergeRequest,
    awaitingApproval: (head?.checkSuites?.nodes ?? [])
      .filter((s) => s.conclusion === 'ACTION_REQUIRED')
      .map((s) => ({
        id: s.workflowRun?.databaseId ?? null,
        name: s.workflowRun?.workflow?.name ?? null,
        url: s.workflowRun?.url ?? null,
        createdAt: s.workflowRun?.createdAt ?? null,
      })),
    reviewDecision: p.reviewDecision ?? null,
    // Absent from older recordings: left as stored.
    ...(p.mergeable !== undefined ? { mergeable: p.mergeable } : {}),
    additions: p.additions ?? null,
    deletions: p.deletions ?? null,
    // Its files that were there before it (an added or copied one is new); absent from a read without claims: left as stored.
    ...(p.files !== undefined
      ? {
          files: (p.files?.nodes ?? [])
            .filter((f) => f.changeType !== 'ADDED' && f.changeType !== 'COPIED')
            .map((f) => f.path),
        }
      : {}),
    // The teams asked to review it (code owners); absent from a read without claims: left as stored.
    ...(teamReviews !== undefined ? { teamReviews } : {}),
    // Its review claims, from an open PR's read (claim-fields.graphql); absent otherwise: left as stored.
    ...(p.assignees !== undefined ? reviewOf(p) : {}),
    createdAt: p.createdAt ?? null,
    updatedAt: p.updatedAt,
    closedAt: p.closedAt ?? null,
    mergedAt: p.mergedAt ?? null,
    // Absent from older recordings: left as stored.
    ...(p.mergedBy !== undefined ? { mergedBy: p.mergedBy?.login ?? null } : {}),
    refreshedAt: fetchedAt,
  };
  const { repoId: _r, number: _n, ...set } = row;
  await tx
    .insert(pullRequests)
    .values(row)
    .onConflictDoUpdate({ target: [pullRequests.repoId, pullRequests.number], set });

  // Last 20 commits, oldest first.
  await tx.delete(prCommits).where(and(eq(prCommits.repoId, repoId), eq(prCommits.prNumber, p.number)));
  const commits = (p.authored?.nodes ?? []).map((n, position) => ({
    repoId,
    prNumber: p.number,
    sha: n.commit.oid ?? `${p.number}-${position}`,
    committedAt: n.commit.committedDate,
    parentCount: n.commit.parents.totalCount,
    position,
  }));
  if (commits.length) await tx.insert(prCommits).values(commits).onConflictDoNothing();

  // Last 10 comments: times for all, bodies for the team's review-relevant ones (teamBody).
  await tx.delete(prComments).where(and(eq(prComments.repoId, repoId), eq(prComments.prNumber, p.number)));
  const comments = (p.comments?.nodes ?? [])
    .filter((c) => c.databaseId != null)
    .map((c) => {
      const body = teamBody(c);
      return {
        id: c.databaseId as number,
        repoId,
        prNumber: p.number,
        authorLogin: c.author?.login ?? null,
        body: body && REVIEW_RELEVANT.test(body) ? body : null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt ?? null,
      };
    });
  if (comments.length) await tx.insert(prComments).values(comments).onConflictDoNothing();
  // The reviews among them stay logged once they roll past the last 10.
  await logReviews(tx, comments);

  // GitHub's own rollup of the head commit.
  if (row.headSha) await storeGraphqlRollup(tx, repoId, row.headSha, head?.statusCheckRollup);

  const entry = and(eq(mergeQueueEntries.repoId, repoId), eq(mergeQueueEntries.prNumber, p.number));
  const q = p.mergeQueueEntry;
  if (q && row.state === 'open') {
    const values = { position: q.position, state: q.state, enqueuedAt: q.enqueuedAt };
    await tx
      .insert(mergeQueueEntries)
      .values({ repoId, prNumber: p.number, ...values })
      .onConflictDoUpdate({ target: [mergeQueueEntries.repoId, mergeQueueEntries.prNumber], set: values });
  } else {
    await tx.delete(mergeQueueEntries).where(entry);
  }
}

/**
 * A closed or merged PR keeps its comments and its head's checks this long
 * after it closed: its page shows them (src/http/pr-detail.ts), and the
 * reviews posted widget reads two weeks back.
 */
const CLOSED_KEEP_MS = 30 * 86_400_000;
/** A rollup no PR or main points to (a force-pushed commit) goes after this long. */
const ROLLUP_MS = 7 * 86_400_000;
/** The review log (src/sync/review-log.ts) keeps two weeks: a review duty reads one. */
const REVIEW_LOG_MS = 14 * 86_400_000;

/**
 * What only grows otherwise: each PR's comments past the newest 10 (what
 * prs.ps1 reads), the comments and head checks of PRs closed over 30 days
 * ago, and the check rollups of commits nothing reads any more. Returns
 * how many rows went.
 */
export async function pruneSyncData(db: Db, now: Date): Promise<{ comments: number; rollups: number }> {
  const closedBefore = new Date(now.getTime() - CLOSED_KEEP_MS).toISOString();
  const rollupsBefore = new Date(now.getTime() - ROLLUP_MS).toISOString();
  const comments = await db.execute(sql`
    delete from pr_comments c
    where c.id in (
      select id from (
        select id, row_number() over (partition by repo_id, pr_number order by created_at desc, id desc) as rn
        from pr_comments
      ) r where r.rn > 10
    )
    or (
      not exists (
        select 1 from pull_requests p
        where p.repo_id = c.repo_id and p.number = c.pr_number and p.state = 'open'
      )
      -- When its PR closed; the comment's own date for a PR the Hub doesn't have.
      and coalesce(
        (select coalesce(p.merged_at, p.closed_at) from pull_requests p
         where p.repo_id = c.repo_id and p.number = c.pr_number),
        c.created_at
      ) < ${closedBefore}
    )
    returning c.id`);
  const rollups = await db.execute(sql`
    delete from check_rollups r
    where r.updated_at < ${rollupsBefore}
    and not exists (
      select 1 from pull_requests p
      where p.repo_id = r.repo_id and p.head_sha = r.sha
      and (p.state = 'open' or coalesce(p.merged_at, p.closed_at, now()) >= ${closedBefore})
    )
    and not exists (select 1 from repos o where o.id = r.repo_id and o.head_sha = r.sha)
    returning r.sha`);
  await db.delete(reviewLog).where(lt(reviewLog.postedAt, new Date(now.getTime() - REVIEW_LOG_MS).toISOString()));
  const count = (r: unknown) => (Array.isArray(r) ? r.length : ((r as { rows?: unknown[] }).rows?.length ?? 0));
  return { comments: count(comments), rollups: count(rollups) };
}

/** What the review claims read of a PR's node (src/domain/review-claims.ts). */
export function reviewClaimOf(p: GqlPullRequest): ClaimItem {
  return claimItemOf({
    number: p.number,
    title: p.title,
    url: p.url,
    state: p.state ?? 'OPEN',
    author: p.author ? { login: p.author.login } : null,
    assignees: p.assignees ?? { nodes: [] },
    timelineItems: p.assignedEvents ?? { nodes: [] },
    comments: p.claimComments ?? { nodes: [] },
    reviews: p.claimReviews ?? { nodes: [] },
    authored: p.claimCommits ?? { nodes: [] },
  });
}

/** A PR's review claim and its review events by the queue's kinds, from an open PR's read. */
function reviewOf(p: GqlPullRequest) {
  const reviewClaim = reviewClaimOf(p);
  const reviewEvents = queueEventsOf(
    { comments: p.claimComments ?? { nodes: [] }, reviews: p.claimReviews ?? { nodes: [] } },
    reviewClaim,
  );
  return { reviewClaim, reviewEvents };
}
