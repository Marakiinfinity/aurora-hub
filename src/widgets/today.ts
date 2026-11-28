// Today (/today, widget `today`, built for each signed-in person): only what
// needs them now, in the order the planners steer the work. Where the
// dashboard shows the whole team's work, this answers "what should I do next?":
//
// 1. Waiting on you: a Claude session of yours blocked on you; your PRs whose
//    next move is yours (red CI, changes asked, a conflict to rebase).
// 2. Reviews: the ones you are in the middle of, then what to review next
//    (My queue's suggestion).
// 3. To test: as a QA, the issues given to you (`qa-assigned`, the board's QA
//    field naming you) in Waiting Review, until you comment on them after
//    they got there: your note that all is well is your part done.
// 4. As a maintainer (planners only): decisions after a review, PRs ready to
//    merge, outside contributors' runs to approve, a blocked or stuck queue,
//    within the profiles' label limits (the whole team's PRs: a planner
//    limited to some labels keeps to them here too).
// 5. Your issues: the ones assigned to you in Triage, Todo or In progress,
//    urgent ones not started and quiet ones flagged, and the ones you
//    claimed (src/domain/contribute.ts) in any column.
//
// Each group follows My queue's order (src/domain/priorities.ts): the board
// Priority, then the entries of your profile and the team focus (labels and
// PR review), then the longest waiting, by the time the item shows; sessions
// come first, and what to review next keeps My queue's own order. Each item
// says why it is there, since when, and what placed it. The profiles' limits
// hold for what you would pick up next, as in My queue: your issues, the
// issues to test, the next reviews and a maintainer's work (the others are
// counted); what is already yours to move is never left out, nor an issue
// you claimed: you chose it.

import type { WaitingFor } from '../db/schema.js';
import {
  compareRanked,
  isReviewEntry,
  type ProfileEntry,
  type RankInput,
  type RankWhy,
  rank,
  withinLimits,
} from '../domain/priorities.js';
import { hasQaLabel } from '../domain/qa.js';
import { isEpic } from './epics.js';
import {
  focusView,
  nextReviews,
  type PrView,
  prRankInputOf,
  prView,
  type QueueFocus,
  queueEntries,
  type Snapshot,
  type SnapshotPr,
} from './model.js';
import { BOARD_STATUSES, type BuildsModel, buildBuilds } from './phase2.js';
import { type Age, ageOf, placeOf } from './ship.js';
import { OFFLINE_MS, waitingSessions } from './work.js';

export type TodayGroupId = 'you' | 'review' | 'test' | 'maintain' | 'issues';

export interface TodayItem {
  /** Stable across recomputes, for the page's keys. */
  key: string;
  why: string;
  since: string | null;
  age: Age;
  /** What placed it, as My queue shows it (no time: `since` gives it); null for a session. */
  rank: Pick<RankWhy, 'priority' | 'label' | 'review'> | null;
  pr: PrView | null;
  /** Its board column, and the open PRs that close it. */
  issue: { number: number; title: string; url: string; status: string | null; prs: number[] } | null;
  /** A Claude session waiting for its human. */
  session: TodaySession | null;
}

export interface TodaySession {
  machine: string;
  /** Its task (worktree name), or null in the main checkout. */
  task: string | null;
  waitingFor: WaitingFor | null;
  startedAt: string | null;
  /** The PR it last ran `gh pr` on, when it is one of the open PRs they may see. */
  pr: { number: number; title: string } | null;
}

/** What a waiting session's line says it waits for. */
export function sessionWhy(waitingFor: WaitingFor | null): string {
  if (waitingFor === 'question') return 'Claude asks you a question';
  if (waitingFor === 'permission') return 'Claude asks for your approval';
  if (waitingFor === 'reply') return 'Claude waits for your reply';
  return 'a Claude session waits for you';
}

export interface TodayGroup {
  id: TodayGroupId;
  label: string;
  items: TodayItem[];
}

export interface TodayModel {
  login: string;
  /** A planner: the maintainer's group is theirs too. */
  planner: boolean;
  /** The profiles ordering the groups, as My queue names them. */
  focus: QueueFocus;
  /** main's CI when it is red: everyone's business. */
  mainRed: NonNullable<BuildsModel['main']>['ci'] | null;
  groups: TodayGroup[];
  /** Items across the groups. */
  count: number;
  /**
   * What the profiles' limits left out, of what this page would have listed
   * (your board issues in its columns, the issues to test, the reviews that
   * would have had one of the next places, a maintainer's work), not shown
   * elsewhere on it.
   */
  limited: number;
}

/** The board columns whose issues are work for their assignees. */
const WORK_STATUSES = ['Triage', 'Todo', 'In progress'];
/** The column where an issue waits for its QA's test. */
const TO_TEST = 'Waiting Review';
/** Hours before an urgent issue not started is slow, and stuck. */
const URGENT_LIMITS = { slow: 2 * 24, stuck: 5 * 24 };
/** A waiting session is stuck after an hour: an agent idles until its human answers. */
const SESSION_LIMITS = { slow: 0.25, stuck: 1 };

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const byOldest = (a: TodayItem, b: TodayItem) =>
  (a.since ? Date.parse(a.since) : Number.POSITIVE_INFINITY) -
    (b.since ? Date.parse(b.since) : Number.POSITIVE_INFINITY) || a.key.localeCompare(b.key);

/** After any real time: an item with none waits least. */
const NO_TIME = '9999-12-31T23:59:59.999Z';

/** An item with the rank it sorts by: My queue's keys, then the time it shows. */
type RankedItem = TodayItem & { order: ReturnType<typeof rank> };

function prItem(p: SnapshotPr, now: Date, ranking: Ranking, why?: string): RankedItem {
  const place = placeOf(p, now);
  const order = rank({ ...ranking.input(p), since: place.since ?? NO_TIME }, ranking.entries);
  return {
    key: `pr-${p.number}`,
    why: why ?? place.why,
    since: place.since,
    age: place.age,
    rank: { priority: order.why.priority, label: order.why.label, review: order.why.review },
    order,
    pr: prView(p),
    issue: null,
    session: null,
  };
}

interface Ranking {
  entries: ProfileEntry[];
  input: (p: SnapshotPr) => RankInput;
}

const byRank = (a: RankedItem, b: RankedItem) =>
  compareRanked(a.order, b.order) || a.key.localeCompare(b.key, 'en', { numeric: true });
/** Drops the sort key: the page doesn't read it. */
const bare = ({ order: _, ...i }: RankedItem): TodayItem => i;

/** Why a planner should act on `p` now, or null. */
function maintainerWhy(p: SnapshotPr, now: Date): string | null {
  const place = placeOf(p, now);
  if (p.awaitingApproval.length) return 'runs to approve';
  if (place.lane === 'decision') return `decide: ${place.why}`;
  if (place.lane === 'ready' && p.mergeable !== 'CONFLICTING') return 'ready to merge';
  if (place.lane === 'queue' && p.state.queue.state === 'Blocked') return 'blocked in the merge queue';
  if (place.lane === 'queue' && place.age === 'stuck') return 'stuck in the merge queue';
  return null;
}

function sessionPr(snap: Snapshot, n: number | null): TodaySession['pr'] {
  const p = n ? snap.prs.find((x) => x.number === n) : undefined;
  return p ? { number: p.number, title: p.title } : null;
}

export function buildToday(login: string, snap: Snapshot): TodayModel {
  const now = new Date(snap.computedAt);
  const l = login.toLowerCase();
  const ranking: Ranking = { entries: queueEntries(l, snap), input: prRankInputOf(snap) };
  const prs = snap.prs.filter((p) => !p.isBot && !p.state.hidden);
  const mine = prs.filter((p) => same(p.author, login));
  const planner = (snap.planners ?? []).some((p) => same(p, login));

  // Waiting on you: an offline reporter's sessions aren't current.
  const sessions: TodayItem[] = waitingSessions(snap.agents)
    .filter((w) => same(w.login, login) && now.getTime() - Date.parse(w.reportedAt) < OFFLINE_MS)
    .map((w) => ({
      key: `session-${w.machine}-${w.id}`,
      why: sessionWhy(w.waitingFor),
      since: w.since,
      age: ageOf('waiting', w.since, now, SESSION_LIMITS),
      rank: null,
      pr: null,
      issue: null,
      session: {
        machine: w.machine,
        task: w.task,
        waitingFor: w.waitingFor,
        startedAt: w.startedAt,
        pr: sessionPr(snap, w.pr),
      },
    }));
  // A draft is still being written: nothing presses, a conflict included.
  const yourMove = mine
    .filter((p) => !p.isDraft && (p.state.waiting || p.mergeable === 'CONFLICTING'))
    .map((p) => prItem(p, now, ranking, p.state.waiting ? undefined : 'needs rebase'));

  // Reviews: yours in progress, then the next ones.
  const reviewing = prs
    .filter((p) => (p.reviewing ?? []).some((r) => same(r, login)))
    .map((p) => prItem(p, now, ranking, 'you are reviewing it'));
  // In My queue's order: its rank, not the time waiting; each matches the PR review entry.
  const toReview: Ranking = { ...ranking, input: prRankInputOf(snap, true) };
  const suggested = nextReviews(l, snap, ranking.entries);
  const next = suggested.items.map(({ item }) => prItem(item, now, toReview, 'next for you to review'));

  // PRs the limits left out, counted at the end unless a group shows them.
  const leftOutPrs = new Set(suggested.leftOut.map((p) => p.number));

  // As a maintainer, within the label limits. The PR review entry is about
  // PRs waiting for a review, not a maintainer's work: it neither limits
  // nor places these, or a profile limited to reviews would hide them all.
  // Never left out: your own PR (this group is its only place on the page
  // once it waits for a decision or a merge), nor one suggested to you to
  // review (shown anyway: its runs to approve come first).
  const labelLimits = ranking.entries.filter((e) => !isReviewEntry(e));
  const suggestedPrs = new Set(suggested.items.map(({ item }) => item.number));
  const maintain: RankedItem[] = [];
  if (planner)
    for (const p of prs) {
      const why = maintainerWhy(p, now);
      if (!why) continue;
      const kept = same(p.author, login) || suggestedPrs.has(p.number);
      if (kept || withinLimits(ranking.input(p), labelLimits)) maintain.push(prItem(p, now, ranking, why));
      else leftOutPrs.add(p.number);
    }

  // Your issues: all your work on the board, in My queue's keys; urgent
  // ones not started and In progress ones gone quiet are flagged, and wait
  // from their last update rather than from when they were opened.
  const onBoard = new Map(snap.board.map((i) => [i.number, i]));
  const prsOf = new Map<number, number[]>();
  for (const p of snap.prs)
    if (!p.isBot) for (const n of p.closesIssues) prsOf.set(n, [...(prsOf.get(n) ?? []), p.number]);
  for (const prs of prsOf.values()) prs.sort((a, b) => a - b);
  const issues: RankedItem[] = [];
  let limited = 0;
  // A claim is among the assignees already. A planner may offer an issue
  // from any column, or one on no board: claimed, it is work from there,
  // until it moves past In progress as an assigned one does.
  const claimed = new Set((snap.claims ?? []).filter((c) => same(c.login, login)).map((c) => c.number));
  for (const i of snap.issues) {
    const b = onBoard.get(i.number);
    const status = b?.boardStatus ?? null;
    const mine = claimed.has(i.number);
    const atWork = status ? WORK_STATUSES.includes(status) || (mine && !BOARD_STATUSES.includes(status)) : mine;
    if (!b || !atWork || isEpic(b) || !b.assignees.some((a) => same(a, login))) continue;
    const prs = prsOf.get(i.number) ?? [];
    const updated = b.updatedAt ?? i.updatedAt;
    const urgent = i.priority === 'Urgent' && (status === 'Triage' || status === 'Todo');
    const quiet =
      status === 'In progress' && !prs.length && now.getTime() - Date.parse(updated) >= snap.staleDays * 86_400_000;
    const since = urgent || quiet ? updated : (i.createdAt ?? i.updatedAt);
    const input = { priority: i.priority ?? null, priorityRank: i.priorityRank ?? null, labels: i.labels, since };
    if (!mine && !withinLimits(input, ranking.entries)) {
      limited++;
      continue;
    }
    const order = rank(input, ranking.entries);
    issues.push({
      key: `issue-${i.number}`,
      why: urgent
        ? 'urgent, not started'
        : quiet
          ? `In progress, no PR, quiet for ${snap.staleDays} days`
          : mine || !status
            ? 'you claimed it'
            : status,
      since,
      // Quiet ones are past staleDays already: slow from there, stuck at twice that.
      age: urgent
        ? ageOf('review', since, now, URGENT_LIMITS)
        : quiet
          ? ageOf('review', since, now, { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 })
          : 'fresh',
      rank: { priority: order.why.priority, label: order.why.label, review: order.why.review },
      order,
      pr: null,
      issue: { number: i.number, title: i.title, url: i.url, status, prs },
      session: null,
    });
  }

  // To test: in Waiting Review, given to you as QA, and not commented on by
  // you since it got there. Waiting from then; slow and stuck as a review is.
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const toTest: RankedItem[] = [];
  for (const b of snap.board) {
    if (b.boardStatus !== TO_TEST || !same(b.qa, login) || !hasQaLabel(b.labels) || isEpic(b)) continue;
    // Not read with its Status changes and comments yet: shown.
    if (b.qaCommentedAt && b.statusSince && Date.parse(b.qaCommentedAt) > Date.parse(b.statusSince)) continue;
    const i = issueOf.get(b.number);
    const since = b.statusSince ?? b.updatedAt ?? b.createdAt;
    const input = {
      priority: i?.priority ?? null,
      priorityRank: i?.priorityRank ?? null,
      labels: b.labels,
      since: since ?? NO_TIME,
    };
    if (!withinLimits(input, ranking.entries)) {
      limited++;
      continue;
    }
    const order = rank(input, ranking.entries);
    toTest.push({
      key: `test-${b.number}`,
      why: 'waiting for your test',
      since,
      age: ageOf('review', since, now),
      rank: { priority: order.why.priority, label: order.why.label, review: order.why.review },
      order,
      pr: null,
      issue: { number: b.number, title: b.title, url: b.url, status: b.boardStatus, prs: prsOf.get(b.number) ?? [] },
      session: null,
    });
  }

  // Each item once, where it presses most: what waits on you, the reviews
  // you are in, a maintainer's work (approving a PR's runs comes before
  // reviewing it), then what to review next.
  const seen = new Set<string>();
  const once = <T extends TodayItem>(items: T[]) =>
    items.filter((i) => {
      if (seen.has(i.key)) return false;
      seen.add(i.key);
      return true;
    });
  const you = once([...sessions.sort(byOldest), ...yourMove.sort(byRank).map(bare)]);
  const inReview = once(reviewing.sort(byRank)).map(bare);
  const maintaining = once(maintain.sort(byRank)).map(bare);
  const groups: TodayGroup[] = [
    { id: 'you' as const, label: 'Waiting on you', items: you },
    // The next ones are in My queue's order already.
    { id: 'review' as const, label: 'Reviews', items: [...inReview, ...once(next).map(bare)] },
    { id: 'test' as const, label: 'To test', items: toTest.sort(byRank).map(bare) },
    { id: 'maintain' as const, label: 'As a maintainer', items: maintaining },
    { id: 'issues' as const, label: 'Your issues', items: issues.sort(byRank).map(bare) },
  ].filter((g) => g.items.length || (g.id === 'maintain' && planner));
  // A PR the limits took from the next reviews may still show as a maintainer's work: not left out then.
  for (const n of leftOutPrs) if (!seen.has(`pr-${n}`)) limited++;
  const main = buildBuilds(snap, now).main;
  return {
    login,
    planner,
    focus: focusView(l, snap),
    mainRed: main?.ci.state === 'Fail' ? main.ci : null,
    groups,
    count: groups.reduce((n, g) => n + g.items.length, 0),
    limited,
  };
}
