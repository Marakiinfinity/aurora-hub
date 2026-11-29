// The Ship view (/ship): the PR pipeline as lanes, each open PR in exactly
// one (where its next move is), from waiting on its author to the merge queue, then what has landed on
// main since the last nightly, and the nightly itself. Where the cards split
// the same PRs across six places (and show some twice), this answers "where
// is the work, and what is stuck?".
//
// Each lane says how long a PR has been in it, and flags the slow and the
// stuck ones: days for the people's lanes, hours for the merge queue.

import { type Age, LANES, type LaneId, laneOf, placeOf } from '../domain/pipeline.js';
import type { SnapshotPr } from './model.js';
import { type BuildsModel, buildBuilds, type Phase2Snapshot, type ReleaseView } from './phase2.js';

// The lanes' rules live in src/domain/pipeline.ts: a person's work and the pages read them too.
export type { Age, LaneId } from '../domain/pipeline.js';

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
