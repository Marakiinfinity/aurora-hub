// Today (/today, widget `today`, built for each signed-in person): what needs
// them now. It selects nothing of its own: it shows a person's work
// (./my-work.ts) by stage: Act now and Up next in full, In flight and
// Waiting on others folded, Parked as a count. An item tags its role when
// they wear several hats. And what they did lately, for the page's Done
// today: the page knows where its day starts, the server doesn't.

import type { Snapshot } from './model.js';
import { buildMyWork, type MyWork, type Stage, type WorkFor, type WorkItem } from './my-work.js';

export { sessionWhy, type TodaySession } from './my-work.js';

/** The stages Today lists; parked ones are only counted. */
export type TodayGroupId = Exclude<Stage, 'parked'>;

export type TodayItem = WorkItem;

export interface TodayGroup {
  id: TodayGroupId;
  label: string;
  items: TodayItem[];
  /** Shown folded: what waits on others, or what is already moving. */
  folded: boolean;
}

export interface TodayModel extends Pick<MyWork, 'login' | 'planner' | 'maintainer' | 'roles' | 'focus' | 'mainRed'> {
  /** Act now and Up next always; In flight and Waiting on others when they hold something. */
  groups: TodayGroup[];
  /** Act now's count: the badge's number. */
  count: number;
  /** Drafts, PRs on hold, and what the limits left out. */
  parked: number;
  /** Of those parked, what the profiles' limits left out. */
  limited: number;
  /** Several hats: each item says which it belongs to. */
  tagRoles: boolean;
  /**
   * What they did in the last 36 hours: the PRs they posted a review on,
   * and their PRs merged. The page counts those of its own day. Absent from
   * a model built before it.
   */
  done?: { reviewed: { pr: number; at: string }[]; merged: { number: number; title: string; at: string }[] };
}

/** How far back `done` looks: a whole day wherever the reader is. */
const DONE_MS = 36 * 3_600_000;

export const TODAY_GROUPS: { id: TodayGroupId; label: string; folded: boolean }[] = [
  { id: 'act', label: 'Act now', folded: false },
  { id: 'next', label: 'Up next', folded: false },
  { id: 'flight', label: 'In flight', folded: true },
  { id: 'others', label: 'Waiting on others', folded: true },
];

/** Today from a person's work. */
export function todayOf(work: MyWork): TodayModel {
  const groups = TODAY_GROUPS.map(({ id, label, folded }) => ({
    id,
    label,
    folded,
    items: work.items.filter((i) => i.stage === id),
  })).filter((g) => !g.folded || g.items.length);
  const parked = work.items.filter((i) => i.stage === 'parked');
  return {
    login: work.login,
    planner: work.planner,
    maintainer: work.maintainer,
    roles: work.roles,
    focus: work.focus,
    mainRed: work.mainRed,
    groups,
    count: work.counts.act,
    parked: parked.length,
    limited: parked.filter((i) => i.limited).length,
    tagRoles: work.roles.length > 1,
  };
}

export function buildToday(login: string, snap: Snapshot, who: WorkFor = {}): TodayModel {
  return { ...todayOf(buildMyWork(login, snap, who)), done: doneOf(login, snap) };
}

/** Their reviews posted and PRs merged lately (`DONE_MS`). */
export function doneOf(login: string, snap: Snapshot): NonNullable<TodayModel['done']> {
  const after = new Date(Date.parse(snap.computedAt) - DONE_MS).toISOString();
  const mine = (who: string | null) => who?.toLowerCase() === login.toLowerCase();
  return {
    reviewed: (snap.reviewsPosted ?? [])
      .filter((r) => mine(r.author) && r.at >= after)
      .map((r) => ({ pr: r.pr, at: r.at })),
    merged: snap.activity.merged
      .filter((m) => mine(m.author) && m.at >= after)
      .map((m) => ({ number: m.number, title: m.title, at: m.at })),
  };
}
