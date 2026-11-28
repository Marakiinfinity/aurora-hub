// The planners' offers and the requests for them (the contributor view,
// src/domain/contribute.ts). Offers go in the Access history (who, what,
// when), which only the planners read: an offer widens what someone sees,
// and the Priorities history is read by everyone. Nothing is written to
// GitHub: a planner assigns there.

import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, issueOffers, issueRequests, issues } from '../db/schema.js';
import type { IssueOffer, IssueRequest } from '../domain/contribute.js';
import { iso } from '../state/pr-state-store.js';

export async function loadOffers(db: Db): Promise<IssueOffer[]> {
  const rows = await db.select().from(issueOffers).orderBy(asc(issueOffers.offeredAt), asc(issueOffers.number));
  return rows.map((r) => ({ number: r.number, login: r.login, by: r.offeredBy, at: iso(r.offeredAt) }));
}

export async function loadRequests(db: Db): Promise<IssueRequest[]> {
  const rows = await db.select().from(issueRequests).orderBy(asc(issueRequests.requestedAt), asc(issueRequests.number));
  return rows.map((r) => ({ number: r.number, login: r.login, at: iso(r.requestedAt) }));
}

/** Offers issue `number` to `login`; false when it already was. */
export async function offerIssue(db: Db, number: number, login: string, by: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const added = await tx
      .insert(issueOffers)
      .values({ number, login: login.toLowerCase(), offeredBy: by })
      .onConflictDoNothing()
      .returning();
    if (!added.length) return false;
    await tx.insert(accessLog).values({ by, text: `offered #${number} to ${login}` });
    return true;
  });
}

/** Withdraws an offer, and the request for it; false when there was none. */
export async function withdrawOffer(db: Db, number: number, login: string, by: string): Promise<boolean> {
  const who = login.toLowerCase();
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(issueOffers)
      .where(and(eq(issueOffers.number, number), eq(issueOffers.login, who)))
      .returning();
    if (!gone.length) return false;
    await tx.delete(issueRequests).where(and(eq(issueRequests.number, number), eq(issueRequests.login, who)));
    await tx.insert(accessLog).values({ by, text: `withdrew the offer of #${number} to ${login}` });
    return true;
  });
}

/** "I'd like this", or no longer; false when nothing changed. */
export async function setRequest(db: Db, number: number, login: string, wanted: boolean): Promise<boolean> {
  const who = login.toLowerCase();
  if (wanted) {
    const added = await db.insert(issueRequests).values({ number, login: who }).onConflictDoNothing().returning();
    return added.length > 0;
  }
  const gone = await db
    .delete(issueRequests)
    .where(and(eq(issueRequests.number, number), eq(issueRequests.login, who)))
    .returning();
  return gone.length > 0;
}

/**
 * Forgets the offers and requests of issues closed or assigned since: done
 * with, they would come back (with an old request) once reopened or
 * unassigned. Only what the issues table says, never an issue it lacks.
 */
export async function dropSpentOffers(db: Db, repoId: number): Promise<void> {
  const spent = db
    .select({ number: issues.number })
    .from(issues)
    .where(
      and(eq(issues.repoId, repoId), or(eq(issues.state, 'closed'), sql`jsonb_array_length(${issues.assignees}) > 0`)),
    );
  await db.delete(issueOffers).where(inArray(issueOffers.number, spent));
  await db.delete(issueRequests).where(inArray(issueRequests.number, spent));
}
