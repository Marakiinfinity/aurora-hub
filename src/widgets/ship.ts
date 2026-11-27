// The Ship view (/ship): the PR pipeline as lanes, each open PR in exactly
// one (where its next move is), from waiting on its author to the merge queue, then what has landed on
// main since the last nightly, and the nightly itself. Where the cards split
// the same PRs across six places (and show some twice), this answers "where
// is the work, and what is stuck?".
//
// Each lane says how long a PR has been in it, and flags the slow and the
// stuck ones: days for the people's lanes, hours for the merge queue.

import type { PrState } from '../domain/pr-state.js';
import type { SnapshotPr } from './model.js';
import { type BuildsModel, buildBuilds, type Phase2Snapshot, type ReleaseView } from './phase2.js';

export type LaneId = 'waiting' | 'review' | 'decision' | 'ready' | 'queue';

/** Hours in a lane before a PR is slow, and stuck. */
export const LANE_LIMITS: Record<LaneId, { slow: number; stuck: number }> = {
  waiting: { slow: 3 * 24, stuck: 7 * 24 },
  review: { slow: 3 * 24, stuck: 7 * 24 },
  decision: { slow: 2 * 24, stuck: 5 * 24 },
  ready: { slow: 1 * 24, stuck: 3 * 24 },
  // A green merge group takes under an hour.
  queue: { slow: 2, stuck: 6 },
};

export type Age = 'fresh' | 'slow' | 'stuck';

export interface ShipCard<P> {
  pr: P;
  /** Since when it has been in this lane, as far as the Hub can tell. */
  since: string | null;
  age: Age;
  /** Why it is in this lane: what it waits on. */
  why: string;
}

export interface ShipLane<P> {
  id: LaneId;
  label: string;
  /** Whose move it is. */
  hint: string;
  items: ShipCard<P>[];
  slow: number;
  stuck: number;
}

export interface ShipModel<P> {
  lanes: ShipLane<P>[];
  /** On hold or waiting for a slot: out of the pipeline. */
  onHold: number;
  main: BuildsModel['main'];
  /** Merged since the last nightly: what the next one will bring, newest first. */
  landed: { number: number; title: string; url: string; author: string | null; at: string }[];
  nightly: ShipRelease | null;
  stable: ShipRelease | null;
}

/** A release without its downloads: they change all the time, and the page doesn't show them. */
export type ShipRelease = Pick<ReleaseView, 'tag' | 'name' | 'url' | 'publishedAt'>;

export const LANES: { id: LaneId; label: string; hint: string }[] = [
  { id: 'waiting', label: 'Waiting on the author', hint: 'the author: a draft, red CI or changes asked' },
  { id: 'review', label: 'To review', hint: 'a reviewer' },
  { id: 'decision', label: 'Needs a decision', hint: 'a human, after the review' },
  { id: 'ready', label: 'Ready to merge', hint: 'a maintainer' },
  { id: 'queue', label: 'Merge queue', hint: 'GitHub' },
];

/**
 * The one lane a PR is in: where its next move is. A verdict with red CI or
 * changes asked waits on the author first, as the cards have it.
 */
export function laneOf(s: PrState): LaneId {
  if (s.queue.state) return 'queue';
  if (s.waiting) return 'waiting';
  if (s.review.state === 'Warn' || s.review.state === 'Fail') return 'decision';
  if (s.review.state === 'Ok') return 'ready';
  return 'review';
}

/**
 * When the PR entered its lane, as far as the Hub can tell: when it joined
 * the merge queue, when its review was posted, when changes were asked for;
 * otherwise its author's last commit (the last that isn't a merge of main),
 * after which nothing of theirs moved it. The Hub doesn't know when CI
 * turned red: that counts from the commit too.
 */
export function sinceOf(p: SnapshotPr, lane: LaneId): string | null {
  const committed = p.state.lastAuthoredCommitAt ?? p.createdAt ?? p.updatedAt;
  // Auto-merge waits on what GitHub requires (a review, say), not on a queue.
  if (lane === 'queue') return p.state.queue.since ?? p.reviewedAt ?? committed;
  if (lane === 'waiting' && p.state.waiting === 'CHANGES ASKED') return p.askedAt ?? committed;
  if (lane === 'decision' || lane === 'ready') return p.reviewedAt ?? committed;
  return committed;
}

/** Auto-merge requests get the ready lane's limits: days, not the queue's hours. */
const limitsOf = (p: SnapshotPr, lane: LaneId) =>
  LANE_LIMITS[lane === 'queue' && p.state.queue.state === 'Auto' ? 'ready' : lane];

export function ageOf(
  lane: LaneId,
  since: string | null,
  now: Date,
  limit: { slow: number; stuck: number } = LANE_LIMITS[lane],
): Age {
  if (!since) return 'fresh';
  const hours = (now.getTime() - Date.parse(since)) / 3_600_000;
  return hours >= limit.stuck ? 'stuck' : hours >= limit.slow ? 'slow' : 'fresh';
}

/** Where a PR stands in the pipeline: its lane, since when, how long that is, and why. */
export function placeOf(p: SnapshotPr, now: Date): { lane: LaneId; since: string | null; age: Age; why: string } {
  const lane = laneOf(p.state);
  const since = sinceOf(p, lane);
  return { lane, since, age: ageOf(lane, since, now, limitsOf(p, lane)), why: whyOf(p, lane) };
}

function whyOf(p: SnapshotPr, lane: LaneId): string {
  const s = p.state;
  if (lane === 'queue') return s.queue.label;
  if (lane === 'waiting') return s.waiting === 'CI FAIL' ? s.ci.label : s.waiting;
  // A maintainer must let its CI run first (outside contributors' PRs).
  if (lane === 'review' && p.awaitingApproval.length) return 'runs to approve';
  if (lane === 'review') return s.ci.state === 'Run' ? 'CI running' : s.review.label;
  return s.review.label;
}

/** `prs`: the open PRs, bots left out. `view` turns one into what the page draws. */
export function buildShip<P>(
  prs: SnapshotPr[],
  snap: Phase2Snapshot,
  view: (p: SnapshotPr) => P,
  now: Date,
): ShipModel<P> {
  const inPipeline = prs.filter((p) => !p.state.hidden);
  const lanes = LANES.map(({ id, label, hint }) => {
    const items = inPipeline
      .filter((p) => laneOf(p.state) === id)
      .map((p) => {
        const { since, age, why } = placeOf(p, now);
        return { p, card: { pr: view(p), since, age, why } };
      })
      .sort((a, b) =>
        id === 'queue'
          ? queueOrder(a.p) - queueOrder(b.p) || a.p.number - b.p.number
          : // The longest in the lane first: what is stuck shows.
            Date.parse(a.card.since ?? '') - Date.parse(b.card.since ?? '') || a.p.number - b.p.number,
      )
      .map((x) => x.card);
    return {
      id,
      label,
      hint,
      items,
      slow: items.filter((c) => c.age === 'slow').length,
      stuck: items.filter((c) => c.age === 'stuck').length,
    };
  });
  const builds = buildBuilds(snap, now);
  const after = builds.nightly?.publishedAt ?? null;
  return {
    lanes,
    onHold: prs.length - inPipeline.length,
    main: builds.main,
    landed: snap.activity.merged.filter((m) => !after || m.at > after).sort((a, b) => b.at.localeCompare(a.at)),
    nightly: release(builds.nightly),
    stable: release(builds.stable),
  };
}

function release(r: ReleaseView | null): ShipRelease | null {
  return r ? { tag: r.tag, name: r.name, url: r.url, publishedAt: r.publishedAt } : null;
}

/** The merge queue by position, auto-merge requests after. */
const queueOrder = (p: SnapshotPr) => (p.state.queue.state === 'Auto' ? 1000 : p.state.queue.position);
