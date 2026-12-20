// Reads what the widgets need from the database in a handful of queries.

import { and, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { type FileConfig, isBot } from '../config/config.js';
import { loadClaims, loadOffers } from '../contribute/store.js';
import type { Db } from '../db/client.js';
import {
  type AgentSession,
  checkRollups,
  collisionsSeen,
  crashReports,
  issues,
  milestones,
  prComments,
  prState,
  pullRequests,
  releases,
  repos,
  reviewLog,
  runnerJobs,
  syncMeta,
  workflowRuns,
} from '../db/schema.js';
import { liveClaims, withClaims } from '../domain/contribute.js';
import { net } from '../domain/dotnet-regex.js';
import { linkedIssues } from '../domain/issue-refs.js';
import type { TasksSummary } from '../domain/plan-tasks.js';
import { type CheckContext, lastAskComment, lastReviewComment, type PrState } from '../domain/pr-state.js';
import { type PostedReview, weekCounts, weekStart } from '../domain/priorities.js';
import { hasQaLabel, QA_LABEL } from '../domain/qa.js';
import { TO_TEST } from '../domain/qa-runs.js';
import { founderReviewOf } from '../domain/team-reviews.js';
import { waitingDrafts } from '../issues/drafts.js';
import { loadTeamPriorities } from '../priorities/store.js';
import { loadClosing, retestTimes, testSince } from '../qa/closing.js';
import { REPORT_DAYS, standingReports } from '../qa/runs.js';
import { iso } from '../state/pr-state-store.js';
import { loadAgentTasks, loadTaskPaths } from '../work/report.js';
import { findCollisions, pathKey } from './collisions.js';
import type { SnapshotCrash } from './crashes.js';
import { heldIssues, liveAgents } from './live-agents.js';
import {
  type AssignedMergedPr,
  isOutside,
  type MergedPr,
  type QaIssue,
  type RecentBug,
  type Snapshot,
  type SnapshotPr,
} from './model.js';
import { EMPTY_PHASE2, type Phase2Snapshot } from './phase2.js';
import { stableReleases } from './releases.js';
import { type ReviewPosted, reviewersByPr, type SnapshotAgentRow, type SnapshotSession, upstreamOf } from './work.js';

/** The configured repository's id, once the backfill or a webhook has stored it. */
export async function findRepoId(db: Db, owner: string, name: string): Promise<number | null> {
  const [r] = await db
    .select({ id: repos.id })
    .from(repos)
    .where(and(sql`lower(${repos.owner}) = ${owner.toLowerCase()}`, sql`lower(${repos.name}) = ${name.toLowerCase()}`));
  return r?.id ?? null;
}

/** Every crash report issue: closed duplicates are a crash's count. */
async function loadCrashes(db: Db, repoId: number): Promise<SnapshotCrash[]> {
  const rows = await db.select().from(crashReports).where(eq(crashReports.repoId, repoId));
  return rows.map((c) => ({
    number: c.number,
    title: c.title,
    url: c.url,
    state: c.state,
    triaged: c.triaged,
    signature: c.signature,
    version: c.version,
    kind: c.kind,
    os: c.os,
    createdAt: c.createdAt ? iso(c.createdAt) : null,
  }));
}

/** A maintainer's review, as scripts/pr-slots.ps1 matches it (ConvertTo-SlotItem). */
const SLOT_REVIEW = net(String.raw`^\s*## (Review|Relecture|Maintainer review|Changes requested)`);

export async function loadSnapshot(
  db: Db,
  repoId: number | null,
  config: Pick<FileConfig, 'bots'> & Partial<Pick<FileConfig, 'staleDays' | 'openPrDays' | 'collisions' | 'founders'>>,
  now = new Date(),
  /** The founders team's logins: an approval by one of them counts as the team's (../domain/team-reviews.ts). */
  founders: readonly string[] = [],
): Promise<Snapshot> {
  const computedAt = now.toISOString();
  if (repoId == null) {
    return {
      prs: [],
      issues: [],
      computedAt,
      ...EMPTY_PHASE2,
      agents: await loadAgentRows(db),
      staleDays: config.staleDays ?? 7,
      openPrDays: config.openPrDays ?? 3,
      priorities: await loadTeamPriorities(db),
      offers: await loadOffers(db),
    };
  }

  const rows = await db
    .select({ pr: pullRequests, state: prState.state })
    .from(pullRequests)
    .innerJoin(prState, and(eq(prState.repoId, pullRequests.repoId), eq(prState.prNumber, pullRequests.number)))
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open')));

  const prs: SnapshotPr[] = rows.map(({ pr, state }) => ({
    number: pr.number,
    title: pr.title,
    url: pr.url,
    body: pr.body,
    author: pr.authorLogin,
    authorAssociation: pr.authorAssociation,
    isBot: isBot(config, pr.authorLogin, pr.authorType),
    isDraft: pr.isDraft,
    additions: pr.additions,
    deletions: pr.deletions,
    labels: pr.labels,
    headSha: pr.headSha,
    headRef: pr.headRef,
    headRepoFullName: pr.headRepoFullName,
    updatedAt: iso(pr.updatedAt),
    state: state as PrState,
    awaitingApproval: pr.awaitingApproval,
    closesIssues: pr.closesIssues,
    refsIssues: pr.refsIssues,
    mergeable: pr.mergeable,
    createdAt: pr.createdAt ? iso(pr.createdAt) : null,
    reviewClaim: pr.reviewClaim ?? null,
    reviewEvents: pr.reviewEvents ?? null,
    founderReview: founderReviewOf(pr.teamReviews, config.founders?.team ?? 'founders', founders),
  }));

  // Each open PR's last 10 comments (what prs.ps1 reads), in one query: the
  // review a Warn or Fail verdict came from, for its "For the human to
  // decide" lines, and when it was reviewed or asked to change, for the
  // pipeline's clock (src/domain/pipeline.ts). Outside contributors' PRs too: whether a review started,
  // for their review slots.
  const reviewed = prs
    .filter((p) => p.state.review.state !== 'Pending' || p.state.changesAsked || isOutside(p))
    .map((p) => p.number);
  if (reviewed.length) {
    const ranked = db
      .select({
        pr: prComments.prNumber,
        id: prComments.id,
        author: prComments.authorLogin,
        body: prComments.body,
        createdAt: prComments.createdAt,
        n: sql<number>`row_number() over (partition by ${prComments.prNumber} order by ${prComments.createdAt} desc, ${prComments.id} desc)`.as(
          'n',
        ),
      })
      .from(prComments)
      .where(and(eq(prComments.repoId, repoId), inArray(prComments.prNumber, reviewed)))
      .as('ranked');
    const rows = await db.select().from(ranked).where(sql`${ranked.n} <= 10`);
    const byPr = new Map<number, typeof rows>();
    for (const r of rows) byPr.set(r.pr, [...(byPr.get(r.pr) ?? []), r]);
    for (const p of prs) {
      // Oldest first, as prs.ps1 reads them.
      const last10 = (byPr.get(p.number) ?? []).sort((a, b) => b.n - a.n);
      const review = lastReviewComment(last10);
      if (p.state.review.state === 'Warn' || p.state.review.state === 'Fail')
        p.review = review ? { id: review.id, body: review.body } : null;
      p.reviewedAt = review ? iso(review.createdAt) : null;
      const ask = p.state.changesAsked ? lastAskComment(last10) : undefined;
      p.askedAt = ask ? iso(ask.createdAt) : null;
      // As the Review slots workflow reads it: a team member's review comment
      // (the stored bodies are the team's only), not the author's nor a bot's
      // (the workflow reads 50 comments, the Hub its last 10).
      if (isOutside(p))
        p.slotReviewed = last10.some(
          (c) =>
            !!c.body &&
            SLOT_REVIEW.test(c.body) &&
            c.author !== p.author &&
            c.author !== 'github-actions' &&
            !isBot(config, c.author),
        );
    }
  }

  const open = await db
    .select()
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.state, 'open')));

  const humanIssues = open.filter((i) => !isBot(config, i.authorLogin, i.authorType));
  // A claim counts as the assignment, for every widget (src/domain/contribute.ts).
  const claims = liveClaims(humanIssues, await loadClaims(db));
  const posted = await loadReviewsPosted(db, repoId, now);
  // A planner's Retest (#183): the issue waits for its test again from then, wherever To test is read.
  const retest = await retestTimes(db);
  const reports = await standingReports(db, REPORT_DAYS, new Date(computedAt));
  const assigned = withClaims(humanIssues, claims)
    .filter((i) => i.assignees.length)
    .map((i) => i.number);
  const snapshot: Snapshot = {
    computedAt,
    prs,
    issues: withClaims(
      humanIssues.map((i) => ({
        number: i.number,
        title: i.title,
        url: i.url,
        assignees: i.assignees,
        labels: i.labels,
        updatedAt: iso(i.updatedAt),
        createdAt: i.createdAt ? iso(i.createdAt) : null,
        author: i.authorLogin,
        priority: i.priority,
        priorityRank: i.priorityRank,
        issueType: i.issueType,
        milestone: i.milestoneNumber,
        epic: i.parentNumber,
      })),
      claims,
    ),
    board: withClaims(
      humanIssues.map((i) => ({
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
        statusSince:
          i.boardStatus === TO_TEST
            ? testSince(i.statusSince ? iso(i.statusSince) : null, retest.get(i.number))
            : i.statusSince
              ? iso(i.statusSince)
              : null,
        qaCommentedAt: i.qaCommentedAt ? iso(i.qaCommentedAt) : null,
        reporterCommentedAt: i.reporterCommentedAt ? iso(i.reporterCommentedAt) : null,
      })),
      claims,
    ),
    agents: await loadAgentRows(db),
    staleDays: config.staleDays ?? 7,
    openPrDays: config.openPrDays ?? 3,
    priorities: await loadTeamPriorities(db),
    offers: await loadOffers(db),
    claims,
    assignedMerged: await loadAssignedMerged(db, repoId, config, assigned),
    qaReports: reports,
    closing: await loadClosing(db, repoId, reports),
    drafts: await waitingDrafts(db, repoId, new Date(computedAt)),
    linkedIssues: open.map((i) => ({
      number: i.number,
      priority: i.priority,
      priorityRank: i.priorityRank,
      labels: i.labels,
      milestone: i.milestoneNumber,
      epic: i.parentNumber,
    })),
    ...(await loadPhase2(db, repoId, config)),
    crashes: await loadCrashes(db, repoId),
    reviewsPosted: posted,
    // From the log too: a review that rolled past a PR's last 10 comments still counts.
    reviewWeeks: weekCounts([...posted, ...(await loadLoggedWeek(db, repoId, now))], now),
    ...(await loadHistory(db, repoId, config, now, open)),
  };
  // A single-branch clone's merged branch, settled once on the full history: a reader's narrowed
  // snapshot keeps every task but only the merges they see (src/access/access.ts).
  const nonBot = snapshot.prs.filter((p) => !p.isBot);
  for (const r of snapshot.agents ?? [])
    if (r.task) r.task.upstream = upstreamOf(r.task, r.login, nonBot, snapshot.mergedRecent);
  // Who is reviewing each PR now, for the PR cards.
  const reviewers = reviewersByPr(snapshot);
  for (const p of snapshot.prs) p.reviewing = reviewers.get(p.number) ?? [];
  // The Claude sessions on each PR and issue now, for its cards and panel.
  const live = liveAgents({
    ...snapshot,
    issueNumbers: new Set(snapshot.issues.map((i) => i.number)),
    held: heldIssues(snapshot.issues, snapshot.claims),
  });
  for (const p of snapshot.prs) p.agents = live.prs.get(p.number) ?? [];
  snapshot.issueAgents = Object.fromEntries(live.issues);
  // Two people's work running into each other: from the paths their PCs sent, which stay here.
  const paths = new Map(
    (await loadTaskPaths(db))
      .filter((r) => r.paths?.length)
      .map((r) => [pathKey(r.login, r.machine, r.name), r.paths ?? []]),
  );
  const prFiles = new Map(
    (
      await db
        .select({ number: pullRequests.number, files: pullRequests.files })
        .from(pullRequests)
        .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'open')))
    ).flatMap((r) => (r.files?.length ? [[r.number, r.files] as const] : [])),
  );
  snapshot.collisions = findCollisions(snapshot, paths, { prFiles, ignore: config.collisions?.ignore });
  snapshot.collisionsSeen = (await db.select().from(collisionsSeen)).map((r) => ({
    login: r.login,
    key: r.key,
    logins: r.logins,
    issues: r.issues,
    prs: r.prs,
    paths: r.paths,
    pathCount: r.pathCount,
    seenAt: iso(r.seenAt),
  }));
  return snapshot;
}

/**
 * The merged PRs that close or refer to an open issue someone holds (its
 * assignee or claim): a `Refs #n` PR leaves its issue open while a part or
 * its test stays, and the issue's holder still has a PR for it.
 */
async function loadAssignedMerged(
  db: Db,
  repoId: number,
  config: Pick<FileConfig, 'bots'>,
  numbers: number[],
): Promise<AssignedMergedPr[]> {
  if (!numbers.length) return [];
  const held = new Set(numbers);
  const list = sql.join(
    numbers.map((n) => sql`${n}`),
    sql`, `,
  );
  const rows = await db
    .select({
      number: pullRequests.number,
      title: pullRequests.title,
      url: pullRequests.url,
      authorLogin: pullRequests.authorLogin,
      authorType: pullRequests.authorType,
      labels: pullRequests.labels,
      closesIssues: pullRequests.closesIssues,
      refsIssues: pullRequests.refsIssues,
      mergedAt: pullRequests.mergedAt,
    })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repoId, repoId),
        eq(pullRequests.state, 'merged'),
        isNotNull(pullRequests.mergedAt),
        sql`exists (select 1 from jsonb_array_elements_text(${pullRequests.closesIssues} || ${pullRequests.refsIssues}) n where n::int in (${list}))`,
      ),
    );
  return rows
    .filter((p) => !isBot(config, p.authorLogin, p.authorType))
    .map((p) => ({
      number: p.number,
      title: p.title,
      url: p.url,
      author: p.authorLogin,
      labels: p.labels,
      issues: linkedIssues(p).filter((n) => held.has(n)),
      mergedAt: iso(p.mergedAt as string),
    }))
    .sort((a, b) => a.number - b.number);
}

/** How far back the Control room's history reads, at least: Where the time goes compares two 30-day spans. */
const HISTORY_DAYS = 60;
/** Bugs in vs out's span, and a little more. */
const BUG_DAYS = 30;

/**
 * The Control room's history (src/widgets/control-room.ts): the stable
 * releases; the PRs merged since the latest of them, or in the last 60 days
 * if that is longer ago, each with its first review by someone else; the QA
 * issues open and closed since; the bugs opened or closed in 30 days.
 */
async function loadHistory(
  db: Db,
  repoId: number,
  config: Pick<FileConfig, 'bots'>,
  now: Date,
  open: (typeof issues.$inferSelect)[],
): Promise<Pick<Snapshot, 'stableReleases' | 'mergedRecent' | 'qaIssues' | 'recentBugs'>> {
  const stable = stableReleases(
    (
      await db
        .select({
          tag: releases.tag,
          name: releases.name,
          url: releases.url,
          prerelease: releases.prerelease,
          publishedAt: releases.publishedAt,
        })
        .from(releases)
        .where(
          and(
            eq(releases.repoId, repoId),
            eq(releases.draft, false),
            eq(releases.prerelease, false),
            isNotNull(releases.publishedAt),
          ),
        )
    ).map((r) => ({ ...r, publishedAt: r.publishedAt ? iso(r.publishedAt) : null })),
  );
  const back = new Date(now.getTime() - HISTORY_DAYS * 86_400_000).toISOString();
  const since = stable[0] && stable[0].publishedAt < back ? stable[0].publishedAt : back;
  // Only what the history reads, not the bodies: since the latest stable release can be months.
  const merged = (
    await db
      .select({
        number: pullRequests.number,
        title: pullRequests.title,
        url: pullRequests.url,
        authorLogin: pullRequests.authorLogin,
        authorType: pullRequests.authorType,
        authorAssociation: pullRequests.authorAssociation,
        labels: pullRequests.labels,
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
        createdAt: pullRequests.createdAt,
        mergedAt: pullRequests.mergedAt,
        mergedBy: pullRequests.mergedBy,
        headRef: pullRequests.headRef,
      })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, repoId),
          eq(pullRequests.state, 'merged'),
          isNotNull(pullRequests.mergedAt),
          gte(pullRequests.mergedAt, since),
        ),
      )
  ).filter((p) => !isBot(config, p.authorLogin, p.authorType));
  // The first review comment by a team member other than the author, under the team's headings (AGENTS.md
  // section 11): the stored bodies are the team's and the PR description workflow's only, and the workflow is
  // no reviewer.
  const first = merged.length
    ? await db
        .select({ pr: prComments.prNumber, at: sql<string>`min(${prComments.createdAt})` })
        .from(prComments)
        .innerJoin(
          pullRequests,
          and(eq(pullRequests.repoId, prComments.repoId), eq(pullRequests.number, prComments.prNumber)),
        )
        .where(
          and(
            eq(prComments.repoId, repoId),
            inArray(
              prComments.prNumber,
              merged.map((p) => p.number),
            ),
            sql`${prComments.authorLogin} is distinct from ${pullRequests.authorLogin}`,
            sql`coalesce(lower(${prComments.authorLogin}), '') not in ('github-actions', 'github-actions[bot]')`,
            sql`${prComments.body} ~* '^\\s*## (Review|Relecture|Maintainer review|Changes requested)'`,
          ),
        )
        .groupBy(prComments.prNumber)
    : [];
  const firstAt = new Map(first.map((f) => [f.pr, iso(f.at)]));
  // Only the columns the history reads, not the bodies: since the latest stable release can be months.
  const qaColumns = {
    number: issues.number,
    labels: issues.labels,
    qa: issues.qa,
    boardStatus: issues.boardStatus,
    state: issues.state,
    statusSince: issues.statusSince,
    qaCommentedAt: issues.qaCommentedAt,
    closedAt: issues.closedAt,
  };
  const closed = await db
    .select(qaColumns)
    .from(issues)
    .where(
      and(
        eq(issues.repoId, repoId),
        eq(issues.state, 'closed'),
        gte(issues.closedAt, since),
        sql`exists (select 1 from jsonb_array_elements_text(${issues.labels}) l where lower(l) = ${QA_LABEL})`,
      ),
    );
  const qaIssue = (i: Pick<typeof issues.$inferSelect, keyof typeof qaColumns>): QaIssue => ({
    number: i.number,
    qa: i.qa,
    boardStatus: i.boardStatus,
    state: i.state === 'closed' ? 'closed' : 'open',
    statusSince: i.statusSince ? iso(i.statusSince) : null,
    qaCommentedAt: i.qaCommentedAt ? iso(i.qaCommentedAt) : null,
    closedAt: i.closedAt ? iso(i.closedAt) : null,
  });
  const bugSince = new Date(now.getTime() - BUG_DAYS * 86_400_000).toISOString();
  const bugs = await db
    .select({
      number: issues.number,
      createdAt: issues.createdAt,
      closedAt: issues.closedAt,
      stateReason: issues.stateReason,
      authorLogin: issues.authorLogin,
      authorType: issues.authorType,
    })
    .from(issues)
    .where(
      and(
        eq(issues.repoId, repoId),
        or(gte(issues.createdAt, bugSince), gte(issues.closedAt, bugSince)),
        // Issue type Bug, or the bug label, whatever the case.
        or(
          sql`lower(${issues.issueType}) = 'bug'`,
          sql`exists (select 1 from jsonb_array_elements_text(${issues.labels}) l where lower(l) = 'bug')`,
        ),
      ),
    );
  return {
    stableReleases: stable,
    mergedRecent: merged.map(
      (p): MergedPr => ({
        number: p.number,
        title: p.title,
        url: p.url,
        author: p.authorLogin,
        authorAssociation: p.authorAssociation,
        isBot: false,
        labels: p.labels,
        issues: linkedIssues(p),
        createdAt: p.createdAt ? iso(p.createdAt) : null,
        mergedAt: iso(p.mergedAt as string),
        firstReviewAt: firstAt.get(p.number) ?? null,
        mergedBy: p.mergedBy,
        headRef: p.headRef,
      }),
    ),
    qaIssues: [...open, ...closed].filter((i) => hasQaLabel(i.labels)).map(qaIssue),
    recentBugs: bugs
      .filter((i) => !isBot(config, i.authorLogin, i.authorType))
      .map(
        (i): RecentBug => ({
          number: i.number,
          createdAt: i.createdAt ? iso(i.createdAt) : null,
          closedAt: i.closedAt ? iso(i.closedAt) : null,
          stateReason: i.stateReason,
        }),
      ),
  };
}

/** The latest review comment (`## Review`, `## Maintainer review`, `## Changes requested`) per PR and author, in the last two weeks, and whether it asks for changes. */
async function loadReviewsPosted(db: Db, repoId: number, now: Date): Promise<ReviewPosted[]> {
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const rows = await db
    .select({
      pr: prComments.prNumber,
      author: prComments.authorLogin,
      at: sql<string>`max(${prComments.createdAt})`,
      // Whether the latest one asks for changes: the headings of ASK_HEADING (src/domain/pr-state.ts).
      asked: sql<boolean>`(array_agg(${prComments.body} ~* '^\\s*## (Maintainer review|Changes requested)' order by ${prComments.createdAt} desc, ${prComments.id} desc))[1]`,
      // Posted by the PR's own author: the agents' workflow posts a `## Review` on its own PR.
      // Columns named in full: unqualified, `author_login` would be the inner table's own.
      own: sql<boolean>`exists (select 1 from pull_requests p where p.repo_id = ${repoId} and p.number = "pr_comments"."pr_number" and lower(p.author_login) = lower("pr_comments"."author_login"))`,
    })
    .from(prComments)
    .where(
      and(
        eq(prComments.repoId, repoId),
        sql`${prComments.createdAt} >= ${since}`,
        // The team's review headings (AGENTS.md section 11), whatever spacing comes first.
        sql`${prComments.body} ~ '^\\s*## (Review|Maintainer review|Changes requested)'`,
      ),
    )
    .groupBy(prComments.prNumber, prComments.authorLogin);
  return rows
    .filter((r) => r.author)
    .map((r) => ({
      pr: r.pr,
      author: r.author as string,
      at: iso(r.at),
      askedChanges: !!r.asked,
      ...(r.own ? { own: true } : {}),
    }));
}

/** The team reviews logged this week (src/sync/review-log.ts), whether each is on the reviewer's own PR. */
async function loadLoggedWeek(db: Db, repoId: number, now: Date): Promise<PostedReview[]> {
  const rows = await db
    .select({
      pr: reviewLog.prNumber,
      author: reviewLog.authorLogin,
      at: reviewLog.postedAt,
      // Columns named in full, as in loadReviewsPosted.
      own: sql<boolean>`exists (select 1 from pull_requests p where p.repo_id = ${repoId} and p.number = "review_log"."pr_number" and lower(p.author_login) = lower("review_log"."author_login"))`,
    })
    .from(reviewLog)
    .where(and(eq(reviewLog.repoId, repoId), gte(reviewLog.postedAt, weekStart(now).toISOString())));
  return rows.map((r) => ({ pr: r.pr, author: r.author, at: iso(r.at), ...(r.own ? { own: true } : {}) }));
}

/** A session as the snapshot holds it: its Remote Control id is its owner's alone (GET /api/work/links). */
const withoutRemote = (list: AgentSession[]): SnapshotSession[] => list.map(({ remote: _, ...s }) => s);

/** The reporters' tasks, times as ISO; no session's Remote Control id. */
export async function loadAgentRows(db: Db): Promise<SnapshotAgentRow[]> {
  const rows = await loadAgentTasks(db);
  const t = (x: string | null) => (x ? iso(x) : null);
  return rows.map((r) => ({
    login: r.login,
    machine: r.machine,
    reportedAt: iso(r.reportedAt),
    sessions: withoutRemote(r.sessions),
    hook: r.hook,
    rulesBehind: r.rulesBehind,
    task: r.task
      ? {
          name: r.task.name,
          branch: r.task.branch,
          lastCommitAt: t(r.task.lastCommitAt),
          lastCommit: r.task.lastCommit,
          lastChangeAt: t(r.task.lastChangeAt),
          agentAt: t(r.task.agentAt),
          changedFiles: r.task.changedFiles,
          ahead: r.task.ahead,
          firstSeenAt: iso(r.task.firstSeenAt),
          sessions: withoutRemote(r.task.sessions),
          head: r.task.head,
          parents: r.task.parents,
          upstream: r.task.upstream,
          unpushed: r.task.unpushed,
          rulesBehind: r.task.rulesBehind,
        }
      : null,
  }));
}

async function loadPhase2(
  db: Db,
  repoId: number,
  config: Pick<FileConfig, 'bots'>,
): Promise<Omit<Phase2Snapshot, 'board'>> {
  const [repo] = await db.select().from(repos).where(eq(repos.id, repoId));
  const [rollup] = repo?.headSha
    ? await db
        .select()
        .from(checkRollups)
        .where(and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, repo.headSha)))
    : [];
  const rels = await db
    .select()
    .from(releases)
    .where(and(eq(releases.repoId, repoId), eq(releases.draft, false)))
    .orderBy(desc(releases.publishedAt))
    .limit(20);
  const ms = await db.select().from(milestones).where(eq(milestones.repoId, repoId));
  const runs = await db
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.repoId, repoId))
    .orderBy(desc(workflowRuns.createdAt))
    .limit(30);
  const jobs = await db
    .select()
    .from(runnerJobs)
    .where(eq(runnerJobs.repoId, repoId))
    .orderBy(desc(runnerJobs.createdAt))
    .limit(300);
  const [tasks] = await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks'));
  const merged = await db
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'merged')))
    .orderBy(desc(pullRequests.mergedAt))
    .limit(60);
  const opened = await db
    .select()
    .from(issues)
    .where(eq(issues.repoId, repoId))
    .orderBy(desc(issues.createdAt))
    .limit(60);
  const human = <T extends { authorLogin: string | null; authorType: string | null }>(rows: T[]) =>
    rows.filter((r) => !isBot(config, r.authorLogin, r.authorType)).slice(0, 50);

  return {
    repo: repo
      ? {
          owner: repo.owner,
          name: repo.name,
          defaultBranch: repo.defaultBranch,
          head: repo.headSha
            ? { sha: repo.headSha, committedAt: iso(repo.headCommittedAt), message: repo.headMessage }
            : null,
          headRollup: rollup
            ? {
                state: rollup.state,
                source: rollup.source,
                contexts: rollup.contexts.map(
                  (c): CheckContext =>
                    c.kind === 'CheckRun'
                      ? {
                          kind: 'CheckRun',
                          name: c.name,
                          status: c.status,
                          conclusion: c.conclusion,
                          startedAt: c.startedAt,
                        }
                      : { kind: 'StatusContext', context: c.context, state: c.state },
                ),
              }
            : null,
        }
      : null,
    releases: rels.map((r) => ({
      id: r.id,
      tag: r.tag,
      name: r.name,
      prerelease: r.prerelease,
      url: r.url,
      publishedAt: iso(r.publishedAt),
      updatedAt: iso(r.updatedAt),
      assets: r.assets,
    })),
    milestones: ms.map((m) => ({
      number: m.number,
      title: m.title,
      state: m.state,
      url: m.url,
      dueOn: iso(m.dueOn),
      openIssues: m.openIssues,
      closedIssues: m.closedIssues,
      closedAt: iso(m.closedAt),
      updatedAt: iso(m.updatedAt),
    })),
    queueRuns: runs.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      conclusion: r.conclusion,
      headBranch: r.headBranch,
      url: r.url,
      createdAt: iso(r.createdAt),
      updatedAt: r.updatedAt ? iso(r.updatedAt) : null,
    })),
    runnerJobs: jobs.map((j) => ({
      id: j.id,
      name: j.name,
      workflow: j.workflow,
      labels: j.labels,
      runnerName: j.runnerName,
      status: j.status,
      conclusion: j.conclusion,
      url: j.url,
      createdAt: iso(j.createdAt),
      startedAt: j.startedAt ? iso(j.startedAt) : null,
      completedAt: j.completedAt ? iso(j.completedAt) : null,
    })),
    // Only a read of It's a Plan's (it counts its tasks): not the TASKS.md summary a Hub kept before.
    tasks:
      typeof (tasks?.value as { count?: unknown } | null)?.count === 'number'
        ? (tasks?.value as TasksSummary & { fetchedAt?: string; count: number })
        : null,
    activity: {
      merged: human(merged.filter((p) => p.mergedAt)).map((p) => ({
        number: p.number,
        title: p.title,
        url: p.url,
        author: p.authorLogin,
        mergedBy: p.mergedBy,
        at: iso(p.mergedAt as string),
      })),
      opened: human(opened.filter((i) => i.createdAt)).map((i) => ({
        number: i.number,
        title: i.title,
        url: i.url,
        author: i.authorLogin,
        at: iso(i.createdAt as string),
      })),
    },
  };
}
