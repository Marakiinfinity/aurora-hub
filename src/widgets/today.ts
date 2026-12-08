// Today (/today, widget `today`, built for each signed-in person): what needs
// them now. It selects nothing of its own: it shows a person's work
// (./my-work.ts) by stage: Act now and Up next in full, In flight and
// Waiting on others folded, Parked as a count. An item tags its role when
// they wear several hats. And what they did lately, for the page's Done
// today: the page knows where its day starts, the server doesn't.

import { type ReviewHold, reviewHold, type Snapshot } from './model.js';
import { buildMyEpics, type MyEpic } from './my-epics.js';
import { buildMyWork, type MyWork, type Role, type Stage, type WorkFor, type WorkItem } from './my-work.js';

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

export interface TodayModel
  extends Pick<MyWork, 'login' | 'planner' | 'maintainer' | 'roles' | 'focus' | 'mainRed' | 'reviewWeek'> {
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
   * Parked and limited, by the hat their items belong to: the page's role
   * selector counts those of the role picked, as the items it shows. Absent
   * from a model built before it.
   */
  parkedBy?: Partial<Record<Role, { parked: number; limited: number }>>;
  /**
   * What they did in the last 36 hours: someone else's PRs they posted a
   * review on (the latest per PR, so a PR counts once), and the PRs merged
   * that they wrote or merged themselves (each once). The page counts those
   * of its own day. A reader whose access shows only some PRs keeps a
   * review only while its PR is open and theirs to see, and a merge only of
   * a PR theirs to see (src/access/access.ts scopeSnapshot). Bots' PRs are
   * not among the merges. Absent from a model built before it.
   */
  done?: { reviewed: { pr: number; at: string }[]; merged: { number: number; at: string }[] };
  /**
   * The epics of their Areas, with what is left to take in each (./my-epics.ts):
   * the side column's "Your epics". Empty without area epics. Absent from a
   * model built before it.
   */
  epics?: MyEpic[];
  /**
   * What the reviewers named keep from their PRs to review (./model.ts
   * `reviewHold`): none while nobody is named. Absent from a model built before it.
   */
  reviews?: ReviewHold;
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
  const parkedBy: NonNullable<TodayModel['parkedBy']> = {};
  for (const i of parked) {
    const by = parkedBy[i.role] ?? { parked: 0, limited: 0 };
    parkedBy[i.role] = by;
    by.parked++;
    if (i.limited) by.limited++;
  }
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
    parkedBy,
    ...(work.reviewWeek ? { reviewWeek: work.reviewWeek } : {}),
  };
}

export function buildToday(login: string, snap: Snapshot, who: WorkFor = {}): TodayModel {
  return {
    ...todayOf(buildMyWork(login, snap, who)),
    done: doneOf(login, snap),
    epics: buildMyEpics(login, snap),
    reviews: reviewHold(login, snap),
  };
}

/** Their reviews of others' PRs, and the PRs they wrote or merged, merged lately (`DONE_MS`). */
export function doneOf(login: string, snap: Snapshot): NonNullable<TodayModel['done']> {
  const after = new Date(Date.parse(snap.computedAt) - DONE_MS).toISOString();
  const mine = (who: string | null) => who?.toLowerCase() === login.toLowerCase();
  // An author's own `## Review` on their PR (the agents' workflow posts one) isn't a review done.
  const own = new Set([
    ...snap.prs.filter((p) => mine(p.author)).map((p) => p.number),
    ...snap.activity.merged.filter((m) => mine(m.author)).map((m) => m.number),
  ]);
  return {
    reviewed: (snap.reviewsPosted ?? [])
      .filter((r) => mine(r.author) && r.at >= after && !own.has(r.pr))
      .map((r) => ({ pr: r.pr, at: r.at })),
    // A contributor's PR they merged counts too: the merge is their work.
    merged: snap.activity.merged
      .filter((m) => (mine(m.author) || mine(m.mergedBy ?? null)) && m.at >= after)
      .map((m) => ({ number: m.number, at: m.at })),
  };
}
