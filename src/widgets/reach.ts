// Who sees an issue or PR, for the planners' "Who sees it" (docs/priorities.md,
// "Highlights"): where it stands in each person's own queue, their Today as it
// is, every role of theirs counted (a maintainer's merge, a planner's "nobody
// on it"); and which devs could come across it without having it there.
// Seeing it is never enough to be listed: wide access alone puts nothing in a
// queue nor matches an Area. Pure: the route builds each person's view.

import { workRoles } from '../access/access.js';
import { areaEpicsOf, areasOf, NO_PRIORITIES, type RankInput, rank, rankingEntries } from '../domain/priorities.js';
import { focusInForce, focusNames, issuePlace, ME_TOP, prRankInputOf, type Snapshot } from './model.js';
import { authorPlace, type MyWork, type ReasonCode, type Stage } from './my-work.js';

/** Where an item stands in someone's queue, as their Today lists it. */
export interface QueuePlace {
  stage: Stage;
  /** 1 for the first item of their Today, counted over every stage in order. */
  place: number;
  /** How many items their Today has. */
  of: number;
  /** On their My queue card: among the first ME_TOP of Act now and Up next. */
  top: boolean;
  /** Highlighted for them (for everyone, or by name). */
  highlighted: boolean;
  /** Why it is there (the pages put it in words). */
  reason: ReasonCode;
}

/**
 * Whether someone picks up work through their Areas: a dev (a maintainer is
 * one). Only they are listed as able to come across an item there; a QA, a
 * contributor or a planner who isn't a dev picks nothing up that way.
 */
export const picksUp = (roles: readonly string[]) => workRoles(roles).includes('dev');

/** Where issue or PR `n` stands in `work`, or null when it isn't in it. */
export function queuePlace(work: MyWork, n: number): QueuePlace | null {
  const at = work.items.findIndex(
    (i) =>
      (i.kind === 'pr' && i.pr?.number === n) || ((i.kind === 'issue' || i.kind === 'test') && i.issue?.number === n),
  );
  if (at < 0) return null;
  const item = work.items[at];
  if (!item) return null;
  // My queue's card: the first ME_TOP of Act now, then of Up next (./model.ts `meOf`).
  const top = work.items
    .filter((i) => i.stage === 'act' || i.stage === 'next')
    .slice(0, ME_TOP)
    .includes(item);
  return {
    stage: item.stage,
    place: at + 1,
    of: work.items.length,
    top,
    highlighted: !!item.rank?.highlight,
    reason: item.reason,
  };
}

/** What ranks issue or PR `n` in a queue, from `snap`; null when `snap` doesn't hold it open. */
export function itemInput(snap: Snapshot, n: number): RankInput | null {
  const p = snap.prs.find((x) => x.number === n);
  if (p) return prRankInputOf(snap)(p);
  const i = snap.issues.find((x) => x.number === n);
  if (!i) return null;
  return {
    priority: i.priority ?? null,
    priorityRank: i.priorityRank ?? null,
    labels: i.labels,
    ...issuePlace(i),
    since: i.createdAt ?? i.updatedAt,
  };
}

/**
 * The Area or Team Focus item of `login`'s that `input` matches, as it reads
 * (a label, an epic's or a milestone's title), or null: how a dev who doesn't
 * have it in their queue would still come across it.
 */
export function areaMatch(login: string, snap: Snapshot, input: RankInput): string | null {
  const p = snap.priorities ?? NO_PRIORITIES;
  const entries = rankingEntries(focusInForce(snap), false, areasOf(p, login), focusNames(snap), areaEpicsOf(p, login));
  const r = rank(input, entries);
  return r.labelIndex === null ? null : r.why.label;
}

/** A PR's author and where their PR stands, as their own queue would place it; null for an issue. */
export function authorOf(snap: Snapshot, n: number): { login: string; reason: ReasonCode } | null {
  const p = snap.prs.find((x) => x.number === n);
  if (!p?.author) return null;
  return { login: p.author, reason: authorPlace(p, new Date(snap.computedAt)).reason };
}
