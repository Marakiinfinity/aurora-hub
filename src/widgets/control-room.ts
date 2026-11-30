// The planners' Control room (/plan, GET /api/plan): the project manager's
// items from their work (src/widgets/my-work.ts), never a maintainer's (no
// PR decision, merge or run approval); the Triage inbox, oldest first; each
// person's load, from their own work on the same snapshot; and the flow:
// the wait for a first review (contributors' PRs against the team's), the
// merge queue, the PRs past their stuck limit, the outside PRs in line.
// Pure, for the tests: the route gives the people and caches the loads.

import { placeOf } from '../domain/pipeline.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import { isEpic } from './epics.js';
import { buildMergeQueue, typicalQueueMinutes } from './merge-queue.js';
import { focusView, isOutside, type Snapshot, type SnapshotPr } from './model.js';
import { buildMyWork, type Role, type WorkItem } from './my-work.js';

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

/** One person's load: their work's counts, and their reviews. */
export interface PersonLoad {
  login: string;
  roles: Role[];
  act: number;
  next: number;
  flight: number;
  /** They opted in to a reporter: their sessions and tasks count. */
  reporter: boolean;
  /** PRs they are reviewing now (their reporter or Claude hook says so). */
  reviewingNow: number;
  /** Reviews they posted in the last 14 days (the Hub keeps 14). */
  reviews: number;
}

export interface ControlRoomModel {
  computedAt: string;
  /** The project manager's items, as their work places them: never a maintainer's. */
  act: WorkItem[];
  triage: TriageIssue[];
  load: PersonLoad[];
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

/** One person's load on `snap`: what their own Today counts. */
export function personLoad(login: string, roles: readonly string[], snap: Snapshot): PersonLoad {
  const work = buildMyWork(login, snap, { roles });
  return {
    login,
    roles: work.roles,
    act: work.counts.act,
    next: work.counts.next,
    flight: work.counts.flight,
    reporter: snap.agents.some((a) => same(a.login, login)),
    reviewingNow: snap.prs.filter((p) => (p.reviewing ?? []).some((r) => same(r, login))).length,
    reviews: (snap.reviewsPosted ?? []).filter((r) => same(r.author, login)).length,
  };
}

/**
 * The Control room for `planner` on the full snapshot. `load`: each sign-in
 * person's, computed by the route (personLoad, cached per snapshot).
 */
export function buildControlRoom(
  planner: { login: string; roles: readonly string[] },
  snap: Snapshot,
  load: PersonLoad[],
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
    load: [...load].sort(
      (a, b) => b.act - a.act || b.next + b.flight - (a.next + a.flight) || a.login.localeCompare(b.login),
    ),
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
