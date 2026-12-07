// The write path's queue (docs/writes.md): every write to GitHub is a row
// of `github_writes` first, sent by one worker strictly in order (an
// unassign never overtakes the assign it undoes, nor a Status the one
// before it), and kept as the record of what the Hub wrote. A write GitHub
// refuses for good is `failed` at once; one it can't take now (no answer,
// a rate limit) waits and is tried again, five times at most. Each is
// checked again just before it is sent: what happened since may have made
// it wrong, and then it is `cancelled`, never sent.

import { and, asc, desc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, issueClaims, issues } from '../db/schema.js';
import { claimHolds, IN_PROGRESS, OFFER_STATUS } from '../domain/contribute.js';
import { iso } from '../state/pr-state-store.js';
import { storeIssueRest } from '../sync/repo-store.js';
import { GitHubRateLimitError } from './client.js';
import { type GitHubWriter, type RestIssue, WRITE_KINDS, type WriteKind } from './writes.js';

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

/** Who asks for the Hub's own writes (a quiet claim's release): `askedBy`. */
export const HUB = 'aurora-hub';
/** The board the Hub reads when none is configured: tests and the scratch servers. */
const DEFAULT_PROJECT = 'Aurora Team Planning';

/**
 * After a crash, a write left mid-way is tried again: GitHub takes an
 * assign, an unassign or a Status twice the same, and a comment is looked
 * for before it is posted again.
 */
export async function requeueSending(db: Db) {
  await db.update(githubWrites).set({ state: 'queued' }).where(eq(githubWrites.state, 'sending'));
}

/** GitHub's statuses that refuse a write for good: the App's permission, no such issue, not valid. */
const FINAL = /^(403|404|410|422)\b/;

/**
 * Whether GitHub may have taken a write: made, being made, or tried before
 * an error that wasn't a refusal (the answer lost). What it did may need
 * undoing then: an assignment, an In progress.
 */
export function mayHaveBeenMade(w: Pick<Row, 'state' | 'attempts' | 'error'>): boolean {
  if (w.state === 'done' || w.state === 'sending') return true;
  return w.attempts > 0 && w.state !== 'skipped' && !FINAL.test(w.error ?? '');
}

/** Why a write was cancelled rather than made: nothing happened on GitHub, and the history leaves it out. */
export const CANCELLED = {
  letGo: 'let go before it was made',
  ended: 'the claim had ended',
  neverAssigned: 'the Hub had not assigned them',
  switchedOff: 'the writes were switched off',
  taken: 'someone has it now',
  offBoard: 'the issue is not on the board',
  moved: 'its Status had moved since',
  notMoved: 'the Hub had not moved it',
} as const;

/** The board Status a `status` write moves from, by the one it moves to: the Hub never moves another (never out of Triage). */
const MOVES_FROM: Record<string, string> = { [IN_PROGRESS]: OFFER_STATUS, [OFFER_STATUS]: IN_PROGRESS };

/** The hidden line that finds a comment already posted, when a write left mid-way is sent again. */
export const commentMarker = (id: number) => `<!-- aurora-hub write ${id} -->`;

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
  project: string = DEFAULT_PROJECT,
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
  const settle = async (state: WriteState, extra: { error?: string | null; nextAt?: string; url?: string } = {}) => {
    await db
      .update(githubWrites)
      .set({
        state,
        error: extra.error ?? null,
        ...(extra.url ? { url: extra.url } : {}),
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
    if (row.kind === 'status')
      return await moveStatus(db, writer, repoId, project, row, now, (s, error) => settle(s, { error }), cancel);
    if (row.kind === 'comment') {
      // It says the issue is free for someone to take: not once it is closed, claimed or assigned since
      // (its claimer, about to be unassigned after it, aside).
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, row.number)));
      const [claim] = await db.select().from(issueClaims).where(eq(issueClaims.number, row.number));
      if (held?.state !== 'open') return await cancel(CANCELLED.ended);
      if (claim || held.assignees.some((a) => !same(a, row.login))) return await cancel(CANCELLED.taken);
      // Posted already, by a try a crash or a lost answer cut short: not twice. GitHub's clock filters
      // `since`: an hour's margin for ours.
      const marker = commentMarker(row.id);
      const since = new Date(Date.parse(iso(row.createdAt)) - 3_600_000).toISOString();
      const posted = row.attempts > 1 ? await writer.findComment(row.number, marker, since) : null;
      const url = posted ?? (await writer.comment(row.number, `${row.value ?? ''}\n\n${marker}`));
      return await settle('done', { url });
    }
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
    if (!assign || !mayHaveBeenMade(assign)) return await cancel(CANCELLED.neverAssigned);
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
 * Moves the issue's board Status, if what it moves from still holds: In
 * progress for a claim still holding, from Todo; back to Todo once nobody
 * holds it (no claim, no assignee), from In progress. The board is read
 * from GitHub just before: someone may have moved it since, and the Hub
 * never moves it from anything else.
 */
async function moveStatus(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  project: string,
  row: Row,
  now: Date,
  settle: (state: WriteState, error?: string) => Promise<WriteOutcome>,
  cancel: (why: string) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  const to = row.value ?? '';
  const from = MOVES_FROM[to];
  if (!from) return settle('failed', `the Hub moves no issue to "${to}"`);
  const [held] = await db
    .select({ state: issues.state, assignees: issues.assignees })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.number, row.number)));
  const [claim] = await db.select().from(issueClaims).where(eq(issueClaims.number, row.number));
  if (held?.state !== 'open') return cancel(CANCELLED.ended);
  if (to === IN_PROGRESS) {
    const holds =
      !!claim &&
      same(claim.login, row.login) &&
      claimHolds(held.assignees, { number: row.number, login: claim.login, at: '', github: claim.github });
    if (!holds) return cancel(CANCELLED.ended);
  } else {
    if (claim || held.assignees.length) return cancel(CANCELLED.taken);
    // Only what the Hub moved: their In progress, made or perhaps made. Never one a person set.
    const [moved] = await db
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.kind, 'status'),
          eq(githubWrites.value, IN_PROGRESS),
          eq(githubWrites.number, row.number),
          sql`lower(${githubWrites.login}) = ${row.login.toLowerCase()}`,
          lt(githubWrites.id, row.id),
        ),
      )
      .orderBy(desc(githubWrites.id))
      .limit(1);
    if (!moved || !mayHaveBeenMade(moved)) return cancel(CANCELLED.notMoved);
  }

  const item = await writer.boardItem(row.number, project);
  if (!item) return cancel(CANCELLED.offBoard);
  if (item.status !== from) return cancel(CANCELLED.moved);
  await writer.setStatus(item, to);
  // As the webhook will have it: the Hub shows the move before it comes back.
  await db
    .update(issues)
    .set({ boardStatus: to, statusSince: now.toISOString() })
    .where(and(eq(issues.repoId, repoId), eq(issues.number, row.number)));
  return settle('done');
}

/**
 * The kinds each switch turns on (docs/writes.md). `claims`: the
 * assignment, its undoing, and the comment on a quiet claim's release;
 * `status`: the board's Status.
 */
export const SWITCHED: Record<'claims' | 'status', WriteKind[]> = {
  claims: ['assign', 'unassign', 'comment'],
  status: ['status'],
};

/**
 * A kind switched off never sends what was queued for it: weeks later it
 * could undo what someone did on GitHub since. With the claims off, a
 * claim waiting for its assignment is the Hub's alone, as any claim then.
 */
export async function abandonQueued(db: Db, on: WriteKind[] = [], now: Date = new Date()) {
  const off = WRITE_KINDS.filter((k) => !on.includes(k));
  if (!off.length) return;
  await db
    .update(githubWrites)
    .set({ state: 'cancelled', error: CANCELLED.switchedOff, doneAt: now.toISOString() })
    .where(and(inArray(githubWrites.state, ['queued', 'sending']), inArray(githubWrites.kind, off)));
  if (off.includes('assign'))
    await db.update(issueClaims).set({ github: null }).where(eq(issueClaims.github, 'queued'));
}

/** A settled write, as the Team page's history lists it. */
export interface WriteLine {
  at: string;
  by: string;
  text: string;
  state: 'done' | 'skipped' | 'failed';
  number: number;
  /** What it made on GitHub, when it has a page of its own: a comment. */
  url: string | null;
}

/** What a write did, from the asker's side: "got Carla unassigned from #10 on GitHub". */
function whatOf(r: Row): string {
  const who = same(r.login, r.askedBy) ? 'themselves' : r.login;
  if (r.kind === 'assign') return `${who} assigned to #${r.number} on GitHub`;
  if (r.kind === 'unassign') return `${who} unassigned from #${r.number} on GitHub`;
  if (r.kind === 'status') return `#${r.number} moved to ${r.value} on the board`;
  return `a comment posted on #${r.number} on GitHub`;
}

/** The latest settled writes, newest first: what the Hub wrote on GitHub, at whose asking. */
export async function loadWriteLog(db: Db, limit = 20): Promise<WriteLine[]> {
  const rows = await db
    .select()
    .from(githubWrites)
    .where(inArray(githubWrites.state, ['done', 'skipped', 'failed']))
    .orderBy(desc(githubWrites.doneAt), desc(githubWrites.id))
    .limit(limit);
  return rows.map((r) => {
    // Said by whom asked: "pm got Carla unassigned from #10", "Carla got themselves assigned to #10".
    const what = whatOf(r);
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
      url: r.url ?? null,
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
    private project = DEFAULT_PROJECT,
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
        done = repoId === null ? null : await processWrite(this.db, this.writer, repoId, new Date(), this.project);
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
