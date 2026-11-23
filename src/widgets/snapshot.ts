// Reads what the widgets need from the database in a handful of queries.

import { and, desc, eq, sql } from 'drizzle-orm';
import { type FileConfig, isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, prComments, prState, pullRequests, repos } from '../db/schema.js';
import { lastReviewComment, type PrState } from '../domain/pr-state.js';
import { iso } from '../state/pr-state-store.js';
import type { Snapshot, SnapshotPr } from './model.js';

/** The configured repository's id, once the backfill or a webhook has stored it. */
export async function findRepoId(db: Db, owner: string, name: string): Promise<number | null> {
  const [r] = await db
    .select({ id: repos.id })
    .from(repos)
    .where(and(sql`lower(${repos.owner}) = ${owner.toLowerCase()}`, sql`lower(${repos.name}) = ${name.toLowerCase()}`));
  return r?.id ?? null;
}

export async function loadSnapshot(
  db: Db,
  repoId: number | null,
  config: Pick<FileConfig, 'bots'>,
  now = new Date(),
): Promise<Snapshot> {
  const computedAt = now.toISOString();
  if (repoId == null) return { prs: [], issues: [], computedAt };

  const rows = await db
    .select({ pr: pullRequests, state: prState.state })
    .from(pullRequests)
    .innerJoin(prState, and(eq(prState.repoId, pullRequests.repoId), eq(prState.prNumber, pullRequests.number)))
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open')));

  const prs: SnapshotPr[] = rows.map(({ pr, state }) => ({
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.authorLogin,
    authorAssociation: pr.authorAssociation,
    isBot: isBot(config, pr.authorLogin, pr.authorType),
    isDraft: pr.isDraft,
    additions: pr.additions,
    deletions: pr.deletions,
    labels: pr.labels,
    headSha: pr.headSha,
    headRef: pr.headRef,
    headRepoFullName: pr.headRepoFullName,
    updatedAt: iso(pr.updatedAt),
    state: state as PrState,
    awaitingApproval: pr.awaitingApproval,
  }));

  // The review a Warn or Fail verdict came from, for its "For the human to decide" lines.
  for (const p of prs) {
    if (p.state.review.state !== 'Warn' && p.state.review.state !== 'Fail') continue;
    const last10 = (
      await db
        .select({ id: prComments.id, body: prComments.body })
        .from(prComments)
        .where(and(eq(prComments.repoId, repoId), eq(prComments.prNumber, p.number)))
        .orderBy(desc(prComments.createdAt), desc(prComments.id))
        .limit(10)
    ).reverse();
    p.review = lastReviewComment(last10) ?? null;
  }

  const open = await db
    .select()
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.state, 'open')));

  return {
    computedAt,
    prs,
    issues: open
      .filter((i) => !isBot(config, i.authorLogin, i.authorType))
      .map((i) => ({
        number: i.number,
        title: i.title,
        url: i.url,
        assignees: i.assignees,
        labels: i.labels,
        updatedAt: iso(i.updatedAt),
      })),
  };
}
