// QA test runs in the database (src/db/schema.ts qaRuns; the rules in
// src/domain/qa-runs.ts). Logins in lower case. A change reads and writes
// its run in one transaction, the row locked: two devices saving different
// steps at once keep both.

import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { qaRuns } from '../db/schema.js';
import type { TestStep } from '../domain/pr-description.js';
import { carryOutcomes, emptyOutcomes, type RunChange, stepKey, withStep } from '../domain/qa-runs.js';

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
