// The log of team review comments (src/db/schema.ts `reviewLog`): what a
// review duty counts the week from, kept even once a PR's comments roll past
// the last 10 the Hub stores. The sync and the webhooks write it.

import { inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { reviewLog } from '../db/schema.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** A team review's heading, as loadReviewsPosted reads it (src/widgets/snapshot.ts). */
export const TEAM_REVIEW = /^\s*## (Review|Maintainer review|Changes requested)/;

/** Comments as `pr_comments` stores them. */
interface Comment {
  id: number;
  repoId: number;
  prNumber: number;
  authorLogin: string | null;
  body: string | null;
  createdAt: string;
}

/** Logs the team reviews among `comments`; one already logged is left as it is. */
export async function logReviews(tx: Tx | Db, comments: readonly Comment[]): Promise<void> {
  const rows = comments
    .filter((c) => c.authorLogin && c.body && TEAM_REVIEW.test(c.body))
    .map((c) => ({
      commentId: c.id,
      repoId: c.repoId,
      prNumber: c.prNumber,
      authorLogin: c.authorLogin as string,
      postedAt: c.createdAt,
    }));
  if (rows.length) await tx.insert(reviewLog).values(rows).onConflictDoNothing();
}

/** Takes comments out of the log: deleted on GitHub, or edited into something that is no longer a review. */
export async function unlogReviews(tx: Tx | Db, ids: readonly number[]): Promise<void> {
  if (ids.length) await tx.delete(reviewLog).where(inArray(reviewLog.commentId, [...ids]));
}
