// The planners' offers and the contributors' claims of them (the
// contributor view, src/domain/contribute.ts). Both go in the Access history
// (who, what, when), which only the planners read: an offer widens what
// someone sees, a claim takes an issue from everyone else's offers, and the
// Priorities history is read by everyone. Nothing is written to GitHub: a
// claim counts as the assignment in the Hub alone.

import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, issueClaims, issueOffers, issues } from '../db/schema.js';
import type { IssueClaim, IssueOffer } from '../domain/contribute.js';
import { iso } from '../state/pr-state-store.js';

export async function loadOffers(db: Db): Promise<IssueOffer[]> {
  const rows = await db.select().from(issueOffers).orderBy(asc(issueOffers.offeredAt), asc(issueOffers.number));
  return rows.map((r) => ({ number: r.number, login: r.login, by: r.offeredBy, at: iso(r.offeredAt) }));
}

export async function loadClaims(db: Db): Promise<IssueClaim[]> {
  const rows = await db.select().from(issueClaims).orderBy(asc(issueClaims.claimedAt), asc(issueClaims.number));
  return rows.map((r) => ({ number: r.number, login: r.login, at: iso(r.claimedAt) }));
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

/** Withdraws an offer, and their claim of it; false when there was none. */
export async function withdrawOffer(db: Db, number: number, login: string, by: string): Promise<boolean> {
  const who = login.toLowerCase();
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(issueOffers)
      .where(and(eq(issueOffers.number, number), eq(issueOffers.login, who)))
      .returning();
    if (!gone.length) return false;
    await tx.delete(issueClaims).where(and(eq(issueClaims.number, number), sql`lower(${issueClaims.login}) = ${who}`));
    await tx.insert(accessLog).values({ by, text: `withdrew the offer of #${number} to ${login}` });
    return true;
  });
}

/**
 * `login` claims issue `number`: the first claim wins, as two at once
 * meet at the primary key. `mine` when it was theirs already, `taken` when
 * someone else's.
 */
export async function claimIssue(db: Db, number: number, login: string): Promise<'claimed' | 'mine' | 'taken'> {
  return db.transaction(async (tx) => {
    const added = await tx.insert(issueClaims).values({ number, login }).onConflictDoNothing().returning();
    if (added.length) {
      await tx.insert(accessLog).values({ by: login, text: `claimed #${number}` });
      return 'claimed';
    }
    const [held] = await tx.select().from(issueClaims).where(eq(issueClaims.number, number));
    return held && held.login.toLowerCase() === login.toLowerCase() ? 'mine' : 'taken';
  });
}

/**
 * Lets a claim go, so the issue is offered again: by its claimer, or by a
 * planner (`anyone`) for whoever holds it. The claimer's login, or null when
 * there was nothing for them to let go.
 */
export async function releaseClaim(db: Db, number: number, by: string, anyone: boolean): Promise<string | null> {
  return db.transaction(async (tx) => {
    const mine = sql`lower(${issueClaims.login}) = ${by.toLowerCase()}`;
    const [gone] = await tx
      .delete(issueClaims)
      .where(anyone ? eq(issueClaims.number, number) : and(eq(issueClaims.number, number), mine))
      .returning();
    if (!gone) return null;
    const own = gone.login.toLowerCase() === by.toLowerCase();
    await tx
      .insert(accessLog)
      .values({ by, text: own ? `let #${number} go` : `released ${gone.login}'s claim of #${number}` });
    return gone.login;
  });
}

/**
 * Forgets the offers and claims of issues closed or assigned on GitHub
 * since: done with, they would come back (with an old claim) once reopened
 * or unassigned. Only what the issues table says, never an issue it lacks.
 */
export async function dropSpentOffers(db: Db, repoId: number): Promise<void> {
  const spent = db
    .select({ number: issues.number })
    .from(issues)
    .where(
      and(eq(issues.repoId, repoId), or(eq(issues.state, 'closed'), sql`jsonb_array_length(${issues.assignees}) > 0`)),
    );
  await db.delete(issueOffers).where(inArray(issueOffers.number, spent));
  await db.delete(issueClaims).where(inArray(issueClaims.number, spent));
}
