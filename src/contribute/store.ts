// The planners' offers and the contributors' claims of them (the
// contributor view, src/domain/contribute.ts). Both go in the Access history
// (who, what, when), which only the planners read: an offer widens what
// someone sees, a claim takes an issue from everyone else's offers, and the
// Priorities history is read by everyone. A claim counts as the assignment
// in the Hub; with `writes.claims` on, it is queued as their GitHub
// assignment too, and letting it go unassigns them (docs/writes.md).

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, githubWrites, issueClaims, issueOffers, issues } from '../db/schema.js';
import { claimHolds, type IssueClaim, type IssueOffer } from '../domain/contribute.js';
import { iso } from '../state/pr-state-store.js';

export async function loadOffers(db: Db): Promise<IssueOffer[]> {
  const rows = await db.select().from(issueOffers).orderBy(asc(issueOffers.offeredAt), asc(issueOffers.number));
  return rows.map((r) => ({ number: r.number, login: r.login, by: r.offeredBy, at: iso(r.offeredAt) }));
}

export async function loadClaims(db: Db): Promise<IssueClaim[]> {
  const rows = await db.select().from(issueClaims).orderBy(asc(issueClaims.claimedAt), asc(issueClaims.number));
  return rows.map((r) => ({ number: r.number, login: r.login, at: iso(r.claimedAt), github: r.github ?? null }));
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

/** Withdraws an offer; false when there was none. A claim of it stays: it is ended by Release. */
export async function withdrawOffer(db: Db, number: number, login: string, by: string): Promise<boolean> {
  const who = login.toLowerCase();
  return db.transaction(async (tx) => {
    const gone = await tx
      .delete(issueOffers)
      .where(and(eq(issueOffers.number, number), eq(issueOffers.login, who)))
      .returning();
    if (!gone.length) return false;
    await tx.insert(accessLog).values({ by, text: `withdrew the offer of #${number} to ${login}` });
    return true;
  });
}

/**
 * `login` claims issue `number`: the first claim wins, as two at once
 * meet at the primary key. `mine` when it was theirs already, `taken` when
 * someone else's. `write`: queue their GitHub assignment with it.
 */
export async function claimIssue(
  db: Db,
  number: number,
  login: string,
  write = false,
): Promise<'claimed' | 'mine' | 'taken'> {
  return db.transaction(async (tx) => {
    const added = await tx
      .insert(issueClaims)
      .values({ number, login, github: write ? 'queued' : null })
      .onConflictDoNothing()
      .returning();
    if (added.length) {
      await tx.insert(accessLog).values({ by: login, text: `claimed #${number}` });
      if (write) await tx.insert(githubWrites).values({ kind: 'assign', number, login, askedBy: login });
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
    // Its assignment not made yet: never made. Made, or being made: undone after it.
    const cancelled = await tx
      .update(githubWrites)
      .set({ state: 'skipped', error: 'let go before it was made', doneAt: new Date().toISOString() })
      .where(and(eq(githubWrites.kind, 'assign'), eq(githubWrites.number, number), eq(githubWrites.state, 'queued')))
      .returning({ id: githubWrites.id });
    if (!cancelled.length && (gone.github === 'queued' || gone.github === 'assigned'))
      await tx.insert(githubWrites).values({ kind: 'unassign', number, login: gone.login, askedBy: by });
    return gone.login;
  });
}

/**
 * Forgets the offers and claims of issues closed or assigned on GitHub
 * since: done with, they would come back (with an old claim) once reopened
 * or unassigned. A claim holding against its issue's assignees (its
 * claimer assigned by the Hub, src/domain/contribute.ts claimHolds) is
 * kept, and the offers of its issue with it, for when it is let go. Only
 * what the issues table says, never an issue it lacks.
 */
export async function dropSpentOffers(db: Db, repoId: number): Promise<void> {
  const claims = await loadClaims(db);
  const offered = (await db.selectDistinct({ number: issueOffers.number }).from(issueOffers)).map((o) => o.number);
  const numbers = [...new Set([...claims.map((c) => c.number), ...offered])];
  if (!numbers.length) return;
  const rows = await db
    .select({ number: issues.number, state: issues.state, assignees: issues.assignees })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), inArray(issues.number, numbers)));
  const claimOf = new Map(claims.map((c) => [c.number, c]));
  const spentClaims: number[] = [];
  const spentOffers: number[] = [];
  for (const r of rows) {
    const claim = claimOf.get(r.number);
    const holds = !!claim && r.state !== 'closed' && claimHolds(r.assignees, claim);
    if (claim && !holds) spentClaims.push(r.number);
    if (r.state === 'closed' || (r.assignees.length > 0 && !holds)) spentOffers.push(r.number);
  }
  if (spentOffers.length) await db.delete(issueOffers).where(inArray(issueOffers.number, spentOffers));
  if (spentClaims.length) await db.delete(issueClaims).where(inArray(issueClaims.number, spentClaims));
}
