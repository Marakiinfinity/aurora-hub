// The planners' Control room (/plan, GET /api/plan): the project manager's
// items from their work (src/widgets/my-work.ts), never a maintainer's (no
// PR decision, merge or run approval); the Triage inbox, oldest first; the
// team's load, what each dev, QA and contributor has on now, each piece of
// work counted once; and six cards on the flow: where the time goes, the
// wait for a first review, the QA queue, bugs in vs out, crash health and
// what the next release would ship. Pure, for the tests: the route gives the
// people who sign in.

import { workRoles } from '../access/access.js';
import { latestBuilds } from '../domain/builds.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import { entryName, focusEnded, type ReviewDuty } from '../domain/priorities.js';
import { hasQaLabel } from '../domain/qa.js';
import { type ClosingCard, closingCard } from './closing.js';
import { isEpic } from './epics.js';
import {
  focusNames,
  focusView,
  isOutside,
  type MergedPr,
  type QaIssue,
  type Snapshot,
  type SnapshotPr,
  weekDone,
} from './model.js';
import { buildMyWork, type Role, TO_TEST, type WorkItem } from './my-work.js';
import { buildReleases } from './releases.js';

export interface TriageIssue {
  number: number;
  title: string;
  url: string;
  priority: string | null;
  assignees: string[];
  labels: string[];
  /** In Triage since: its column's change, else when it was opened. */
  since: string | null;
  /** Offered to them by a planner, in the Hub (Contribute): not yet an assignment. */
  offeredTo: string[];
}

/** Someone who signs in, as the Control room knows them: for View as and the offers' picker. */
export interface PlanPerson {
  login: string;
  roles: Role[];
}

/**
 * What one person has on now, each piece of work in one place: an issue
 * assigned to them (a claim counts) with no open PR yet; once an open PR
 * closes it or refers to it, that PR, its author's; once merged and in
 * Waiting Review, its QA's test. Done and epics never count.
 */
export interface LoadRow {
  login: string;
  /** Open issues assigned or claimed, Done and Waiting Review left out, that no open PR closes or refers to. */
  issues: number;
  /** Their open PRs, drafts and those on hold or in line included. */
  prs: number;
  /** Issues given to them to test (qa-assigned, the board's QA field) in Waiting Review, not answered by them since. */
  toTest: number;
  /** Also listed in another group: a dev who is a QA too, and the other way round. */
  also: 'dev' | 'qa' | null;
  /**
   * A reviewer the planners named: the PRs they reviewed this week (from
   * Monday 00:00 UTC) and their weekly review duty, if any. Absent for
   * anyone else, and from rows built before it.
   */
  reviews?: { done: number; duty: ReviewDuty | null };
}

export interface TeamLoad {
  devs: LoadRow[];
  qa: LoadRow[];
  /** The contributors with something on, the most first. */
  contributors: LoadRow[];
  /** Every contributor, idle ones included: those who sign in as one, and outside authors of open PRs. */
  contributorCount: number;
}

export interface ControlRoomModel {
  computedAt: string;
  /** The project manager's items, as their work places them: never a maintainer's. */
  act: WorkItem[];
  triage: TriageIssue[];
  people: PlanPerson[];
  team: TeamLoad;
  /** The six cards at the top: where things stand and which way they go. */
  cards: ControlRoomCards;
  steering: {
    focus: string | null;
    /** The Focus a planner is asked about: it ended (its date, or its milestone shipped), or it has no end. */
    focusDue: FocusDue | null;
    offers: number;
    claims: number;
  };
}

/** Why the Control room asks a planner about the Focus. */
export type FocusDue =
  | { why: 'date'; at: string; items: string }
  | { why: 'milestone'; milestone: string; items: string }
  | { why: 'no-end'; items: string };

/**
 * The Focus a planner should renew: one that ended orders nothing until
 * they do; one with no end (moved from the team focus) holds, but isn't
 * time-boxed yet. Following the oldest open milestone needs nothing.
 */
export function focusDue(snap: Pick<Snapshot, 'priorities' | 'milestones' | 'board' | 'computedAt'>): FocusDue | null {
  const f = snap.priorities?.focus;
  if (!f) return null;
  const names = focusNames(snap);
  const items = f.follow
    ? 'the oldest open milestone'
    : f.items.map((i) => entryName({ ...i, hard: false, name: names(i) })).join(', ');
  const ended = focusEnded(f, snap.milestones, snap.computedAt);
  if (ended?.why === 'date') return { why: 'date', at: ended.at, items };
  if (ended?.why === 'milestone')
    return {
      why: 'milestone',
      milestone: names({ milestone: ended.milestone }) ?? `milestone ${ended.milestone}`,
      items,
    };
  if (!f.follow && !f.endsAt && f.untilMilestone === null) return { why: 'no-end', items };
  return null;
}

/** Where the time goes: the PRs merged in the last `days`, from opened to done (tested, or merged with no QA). */
export interface TimeCard {
  days: number;
  /** The PRs done in the span: merged with no QA issue, or merged and tested. */
  count: number;
  /** Median hours from opened to done; null with none. */
  hours: number | null;
  /** The same over the `days` before; null with none. */
  previous: number | null;
  /** Median hours of each stage, over the PRs that went through it. */
  stages: { firstReview: number | null; review: number | null; qa: number | null };
}

export interface ControlRoomCards {
  time: TimeCard;
  /** Open PRs on a reviewer's move with no review by anyone else yet (src/widgets/control-room.ts). */
  reviewWait: {
    waiting: number;
    oldestHours: number | null;
    /** Median hours waited, the team's PRs and the contributors'. */
    team: number | null;
    contributors: number | null;
    /** Outside contributors' PRs waiting for a review slot. */
    inLine: number;
  };
  /** Issues in Waiting Review a QA hasn't had their say on since; the last 7 days' in and out. */
  qaQueue: {
    toTest: number;
    oldestHours: number | null;
    /** QA issues whose QA commented in the last 7 days. */
    tested: number;
    /** QA issues a PR merged for in the last 7 days. */
    arrived: number;
  };
  /** The QAs' Passes waiting for a planner to close the issue (#183, ./closing.ts), and the last 7 days' answers. */
  closing: ClosingCard;
  /** Bugs opened and closed in the last `days` (those closed as not planned or duplicate left out of both). */
  bugs: { days: number; opened: number; closed: number };
  /** Crash reports since the latest nightly, against the span between the one before it and it. */
  crashes: {
    /** The latest nightly; null with none (then the last 7 days against the 7 before). */
    build: { tag: string; publishedAt: string } | null;
    previousBuild: { tag: string; publishedAt: string } | null;
    reports: number;
    previous: number;
    /** Signatures first reported in the span. */
    newSignatures: number;
    /** The most reported signature in the span. */
    top: { signature: string; reports: number } | null;
  };
  /** The PRs merged since the latest stable release (src/widgets/releases.ts), by what QA says. */
  ship: {
    since: { tag: string; name: string | null; url: string | null; publishedAt: string } | null;
    merged: number;
    /** Every QA issue it waits on (qaOf) tested since it merged: the QA's comment, closed or Done. */
    tested: number;
    /** A QA issue still to test. */
    testing: number;
    /** No QA issue linked. */
    noQa: number;
  };
}

const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
const hasLabel = (p: SnapshotPr, l: string) => p.labels.some((x) => x.toLowerCase() === l);

function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2;
}

/**
 * The team's load on `snap` (LoadRow): the devs and the QAs who sign in,
 * each listed, idle ones too; the contributors (who sign in as one, and
 * outside authors of open PRs) only when they have something on. The most
 * first, then by login.
 */
export function buildTeamLoad(
  people: readonly { login: string; roles: readonly string[] }[],
  snap: Snapshot,
): TeamLoad {
  const key = (l: string) => l.toLowerCase();
  const prs = new Map<string, number>();
  const linked = new Set<number>();
  for (const p of snap.prs) {
    if (p.isBot) continue;
    for (const n of linkedIssues(p)) linked.add(n);
    if (p.author) prs.set(key(p.author), (prs.get(key(p.author)) ?? 0) + 1);
  }
  const issues = new Map<string, number>();
  const toTest = new Map<string, number>();
  const qaNames = new Map<string, string>();
  for (const b of snap.board) {
    if (isEpic(b) || b.boardStatus === 'Done') continue;
    if (b.boardStatus === TO_TEST) {
      // As To test has it: not once the QA has had their say since it got there.
      const answered = !!b.qaCommentedAt && !!b.statusSince && b.qaCommentedAt > b.statusSince;
      if (b.qa && hasQaLabel(b.labels) && !answered) {
        toTest.set(key(b.qa), (toTest.get(key(b.qa)) ?? 0) + 1);
        qaNames.set(key(b.qa), b.qa);
      }
      continue;
    }
    if (linked.has(b.number)) continue;
    for (const a of new Set(b.assignees.map(key))) issues.set(a, (issues.get(a) ?? 0) + 1);
  }
  const named = snap.priorities?.reviewers ?? {};
  const row = (login: string, also: LoadRow['also'] = null): LoadRow => ({
    login,
    issues: issues.get(key(login)) ?? 0,
    prs: prs.get(key(login)) ?? 0,
    toTest: toTest.get(key(login)) ?? 0,
    also,
    ...(Object.hasOwn(named, key(login))
      ? { reviews: { done: weekDone(login, snap), duty: snap.priorities?.reviewDuty?.[key(login)] ?? null } }
      : {}),
  });
  const devs: LoadRow[] = [];
  const qa: LoadRow[] = [];
  const contributors: LoadRow[] = [];
  const known = new Set<string>();
  for (const p of people) {
    if (known.has(key(p.login))) continue;
    known.add(key(p.login));
    const hats = workRoles(p.roles);
    const dev = hats.includes('dev');
    const isQa = hats.includes('qa');
    if (dev) devs.push(row(p.login, isQa ? 'qa' : null));
    if (isQa) qa.push(row(p.login, dev ? 'dev' : null));
    if (!dev && !isQa && hats.includes('contributor')) contributors.push(row(p.login));
  }
  // Someone named to test who doesn't sign in as a QA is in QA too, so its count matches the QA queue's.
  const inQa = new Set(qa.map((r) => key(r.login)));
  for (const [k, login] of qaNames) {
    if (inQa.has(k)) continue;
    const dev = devs.find((r) => key(r.login) === k);
    if (dev) dev.also = 'qa';
    qa.push(row(dev?.login ?? login, dev ? 'dev' : null));
  }
  // Outside authors who don't sign in are contributors too.
  for (const p of snap.prs)
    if (p.author && !p.isBot && isOutside(p) && !known.has(key(p.author))) {
      known.add(key(p.author));
      contributors.push(row(p.author));
    }
  const devWork = (r: LoadRow) => r.issues + r.prs;
  const order = (work: (r: LoadRow) => number) => (a: LoadRow, b: LoadRow) =>
    work(b) - work(a) || a.login.localeCompare(b.login, 'en', { sensitivity: 'base' });
  return {
    devs: devs.sort(order(devWork)),
    qa: qa.sort(order((r) => r.toTest)),
    contributors: contributors.filter((r) => devWork(r) > 0).sort(order(devWork)),
    contributorCount: contributors.length,
  };
}

/** The Control room for `planner` on the full snapshot. `people`: whoever signs in, with their roles, and the planners. */
export function buildControlRoom(
  planner: { login: string; roles: readonly string[] },
  snap: Snapshot,
  people: readonly { login: string; roles: readonly string[] }[],
): ControlRoomModel {
  const now = new Date(snap.computedAt);
  // Their project manager's items alone: a planner who is also a maintainer has their PR moves on Today.
  const work = buildMyWork(planner.login, snap, { roles: [...planner.roles] });
  const act = work.items.filter((i) => i.relation === 'planner');

  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const triage = snap.board
    .filter((b) => b.boardStatus === 'Triage' && !isEpic(b))
    .map((b) => ({
      number: b.number,
      title: b.title,
      url: b.url,
      priority: issueOf.get(b.number)?.priority ?? null,
      assignees: b.assignees,
      labels: b.labels,
      since: b.statusSince ?? b.createdAt ?? null,
      offeredTo: (snap.offers ?? []).filter((o) => o.number === b.number).map((o) => o.login),
    }))
    .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? '') || a.number - b.number);

  // Open PRs in review, as the pipeline places them: no bot's, no draft, none hidden (on hold, waiting for a slot).
  const open = snap.prs.filter((p) => !p.isBot && !p.isDraft && !p.state.hidden);
  // Reviewed by someone else, as far as the Hub knows: a review comment of the last 14 days by anyone but the author.
  const reviewers = new Map<number, string[]>();
  for (const r of snap.reviewsPosted ?? []) reviewers.set(r.pr, [...(reviewers.get(r.pr) ?? []), r.author]);
  // Waiting for a first review: on nobody's but the reviewer's move (no red CI, no changes asked), reviewed by
  // nobody but its author: no verdict at all, or the author's own the only review the Hub has.
  const waitingFirst = open.filter((p) => {
    if (p.state.waiting || p.state.queue.state) return false;
    const by = reviewers.get(p.number) ?? [];
    if (by.some((a) => !same(a, p.author ?? ''))) return false;
    if (isOutside(p) && p.slotReviewed) return false;
    return p.state.review.state === 'Pending' || by.some((a) => same(a, p.author ?? ''));
  });
  const hours = (p: SnapshotPr) => (now.getTime() - Date.parse(p.createdAt ?? p.updatedAt)) / 3_600_000;
  const outside = waitingFirst.filter(isOutside);
  const team = waitingFirst.filter((p) => !isOutside(p));

  return {
    computedAt: snap.computedAt,
    act,
    triage,
    people: people.map((p) => ({
      login: p.login,
      roles: workRoles(p.roles),
    })),
    team: buildTeamLoad(people, snap),
    cards: {
      time: timeCard(snap, now),
      reviewWait: {
        waiting: waitingFirst.length,
        oldestHours: waitingFirst.length ? Math.max(...waitingFirst.map(hours)) : null,
        team: median(team.map(hours)),
        contributors: median(outside.map(hours)),
        inLine: snap.prs.filter((p) => !p.isBot && isOutside(p) && hasLabel(p, PR_SLOT_LABEL)).length,
      },
      qaQueue: qaQueueCard(snap, now),
      closing: closingCard(snap),
      bugs: bugsCard(snap, now),
      crashes: crashesCard(snap, now),
      ship: shipCard(snap),
    },
    steering: {
      focus: focusView(planner.login, snap).team,
      focusDue: focusDue(snap),
      // Issues offered, however many people each is offered to.
      offers: new Set((snap.offers ?? []).map((o) => o.number)).size,
      claims: (snap.claims ?? []).length,
    },
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const between = (from: string | null | undefined, to: string | null | undefined) =>
  from && to && to >= from ? (Date.parse(to) - Date.parse(from)) / HOUR : null;

/**
 * A PR's `Closes #n` closes the issue as it merges, and a board's "item
 * closed" workflow sets it Done right after: within this of the merge, a
 * close or a move to Done is the merge's, not the QA's say.
 */
const BY_THE_MERGE_MS = 10 * 60_000;
const byTheMerge = (at: string, mergedAt: string) => Date.parse(at) - Date.parse(mergedAt) <= BY_THE_MERGE_MS;

/**
 * The QA issues a merged PR waits on: those it is linked to, but one closed
 * before the merge (or closed at a time the Hub doesn't know), or set Done
 * before it or with it, which has nothing left to test for it. One the merge
 * closed but left in Waiting Review still waits for its QA.
 */
function qaOf(p: MergedPr, qa: Map<number, QaIssue>): QaIssue[] {
  return p.issues
    .map((n) => qa.get(n))
    .filter(
      (i): i is QaIssue =>
        !!i &&
        !(i.state === 'closed' && (!i.closedAt || i.closedAt < p.mergedAt)) &&
        !(i.boardStatus === 'Done' && i.statusSince && byTheMerge(i.statusSince, p.mergedAt)),
    );
}

/**
 * When the QA had their say on `i` after `mergedAt` (null: any time): their
 * comment, its closing or its move to Done, but not the merge's own close;
 * null while still to test.
 */
function testedAfter(i: QaIssue, mergedAt: string | null): string | null {
  if (i.qaCommentedAt && (!mergedAt || i.qaCommentedAt > mergedAt)) return i.qaCommentedAt;
  if (i.closedAt && (!mergedAt || !byTheMerge(i.closedAt, mergedAt))) return i.closedAt;
  if (i.boardStatus === 'Done' && i.statusSince && (!mergedAt || i.statusSince > mergedAt)) return i.statusSince;
  return null;
}

/**
 * Where the time goes, over the PRs merged in the last 30 days: from opened
 * to the first review by someone else, from it to the merge, from the merge
 * to the QA's say on every QA issue it is linked to. Done: merged with no QA
 * issue, or tested; one still to test isn't counted yet.
 */
export function timeCard(snap: Snapshot, now: Date, days = 30): TimeCard {
  const qa = new Map((snap.qaIssues ?? []).map((i) => [i.number, i]));
  const span = (from: number, to: number) => {
    const start = new Date(now.getTime() - from * DAY).toISOString();
    const end = new Date(now.getTime() - to * DAY).toISOString();
    const totals: number[] = [];
    const firstReview: number[] = [];
    const review: number[] = [];
    const qaWait: number[] = [];
    for (const p of snap.mergedRecent ?? []) {
      if (p.isBot || p.mergedAt < start || p.mergedAt >= end) continue;
      const first = p.firstReviewAt && p.firstReviewAt <= p.mergedAt ? p.firstReviewAt : null;
      const wait = between(p.createdAt, first);
      if (wait != null) firstReview.push(wait);
      const rev = between(first, p.mergedAt);
      if (rev != null) review.push(rev);
      const linked = qaOf(p, qa);
      const tested = linked.map((i) => testedAfter(i, p.mergedAt));
      if (tested.some((t) => !t)) continue;
      const done = tested.length ? (tested as string[]).sort().at(-1) : p.mergedAt;
      if (tested.length) {
        const q = between(p.mergedAt, done);
        if (q != null) qaWait.push(q);
      }
      const total = between(p.createdAt, done);
      if (total != null) totals.push(total);
    }
    return { totals, firstReview, review, qaWait };
  };
  const cur = span(days, 0);
  return {
    days,
    count: cur.totals.length,
    hours: median(cur.totals),
    previous: median(span(2 * days, days).totals),
    stages: { firstReview: median(cur.firstReview), review: median(cur.review), qa: median(cur.qaWait) },
  };
}

/** The QA queue: to test now, as Today's To test has it, and the last 7 days' in and out. */
export function qaQueueCard(snap: Snapshot, now: Date): ControlRoomCards['qaQueue'] {
  const week = new Date(now.getTime() - 7 * DAY).toISOString();
  const waiting = snap.board.filter(
    (b) =>
      b.boardStatus === TO_TEST &&
      !!b.qa &&
      hasQaLabel(b.labels) &&
      !isEpic(b) &&
      !(b.qaCommentedAt && b.statusSince && b.qaCommentedAt > b.statusSince),
  );
  const qaNumbers = new Set((snap.qaIssues ?? []).map((i) => i.number));
  const arrived = new Set(
    (snap.mergedRecent ?? [])
      .filter((p) => p.mergedAt >= week)
      .flatMap((p) => p.issues.filter((n) => qaNumbers.has(n))),
  );
  // Tested as the other cards have it (testedAfter): the QA's say since the latest merge for
  // the issue, a comment or its closing or move to Done; not a comment on one tested long ago.
  const lastMerge = new Map<number, string>();
  for (const p of snap.mergedRecent ?? [])
    for (const n of p.issues) if (p.mergedAt > (lastMerge.get(n) ?? '')) lastMerge.set(n, p.mergedAt);
  const tested = (snap.qaIssues ?? []).filter((i) => {
    const at = testedAfter(i, lastMerge.get(i.number) ?? null);
    return !!at && at >= week;
  });
  return {
    toTest: waiting.length,
    oldestHours: waiting.length
      ? Math.max(...waiting.map((b) => between(b.statusSince ?? b.updatedAt, now.toISOString()) ?? 0))
      : null,
    tested: tested.length,
    arrived: arrived.size,
  };
}

/**
 * Bugs in vs out over `days`: those opened, and those closed as done. A bug
 * closed as not planned or a duplicate was never one to fix: in neither.
 */
export function bugsCard(snap: Snapshot, now: Date, days = 14): ControlRoomCards['bugs'] {
  const since = new Date(now.getTime() - days * DAY).toISOString();
  const bugs = (snap.recentBugs ?? []).filter((b) => b.stateReason !== 'not_planned' && b.stateReason !== 'duplicate');
  return {
    days,
    opened: bugs.filter((b) => !!b.createdAt && b.createdAt >= since).length,
    closed: bugs.filter((b) => !!b.closedAt && b.closedAt >= since).length,
  };
}

/** Crash health: reports since the latest nightly against the span before it, by the nightlies' dates. */
export function crashesCard(snap: Snapshot, now: Date): ControlRoomCards['crashes'] {
  const nightlies = (snap.releases ?? [])
    .filter((r) => r.prerelease && r.publishedAt)
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  const latest = latestBuilds(snap.releases ?? []).nightly;
  const before = nightlies.find((r) => latest?.publishedAt && (r.publishedAt ?? '') < latest.publishedAt);
  const since = latest?.publishedAt ?? new Date(now.getTime() - 7 * DAY).toISOString();
  const from = before?.publishedAt ?? new Date(Date.parse(since) - 7 * DAY).toISOString();
  const crashes = (snap.crashes ?? []).filter((c) => c.createdAt);
  const inSpan = crashes.filter((c) => (c.createdAt as string) >= since);
  const firstSeen = new Map<string, string>();
  const counts = new Map<string, { signature: string; reports: number }>();
  for (const c of crashes) {
    if (!c.signature) continue;
    const key = c.signature.toLowerCase();
    const at = c.createdAt as string;
    if (!firstSeen.has(key) || at < (firstSeen.get(key) as string)) firstSeen.set(key, at);
    if (at >= since) counts.set(key, { signature: c.signature, reports: (counts.get(key)?.reports ?? 0) + 1 });
  }
  const top = [...counts.values()].sort((a, b) => b.reports - a.reports || a.signature.localeCompare(b.signature))[0];
  const build = (r: { tag: string; publishedAt: string | null } | null | undefined) =>
    r?.publishedAt ? { tag: r.tag, publishedAt: r.publishedAt } : null;
  return {
    build: build(latest),
    previousBuild: build(before),
    reports: inSpan.length,
    previous: crashes.filter((c) => (c.createdAt as string) >= from && (c.createdAt as string) < since).length,
    newSignatures: [...counts.keys()].filter((k) => (firstSeen.get(k) as string) >= since).length,
    top: top ?? null,
  };
}

/** Waiting to ship: what the next stable release would bring (the Releases page's rule), by what QA says. */
export function shipCard(snap: Snapshot): ControlRoomCards['ship'] {
  const stable = snap.stableReleases ?? [];
  const merged = (snap.mergedRecent ?? []).filter((p) => !p.isBot);
  const { unreleased } = buildReleases(
    stable,
    merged.map((p) => ({
      number: p.number,
      title: p.title,
      url: p.url,
      author: p.author,
      mergedBy: p.mergedBy,
      mergedAt: p.mergedAt,
    })),
    0,
  );
  const latest = stable[0]?.publishedAt;
  const qa = new Map((snap.qaIssues ?? []).map((i) => [i.number, i]));
  let tested = 0;
  let testing = 0;
  let noQa = 0;
  for (const p of merged) {
    if (latest && p.mergedAt < latest) continue;
    const linked = qaOf(p, qa);
    if (!linked.length) noQa++;
    // Done with no time the Hub knows: nothing left to test either. A close the merge made is no test.
    else if (linked.every((i) => testedAfter(i, p.mergedAt) || (i.boardStatus === 'Done' && !i.statusSince))) tested++;
    else testing++;
  }
  const since = stable[0];
  return {
    since: since ? { tag: since.tag, name: since.name, url: since.url, publishedAt: since.publishedAt } : null,
    merged: unreleased.total,
    tested,
    testing,
    noQa,
  };
}
