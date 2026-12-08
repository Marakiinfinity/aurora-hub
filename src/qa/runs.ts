// QA test runs in the database (src/db/schema.ts qaRuns; the rules in
// src/domain/qa-runs.ts). Logins in lower case. A change reads and writes
// its run in one transaction, the row locked: two devices saving different
// steps at once keep both.

import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, qaRuns } from '../db/schema.js';
import { OFFER_STATUS } from '../domain/contribute.js';
import type { TestStep } from '../domain/pr-description.js';
import {
  carryOutcomes,
  DONE_STATUS,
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
  r: { issue: number; login: string; prNumber: number | null; steps: TestStep[]; build: string; environment: string },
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
  r: { issue: number; login: string; prNumber: number | null; steps: TestStep[]; build: string; environment: string },
): Promise<{ run: RunRow; started: boolean } | null> {
  const inserted = await db
    .insert(qaRuns)
    .values({
      issueNumber: r.issue,
      login: lower(r.login),
      prNumber: r.prNumber,
      steps: r.steps,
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

/** Moves their open run to the fix PR's current steps, keeping what still applies; null with no open run. */
export async function useSteps(
  db: Db,
  issue: number,
  login: string,
  prNumber: number | null,
  steps: TestStep[],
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
 * its verdict does (the plan, src/domain/qa-runs.ts reportPlan): a Pass's
 * close, a Fail's reopen or its move back to Todo, each sent only after the
 * comment. The run ends as reported, its verdict and comment kept; all in one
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
    if (r.verdict === 'pass' && r.plan.pass.close)
      await tx.insert(githubWrites).values({
        ...by,
        kind: 'close',
        value: JSON.stringify({ reason: 'completed', duplicateOf: null, board: r.board, reply: id }),
      });
    if (r.verdict === 'pass' && r.plan.pass.done)
      await tx.insert(githubWrites).values({ ...by, kind: 'status', value: DONE_STATUS, follows: id });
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
