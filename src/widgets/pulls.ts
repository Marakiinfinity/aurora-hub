// The Pull requests page (/pulls): every open PR once, each with its lane in
// the pipeline (src/domain/pipeline.ts: where its next move is), how long it
// has been there, slow or stuck, why, and the Priority of the issues it
// closes or refers to. PRs on hold or waiting for a review slot are out of the pipeline:
// they come last, held. The page sorts and narrows them; this only places
// them. Pure, for the tests.

import { type Age, LANES, type LaneId, placeOf } from '../domain/pipeline.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import { type LinkedIssue, prRankInput } from '../domain/priorities.js';
import type { SnapshotPr } from './model.js';

/** A PR's place: a lane of the pipeline, or held (on hold, waiting for a slot). */
export type PullLane = LaneId | 'held';

export interface PullRow<P> {
  pr: P;
  lane: PullLane;
  /** Since when it has been in this lane, as far as the Hub can tell. */
  since: string | null;
  age: Age;
  /** Why it is in this lane: what it waits on. */
  why: string;
  /** The best board Priority of the issues it closes or refers to, and its rank (lower first). */
  priority: string | null;
  priorityRank: number | null;
}

export interface PullsModel<P> {
  /** The pipeline's lanes, then held: each row's `lane` is one of these. */
  lanes: { id: PullLane; label: string }[];
  /** By lane in pipeline order, then the longest in it first (the merge queue by position). */
  rows: PullRow<P>[];
}

export const HELD_LANE = { id: 'held' as const, label: 'On hold' };

/** `prs`: the open PRs, bots left out, held ones too. `view` turns one into what the page draws. */
export function buildPulls<P>(
  prs: SnapshotPr[],
  linked: Map<number, LinkedIssue>,
  view: (p: SnapshotPr) => P,
  now: Date,
): PullsModel<P> {
  const order: PullLane[] = [...LANES.map((l) => l.id), 'held'];
  const placed = prs.map((p) => {
    const { priority, priorityRank } = prRankInput(
      {
        labels: p.labels,
        closesIssues: p.closesIssues,
        refsIssues: p.refsIssues,
        createdAt: p.createdAt ?? null,
        updatedAt: p.updatedAt,
      },
      linked,
    );
    const place = p.state.hidden
      ? {
          lane: 'held' as const,
          // Held: the Hub can't tell since when; its last update says how quiet it is.
          since: p.updatedAt,
          age: 'fresh' as const,
          why: p.labels.some((l) => l.toLowerCase() === PR_SLOT_LABEL) ? 'Waiting for a review slot' : 'On hold',
        }
      : placeOf(p, now);
    return { p, row: { pr: view(p), ...place, priority, priorityRank } };
  });
  placed.sort(
    (a, b) =>
      order.indexOf(a.row.lane) - order.indexOf(b.row.lane) ||
      (a.row.lane === 'queue'
        ? queueOrder(a.p) - queueOrder(b.p)
        : // The longest in the lane first: what is stuck shows.
          Date.parse(a.row.since ?? '') - Date.parse(b.row.since ?? '')) ||
      a.p.number - b.p.number,
  );
  return {
    lanes: [...LANES.map(({ id, label }) => ({ id, label })), HELD_LANE],
    rows: placed.map((x) => x.row),
  };
}

/** The merge queue by position, auto-merge requests after. */
const queueOrder = (p: SnapshotPr) => (p.state.queue.state === 'Auto' ? 1000 : p.state.queue.position);
