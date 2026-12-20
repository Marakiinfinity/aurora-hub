// The planners' offers and the contributors' claims of them (the
// contributor view, src/domain/contribute.ts). Both go in the Access history
// (who, what, when), which only the planners read: an offer widens what
// someone sees, a claim takes an issue from everyone else's offers, and the
// Priorities history is read by everyone. A claim counts as the assignment
// in the Hub; with `writes.claims` on, it is queued as their GitHub
// assignment too, and letting it go unassigns them; with `writes.status`
// on, it moves the issue to In progress on the board, and letting it go
// back to Todo (docs/writes.md). Someone who let the Hub comment as them
// (Settings) and whom GitHub can't assign yet says "I'm taking this one."
// on the issue first, as GitHub asks of an outside contributor.

import { and, asc, desc, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, githubWrites, issueClaims, issueOffers, issues, userGrants, users } from '../db/schema.js';
import {
  CLAIM_NOTE,
  claimHolds,
  IN_PROGRESS,
  type IssueClaim,
  type IssueOffer,
  OFFER_STATUS,
} from '../domain/contribute.js';
import { CANCELLED, mayHaveBeenMade } from '../github/write-queue.js';

/** What a claim or its release writes on GitHub (docs/writes.md): the kinds switched on. */
export interface ClaimWrites {
  /** The claimer's assignment, and its undoing. */
  claims?: boolean;
  /** The board's Status: In progress on a claim, Todo once let go. */
  status?: boolean;
  /** A claimer's "I'm taking this one." as them, with their leave (the Hub keeps them: src/auth/user-grants.ts). */
  asPerson?: boolean;
}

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
 * someone else's. `writes`: queue their GitHub assignment with it, then the
 * issue's move to In progress (in that order: the Status follows the
 * assignment, as the Viewer's procedure takes an issue). With their leave
 * to comment as them, their "I'm taking this one." goes first: sent only if
 * GitHub can't assign them without it.
 */
export async function claimIssue(
  db: Db,
  number: number,
  login: string,
  writes: ClaimWrites = {},
): Promise<'claimed' | 'mine' | 'taken'> {
  return db.transaction(async (tx) => {
    const added = await tx
      .insert(issueClaims)
      .values({ number, login, github: writes.claims ? 'queued' : null })
      .onConflictDoNothing()
      .returning();
    if (added.length) {
      await tx.insert(accessLog).values({ by: login, text: `claimed #${number}` });
      if (writes.claims) {
        if (writes.asPerson && (await hasGrant(tx, login)))
          await tx
            .insert(githubWrites)
            .values({ kind: 'comment', number, login, askedBy: login, asLogin: login, value: CLAIM_NOTE });
        await tx.insert(githubWrites).values({ kind: 'assign', number, login, askedBy: login });
      }
      if (writes.status)
        await tx.insert(githubWrites).values({ kind: 'status', number, login, askedBy: login, value: IN_PROGRESS });
      return 'claimed';
    }
    const [held] = await tx.select().from(issueClaims).where(eq(issueClaims.number, number));
    return held && held.login.toLowerCase() === login.toLowerCase() ? 'mine' : 'taken';
  });
}

/** Whether `login` let the Hub comment as them: the account that signed in last with that login (UserGrants.holder). */
async function hasGrant(tx: Pick<Db, 'select'>, login: string): Promise<boolean> {
  const [u] = await tx
    .select({ granted: userGrants.userId })
    .from(users)
    .leftJoin(userGrants, eq(users.githubId, userGrants.userId))
    .where(sql`lower(${users.login}) = ${login.toLowerCase()}`)
    .orderBy(desc(users.lastSignInAt))
    .limit(1);
  return u?.granted != null;
}

/**
 * `login` just let the Hub comment as them: their claims GitHub couldn't
 * assign (`hub-only`) are tried again, their comment first. The number of
 * claims queued again.
 */
export async function retryHubOnlyClaims(db: Db, login: string): Promise<number> {
  return db.transaction(async (tx) => {
    if (!(await hasGrant(tx, login))) return 0;
    const again = await tx
      .update(issueClaims)
      .set({ github: 'queued' })
      .where(and(sql`lower(${issueClaims.login}) = ${login.toLowerCase()}`, eq(issueClaims.github, 'hub-only')))
      .returning();
    for (const c of again) {
      await tx.insert(githubWrites).values({
        kind: 'comment',
        number: c.number,
        login: c.login,
        askedBy: c.login,
        asLogin: c.login,
        value: CLAIM_NOTE,
      });
      await tx.insert(githubWrites).values({ kind: 'assign', number: c.number, login: c.login, askedBy: c.login });
    }
    return again.length;
  });
}

/**
 * Lets a claim go, so the issue is offered again: by its claimer, or by a
 * planner (`anyone`) for whoever holds it. The claimer's login, or null when
 * there was nothing for them to let go. `writes`: undo on GitHub what the
 * claim wrote there, its assignment then its Status (Todo); `note`, when
 * that writes anything, is posted on the issue first, as the Hub (a quiet
 * claim's release), and `why` is the history's line; `whose` and
 * `claimedBy`: only if it is still that claim, theirs and made then.
 */
export async function releaseClaim(
  db: Db,
  number: number,
  by: string,
  anyone: boolean,
  writes: ClaimWrites & {
    note?: string;
    why?: string;
    whose?: string;
    claimedBy?: string;
    /** Its own claimer's let-go: its writes wait this long for an Undo (undoRelease). */
    holdMs?: number;
  } = {},
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const holder = writes.whose ?? (anyone ? null : by);
    // An instant read to the millisecond: the claim made then, not one made again since.
    const madeBy = writes.claimedBy
      ? lte(issueClaims.claimedAt, new Date(Date.parse(writes.claimedBy) + 1).toISOString())
      : undefined;
    const [gone] = await tx
      .delete(issueClaims)
      .where(
        and(
          eq(issueClaims.number, number),
          holder ? sql`lower(${issueClaims.login}) = ${holder.toLowerCase()}` : undefined,
          madeBy,
        ),
      )
      .returning();
    if (!gone) return null;
    const own = gone.login.toLowerCase() === by.toLowerCase();
    await tx.insert(accessLog).values({
      by,
      text: writes.why ?? (own ? `let #${number} go` : `released ${gone.login}'s claim of #${number}`),
    });
    const theirs = (kind: 'assign' | 'status' | 'comment') =>
      and(
        eq(githubWrites.kind, kind),
        eq(githubWrites.number, number),
        sql`lower(${githubWrites.login}) = ${gone.login.toLowerCase()}`,
      );
    const at = new Date();
    const now = at.toISOString();
    // Its assignment not sent yet: never sent.
    const [cancelled] = await tx
      .update(githubWrites)
      .set({ state: 'cancelled', error: CANCELLED.letGo, doneAt: now })
      .where(and(theirs('assign'), eq(githubWrites.state, 'queued')))
      .returning({ id: githubWrites.id, attempts: githubWrites.attempts });
    // Their "I'm taking this one." not sent yet: never sent.
    const notes = await tx
      .update(githubWrites)
      .set({ state: 'cancelled', error: CANCELLED.letGo, doneAt: now })
      .where(and(theirs('comment'), sql`${githubWrites.asLogin} is not null`, eq(githubWrites.state, 'queued')))
      .returning({ id: githubWrites.id });
    const requeue = [...notes.map((n) => n.id), ...(cancelled ? [cancelled.id] : [])];
    // Made, being made, or tried (GitHub may have taken it before an error): undone after it. The
    // worker sends it only if the Hub may have assigned them (src/github/write-queue.ts).
    const tried = !cancelled || cancelled.attempts > 0;
    const unassign =
      !!writes.claims && tried && (gone.github === 'queued' || gone.github === 'assigned' || gone.github === 'failed');
    // This claim's In progress: not sent yet, never sent. Back to Todo only after one the Hub may have
    // made (never a Status a person set), and the worker moves it only from In progress, once nobody
    // holds the issue.
    const [moved] = await tx
      .select()
      .from(githubWrites)
      .where(
        and(theirs('status'), eq(githubWrites.value, IN_PROGRESS), gte(githubWrites.createdAt, iso(gone.claimedAt))),
      )
      .orderBy(desc(githubWrites.id))
      .limit(1);
    if (moved?.state === 'queued') {
      await tx
        .update(githubWrites)
        .set({ state: 'cancelled', error: CANCELLED.letGo, doneAt: now })
        .where(eq(githubWrites.id, moved.id));
      requeue.push(moved.id);
    }
    const toTodo = !!writes.status && !!moved && mayHaveBeenMade(moved);
    // The note says why, before what it explains.
    if (writes.note && (unassign || toTodo))
      await tx
        .insert(githubWrites)
        .values({ kind: 'comment', number, login: gone.login, askedBy: by, value: writes.note });
    // Its own claimer's: held for their Undo, which puts the claim back as it was.
    const held =
      writes.holdMs && own
        ? {
            nextAt: new Date(at.getTime() + writes.holdMs).toISOString(),
            restores: { claimedAt: iso(gone.claimedAt), github: gone.github, requeue: requeue.sort((x, y) => x - y) },
          }
        : {};
    if (unassign)
      await tx.insert(githubWrites).values({ kind: 'unassign', number, login: gone.login, askedBy: by, ...held });
    if (toTodo)
      await tx
        .insert(githubWrites)
        .values({ kind: 'status', number, login: gone.login, askedBy: by, value: OFFER_STATUS, ...held });
    return gone.login;
  });
}

/**
 * Undoes `login`'s own let-go of #`number` while its writes are still held
 * (releaseClaim's `holdMs`): the claim is back as it was, its held writes are
 * never sent, and what the release cancelled is queued again; nothing new
 * goes to GitHub. `undone`; `taken` when someone claimed it meanwhile (the
 * release stands); null when no release of theirs is held (claim it anew).
 */
export async function undoRelease(
  db: Db,
  number: number,
  login: string,
  now: Date = new Date(),
): Promise<'undone' | 'taken' | null> {
  return db.transaction(async (tx) => {
    const l = login.toLowerCase();
    const held = await tx
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.number, number),
          eq(githubWrites.state, 'queued'),
          sql`lower(${githubWrites.login}) = ${l}`,
          sql`lower(${githubWrites.askedBy}) = ${l}`,
          sql`${githubWrites.restores} is not null`,
          gt(githubWrites.nextAt, now.toISOString()),
        ),
      )
      .orderBy(asc(githubWrites.id))
      .for('update');
    const first = held[0];
    const restores = first?.restores;
    // One of them tried and queued again (a retry's wait) may have been made on GitHub: no undo.
    if (!first || !restores || held.some((w) => w.attempts > 0)) return null;
    const back = await tx
      .insert(issueClaims)
      .values({ number, login: first.login, claimedAt: restores.claimedAt, github: restores.github })
      .onConflictDoNothing()
      .returning();
    if (!back.length) {
      // Claimed again meanwhile by them (Start): theirs already, the let-go goes before it.
      const [holder] = await tx
        .select({ login: issueClaims.login })
        .from(issueClaims)
        .where(eq(issueClaims.number, number));
      return holder?.login.toLowerCase() === l ? null : 'taken';
    }
    await tx
      .update(githubWrites)
      .set({ state: 'cancelled', error: CANCELLED.undone, doneAt: now.toISOString() })
      .where(
        inArray(
          githubWrites.id,
          held.map((w) => w.id),
        ),
      );
    // What the let-go cancelled unsent goes again, the same writes: their ids (a comment's marker), their
    // tries and their order kept. An assignment among them left its claim `queued` (restores.github).
    if (restores.requeue.length)
      await tx
        .update(githubWrites)
        .set({ state: 'queued', error: null, doneAt: null })
        .where(
          and(
            inArray(githubWrites.id, restores.requeue),
            eq(githubWrites.state, 'cancelled'),
            eq(githubWrites.error, CANCELLED.letGo),
          ),
        );
    await tx.insert(accessLog).values({ by: first.login, text: `took #${number} back` });
    return 'undone';
  });
}

/**
 * Forgets the offers and claims of issues closed or assigned on GitHub
 * since: done with, they would come back (with an old claim) once reopened
 * or unassigned. A claim holding against its issue's assignees (its
 * claimer assigned by the Hub, src/domain/contribute.ts claimHolds) is
 * kept, and the offers of its issue with it, for when it is let go; so are
 * the offers of an issue whose only assignee the Hub is about to unassign
 * (a claim let go). A spent claim's assignment not sent yet is never sent.
 * Only what the issues table says, never an issue it lacks.
 */
export async function dropSpentOffers(db: Db, repoId: number): Promise<void> {
  const claims = await loadClaims(db);
  const leaving = await db
    .select({ number: githubWrites.number, login: githubWrites.login })
    .from(githubWrites)
    .where(and(eq(githubWrites.kind, 'unassign'), inArray(githubWrites.state, ['queued', 'sending'])));
  const offered = (await db.selectDistinct({ number: issueOffers.number }).from(issueOffers)).map((o) => o.number);
  const numbers = [...new Set([...claims.map((c) => c.number), ...offered])];
  if (!numbers.length) return;
  const rows = await db
    .select({ number: issues.number, state: issues.state, assignees: issues.assignees })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), inArray(issues.number, numbers)));
  const claimOf = new Map(claims.map((c) => [c.number, c]));
  const spentClaims: IssueClaim[] = [];
  const spentOffers: number[] = [];
  for (const r of rows) {
    const claim = claimOf.get(r.number);
    const holds = !!claim && r.state !== 'closed' && claimHolds(r.assignees, claim);
    if (claim && !holds) spentClaims.push(claim);
    const unassigning =
      r.assignees.length === 1 &&
      leaving.some((l) => l.number === r.number && l.login.toLowerCase() === (r.assignees[0] as string).toLowerCase());
    if (r.state === 'closed' || (r.assignees.length > 0 && !holds && !unassigning)) spentOffers.push(r.number);
  }
  if (spentOffers.length) await db.delete(issueOffers).where(inArray(issueOffers.number, spentOffers));
  for (const c of spentClaims)
    await db.transaction(async (tx) => {
      // By its claimer: a claim made since the read is another's, not spent.
      const who = sql`lower(${issueClaims.login}) = ${c.login.toLowerCase()}`;
      await tx.delete(issueClaims).where(and(eq(issueClaims.number, c.number), who));
      await tx
        .update(githubWrites)
        .set({ state: 'cancelled', error: CANCELLED.ended, doneAt: new Date().toISOString() })
        .where(
          and(
            eq(githubWrites.kind, 'assign'),
            eq(githubWrites.number, c.number),
            sql`lower(${githubWrites.login}) = ${c.login.toLowerCase()}`,
            eq(githubWrites.state, 'queued'),
          ),
        );
    });
}
