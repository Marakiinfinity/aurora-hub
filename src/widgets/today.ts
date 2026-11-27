// Today (/today, widget `today`, built for each signed-in person): only what
// needs them now, in the order the planners steer the work. Where the
// dashboard shows the whole team's work, this answers "what should I do next?":
//
// 1. Waiting on you: a Claude session of yours blocked on you; your PRs whose
//    next move is yours (red CI, changes asked, a conflict to rebase).
// 2. Reviews: the ones you are in the middle of, then what to review next
//    (My queue's suggestion).
// 3. As a maintainer (planners only): decisions after a review, PRs ready to
//    merge, outside contributors' runs to approve, a blocked or stuck queue.
// 4. Your issues: the ones assigned to you in Triage, Todo or In progress,
//    urgent ones not started and quiet ones flagged.
//
// Each group follows My queue's order (src/domain/priorities.ts): the board
// Priority, then the labels of your profile and the team focus, then the
// longest waiting; sessions come first, and what to review next keeps My
// queue's own order. Each item says why it is there, since when, and what
// placed it.

import { compareRanked, prRankInput, type RankWhy, rank } from '../domain/priorities.js';
import { isEpic } from './epics.js';
import {
  focusView,
  linkedIssues,
  nextToReview,
  type PrView,
  prView,
  type QueueFocus,
  queueLabels,
  rankIssues,
  type Snapshot,
  type SnapshotPr,
} from './model.js';
import { type BuildsModel, buildBuilds } from './phase2.js';
import { type Age, ageOf, placeOf } from './ship.js';
import { OFFLINE_MS, waitingSessions } from './work.js';

export type TodayGroupId = 'you' | 'review' | 'maintain' | 'issues';

export interface TodayItem {
  /** Stable across recomputes, for the page's keys. */
  key: string;
  why: string;
  since: string | null;
  age: Age;
  /** What placed it, as My queue shows it (no time: `since` gives it); null for a session. */
  rank: Pick<RankWhy, 'priority' | 'label'> | null;
  pr: PrView | null;
  /** Its board column, and the open PRs that close it. */
  issue: { number: number; title: string; url: string; status: string | null; prs: number[] } | null;
  /** A Claude session waiting for its human. */
  session: { machine: string; task: string | null } | null;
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
}

/** The board columns whose issues are work for their assignees. */
const WORK_STATUSES = ['Triage', 'Todo', 'In progress'];
/** Hours before an urgent issue not started is slow, and stuck. */
const URGENT_LIMITS = { slow: 2 * 24, stuck: 5 * 24 };
/** A waiting session is stuck after an hour: an agent idles until its human answers. */
const SESSION_LIMITS = { slow: 0.25, stuck: 1 };

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const byOldest = (a: TodayItem, b: TodayItem) =>
  (a.since ? Date.parse(a.since) : Number.POSITIVE_INFINITY) -
    (b.since ? Date.parse(b.since) : Number.POSITIVE_INFINITY) || a.key.localeCompare(b.key);

/** A PR's item, with the rank it sorts by: My queue's keys, then the time in its place. */
type RankedItem = TodayItem & { order: ReturnType<typeof rank> };

function prItem(p: SnapshotPr, now: Date, ranking: Ranking, why?: string): RankedItem {
  const place = placeOf(p, now);
  // An unknown time sorts last.
  const order = rank({ ...ranking.input(p), since: place.since ?? '~' }, ranking.labels);
  return {
    key: `pr-${p.number}`,
    why: why ?? place.why,
    since: place.since,
    age: place.age,
    rank: { priority: order.why.priority, label: order.why.label },
    order,
    pr: prView(p),
    issue: null,
    session: null,
  };
}

interface Ranking {
  labels: string[];
  input: (p: SnapshotPr) => ReturnType<typeof prRankInput>;
}

const byRank = (a: RankedItem, b: RankedItem) => compareRanked(a.order, b.order) || a.key.localeCompare(b.key);
/** Drops the sort key: the page doesn't read it. */
const bare = ({ order: _, ...i }: RankedItem): TodayItem => i;

export function buildToday(login: string, snap: Snapshot): TodayModel {
  const now = new Date(snap.computedAt);
  const l = login.toLowerCase();
  const linked = linkedIssues(snap);
  const ranking: Ranking = {
    labels: queueLabels(l, snap),
    input: (p) => prRankInput({ ...p, createdAt: p.createdAt ?? null }, linked),
  };
  const prs = snap.prs.filter((p) => !p.isBot && !p.state.hidden);
  const mine = prs.filter((p) => same(p.author, login));
  const planner = (snap.planners ?? []).some((p) => same(p, login));

  // Waiting on you: an offline reporter's sessions aren't current.
  const sessions: TodayItem[] = waitingSessions(snap.agents)
    .filter((w) => same(w.login, login) && now.getTime() - Date.parse(w.reportedAt) < OFFLINE_MS)
    .map((w) => ({
      key: `session-${w.machine}-${w.id}`,
      why: w.task ? `a Claude session in ${w.task} waits for you` : 'a Claude session waits for you',
      since: w.since,
      age: ageOf('waiting', w.since, now, SESSION_LIMITS),
      rank: null,
      pr: null,
      issue: null,
      session: { machine: w.machine, task: w.task },
    }));
  // A draft is still being written: nothing presses, a conflict included.
  const yourMove = mine
    .filter((p) => !p.isDraft && (p.state.waiting || p.mergeable === 'CONFLICTING'))
    .map((p) => prItem(p, now, ranking, p.state.waiting ? undefined : 'needs rebase'));

  // Reviews: yours in progress, then the next ones.
  const reviewing = prs
    .filter((p) => (p.reviewing ?? []).some((r) => same(r, login)))
    .map((p) => prItem(p, now, ranking, 'you are reviewing it'));
  // In My queue's order: its rank, not the time waiting.
  const next = nextToReview(l, snap, ranking.labels).map(({ item }) =>
    prItem(item, now, ranking, 'next for you to review'),
  );

  // As a maintainer.
  const maintain: RankedItem[] = [];
  if (planner)
    for (const p of prs) {
      const place = placeOf(p, now);
      if (p.awaitingApproval.length) maintain.push(prItem(p, now, ranking, 'runs to approve'));
      else if (place.lane === 'decision') maintain.push(prItem(p, now, ranking, `decide: ${place.why}`));
      else if (place.lane === 'ready' && p.mergeable !== 'CONFLICTING')
        maintain.push(prItem(p, now, ranking, 'ready to merge'));
      else if (place.lane === 'queue' && (p.state.queue.state === 'Blocked' || place.age === 'stuck'))
        maintain.push(
          prItem(
            p,
            now,
            ranking,
            p.state.queue.state === 'Blocked' ? 'blocked in the merge queue' : 'stuck in the merge queue',
          ),
        );
    }

  // Your issues: all your work on the board, in My queue's order; urgent
  // ones not started and In progress ones gone quiet are flagged.
  const onBoard = new Map(snap.board.map((i) => [i.number, i]));
  const prsOf = new Map<number, number[]>();
  for (const p of snap.prs)
    if (!p.isBot)
      for (const n of p.closesIssues)
        prsOf.set(
          n,
          [...(prsOf.get(n) ?? []), p.number].sort((a, b) => a - b),
        );
  const assigned = snap.issues.filter((i) => {
    const b = onBoard.get(i.number);
    return !!b && WORK_STATUSES.includes(b.boardStatus ?? '') && !isEpic(b) && b.assignees.some((a) => same(a, login));
  });
  const issues: TodayItem[] = rankIssues(assigned, ranking.labels).map(({ item, why }) => {
    const b = onBoard.get(item.number);
    const status = b?.boardStatus ?? null;
    const prs = prsOf.get(item.number) ?? [];
    const updated = b?.updatedAt ?? item.updatedAt;
    const urgent = item.priority === 'Urgent' && (status === 'Triage' || status === 'Todo');
    const quiet =
      status === 'In progress' && !prs.length && now.getTime() - Date.parse(updated) >= snap.staleDays * 86_400_000;
    const flagged = urgent || quiet;
    return {
      key: `issue-${item.number}`,
      why: urgent
        ? 'urgent, not started'
        : quiet
          ? `In progress, no PR, quiet for ${snap.staleDays} days`
          : (status ?? 'on the board'),
      // A flagged one, since its last update; the rest, since opened (what the queue counts).
      since: flagged ? updated : why.since,
      // Quiet ones are past staleDays already: slow from there, stuck at twice that.
      age: urgent
        ? ageOf('review', updated, now, URGENT_LIMITS)
        : quiet
          ? ageOf('review', updated, now, { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 })
          : 'fresh',
      rank: { priority: why.priority, label: why.label },
      pr: null,
      issue: { number: item.number, title: item.title, url: item.url, status, prs },
      session: null,
    };
  });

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
    { id: 'maintain' as const, label: 'As a maintainer', items: maintaining },
    { id: 'issues' as const, label: 'Your issues', items: issues },
  ].filter((g) => g.items.length || (g.id === 'maintain' && planner));
  const main = buildBuilds(snap, now).main;
  return {
    login,
    planner,
    focus: focusView(l, snap),
    mainRed: main?.ci.state === 'Fail' ? main.ci : null,
    groups,
    count: groups.reduce((n, g) => n + g.items.length, 0),
  };
}
