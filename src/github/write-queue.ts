// The write path's queue (docs/writes.md): every write to GitHub is a row
// of `github_writes` first, sent by one worker strictly in order (an
// unassign never overtakes the assign it undoes), and kept as the record of
// what the Hub wrote. A write GitHub refuses for good is `failed` at once;
// one it can't take now (no answer, a rate limit) waits and is tried again,
// five times at most.

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, issueClaims } from '../db/schema.js';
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

export type WriteState = 'queued' | 'sending' | 'done' | 'skipped' | 'failed';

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

/**
 * Takes the oldest queued write, when it is due, and makes it; null when
 * there is none or the oldest must wait (the next ones wait behind it).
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
      .where(eq(githubWrites.state, 'queued'))
      .orderBy(asc(githubWrites.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next || Date.parse(next.nextAt) > now.getTime()) return null;
    const [taken] = await tx
      .update(githubWrites)
      .set({ state: 'sending', attempts: sql`${githubWrites.attempts} + 1` })
      .where(eq(githubWrites.id, next.id))
      .returning();
    return taken as Row;
  });
  if (!row) return null;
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
    return { id: row.id, kind: row.kind, number: row.number, login: row.login, state };
  };
  /** The claim this write is about, if it is still theirs: its GitHub state follows the write's. */
  const markClaim = (tx: Pick<Db, 'update'>, github: 'assigned' | 'hub-only' | 'failed') =>
    tx
      .update(issueClaims)
      .set({ github })
      .where(and(eq(issueClaims.number, row.number), sql`lower(${issueClaims.login}) = ${row.login.toLowerCase()}`));

  try {
    if (row.kind === 'assign') {
      let issue: RestIssue | null = null;
      if (await writer.canAssign(row.login)) issue = await writer.assign(row.number, row.login);
      // GitHub drops an assignee it won't take, without an error.
      const took = issue?.assignees?.some((a: { login: string }) => same(a.login, row.login)) ?? false;
      await db.transaction(async (tx) => {
        if (issue) await storeIssueRest(tx, repoId, issue);
        await markClaim(tx, took ? 'assigned' : 'hub-only');
      });
      return took ? await settle('done') : await settle('skipped', { error: NOT_ASSIGNABLE });
    }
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
      return { id: row.id, kind: row.kind, number: row.number, login: row.login, state: 'queued' };
    }
    const status = (err as { status?: number }).status;
    const message = (err as Error).message ?? String(err);
    // Refused for good: no permission (the App's not accepted yet), no such issue, or not valid.
    const final = status === 401 || status === 403 || status === 404 || status === 410 || status === 422;
    if (final || row.attempts >= MAX_ATTEMPTS) {
      if (row.kind === 'assign') await markClaim(db, 'failed');
      return settle('failed', { error: status ? `${status}: ${message}` : message });
    }
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] as number;
    return settle('queued', { error: message, nextAt: new Date(now.getTime() + wait).toISOString() });
  }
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
    this.wakeUp?.();
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loop;
  }

  private async run() {
    await requeueSending(this.db);
    while (this.running) {
      let done: WriteOutcome | null = null;
      try {
        const repoId = await this.repoId();
        done = repoId === null ? null : await processWrite(this.db, this.writer, repoId);
        if (done) await this.onWritten(done);
      } catch (e) {
        this.log('GitHub write failed', e);
      }
      if (!done && this.running)
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.idleMs);
          this.wakeUp = () => {
            clearTimeout(t);
            resolve();
          };
        });
      this.wakeUp = null;
    }
  }
}
