// The PR pipeline: each open PR is in exactly one lane, where its next move
// is, from waiting on its author to the merge queue. Each lane says how long
// a PR has been in it, and flags the slow and the stuck ones: days for the
// people's lanes, hours for the merge queue. A person's work
// (src/widgets/my-work.ts), the pages and Pull requests read it. Pure, for
// the tests.

import type { PrState } from './pr-state.js';
import type { FounderReview } from './team-reviews.js';

export type LaneId = 'waiting' | 'review' | 'decision' | 'founder' | 'ready' | 'queue';

/** Hours in a lane before a PR is slow, and stuck. */
export const LANE_LIMITS: Record<LaneId, { slow: number; stuck: number }> = {
  waiting: { slow: 3 * 24, stuck: 7 * 24 },
  review: { slow: 3 * 24, stuck: 7 * 24 },
  decision: { slow: 2 * 24, stuck: 5 * 24 },
  founder: { slow: 2 * 24, stuck: 5 * 24 },
  ready: { slow: 1 * 24, stuck: 3 * 24 },
  // A green merge group takes under an hour.
  queue: { slow: 2, stuck: 6 },
};

export type Age = 'fresh' | 'slow' | 'stuck';

export const LANES: { id: LaneId; label: string; hint: string }[] = [
  { id: 'waiting', label: 'Waiting on the author', hint: 'the author: a draft, red CI or changes asked' },
  { id: 'review', label: 'To review', hint: 'a reviewer' },
  { id: 'decision', label: 'Needs a decision', hint: 'a human, after the review' },
  { id: 'founder', label: 'Waiting on a founder', hint: 'a founder, on GitHub' },
  { id: 'ready', label: 'Ready to merge', hint: 'a maintainer' },
  { id: 'queue', label: 'Merge queue', hint: 'GitHub' },
];

/** What the pipeline reads of an open PR (src/widgets/model.ts SnapshotPr has it all). */
export interface PipelinePr {
  state: PrState;
  createdAt?: string | null;
  updatedAt: string;
  /** When its last review comment was posted (any verdict). */
  reviewedAt?: string | null;
  /** When changes were last asked for, if that is the last word. */
  askedAt?: string | null;
  /** Runs on the head commit waiting for a maintainer's approval. */
  awaitingApproval: readonly unknown[];
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable?: string | null;
  /** Its founders' review (./team-reviews.ts): a reviewed PR they were asked for waits on them. */
  founderReview?: FounderReview;
}

/**
 * The one lane a PR is in: where its next move is. A verdict with red CI or
 * changes asked waits on the author first, as the cards have it. A ✅ PR
 * the founders were asked for waits on one of them: GitHub won't merge it
 * before (the Viewer's code owners).
 */
export function laneOf(s: PrState, founder?: FounderReview): LaneId {
  if (s.queue.state) return 'queue';
  if (s.waiting) return 'waiting';
  if (s.review.state === 'Warn' || s.review.state === 'Fail') return 'decision';
  if (s.review.state === 'Ok') return founder === 'waiting' ? 'founder' : 'ready';
  return 'review';
}

/**
 * When the PR entered its lane, as far as the Hub can tell: when it joined
 * the merge queue, when its review was posted, when changes were asked for;
 * otherwise its author's last commit (the last that isn't a merge of main),
 * after which nothing of theirs moved it. The Hub doesn't know when CI
 * turned red: that counts from the commit too.
 */
export function sinceOf(p: PipelinePr, lane: LaneId): string | null {
  const committed = p.state.lastAuthoredCommitAt ?? p.createdAt ?? p.updatedAt;
  // Auto-merge waits on what GitHub requires (a review, say), not on a queue.
  if (lane === 'queue') return p.state.queue.since ?? p.reviewedAt ?? committed;
  if (lane === 'waiting' && p.state.waiting === 'CHANGES ASKED') return p.askedAt ?? committed;
  if (lane === 'decision' || lane === 'founder' || lane === 'ready') return p.reviewedAt ?? committed;
  return committed;
}

/** Auto-merge requests get the ready lane's limits: days, not the queue's hours. */
const limitsOf = (p: PipelinePr, lane: LaneId) =>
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
export function placeOf(p: PipelinePr, now: Date): { lane: LaneId; since: string | null; age: Age; why: string } {
  const lane = laneOf(p.state, p.founderReview);
  const since = sinceOf(p, lane);
  return { lane, since, age: ageOf(lane, since, now, limitsOf(p, lane)), why: whyOf(p, lane) };
}

function whyOf(p: PipelinePr, lane: LaneId): string {
  const s = p.state;
  if (lane === 'queue') return s.queue.label;
  if (lane === 'waiting') return s.waiting === 'CI FAIL' ? s.ci.label : s.waiting;
  // A maintainer must let its CI run first (outside contributors' PRs).
  if (lane === 'review' && p.awaitingApproval.length) return 'runs to approve';
  if (lane === 'review') return s.ci.state === 'Run' ? 'CI running' : s.review.label;
  if (lane === 'founder') return 'founder review';
  return s.review.label;
}

/** The maintainer's moves on a PR, for a person's work: what `maintainerWhy` found. */
export type MaintainerMove = 'runs-to-approve' | 'decision' | 'to-merge' | 'queue-blocked' | 'queue-stuck';

/**
 * Why a maintainer should act on `p` now, and the move it asks, or null:
 * outside contributors' runs to approve, a decision after a review, a PR
 * ready to merge, a blocked or stuck merge queue.
 */
export function maintainerWhy(p: PipelinePr, now: Date): { move: MaintainerMove; why: string } | null {
  const place = placeOf(p, now);
  if (p.awaitingApproval.length) return { move: 'runs-to-approve', why: 'runs to approve' };
  if (place.lane === 'decision') return { move: 'decision', why: `decide: ${place.why}` };
  if (place.lane === 'ready' && p.mergeable !== 'CONFLICTING') return { move: 'to-merge', why: 'ready to merge' };
  if (place.lane === 'queue' && p.state.queue.state === 'Blocked')
    return { move: 'queue-blocked', why: 'blocked in the merge queue' };
  if (place.lane === 'queue' && place.age === 'stuck') return { move: 'queue-stuck', why: 'stuck in the merge queue' };
  return null;
}
