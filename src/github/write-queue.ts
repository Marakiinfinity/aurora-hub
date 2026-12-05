// The write path's queue (docs/writes.md): every write to GitHub is a row
// of `github_writes` first, sent by one worker strictly in order (an
// unassign never overtakes the assign it undoes), and kept as the record of
// what the Hub wrote. A write GitHub refuses for good is `failed` at once;
// one it can't take now (no answer, a rate limit) waits and is tried again,
// five times at most.

import { and, asc, desc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, issueClaims, issues } from '../db/schema.js';
import { claimHolds } from '../domain/contribute.js';
import { iso } from '../state/pr-state-store.js';
import { storeIssueRest } from '../sync/repo-store.js';
import { GitHubRateLimitError } from './client.js';
import type { GitHubWriter, RestIssue, WriteKind } from './writes.js';

const MAX_ATTEMPTS = 5;
/** Waits before each try again of a write GitHub didn't answer. */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** Why GitHub won't assign someone yet: its own rule (docs/writes.md). */
export const NOT_ASSIGNABLE =
  'GitHub assigns only people with write access, organisation members, or someone who commented on the issue';

/** `cancelled`: never sent, nothing happened on GitHub (CANCELLED says why). */
export type WriteState = 'queued' | 'sending' | 'done' | 'skipped' | 'failed' | 'cancelled';

export interface WriteOutcome {
  id: number;
  kind: WriteKind;
  number: number;
  login: string;
  state: WriteState;
}

type Row = typeof githubWrites.$inferSelect;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** After a crash, a write left mid-way is tried again: GitHub takes an assign or unassign twice the same. */
export async function requeueSending(db: Db) {
  await db.update(githubWrites).set({ state: 'queued' }).where(eq(githubWrites.state, 'sending'));
}

/** GitHub's statuses that refuse a write for good: the App's permission, no such issue, not valid. */
const FINAL = /^(403|404|410|422)\b/;

/** Why a write was cancelled rather than made: nothing happened on GitHub, and the history leaves it out. */
export const CANCELLED = {
  letGo: 'let go before it was made',
  ended: 'the claim had ended',
  neverAssigned: 'the Hub had not assigned them',
  switchedOff: 'the writes were switched off',
} as const;

/**
 * Takes the oldest due write whose issue has no earlier write unsettled,
 * and makes it; null when there is none. An issue's writes go in order (an
 * unassign never overtakes its assign, even one left `sending`), and one
 * waiting to be tried again holds back only its own issue's.
 */
export async function processWrite(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  now: Date = new Date(),
): Promise<WriteOutcome | null> {
  const row = await db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.state, 'queued'),
          lte(githubWrites.nextAt, now.toISOString()),
          sql`not exists (select 1 from github_writes e where e.number = ${githubWrites.number} and e.id < ${githubWrites.id} and e.state in ('queued', 'sending'))`,
        ),
      )
      .orderBy(asc(githubWrites.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return null;
    const [taken] = await tx
      .update(githubWrites)
      .set({ state: 'sending', attempts: sql`${githubWrites.attempts} + 1` })
      .where(eq(githubWrites.id, next.id))
      .returning();
    return taken as Row;
  });
  if (!row) return null;
  const outcome = (state: WriteState): WriteOutcome => ({
    id: row.id,
    kind: row.kind,
    number: row.number,
    login: row.login,
    state,
  });
  const settle = async (state: WriteState, extra: { error?: string | null; nextAt?: string } = {}) => {
    await db
      .update(githubWrites)
      .set({
        state,
        error: extra.error ?? null,
        ...(extra.nextAt ? { nextAt: extra.nextAt } : {}),
        ...(state === 'queued' ? {} : { doneAt: now.toISOString() }),
      })
      .where(eq(githubWrites.id, row.id));
    return outcome(state);
  };
  /** Not sent: not a try either, so an unassign doesn't take it for one GitHub may have taken. */
  const cancel = async (why: string) => {
    await db
      .update(githubWrites)
      .set({ attempts: sql`${githubWrites.attempts} - 1` })
      .where(eq(githubWrites.id, row.id));
    return settle('cancelled', { error: why });
  };
  /**
   * The claim this write was made for, if it is still the one waiting for
   * it: a claim made again since (after a release) waits for its own write.
   */
  const theClaim = and(
    eq(issueClaims.number, row.number),
    sql`lower(${issueClaims.login}) = ${row.login.toLowerCase()}`,
    eq(issueClaims.github, 'queued'),
    lte(issueClaims.claimedAt, row.createdAt),
  );
  const markClaim = (tx: Pick<Db, 'update'>, github: 'assigned' | 'hub-only' | 'failed') =>
    tx.update(issueClaims).set({ github }).where(theClaim);

  try {
    if (row.kind === 'assign') {
      // Only for a claim still waiting for it, on an issue still open and free for them: GitHub wins.
      const [claim] = await db.select().from(issueClaims).where(theClaim);
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, row.number)));
      const free =
        !!claim &&
        !!held &&
        held.state === 'open' &&
        claimHolds(held.assignees, { number: row.number, login: claim.login, at: '', github: 'queued' });
      if (!free) return await cancel(CANCELLED.ended);

      let issue: RestIssue | null = null;
      if (await writer.canAssign(row.number, row.login)) issue = await writer.assign(row.number, row.login);
      // GitHub drops an assignee it won't take, without an error.
      const took = issue?.assignees?.some((a: { login: string }) => same(a.login, row.login)) ?? false;
      await db.transaction(async (tx) => {
        if (issue) await storeIssueRest(tx, repoId, issue);
        await markClaim(tx, took ? 'assigned' : 'hub-only');
      });
      return took ? await settle('done') : await settle('skipped', { error: NOT_ASSIGNABLE });
    }

    // Only someone the Hub may have assigned: its assign made, or tried and perhaps made before an error.
    const [assign] = await db
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.kind, 'assign'),
          eq(githubWrites.number, row.number),
          sql`lower(${githubWrites.login}) = ${row.login.toLowerCase()}`,
          lt(githubWrites.id, row.id),
        ),
      )
      .orderBy(desc(githubWrites.id))
      .limit(1);
    const mayHave =
      !!assign &&
      (assign.state === 'done' ||
        (assign.attempts > 0 &&
          (assign.state === 'cancelled' || assign.state === 'failed') &&
          !FINAL.test(assign.error ?? '')));
    if (!mayHave) return await cancel(CANCELLED.neverAssigned);
    const issue = await writer.unassign(row.number, row.login);
    await storeIssueRest(db, repoId, issue);
    return await settle('done');
  } catch (err) {
    if (err instanceof GitHubRateLimitError) {
      // GitHub said when: not a try lost.
      await db
        .update(githubWrites)
        .set({
          state: 'queued',
          error: err.message,
          nextAt: err.until.toISOString(),
          attempts: sql`${githubWrites.attempts} - 1`,
        })
        .where(eq(githubWrites.id, row.id));
      return outcome('queued');
    }
    const status = (err as { status?: number }).status;
    const message = (err as Error).message ?? String(err);
    const error = status ? `${status}: ${message}` : message;
    if (FINAL.test(error) || row.attempts >= MAX_ATTEMPTS) {
      if (row.kind === 'assign') await markClaim(db, 'failed');
      return settle('failed', { error });
    }
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] as number;
    return settle('queued', { error, nextAt: new Date(now.getTime() + wait).toISOString() });
  }
}

/**
 * With the writes switched off, what was queued is never sent: weeks later
 * it could undo what someone did on GitHub since. Its claims are the Hub's
 * alone, as any claim with the switch off.
 */
export async function abandonQueued(db: Db, now: Date = new Date()) {
  await db
    .update(githubWrites)
    .set({ state: 'cancelled', error: CANCELLED.switchedOff, doneAt: now.toISOString() })
    .where(inArray(githubWrites.state, ['queued', 'sending']));
  await db.update(issueClaims).set({ github: null }).where(eq(issueClaims.github, 'queued'));
}

/** A settled write, as the Team page's history lists it. */
export interface WriteLine {
  at: string;
  by: string;
  text: string;
  state: 'done' | 'skipped' | 'failed';
  number: number;
}

const WORDS: Record<WriteKind, [string, string]> = {
  assign: ['assigned', 'to'],
  unassign: ['unassigned', 'from'],
};

/** The latest settled writes, newest first: what the Hub wrote on GitHub, at whose asking. */
export async function loadWriteLog(db: Db, limit = 20): Promise<WriteLine[]> {
  const rows = await db
    .select()
    .from(githubWrites)
    .where(inArray(githubWrites.state, ['done', 'skipped', 'failed']))
    .orderBy(desc(githubWrites.doneAt), desc(githubWrites.id))
    .limit(limit);
  return rows.map((r) => {
    const [verb, prep] = WORDS[r.kind];
    // Said by whom asked: "pm got Carla unassigned from #10", "Carla got themselves assigned to #10".
    const what = `${same(r.login, r.askedBy) ? 'themselves' : r.login} ${verb} ${prep} #${r.number} on GitHub`;
    const text =
      r.state === 'done'
        ? `got ${what}`
        : r.state === 'skipped'
          ? `couldn't get ${what}: ${r.error}`
          : `couldn't get ${what} (${r.error})`;
    return {
      at: iso(r.doneAt ?? r.createdAt),
      by: r.askedBy,
      text,
      state: r.state as WriteLine['state'],
      number: r.number,
    };
  });
}

/** Sends the queue's writes one at a time, waking when one is queued; idle otherwise. */
export class WriteWorker {
  private running = false;
  private wakeUp: (() => void) | null = null;
  /** A wake-up that came while a write was being made: no wait before the next. */
  private woken = false;
  private loop: Promise<void> | null = null;

  constructor(
    private db: Db,
    private writer: GitHubWriter,
    private repoId: () => Promise<number | null>,
    private onWritten: (o: WriteOutcome) => Promise<void> | void = () => {},
    private log: (msg: string, err?: unknown) => void = () => {},
    private idleMs = 15_000,
  ) {}

  start() {
    this.running = true;
    this.loop = this.run();
  }

  wake() {
    this.woken = true;
    this.wakeUp?.();
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loop;
  }

  private async run() {
    let requeue = true;
    while (this.running) {
      let done: WriteOutcome | null = null;
      try {
        // At start, and after a failure mid-write: a write left `sending` goes back to the queue,
        // and holds its issue's later ones until it is made.
        if (requeue) await requeueSending(this.db);
        requeue = false;
        const repoId = await this.repoId();
        done = repoId === null ? null : await processWrite(this.db, this.writer, repoId);
        if (done) await this.onWritten(done);
      } catch (e) {
        requeue = true;
        this.log('GitHub write failed', e);
      }
      if (!done && this.running && !this.woken)
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.idleMs);
          this.wakeUp = () => {
            clearTimeout(t);
            resolve();
          };
        });
      this.wakeUp = null;
      this.woken = false;
    }
  }
}
