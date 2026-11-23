// Writes GraphQL PR and issue nodes into the raw tables. A GraphQL node is
// authoritative at the time it was fetched: it replaces the PR's commits,
// last comments, rollup and queue entry that webhooks wrote before.

import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  checkRollups,
  issues,
  mergeQueueEntries,
  prComments,
  prCommits,
  pullRequests,
  repos,
  type StoredContext,
} from '../db/schema.js';
import type { GqlPullRequest } from '../domain/pr-input.js';
import { REVIEW_RELEVANT } from '../webhooks/handlers.js';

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

const lower = (s: string | undefined) => (s ?? 'OPEN').toLowerCase() as 'open' | 'closed' | 'merged';

/** Stores one PR node. `fetchedAt` marks the refresh as done up to that time. */
export async function storePrNode(tx: Tx, repoId: number, p: GqlPullRequest, fetchedAt: string) {
  const head = p.commits.nodes[0]?.commit;
  const row = {
    repoId,
    number: p.number,
    githubId: p.databaseId ?? null,
    title: p.title,
    url: p.url,
    authorLogin: p.author?.login ?? null,
    authorType: p.author?.__typename ?? null,
    authorAssociation: p.authorAssociation ?? null,
    state: lower(p.state),
    isDraft: p.isDraft,
    labels: (p.labels?.nodes ?? []).map((l) => l.name),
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
    additions: p.additions ?? null,
    deletions: p.deletions ?? null,
    createdAt: p.createdAt ?? null,
    updatedAt: p.updatedAt,
    closedAt: p.closedAt ?? null,
    mergedAt: p.mergedAt ?? null,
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

  // Last 10 comments: times for all, bodies for review-relevant ones.
  await tx.delete(prComments).where(and(eq(prComments.repoId, repoId), eq(prComments.prNumber, p.number)));
  const comments = (p.comments?.nodes ?? [])
    .filter((c) => c.databaseId != null)
    .map((c) => ({
      id: c.databaseId as number,
      repoId,
      prNumber: p.number,
      authorLogin: c.author?.login ?? null,
      body: c.body && REVIEW_RELEVANT.test(c.body) ? c.body : null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt ?? null,
    }));
  if (comments.length) await tx.insert(prComments).values(comments).onConflictDoNothing();

  // GitHub's own rollup of the head commit.
  if (row.headSha) {
    const rollup = head?.statusCheckRollup;
    const key = and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, row.headSha));
    if (!rollup) {
      await tx.delete(checkRollups).where(key);
    } else {
      const contexts: StoredContext[] = (rollup.contexts?.nodes ?? []).map((c) =>
        c.__typename === 'StatusContext' || (!c.__typename && 'context' in c)
          ? { kind: 'StatusContext', context: c.context ?? '', state: c.state ?? '' }
          : {
              kind: 'CheckRun',
              name: c.name ?? '',
              status: c.status ?? null,
              conclusion: c.conclusion ?? null,
              startedAt: c.startedAt ?? null,
            },
      );
      await tx
        .insert(checkRollups)
        .values({ repoId, sha: row.headSha, state: rollup.state, contexts, source: 'graphql' })
        .onConflictDoUpdate({
          target: [checkRollups.repoId, checkRollups.sha],
          set: { state: rollup.state, contexts, source: 'graphql', updatedAt: fetchedAt },
        });
    }
  }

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

export interface GqlIssue {
  databaseId?: number;
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  createdAt?: string;
  updatedAt: string;
  closedAt?: string | null;
  author?: { login: string; __typename?: string } | null;
  assignees?: { nodes: { login: string }[] };
  labels?: { nodes: { name: string }[] };
  milestone?: { number: number } | null;
}

export async function storeIssueNode(db: Db | Tx, repoId: number, i: GqlIssue) {
  const row = {
    repoId,
    number: i.number,
    githubId: i.databaseId ?? null,
    title: i.title,
    url: i.url,
    state: i.state.toLowerCase() as 'open' | 'closed',
    authorLogin: i.author?.login ?? null,
    authorType: i.author?.__typename ?? null,
    assignees: (i.assignees?.nodes ?? []).map((a) => a.login),
    labels: (i.labels?.nodes ?? []).map((l) => l.name),
    milestoneNumber: i.milestone?.number ?? null,
    createdAt: i.createdAt ?? null,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt ?? null,
  };
  const { repoId: _r, number: _n, ...set } = row;
  await db
    .insert(issues)
    .values(row)
    .onConflictDoUpdate({ target: [issues.repoId, issues.number], set });
}
