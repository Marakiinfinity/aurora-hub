// The planners' Control room (/plan, GET /api/plan): the project manager's
// items from their work (src/widgets/my-work.ts), never a maintainer's (no
// PR decision, merge or run approval); the Triage inbox, oldest first; the
// team's load, what each dev, QA and contributor has on now, each piece of
// work counted once; and the flow: the wait for a first review
// (contributors' PRs against the team's), the merge queue, the PRs past
// their stuck limit, the outside PRs in line. Pure, for the tests: the route
// gives the people who sign in.

import { workRoles } from '../access/access.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { placeOf } from '../domain/pipeline.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import { hasQaLabel } from '../domain/qa.js';
import { isEpic } from './epics.js';
import { buildMergeQueue, typicalQueueMinutes } from './merge-queue.js';
import { focusView, isOutside, type Snapshot, type SnapshotPr } from './model.js';
import { buildMyWork, type Role, TO_TEST, type WorkItem } from './my-work.js';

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
  /** Issues given to them to test (qa-assigned, the board's QA field) in Waiting Review. */
  toTest: number;
  /** Also listed in another group: a dev who is a QA too, and the other way round. */
  also: 'dev' | 'qa' | null;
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
  flow: {
    /** Median hours open PRs have waited for a first review, contributors' and the team's; null with none. */
    firstReview: { outside: number | null; team: number | null; outsideCount: number; teamCount: number };
    /** Minutes a green merge group usually takes; null under 3 groups. */
    queueMinutes: number | null;
    queued: number;
    /** Open PRs past their lane's stuck limit (src/domain/pipeline.ts), the longest first. */
    stuck: number[];
    /** Outside contributors' PRs waiting for a review slot. */
    inLine: number;
  };
  steering: { focus: string | null; offers: number; claims: number };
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
  for (const b of snap.board) {
    if (isEpic(b) || b.boardStatus === 'Done') continue;
    if (b.boardStatus === TO_TEST) {
      if (b.qa && hasQaLabel(b.labels)) toTest.set(key(b.qa), (toTest.get(key(b.qa)) ?? 0) + 1);
      continue;
    }
    if (linked.has(b.number)) continue;
    for (const a of new Set(b.assignees.map(key))) issues.set(a, (issues.get(a) ?? 0) + 1);
  }
  const row = (login: string, also: LoadRow['also'] = null): LoadRow => ({
    login,
    issues: issues.get(key(login)) ?? 0,
    prs: prs.get(key(login)) ?? 0,
    toTest: toTest.get(key(login)) ?? 0,
    also,
  });
  const planners = new Set((snap.planners ?? []).map(key));
  const devs: LoadRow[] = [];
  const qa: LoadRow[] = [];
  const contributors: LoadRow[] = [];
  const known = new Set<string>();
  for (const p of people) {
    if (known.has(key(p.login))) continue;
    known.add(key(p.login));
    const hats = workRoles(p.roles, planners.has(key(p.login)));
    const dev = hats.includes('dev');
    const isQa = hats.includes('qa');
    if (dev) devs.push(row(p.login, isQa ? 'qa' : null));
    if (isQa) qa.push(row(p.login, dev ? 'dev' : null));
    if (!dev && !isQa && hats.includes('contributor')) contributors.push(row(p.login));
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
  const stuck = open
    .map((p) => ({ p, place: placeOf(p, now) }))
    .filter((x) => x.place.age === 'stuck')
    .sort((a, b) => (a.place.since ?? '').localeCompare(b.place.since ?? ''))
    .map((x) => x.p.number);

  return {
    computedAt: snap.computedAt,
    act,
    triage,
    people: people.map((p) => ({
      login: p.login,
      roles: workRoles(
        p.roles,
        (snap.planners ?? []).some((x) => same(x, p.login)),
      ),
    })),
    team: buildTeamLoad(people, snap),
    flow: {
      firstReview: {
        outside: median(outside.map(hours)),
        team: median(team.map(hours)),
        outsideCount: outside.length,
        teamCount: team.length,
      },
      queueMinutes: typicalQueueMinutes(snap.queueRuns ?? []),
      // As the Merge queue card and Pulse count it: in the queue, auto-merge requests apart.
      queued: buildMergeQueue(
        open.filter((p) => !p.isBot),
        snap.queueRuns ?? [],
        (p) => p.number,
      ).items.filter((i) => i.place > 0).length,
      stuck,
      inLine: snap.prs.filter((p) => !p.isBot && isOutside(p) && hasLabel(p, PR_SLOT_LABEL)).length,
    },
    steering: {
      focus: focusView(planner.login, snap).team,
      // Issues offered, however many people each is offered to.
      offers: new Set((snap.offers ?? []).map((o) => o.number)).size,
      claims: (snap.claims ?? []).length,
    },
  };
}
