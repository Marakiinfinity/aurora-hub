// The write path's queue (docs/writes.md): every write to GitHub is a row
// of `github_writes` first, sent by one worker strictly in order (an
// unassign never overtakes the assign it undoes), and kept as the record of
// what the Hub wrote. A write GitHub refuses for good is `failed` at once;
// one it can't take now (no answer, a rate limit) waits and is tried again,
// five times at most.

import { and, asc, desc, eq, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { featureIdeas, githubWrites, ideaVotes, issueClaims, issues } from '../db/schema.js';
import { claimHolds } from '../domain/contribute.js';
import { issueOf, scoreOf } from '../domain/ideas.js';
import { loadThreshold } from '../ideas/store.js';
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

/** What an idea's issue needs from the configuration. */
export interface IdeaIssues {
  url: (id: number) => string | null;
  issueType: string | null;
}

/** Why an idea's issue isn't opened: none of its areas is a label of the repository (the Hub never creates one). */
export const NO_AREA_LABEL = 'none of its areas is a label of the repository: edit the configured areas';

/** `cancelled`: never sent, nothing happened on GitHub (CANCELLED says why). */
export type WriteState = 'queued' | 'sending' | 'done' | 'skipped' | 'failed' | 'cancelled';

export interface WriteOutcome {
  id: number;
  kind: WriteKind;
  /** Null for an issue GitHub didn't open. */
  number: number | null;
  login: string;
  state: WriteState;
}

type Row = typeof githubWrites.$inferSelect;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** After a crash, a write left mid-way is tried again: GitHub takes an assign or unassign twice the same. */
export async function requeueSending(db: Db, now: Date = new Date()) {
  // But an issue: GitHub may have opened it before the crash, and a second try would open another.
  await interruptOpening(db, now);
  await db.update(githubWrites).set({ state: 'queued' }).where(eq(githubWrites.state, 'sending'));
}

/** Why an idea's issue left mid-way is not sent again by itself: a planner looks first, then tries again. */
export const INTERRUPTED = 'interrupted while opening it: check GitHub before trying again';

async function interruptOpening(db: Db, now: Date) {
  await db
    .update(githubWrites)
    .set({ state: 'failed', error: INTERRUPTED, doneAt: now.toISOString() })
    .where(and(eq(githubWrites.state, 'sending'), eq(githubWrites.kind, 'open-issue')));
}

/** GitHub's statuses that refuse a write for good: the App's permission, no such issue, not valid. */
const FINAL = /^(403|404|410|422)\b/;

/** Why a write was cancelled rather than made: nothing happened on GitHub, and the history leaves it out. */
export const CANCELLED = {
  letGo: 'let go before it was made',
  ended: 'the claim had ended',
  neverAssigned: 'the Hub had not assigned them',
  switchedOff: 'the writes were switched off',
  ideaGone: 'the idea was no longer waiting for its issue',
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
  /** An idea's address in the Hub, and the issue type its issue gets (hub.config.yaml `ideas`). */
  ideas: IdeaIssues = { url: () => null, issueType: null },
): Promise<WriteOutcome | null> {
  const row = await db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.state, 'queued'),
          lte(githubWrites.nextAt, now.toISOString()),
          sql`not exists (select 1 from github_writes e where (e.number = ${githubWrites.number} or e.idea_id = ${githubWrites.ideaId}) and e.id < ${githubWrites.id} and e.state in ('queued', 'sending'))`,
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
  const number = row.number ?? 0;
  const theClaim = and(
    eq(issueClaims.number, number),
    sql`lower(${issueClaims.login}) = ${row.login.toLowerCase()}`,
    eq(issueClaims.github, 'queued'),
    lte(issueClaims.claimedAt, row.createdAt),
  );
  const markClaim = (tx: Pick<Db, 'update'>, github: 'assigned' | 'hub-only' | 'failed') =>
    tx.update(issueClaims).set({ github }).where(theClaim);

  /** An approved idea's feature request issue: opened once, its number kept on the write and the idea. */
  const openIdeaIssue = async () => {
    const [idea] = await db
      .select()
      .from(featureIdeas)
      .where(eq(featureIdeas.id, row.ideaId ?? 0));
    if (idea?.state !== 'approved' || idea.issueNumber) return cancel(CANCELLED.ideaGone);
    const votes = await db.select({ v: ideaVotes.value }).from(ideaVotes).where(eq(ideaVotes.ideaId, idea.id));
    const draft = issueOf(idea, scoreOf(votes.map((v) => v.v)), await loadThreshold(db), ideas.url(idea.id));
    // Only labels the repository has: GitHub would create the others.
    const labels: string[] = [];
    for (const l of draft.labels) if (await writer.labelExists(l)) labels.push(l);
    if (!labels.length) return settle('failed', { error: NO_AREA_LABEL });
    const issue = await writer.openIssue({ ...draft, labels, type: ideas.issueType });
    // The link first, alone: an error after it (storing the issue, settling) must never leave
    // an issue on GitHub that the idea doesn't know, for a Try again to open twice.
    await db.transaction(async (tx) => {
      await tx
        .update(githubWrites)
        .set({ number: issue.number, state: 'done', error: null, doneAt: now.toISOString() })
        .where(eq(githubWrites.id, row.id));
      await tx
        .update(featureIdeas)
        .set({ state: 'issued', issueNumber: issue.number, updatedAt: sql`now()` })
        .where(eq(featureIdeas.id, idea.id));
    });
    // The webhook brings it too: a failure here only waits for it.
    await storeIssueRest(db, repoId, issue).catch(() => undefined);
    return { ...outcome('done'), number: issue.number as number };
  };

  try {
    if (row.kind === 'open-issue') return await openIdeaIssue();
    if (row.kind === 'assign') {
      // Only for a claim still waiting for it, on an issue still open and free for them: GitHub wins.
      const [claim] = await db.select().from(issueClaims).where(theClaim);
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
      const free =
        !!claim &&
        !!held &&
        held.state === 'open' &&
        claimHolds(held.assignees, { number, login: claim.login, at: '', github: 'queued' });
      if (!free) return await cancel(CANCELLED.ended);

      let issue: RestIssue | null = null;
      if (await writer.canAssign(number, row.login)) issue = await writer.assign(number, row.login);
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
          eq(githubWrites.number, number),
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
    const issue = await writer.unassign(number, row.login);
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
    // GitHub may have opened an issue it didn't answer for: never opened twice by a try again,
    // a planner's Try again is for after they looked (docs/ideas.md).
    if (FINAL.test(error) || row.attempts >= MAX_ATTEMPTS || row.kind === 'open-issue') {
      if (row.kind === 'assign') await markClaim(db, 'failed');
      return settle('failed', { error });
    }
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] as number;
    return settle('queued', { error, nextAt: new Date(now.getTime() + wait).toISOString() });
  }
}

/**
 * With a kind's writes switched off, what was queued of it is never sent:
 * weeks later it could undo what someone did on GitHub since. Claims
 * waiting for theirs are the Hub's alone, as any claim with the switch off;
 * an approved idea waits for the switch (src/ideas/store.ts queueApproved).
 */
export async function abandonQueued(
  db: Db,
  now: Date = new Date(),
  kinds: readonly WriteKind[] = ['assign', 'unassign', 'open-issue'],
) {
  if (!kinds.length) return;
  // An issue left mid-way may be on GitHub: failed, for a planner to check, never queued again by itself.
  if (kinds.includes('open-issue')) await interruptOpening(db, now);
  await db
    .update(githubWrites)
    .set({ state: 'cancelled', error: CANCELLED.switchedOff, doneAt: now.toISOString() })
    .where(and(inArray(githubWrites.state, ['queued', 'sending']), inArray(githubWrites.kind, [...kinds])));
  if (kinds.includes('assign'))
    await db.update(issueClaims).set({ github: null }).where(eq(issueClaims.github, 'queued'));
}

/** A settled write, as the Team page's history lists it. */
export interface WriteLine {
  at: string;
  by: string;
  text: string;
  state: 'done' | 'skipped' | 'failed';
  /** Null for an idea's issue GitHub didn't open. */
  number: number | null;
}

const WORDS: Record<'assign' | 'unassign', [string, string]> = {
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
    const line = {
      at: iso(r.doneAt ?? r.createdAt),
      by: r.askedBy,
      state: r.state as WriteLine['state'],
      number: r.number,
    };
    if (r.kind === 'open-issue') {
      const idea = `${r.login}'s idea`;
      return {
        ...line,
        text:
          r.state === 'done'
            ? `got #${r.number} opened on GitHub for ${idea}`
            : `couldn't get the issue of ${idea} opened on GitHub (${r.error})`,
      };
    }
    const [verb, prep] = WORDS[r.kind];
    // Said by whom asked: "pm got Carla unassigned from #10", "Carla got themselves assigned to #10".
    const what = `${same(r.login, r.askedBy) ? 'themselves' : r.login} ${verb} ${prep} #${r.number} on GitHub`;
    const text =
      r.state === 'done'
        ? `got ${what}`
        : r.state === 'skipped'
          ? `couldn't get ${what}: ${r.error}`
          : `couldn't get ${what} (${r.error})`;
    return { ...line, text };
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
    private ideas: IdeaIssues = { url: () => null, issueType: null },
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
        done = repoId === null ? null : await processWrite(this.db, this.writer, repoId, new Date(), this.ideas);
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
