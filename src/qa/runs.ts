// QA test runs in the database (src/db/schema.ts qaRuns; the rules in
// src/domain/qa-runs.ts). Logins in lower case. A change reads and writes
// its run in one transaction, the row locked: two devices saving different
// steps at once keep both.

import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, qaRuns } from '../db/schema.js';
import { OFFER_STATUS } from '../domain/contribute.js';
import type { TestStep } from '../domain/pr-description.js';
import {
  carryOutcomes,
  emptyOutcomes,
  mayPass,
  noPass,
  type ReportPlan,
  type RunChange,
  reportMarker,
  stepKey,
  type Verdict,
  withStep,
} from '../domain/qa-runs.js';
import { CANCELLED } from '../github/write-queue.js';
import { iso } from '../state/pr-state-store.js';

export type RunRow = typeof qaRuns.$inferSelect;

/** Runs listed for an issue: the latest ones. */
export const HISTORY_MAX = 20;

const lower = (login: string) => login.toLowerCase();

/** Their open run of the issue, if any. */
export async function openRun(db: Db, issue: number, login: string): Promise<RunRow | null> {
  const [row] = await db
    .select()
    .from(qaRuns)
    .where(and(eq(qaRuns.issueNumber, issue), eq(qaRuns.login, lower(login)), eq(qaRuns.state, 'open')));
  return row ?? null;
}

/** The issue's runs, everyone's, the latest started first. */
export function runsOf(db: Db, issue: number): Promise<RunRow[]> {
  return db
    .select()
    .from(qaRuns)
    .where(eq(qaRuns.issueNumber, issue))
    .orderBy(desc(qaRuns.startedAt), desc(qaRuns.id))
    .limit(HISTORY_MAX);
}

/** Their open runs, by issue: what the Test bench shows as under way. */
export async function openRunsOf(db: Db, login: string): Promise<Map<number, RunRow>> {
  const rows = await db
    .select()
    .from(qaRuns)
    .where(and(eq(qaRuns.login, lower(login)), eq(qaRuns.state, 'open')));
  return new Map(rows.map((r) => [r.issueNumber, r]));
}

/**
 * When they last reported on each issue: the Test bench counts the issue
 * answered from then. Only a report on its way or posted: one GitHub refused,
 * or never sent, left nothing on the issue.
 */
export async function reportedBy(db: Db, login: string): Promise<Map<number, string>> {
  const rows = await db
    .select({ issue: qaRuns.issueNumber, at: sql<string | Date>`max(${qaRuns.endedAt})` })
    .from(qaRuns)
    .innerJoin(githubWrites, eq(githubWrites.id, qaRuns.reportWrite))
    .where(
      and(
        eq(qaRuns.login, lower(login)),
        eq(qaRuns.state, 'reported'),
        inArray(githubWrites.state, ['queued', 'sending', 'done']),
      ),
    )
    .groupBy(qaRuns.issueNumber);
  return new Map(rows.map((r) => [r.issue, new Date(r.at).toISOString()]));
}

/** The environment of their latest run that gave one: a new run starts from it. */
export async function lastEnvironment(db: Db, login: string): Promise<string> {
  const [row] = await db
    .select({ environment: qaRuns.environment })
    .from(qaRuns)
    .where(and(eq(qaRuns.login, lower(login)), ne(qaRuns.environment, '')))
    .orderBy(desc(qaRuns.updatedAt), desc(qaRuns.id))
    .limit(1);
  return row?.environment ?? '';
}

/** Starts their run of the issue, or gives the one already open (one at a time: the owner's choice). */
export async function startRun(
  db: Db,
  r: {
    issue: number;
    login: string;
    prNumber: number | null;
    steps: TestStep[];
    /** The Hub's drafted steps, the fix PR giving none. */
    drafted?: boolean;
    build: string;
    environment: string;
  },
): Promise<{ run: RunRow; started: boolean }> {
  // Twice at most: a drop between a refused insert and the read leaves room for a new one.
  for (let tries = 0; tries < 2; tries++) {
    const got = await tryStart(db, r);
    if (got) return got;
  }
  throw new Error(`run of #${r.issue} neither started nor open`);
}

async function tryStart(
  db: Db,
  r: {
    issue: number;
    login: string;
    prNumber: number | null;
    steps: TestStep[];
    /** The Hub's drafted steps, the fix PR giving none. */
    drafted?: boolean;
    build: string;
    environment: string;
  },
): Promise<{ run: RunRow; started: boolean } | null> {
  const inserted = await db
    .insert(qaRuns)
    .values({
      issueNumber: r.issue,
      login: lower(r.login),
      prNumber: r.prNumber,
      steps: r.steps,
      stepsDrafted: !!r.drafted,
      outcomes: emptyOutcomes(r.steps),
      build: r.build,
      environment: r.environment,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { run: inserted[0], started: true };
  const open = await openRun(db, r.issue, r.login);
  return open ? { run: open, started: false } : null;
}

/**
 * Changes their open run; null when they have none, `moved` when the step it
 * names is no longer at its place (the run moved to new steps meanwhile).
 */
export async function changeRun(
  db: Db,
  issue: number,
  login: string,
  change: RunChange,
): Promise<RunRow | null | 'moved'> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(qaRuns)
      .where(and(eq(qaRuns.issueNumber, issue), eq(qaRuns.login, lower(login)), eq(qaRuns.state, 'open')))
      .for('update');
    if (!row) return null;
    // Checked under the lock: another device may have moved the run to new steps since the page read it.
    if (change.step) {
      const at = row.steps[change.step.index];
      if (!at || stepKey(at) !== stepKey({ step: change.step.words, expect: change.step.expect })) return 'moved';
    }
    const [out] = await tx
      .update(qaRuns)
      .set({
        ...(change.step ? { outcomes: withStep(row.outcomes, change.step) } : {}),
        ...(change.build !== undefined ? { build: change.build } : {}),
        ...(change.environment !== undefined ? { environment: change.environment } : {}),
        ...(change.notes !== undefined ? { notes: change.notes } : {}),
        updatedAt: new Date().toISOString(),
        revision: sql`${qaRuns.revision} + 1`,
      })
      .where(eq(qaRuns.id, row.id))
      .returning();
    return out ?? null;
  });
}

/**
 * Moves their open run to the steps to follow now (the fix PR's, or the
 * Hub's draft: `drafted`), keeping what still applies; null with no open run.
 */
export async function useSteps(
  db: Db,
  issue: number,
  login: string,
  prNumber: number | null,
  steps: TestStep[],
  drafted = false,
): Promise<{ run: RunRow; kept: number; cleared: number } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(qaRuns)
      .where(and(eq(qaRuns.issueNumber, issue), eq(qaRuns.login, lower(login)), eq(qaRuns.state, 'open')))
      .for('update');
    if (!row) return null;
    const moved = carryOutcomes(row.steps, row.outcomes, steps);
    const [out] = await tx
      .update(qaRuns)
      .set({
        prNumber,
        steps,
        stepsDrafted: drafted,
        outcomes: moved.outcomes,
        updatedAt: new Date().toISOString(),
        revision: sql`${qaRuns.revision} + 1`,
      })
      .where(eq(qaRuns.id, row.id))
      .returning();
    return out ? { run: out, kept: moved.kept, cleared: moved.cleared } : null;
  });
}

/** Drops their open run: kept as history, a retest starts anew. False with none open. */
export async function dropRun(db: Db, issue: number, login: string): Promise<boolean> {
  const now = new Date().toISOString();
  const out = await db
    .update(qaRuns)
    .set({ state: 'dropped', endedAt: now, updatedAt: now, revision: sql`${qaRuns.revision} + 1` })
    .where(and(eq(qaRuns.issueNumber, issue), eq(qaRuns.login, lower(login)), eq(qaRuns.state, 'open')))
    .returning({ id: qaRuns.id });
  return out.length > 0;
}

/** Why a report isn't taken: no run under way, or a Pass the checklist doesn't allow (with why). */
export type ReportRefusal = 'none' | { notClean: string };

/**
 * Posts their report (#101, PR 9a): their comment, queued as them, then what
 * its verdict does (the plan, src/domain/qa-runs.ts reportPlan): a Fail's
 * reopen or its move back to Todo, sent only after the comment; a Pass waits
 * for a planner in the closing queue (#183). The run ends as reported, its verdict and comment kept; all in one
 * transaction, the run locked: a save from another device either comes first
 * and is in the checked run, or finds it reported.
 */
export async function reportRun(
  db: Db,
  r: { issue: number; login: string; verdict: Verdict; text: string; plan: ReportPlan; board: boolean },
): Promise<{ run: RunRow; reply: number } | ReportRefusal> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(qaRuns)
      .where(and(eq(qaRuns.issueNumber, r.issue), eq(qaRuns.login, lower(r.login)), eq(qaRuns.state, 'open')))
      .for('update');
    if (!row) return 'none';
    // Checked under the lock, on the run as saved: the page may be behind it.
    if (r.verdict === 'pass' && !mayPass(row.outcomes)) return { notClean: noPass(row.outcomes) ?? '' };
    const by = { number: r.issue, login: r.login, askedBy: r.login };
    const [reply] = await tx
      .insert(githubWrites)
      // Their own words, as them, about them, at their asking: the only comment a report writes.
      .values({
        kind: 'reply',
        number: r.issue,
        login: r.login,
        askedBy: r.login,
        asLogin: r.login,
        value: `${r.text}\n\n${reportMarker(r.verdict)}`,
      })
      .returning({ id: githubWrites.id });
    const id = reply?.id as number;
    // A Fail stops an Accept of the issue's earlier Pass not sent yet: its close, or its Done, would
    // land behind the report and close what the QA just said is broken. One being sent goes; the Fail
    // reopens after it. The planner's note, their own words, stands.
    if (r.verdict === 'fail')
      await tx
        .update(githubWrites)
        .set({ state: 'cancelled', error: CANCELLED.failedSince, doneAt: new Date().toISOString() })
        .where(
          and(
            eq(githubWrites.state, 'queued'),
            inArray(
              githubWrites.id,
              tx
                .select({ id: qaRuns.closingWrite })
                .from(qaRuns)
                .where(
                  and(
                    eq(qaRuns.issueNumber, r.issue),
                    eq(qaRuns.closing, 'accepted'),
                    sql`${qaRuns.closingWrite} is not null`,
                  ),
                ),
            ),
          ),
        );
    // A Pass closes nothing itself: it waits in the planners' closing queue (#183, src/qa/closing.ts).
    if (r.verdict === 'fail' && r.plan.fail.reopen)
      await tx
        .insert(githubWrites)
        .values({ ...by, kind: 'reopen', value: JSON.stringify({ board: r.board, reply: id, qa: true }) });
    else if (r.verdict === 'fail' && r.plan.fail.todo)
      await tx.insert(githubWrites).values({ ...by, kind: 'status', value: OFFER_STATUS, follows: id });
    const now = new Date().toISOString();
    const [out] = await tx
      .update(qaRuns)
      .set({
        state: 'reported',
        verdict: r.verdict,
        reportWrite: id,
        endedAt: now,
        updatedAt: now,
        revision: sql`${qaRuns.revision} + 1`,
      })
      .where(eq(qaRuns.id, row.id))
      .returning();
    return { run: out as RunRow, reply: id };
  });
}

/** The state of each reported run's comment, by write id: what the page says of it. */
export async function reportWrites(
  db: Db,
  ids: number[],
): Promise<Map<number, { state: string; url: string | null; error: string | null }>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: githubWrites.id, state: githubWrites.state, url: githubWrites.url, error: githubWrites.error })
    .from(githubWrites)
    .where(inArray(githubWrites.id, ids));
  return new Map(rows.map((r) => [r.id, { state: r.state, url: r.url, error: r.error }]));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The Hub's two lines under a report it posts: its verdict, then which write (src/github/write-queue.ts commentMarker). */
const REPORT_LINES = /<!-- aurora-hub qa-report (pass|fail) -->\s*<!-- aurora-hub write (\d+) -->\s*$/;
const WRITE_LINE = /<!-- aurora-hub write (\d+) -->\s*$/;

/**
 * A comment on an issue as the issue_comment webhook brings it back (#101,
 * PR 9b), when it may be a report the Hub posted: matched to that report by
 * the Hub's own write line and its author, the tester the Hub wrote as (the
 * owner's choice: the Hub's reports only, a hand-written one is never read),
 * or, once matched, by its id. Its id and address are kept; deleted on
 * GitHub, or edited so that it no longer ends with the report's verdict, the
 * report no longer stands. A delivery older than the last one read (GitHub
 * doesn't promise their order) changes nothing. True when it was one.
 */
export async function readBackReport(
  tx: Tx | Db,
  c: {
    issue: number;
    action: string;
    id: number;
    body: string | null;
    author: string | null;
    url?: string | null;
    updatedAt?: string | null;
  },
): Promise<boolean> {
  const now = new Date().toISOString();
  const body = c.body ?? '';
  const columns = { id: qaRuns.id, verdict: qaRuns.verdict, seen: qaRuns.commentUpdatedAt };
  // Known by its id once read: an edit may have taken the Hub's lines out with the rest.
  let [run] = await tx
    .select(columns)
    .from(qaRuns)
    .where(and(eq(qaRuns.commentId, c.id), eq(qaRuns.issueNumber, c.issue), eq(qaRuns.state, 'reported')));
  if (!run) {
    const write = Number(WRITE_LINE.exec(body)?.[1]);
    if (!Number.isSafeInteger(write) || !c.author) return false;
    [run] = await tx
      .select(columns)
      .from(qaRuns)
      .innerJoin(githubWrites, eq(githubWrites.id, qaRuns.reportWrite))
      .where(
        and(
          eq(qaRuns.reportWrite, write),
          eq(qaRuns.issueNumber, c.issue),
          eq(qaRuns.state, 'reported'),
          eq(githubWrites.kind, 'reply'),
          sql`lower(${githubWrites.asLogin}) = ${c.author.toLowerCase()}`,
        ),
      );
  }
  if (!run) return false;
  const deleted = c.action === 'deleted';
  if (!deleted && c.updatedAt && run.seen && Date.parse(c.updatedAt) < Date.parse(iso(run.seen))) return true;
  const stands = !deleted && REPORT_LINES.exec(body)?.[1] === run.verdict;
  await tx
    .update(qaRuns)
    .set({
      commentId: c.id,
      ...(c.url ? { commentUrl: c.url } : {}),
      ...(!deleted && c.updatedAt ? { commentUpdatedAt: c.updatedAt } : {}),
      withdrawnAt: stands ? null : now,
      updatedAt: now,
    })
    .where(eq(qaRuns.id, run.id));
  return true;
}

/** A QA's report on an issue, as Today reads it. */
export interface StandingReport {
  number: number;
  /** Its run (qa_runs): the closing queue's decisions are kept on it (#183). */
  run: number;
  verdict: 'pass' | 'fail';
  login: string;
  at: string;
  url: string | null;
  /** When the Hub moved the board after it (a Fail's Todo): a later move is someone's. */
  movedAt: string | null;
}

/**
 * Each issue's latest report, when it stands, from the last `days`: what
 * Today reads (a Fail is the dev's). Reports that never reached GitHub
 * (refused, cancelled) are left out first; then the latest decides: a newer
 * one on its way, or one withdrawn, never lets an older Fail come back. One
 * stands once posted (its write done, or its comment read back) and not
 * withdrawn since.
 */
/** How far back the reports are read: Today's Fails and the closing queue's Passes. */
export const REPORT_DAYS = 120;

export async function standingReports(db: Db, days = REPORT_DAYS, now: Date = new Date()): Promise<StandingReport[]> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = await db
    .select({
      id: qaRuns.id,
      write: qaRuns.reportWrite,
      number: qaRuns.issueNumber,
      verdict: qaRuns.verdict,
      login: qaRuns.login,
      at: qaRuns.endedAt,
      withdrawn: qaRuns.withdrawnAt,
      commentId: qaRuns.commentId,
      commentUrl: qaRuns.commentUrl,
      state: githubWrites.state,
      url: githubWrites.url,
    })
    .from(qaRuns)
    .innerJoin(githubWrites, eq(githubWrites.id, qaRuns.reportWrite))
    .where(and(eq(qaRuns.state, 'reported'), sql`${qaRuns.endedAt} >= ${since}`))
    .orderBy(desc(qaRuns.endedAt), desc(qaRuns.id));
  const latest = new Map<number, (typeof rows)[number]>();
  for (const r of rows) {
    // Nothing on the issue: a report GitHub refused, or never sent, says nothing there.
    const nowhere = (r.state === 'failed' || r.state === 'cancelled' || r.state === 'skipped') && !r.commentId;
    if (!nowhere && !latest.has(r.number)) latest.set(r.number, r);
  }
  const standing = [...latest.values()].filter(
    (r) => r.verdict && r.at && !r.withdrawn && (r.state === 'done' || r.commentId),
  );
  // The board moves the Hub made after each: a Fail's Todo (a status that follows it, or its reopen).
  const writes = standing.map((r) => r.write as number);
  const moves = writes.length
    ? await db
        .select({ follows: githubWrites.follows, value: githubWrites.value, doneAt: githubWrites.doneAt })
        .from(githubWrites)
        .where(
          and(
            eq(githubWrites.state, 'done'),
            or(
              inArray(githubWrites.follows, writes),
              // Only a reopen's value is JSON: a comment's text is never cast.
              inArray(
                sql`case when ${githubWrites.kind} = 'reopen' then (${githubWrites.value}::jsonb ->> 'reply')::int end`,
                writes,
              ),
            ),
          ),
        )
    : [];
  const movedAt = new Map<number, string>();
  for (const m of moves) {
    const of = m.follows ?? (JSON.parse(m.value ?? '{}') as { reply?: number }).reply;
    if (of && m.doneAt) movedAt.set(of, iso(m.doneAt));
  }
  return standing.map((r) => ({
    number: r.number,
    run: r.id,
    verdict: r.verdict as 'pass' | 'fail',
    login: r.login,
    at: iso(r.at as string),
    url: r.url ?? r.commentUrl,
    movedAt: movedAt.get(r.write as number) ?? null,
  }));
}
