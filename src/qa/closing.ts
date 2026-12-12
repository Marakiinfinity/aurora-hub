// The planners' closing queue (#183). A QA's Pass no longer closes the issue:
// it waits for a planner, who accepts it (the close as completed, or Done on
// the board for one the Viewer closed at release) or sends it back (Retest:
// back on the QA's To test; Back to dev: as a Fail does). The word is kept on
// the Pass's run (qa_runs.closing) with the write it queued, through the write
// path's existing kinds (docs/writes.md): no new one. The rules are
// src/domain/qa-runs.ts (waitsToClose, acceptPlan) and src/widgets/closing.ts.

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites, issues, pullRequests, qaRuns } from '../db/schema.js';
import { OFFER_STATUS } from '../domain/contribute.js';
import { type AcceptPlan, DONE_STATUS, type ReportPlan } from '../domain/qa-runs.js';
import { iso } from '../state/pr-state-store.js';
import { isEpic } from '../widgets/epics.js';
import type { SnapshotClosing } from '../widgets/model.js';
import { type StandingReport, standingReports } from './runs.js';

/** A write GitHub didn't take: nothing happened on the issue. */
const NOT_MADE = ['cancelled', 'skipped', 'failed'];

/**
 * Each issue's latest standing Pass from the last 120 days, with the issue, its
 * PRs and the planners' word on it: what the closing queue and its card read.
 * An issue the Hub doesn't hold is left out, and so is an unanswered Pass
 * older than the issue's Status: it went back to work and returned to Waiting
 * Review since, and the Pass is of an earlier fix (its QA tests it again).
 */
export async function loadClosing(
  db: Db,
  repoId: number,
  /** The standing reports (standingReports), read once for the snapshot. */
  reports?: readonly StandingReport[],
): Promise<SnapshotClosing[]> {
  const passes = (reports ?? (await standingReports(db))).filter((r) => r.verdict === 'pass');
  if (!passes.length) return [];
  const numbers = passes.map((r) => r.number);
  const runs = await db
    .select({
      id: qaRuns.id,
      reportWrite: qaRuns.reportWrite,
      build: qaRuns.build,
      environment: qaRuns.environment,
      closing: qaRuns.closing,
      closingBy: qaRuns.closingBy,
      closingAt: qaRuns.closingAt,
      closingWrite: qaRuns.closingWrite,
    })
    .from(qaRuns)
    .where(
      inArray(
        qaRuns.id,
        passes.map((r) => r.run),
      ),
    );
  const runOf = new Map(runs.map((r) => [r.id, r]));
  const writeIds = runs.flatMap((r) => [r.closingWrite, r.reportWrite]).filter((id): id is number => id !== null);
  const writes = writeIds.length
    ? await db
        .select({ id: githubWrites.id, state: githubWrites.state, error: githubWrites.error })
        .from(githubWrites)
        .where(inArray(githubWrites.id, writeIds))
    : [];
  const writeOf = new Map(writes.map((w) => [w.id, w]));
  const held = await db
    .select({
      number: issues.number,
      title: issues.title,
      url: issues.url,
      state: issues.state,
      boardStatus: issues.boardStatus,
      statusSince: issues.statusSince,
      issueType: issues.issueType,
    })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), inArray(issues.number, numbers)));
  const issueOf = new Map(held.map((i) => [i.number, i]));
  // Whole numbers only, from the database: safe to put in the query as they are.
  const list = sql.raw(`array[${numbers.map((n) => Math.trunc(n)).join(',')}]::int[]`);
  const prs = await db
    .select({
      number: pullRequests.number,
      state: pullRequests.state,
      closes: pullRequests.closesIssues,
      refs: pullRequests.refsIssues,
    })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repoId, repoId),
        inArray(pullRequests.state, ['open', 'merged']),
        sql`exists (select 1 from jsonb_array_elements_text(${pullRequests.closesIssues} || ${pullRequests.refsIssues}) e(n) where e.n::int = any(${list}))`,
      ),
    );
  const out: SnapshotClosing[] = [];
  for (const p of passes) {
    const i = issueOf.get(p.number);
    const run = runOf.get(p.run);
    if (!i || !run || run.reportWrite === null) continue;
    // Unanswered only: an answer moves the Status itself (Done, Todo), and stays listed as answered.
    if (run.closing === null && i.statusSince && Date.parse(iso(i.statusSince)) > Date.parse(p.at)) continue;
    const naming = prs.filter((pr) => pr.closes.includes(p.number) || pr.refs.includes(p.number));
    const write = run.closingWrite !== null ? writeOf.get(run.closingWrite) : undefined;
    // An Accept, or a Back to dev, GitHub didn't take waits again: nothing moved on the issue. A Retest's
    // comment refused still stands: the Hub put the issue back on To test whatever GitHub said.
    const failed =
      (run.closing === 'accepted' || run.closing === 'back') && write && NOT_MADE.includes(write.state)
        ? (write.error ?? write.state)
        : null;
    out.push({
      number: p.number,
      title: i.title,
      url: i.url,
      state: i.state === 'closed' ? 'closed' : 'open',
      status: i.boardStatus,
      epic: isEpic(i),
      qa: p.login,
      run: p.run,
      reportWrite: run.reportWrite,
      reportPosted: writeOf.get(run.reportWrite)?.state === 'done',
      reportedAt: p.at,
      reportUrl: p.url,
      build: run.build,
      environment: run.environment,
      merged: naming
        .filter((pr) => pr.state === 'merged')
        .map((pr) => pr.number)
        .sort((a, b) => a - b),
      openPr: naming.some((pr) => pr.state === 'open'),
      closing: run.closing,
      closingBy: run.closingBy,
      closingAt: run.closingAt ? iso(run.closingAt) : null,
      closingWrite: run.closingWrite,
      closingFailed: failed,
    });
  }
  return out;
}

/**
 * When a planner last sent each issue back to its QA (Retest): To test counts
 * the wait from then, so a comment the QA wrote before no longer answers it.
 */
export async function retestTimes(db: Db): Promise<Map<number, string>> {
  const rows = await db
    .select({ issue: qaRuns.issueNumber, at: sql<string | Date>`max(${qaRuns.closingAt})` })
    .from(qaRuns)
    .where(eq(qaRuns.closing, 'retest'))
    .groupBy(qaRuns.issueNumber);
  return new Map(rows.map((r) => [r.issue, new Date(r.at).toISOString()]));
}

/** The later of the time the issue got to its Status and a planner's Retest: To test waits from it. */
export function testSince(statusSince: string | null, retest: string | undefined): string | null {
  if (!retest) return statusSince;
  return !statusSince || Date.parse(retest) > Date.parse(statusSince) ? retest : statusSince;
}

/** The run's word, as the planner saw it waiting: none yet, or an answer GitHub didn't take. */
export type Seen = { closing: null } | { closing: 'accepted' | 'back'; write: number };

/**
 * The run still as `seen`, and still the issue's latest report, locked: another
 * planner's word since, or the QA's newer report (a Fail), leaves it alone.
 */
async function lockSeen(tx: Parameters<Parameters<Db['transaction']>[0]>[0], run: number, seen: Seen) {
  const [row] = await tx
    .select({ id: qaRuns.id })
    .from(qaRuns)
    .where(
      and(
        eq(qaRuns.id, run),
        eq(qaRuns.state, 'reported'),
        eq(qaRuns.verdict, 'pass'),
        seen.closing === null
          ? isNull(qaRuns.closing)
          : and(eq(qaRuns.closing, seen.closing), eq(qaRuns.closingWrite, seen.write)),
        sql`not exists (select 1 from qa_runs l where l.issue_number = ${qaRuns.issueNumber} and l.state = 'reported' and l.id > ${qaRuns.id})`,
      ),
    )
    .for('update');
  return !!row;
}

const decided = (closing: 'accepted' | 'retest' | 'back', by: string, write: number) => {
  const now = new Date().toISOString();
  return { closing, closingBy: by, closingAt: now, closingWrite: write, updatedAt: now };
};

/**
 * A planner accepts the Pass on issue `issue`: the close as completed (Done on
 * the board with `writes.status`), or Done for a closed one, made by the App
 * after the QA's report (its summary, as the Viewer's "Reply and close" asks),
 * or after the planner's note, posted as them first. False when another
 * planner's word came first.
 */
export async function acceptPass(
  db: Db,
  r: {
    run: number;
    reportWrite: number;
    issue: number;
    by: string;
    note: string | null;
    plan: AcceptPlan;
    board: boolean;
    seen: Seen;
  },
): Promise<boolean> {
  if (!r.plan.close && !r.plan.done) return false;
  return db.transaction(async (tx) => {
    if (!(await lockSeen(tx, r.run, r.seen))) return false;
    const by = { number: r.issue, login: r.by, askedBy: r.by };
    let after = r.reportWrite;
    if (r.note) {
      const [note] = await tx
        .insert(githubWrites)
        .values({ ...by, kind: 'reply', asLogin: r.by, value: r.note })
        .returning({ id: githubWrites.id });
      after = note?.id as number;
    }
    const [write] = r.plan.close
      ? await tx
          .insert(githubWrites)
          .values({
            ...by,
            kind: 'close',
            value: JSON.stringify({ reason: 'completed', duplicateOf: null, board: r.board, reply: after }),
          })
          .returning({ id: githubWrites.id })
      : await tx
          .insert(githubWrites)
          .values({ ...by, kind: 'status', value: DONE_STATUS, follows: after })
          .returning({ id: githubWrites.id });
    await tx
      .update(qaRuns)
      .set(decided('accepted', r.by, write?.id as number))
      .where(eq(qaRuns.id, r.run));
    return true;
  });
}

/**
 * A planner sends the Pass on issue `issue` back, `text` posted as them:
 * `retest` puts it back on the QA's To test (the wait counted from now);
 * `back` does what a Fail does (`fail`, src/domain/qa-runs.ts reportPlan): a
 * closed issue reopened, an open one in Waiting Review back to Todo, the
 * assignment kept. False when another planner's word came first.
 */
export async function sendBack(
  db: Db,
  r: {
    run: number;
    issue: number;
    by: string;
    to: 'retest' | 'back';
    text: string;
    fail: ReportPlan['fail'];
    board: boolean;
    seen: Seen;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockSeen(tx, r.run, r.seen))) return false;
    const by = { number: r.issue, login: r.by, askedBy: r.by };
    const [reply] = await tx
      .insert(githubWrites)
      .values({ ...by, kind: 'reply', asLogin: r.by, value: r.text })
      .returning({ id: githubWrites.id });
    const id = reply?.id as number;
    if (r.to === 'back' && r.fail.reopen)
      await tx
        .insert(githubWrites)
        .values({ ...by, kind: 'reopen', value: JSON.stringify({ board: r.board, reply: id, qa: true }) });
    else if (r.to === 'back' && r.fail.todo)
      await tx.insert(githubWrites).values({ ...by, kind: 'status', value: OFFER_STATUS, follows: id });
    await tx
      .update(qaRuns)
      .set(decided(r.to, r.by, id))
      .where(eq(qaRuns.id, r.run));
    return true;
  });
}
