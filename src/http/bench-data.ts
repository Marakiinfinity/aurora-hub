// What the Test bench is built from (src/widgets/bench.ts), for a QA: the
// fixes of the issues given to them, with their How to test steps, and the
// releases that may carry them. Shared by GET /api/qa and the test page
// (src/http/qa-runs.ts), so both show the same fix, steps and builds.

import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { fixesGiven, givenToTest } from '../access/access.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests, releases } from '../db/schema.js';
import { prTests } from '../domain/pr-description.js';
import { QA_LABEL } from '../domain/qa.js';
import { TO_TEST } from '../domain/qa-runs.js';
import type { DraftedSteps } from '../domain/steps-draft.js';
import { retestTimes, testSince } from '../qa/closing.js';
import { draftedStepsOf } from '../qa/steps-drafter.js';
import { iso } from '../state/pr-state-store.js';
import type { BenchFix } from '../widgets/bench.js';
import type { Snapshot } from '../widgets/model.js';
import type { SnapshotBoardIssue, SnapshotRelease } from '../widgets/phase2.js';

/** How far back the Test bench reads merged fixes: one older than that is in every build. */
const FIX_DAYS = 120;

/**
 * The snapshot with the closed issues still waiting for their test added to
 * its board (#101, PR 9a). The Viewer's procedure closes an issue once its fix
 * is released, its Status still Waiting Review: the testers still check it.
 * The snapshot's board holds open issues only; these are given to their QA as
 * the open ones are (the QA field and `qa-assigned`), closed as completed in
 * the last FIX_DAYS, and only those the reader's QA access shows.
 */
export async function withClosedToTest(
  o: { db: Db; bots: string[] },
  id: number | null,
  snap: Snapshot,
  shows: (i: { number: number; assignees: string[]; labels: string[]; qa: string | null }) => boolean,
): Promise<Snapshot> {
  if (id == null) return snap;
  const since = new Date(Date.parse(snap.computedAt) - FIX_DAYS * 86_400_000).toISOString();
  const rows = await o.db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.repoId, id),
        eq(issues.state, 'closed'),
        eq(issues.boardStatus, TO_TEST),
        isNotNull(issues.qa),
        sql`${issues.closedAt} >= ${since}`,
        sql`coalesce(${issues.stateReason}, '') not in ('not_planned', 'duplicate')`,
        sql`exists (select 1 from jsonb_array_elements_text(${issues.labels}) l where lower(l) = ${QA_LABEL})`,
      ),
    );
  // A planner's Retest (#183) restarts the wait, as the snapshot's board has it.
  const retest = rows.length ? await retestTimes(o.db) : new Map<number, string>();
  // One the snapshot still has open (closed since it was computed) is its, once.
  const known = new Set(snap.board.map((b) => b.number));
  const closed: SnapshotBoardIssue[] = rows
    .filter((i) => !known.has(i.number) && !isBot({ bots: o.bots }, i.authorLogin, i.authorType) && shows(i))
    .map((i) => ({
      number: i.number,
      title: i.title,
      url: i.url,
      assignees: i.assignees,
      labels: i.labels,
      createdAt: iso(i.createdAt),
      updatedAt: iso(i.updatedAt),
      boardStatus: i.boardStatus,
      issueType: i.issueType,
      parentNumber: i.parentNumber,
      subTotal: i.subTotal,
      subDone: i.subDone,
      qa: i.qa,
      statusSince: testSince(i.statusSince ? iso(i.statusSince) : null, retest.get(i.number)),
      qaCommentedAt: i.qaCommentedAt ? iso(i.qaCommentedAt) : null,
      reporterCommentedAt: i.reporterCommentedAt ? iso(i.reporterCommentedAt) : null,
      closed: true,
    }));
  return closed.length ? { ...snap, board: [...snap.board, ...closed] } : snap;
}

export interface BenchInputs {
  fixes: BenchFix[];
  releases: SnapshotRelease[];
  /** The test steps the Hub drafted for the issues given to them, by issue. */
  drafted: Map<number, DraftedSteps>;
}

/**
 * `snap` is the one the QA's access scopes (its board names what is given to
 * them), `full` the unscoped one, for the open fixes: shown only as the bench
 * shows them (src/access/access.ts fixesGiven).
 */
export async function benchInputs(
  o: { db: Db; bots: string[] },
  id: number | null,
  login: string,
  snap: Snapshot,
  full: Snapshot,
): Promise<BenchInputs> {
  // The Test bench's fixes: the PRs closing or referring to an issue given to them, whatever their PR level, and
  // only as the bench shows them (src/access/access.ts fixesGiven). Open ones from the snapshot,
  // merged ones from the last FIX_DAYS.
  const given = givenToTest(login, snap.board);
  const cutoff = new Date(Date.parse(snap.computedAt) - FIX_DAYS * 86_400_000).toISOString();
  const read =
    id == null || !given.size
      ? []
      : await o.db
          .select({
            number: pullRequests.number,
            title: pullRequests.title,
            url: pullRequests.url,
            author: pullRequests.authorLogin,
            authorType: pullRequests.authorType,
            closesIssues: pullRequests.closesIssues,
            refsIssues: pullRequests.refsIssues,
            mergedAt: pullRequests.mergedAt,
            createdAt: pullRequests.createdAt,
          })
          .from(pullRequests)
          .where(
            and(
              eq(pullRequests.repoId, id),
              eq(pullRequests.state, 'merged'),
              sql`${pullRequests.mergedAt} >= ${cutoff}`,
              or(
                sql`jsonb_array_length(${pullRequests.closesIssues}) > 0`,
                sql`jsonb_array_length(${pullRequests.refsIssues}) > 0`,
              ),
            ),
          );
  const found = [
    ...read
      .filter((p) => p.mergedAt && !isBot({ bots: o.bots }, p.author, p.authorType))
      .map((p) => ({
        number: p.number,
        title: p.title,
        url: p.url,
        mergedAt: iso(p.mergedAt as string),
        createdAt: p.createdAt ? iso(p.createdAt) : null,
        closesIssues: p.closesIssues ?? [],
        refsIssues: p.refsIssues ?? [],
      })),
    ...full.prs
      .filter((p) => !p.isBot)
      .map((p) => ({
        number: p.number,
        title: p.title,
        url: p.url,
        mergedAt: null,
        createdAt: p.createdAt ?? null,
        closesIssues: p.closesIssues,
        refsIssues: p.refsIssues ?? [],
      })),
  ].filter((f) => fixesGiven(f, given));
  // Their How to test, for those given alone: written for the testers, so shown whatever the
  // reader's PR level (the owner's choice; src/access/access.ts fixesGiven). Read once filtered:
  // the window holds many more PRs than are given to one QA.
  const merged = found.filter((f) => f.mergedAt).map((f) => f.number);
  const bodies = new Map<number, string | null>(
    full.prs.filter((p) => !p.isBot).map((p) => [p.number, p.body ?? null] as const),
  );
  if (id != null && merged.length)
    for (const r of await o.db
      .select({ number: pullRequests.number, body: pullRequests.body })
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, id), inArray(pullRequests.number, merged))))
      bodies.set(r.number, r.body);
  const fixes: BenchFix[] = found.map((f) => ({ ...f, ...prTests(bodies.get(f.number)) }));
  // The builds that may carry them: the snapshot keeps the latest 20 releases only, so read
  // back to the oldest fix, and the latest stable however old.
  const oldest = fixes.reduce<string | null>((m, f) => (f.mergedAt && (!m || f.mergedAt < m) ? f.mergedAt : m), null);
  const back =
    id == null
      ? []
      : await o.db
          .select()
          .from(releases)
          .where(
            and(
              eq(releases.repoId, id),
              eq(releases.draft, false),
              isNotNull(releases.publishedAt),
              oldest
                ? or(sql`${releases.publishedAt} > ${oldest}`, eq(releases.prerelease, false))
                : eq(releases.prerelease, false),
            ),
          )
          .orderBy(desc(releases.publishedAt));
  const rels = new Map(snap.releases.map((r) => [r.id, r]));
  for (const r of back)
    if (!rels.has(r.id))
      rels.set(r.id, {
        id: r.id,
        tag: r.tag,
        name: r.name,
        prerelease: r.prerelease,
        url: r.url,
        publishedAt: iso(r.publishedAt),
        updatedAt: iso(r.updatedAt),
        assets: r.assets,
      });
  return { fixes, releases: [...rels.values()], drafted: await draftedStepsOf(o.db, [...given]) };
}
