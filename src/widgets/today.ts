// Today (/today, widget `today`, built for each signed-in person): only what
// needs them now, the most pressing first. Where the dashboard shows the whole
// team's work, this answers "what should I do next?":
//
// 1. Waiting on you: a Claude session of yours blocked on you; your PRs whose
//    next move is yours (red CI, changes asked, a conflict to rebase).
// 2. Reviews: the ones you are in the middle of, then what to review next
//    (My queue's suggestion).
// 3. As a maintainer (planners only): decisions after a review, PRs ready to
//    merge, outside contributors' runs to approve, a blocked or stuck queue.
// 4. Your issues: urgent ones not started, and In progress ones gone quiet.
//
// Each item says why it is there and since when; each group, the longest
// waiting first.

import { isEpic } from './epics.js';
import { nextToReview, type PrView, prView, type Snapshot, type SnapshotPr } from './model.js';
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
  pr: PrView | null;
  issue: { number: number; title: string; url: string } | null;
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
  /** main's CI when it is red: everyone's business. */
  mainRed: NonNullable<BuildsModel['main']>['ci'] | null;
  groups: TodayGroup[];
  /** Items across the groups. */
  count: number;
}

/** Hours before an urgent issue not started is slow, and stuck. */
const URGENT_LIMITS = { slow: 2 * 24, stuck: 5 * 24 };
/** A waiting session is stuck after an hour: an agent idles until its human answers. */
const SESSION_LIMITS = { slow: 0.25, stuck: 1 };

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const byOldest = (a: TodayItem, b: TodayItem) =>
  (a.since ? Date.parse(a.since) : Number.POSITIVE_INFINITY) -
    (b.since ? Date.parse(b.since) : Number.POSITIVE_INFINITY) || a.key.localeCompare(b.key);

function prItem(p: SnapshotPr, now: Date, why?: string): TodayItem {
  const place = placeOf(p, now);
  return {
    key: `pr-${p.number}`,
    why: why ?? place.why,
    since: place.since,
    age: place.age,
    pr: prView(p),
    issue: null,
    session: null,
  };
}

export function buildToday(login: string, snap: Snapshot): TodayModel {
  const now = new Date(snap.computedAt);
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
      pr: null,
      issue: null,
      session: { machine: w.machine, task: w.task },
    }));
  // A draft is still being written: nothing presses, a conflict included.
  const yourMove = mine
    .filter((p) => !p.isDraft && (p.state.waiting || p.mergeable === 'CONFLICTING'))
    .map((p) => prItem(p, now, p.state.waiting ? undefined : 'needs rebase'));

  // Reviews: yours in progress, then the next ones.
  const reviewing = prs
    .filter((p) => (p.reviewing ?? []).some((r) => same(r, login)))
    .map((p) => prItem(p, now, 'you are reviewing it'));
  // In My queue's order: its rank, not the time waiting.
  const next = nextToReview(login.toLowerCase(), snap).map(({ item }) => prItem(item, now, 'next for you to review'));

  // As a maintainer.
  const maintain: TodayItem[] = [];
  if (planner)
    for (const p of prs) {
      const place = placeOf(p, now);
      if (p.awaitingApproval.length) maintain.push(prItem(p, now, 'runs to approve'));
      else if (place.lane === 'decision') maintain.push(prItem(p, now, `decide: ${place.why}`));
      else if (place.lane === 'ready' && p.mergeable !== 'CONFLICTING') maintain.push(prItem(p, now, 'ready to merge'));
      else if (place.lane === 'queue' && (p.state.queue.state === 'Blocked' || place.age === 'stuck'))
        maintain.push(
          prItem(p, now, p.state.queue.state === 'Blocked' ? 'blocked in the merge queue' : 'stuck in the merge queue'),
        );
    }

  // Your issues: urgent and not started, or In progress and gone quiet.
  const priority = new Map(snap.issues.map((i) => [i.number, i.priority ?? null]));
  const withPr = new Set(snap.prs.filter((p) => !p.isBot).flatMap((p) => p.closesIssues));
  const issues: TodayItem[] = [];
  for (const i of snap.board) {
    if (!i.assignees.some((a) => same(a, login)) || isEpic(i)) continue;
    const urgent = priority.get(i.number) === 'Urgent' && ['Triage', 'Todo'].includes(i.boardStatus ?? '');
    const since = i.updatedAt ?? i.createdAt;
    const quiet =
      i.boardStatus === 'In progress' &&
      !withPr.has(i.number) &&
      !!since &&
      now.getTime() - Date.parse(since) >= snap.staleDays * 86_400_000;
    if (!urgent && !quiet) continue;
    issues.push({
      key: `issue-${i.number}`,
      why: urgent ? 'urgent, not started' : `In progress, no PR, quiet for ${snap.staleDays} days`,
      since,
      // Quiet ones are past staleDays already: slow from there, stuck at twice that.
      age: ageOf(
        'review',
        since,
        now,
        urgent ? URGENT_LIMITS : { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 },
      ),
      pr: null,
      issue: { number: i.number, title: i.title, url: i.url },
      session: null,
    });
  }

  // Each item once, where it presses most: what waits on you, the reviews
  // you are in, a maintainer's work (approving a PR's runs comes before
  // reviewing it), then what to review next.
  const seen = new Set<string>();
  const once = (items: TodayItem[]) =>
    items.filter((i) => {
      if (seen.has(i.key)) return false;
      seen.add(i.key);
      return true;
    });
  const you = once([...sessions.sort(byOldest), ...yourMove.sort(byOldest)]);
  const inReview = once(reviewing.sort(byOldest));
  const maintaining = once(maintain.sort(byOldest));
  const groups: TodayGroup[] = [
    { id: 'you' as const, label: 'Waiting on you', items: you },
    { id: 'review' as const, label: 'Reviews', items: [...inReview, ...once(next)] },
    { id: 'maintain' as const, label: 'As a maintainer', items: maintaining },
    { id: 'issues' as const, label: 'Your issues', items: issues.sort(byOldest) },
  ].filter((g) => g.items.length || (g.id === 'maintain' && planner));
  const main = buildBuilds(snap, now).main;
  return {
    login,
    planner,
    mainRed: main?.ci.state === 'Fail' ? main.ci : null,
    groups,
    count: groups.reduce((n, g) => n + g.items.length, 0),
  };
}
