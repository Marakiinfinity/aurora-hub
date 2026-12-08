// The planners' steering in the database: the team's Focus, reviews before
// new work, whether devs are offered their Areas' open issues, and each
// person's Areas, with a line in the history for every change.

import { asc, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { personAreas, queueLog, reviewers, teamPriorities } from '../db/schema.js';
import {
  dutyText,
  type Focus,
  type FocusItem,
  MAX_DUTY,
  MAX_FOCUS,
  type ReviewDuty,
  type TeamPriorities,
} from '../domain/priorities.js';
import { iso } from '../state/pr-state-store.js';
import { loadHighlights } from './highlights.js';

/** Labels in someone's Areas. */
export const MAX_AREAS = 30;
/** Epics in someone's Areas. */
export const MAX_AREA_EPICS = 30;
const MAX_LABEL = 50;
/** The one row of `team_priorities`. */
const ROW = 1;

export async function loadTeamPriorities(db: Db): Promise<TeamPriorities> {
  const [row] = await db.select().from(teamPriorities).where(eq(teamPriorities.id, ROW));
  const areas: Record<string, string[]> = {};
  const areaEpics: Record<string, number[]> = {};
  for (const a of await db.select().from(personAreas).orderBy(asc(personAreas.login))) {
    areas[a.login] = a.labels;
    if (a.epics.length) areaEpics[a.login] = a.epics;
  }
  const named: Record<string, string[]> = {};
  const reviewDuty: Record<string, ReviewDuty> = {};
  for (const r of await db.select().from(reviewers).orderBy(asc(reviewers.login))) {
    named[r.login] = r.contributors;
    const duty = dutyOf(r.duty, r.dutyCount);
    if (duty) reviewDuty[r.login] = duty;
  }
  return {
    focus: row?.focus ?? null,
    reviewsFirst: row?.reviewsFirst ?? false,
    devOffers: row?.devOffers ?? false,
    reviewers: named,
    reviewDuty,
    highlights: await loadHighlights(db),
    areas,
    areaEpics,
  };
}

export async function recentLog(db: Db, limit = 20) {
  const rows = await db.select().from(queueLog).orderBy(desc(queueLog.at), desc(queueLog.id)).limit(limit);
  return rows.map((r) => ({ at: iso(r.at), by: r.by, text: r.text }));
}

const cleanLabel = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return t && t.length <= MAX_LABEL ? t : null;
};

const positive = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** Two items are the same when this is: a label without regard to case, a milestone, an epic. */
const itemKey = (i: FocusItem) =>
  'label' in i ? `#${i.label.toLowerCase()}` : 'milestone' in i ? `m${i.milestone}` : `e${i.epic}`;

/** A Focus as the page sends it, before who set it and when. */
export type FocusInput = Omit<Focus, 'setBy' | 'setAt'>;

/**
 * A Focus as sent by the page, checked and tidied; a string says what is
 * wrong. Time-boxed: it ends on a date (after `now`) or when a milestone
 * ships, unless it follows the oldest open milestone, which moves on by
 * itself.
 */
export function cleanFocus(raw: unknown, now: Date): FocusInput | string {
  if (typeof raw !== 'object' || raw === null) return 'a Team Focus is {items, follow, only, endsAt, untilMilestone}';
  const b = raw as { items?: unknown; follow?: unknown; only?: unknown; endsAt?: unknown; untilMilestone?: unknown };
  const follow = b.follow === true;
  const only = b.only === true;
  const items: FocusItem[] = [];
  if (!follow) {
    if (!Array.isArray(b.items) || !b.items.length) return 'items: one to three labels, milestones or epics';
    for (const x of b.items) {
      const e = (x ?? {}) as { label?: unknown; milestone?: unknown; epic?: unknown };
      let item: FocusItem;
      if (e.label !== undefined) {
        const label = cleanLabel(e.label);
        if (!label) return `items: a label has 1 to ${MAX_LABEL} characters`;
        item = { label };
      } else if (positive(e.milestone)) item = { milestone: e.milestone };
      else if (positive(e.epic)) item = { epic: e.epic };
      else return 'items: each is {label}, {milestone} or {epic}';
      if (!items.some((i) => itemKey(i) === itemKey(item))) items.push(item);
    }
    if (items.length > MAX_FOCUS) return `items: at most ${MAX_FOCUS}`;
  }
  let endsAt: string | null = null;
  if (b.endsAt !== undefined && b.endsAt !== null) {
    const t = typeof b.endsAt === 'string' ? Date.parse(b.endsAt) : Number.NaN;
    if (Number.isNaN(t)) return 'endsAt: a date';
    if (t <= now.getTime()) return 'endsAt: a date to come';
    endsAt = new Date(t).toISOString();
  }
  let untilMilestone: number | null = null;
  if (b.untilMilestone !== undefined && b.untilMilestone !== null) {
    if (!positive(b.untilMilestone)) return 'untilMilestone: a milestone';
    untilMilestone = b.untilMilestone;
  }
  if (!follow && !endsAt && untilMilestone === null)
    return 'a Team Focus ends: on a date (endsAt) or when a milestone ships (untilMilestone)';
  return { items, follow, only, endsAt, untilMilestone };
}

/** Labels as sent by the page for someone's Areas, checked and tidied: each once, the first spelling. */
export function cleanAreas(raw: unknown): string[] | string {
  if (!Array.isArray(raw)) return 'labels is a list';
  const out: string[] = [];
  for (const x of raw) {
    const l = cleanLabel(x);
    if (!l) return `each label has 1 to ${MAX_LABEL} characters`;
    if (!out.some((o) => o.toLowerCase() === l.toLowerCase())) out.push(l);
  }
  if (out.length > MAX_AREAS) return `at most ${MAX_AREAS} labels`;
  return out;
}

/** Epics as sent by the page for someone's Areas, checked: each once, in order. */
export function cleanAreaEpics(raw: unknown): number[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return 'epics is a list';
  const out: number[] = [];
  for (const x of raw) {
    if (!positive(x)) return 'each epic is an issue number';
    if (!out.includes(x)) out.push(x);
  }
  if (out.length > MAX_AREA_EPICS) return `at most ${MAX_AREA_EPICS} epics`;
  return out;
}

/**
 * Sets the Focus, or clears it with null. `words`: how the history writes
 * it (with the names of its milestones and epics).
 */
export async function setFocus(db: Db, focus: FocusInput | null, by: string, words: string): Promise<void> {
  const at = new Date().toISOString();
  const value: Focus | null = focus ? { ...focus, setBy: by, setAt: at } : null;
  await db.transaction(async (tx) => {
    await tx
      .insert(teamPriorities)
      .values({ id: ROW, focus: value, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: teamPriorities.id, set: { focus: value, setBy: by, setAt: at } });
    await tx.insert(queueLog).values({ by, text: focus ? `set the Team Focus: ${words}` : 'cleared the Team Focus' });
  });
}

/** Whether the PRs to review come before new work, for everyone. */
export async function setReviewsFirst(db: Db, first: boolean, by: string): Promise<void> {
  const at = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx
      .insert(teamPriorities)
      .values({ id: ROW, reviewsFirst: first, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: teamPriorities.id, set: { reviewsFirst: first, setBy: by, setAt: at } });
    await tx.insert(queueLog).values({
      by,
      text: first ? 'put the reviews before new work' : 'put the reviews among the work, by their labels',
    });
  });
}

/** Whether devs are offered the open issues of their Areas, in Up next, to claim. */
export async function setDevOffers(db: Db, on: boolean, by: string): Promise<void> {
  const at = new Date().toISOString();
  await db.transaction(async (tx) => {
    await tx
      .insert(teamPriorities)
      .values({ id: ROW, devOffers: on, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: teamPriorities.id, set: { devOffers: on, setBy: by, setAt: at } });
    await tx.insert(queueLog).values({
      by,
      text: on
        ? 'offered devs the open issues of their assigned labels and epics'
        : 'stopped offering devs the open issues of their assigned labels and epics',
    });
  });
}

/** Contributors one reviewer may be the reviewer of record for. */
export const MAX_RECORD = 50;

/** A stored duty, or none when its row holds something this version doesn't know. */
function dutyOf(kind: string | null, count: number | null): ReviewDuty | null {
  if (kind === 'most') return { kind };
  if ((kind === 'atLeast' || kind === 'upTo') && Number.isInteger(count) && (count as number) >= 1)
    return { kind, count: Math.min(count as number, MAX_DUTY) };
  return null;
}

const sameDuty = (a: ReviewDuty | null, b: ReviewDuty | null) =>
  a?.kind === b?.kind && (a && 'count' in a ? a.count : null) === (b && 'count' in b ? b.count : null);

/** What naming a reviewer came to: done, nobody to take off, or a contributor already another's. */
export type ReviewerResult = 'done' | 'none' | { taken: string; by: string };

/**
 * Names `login` a reviewer, with the contributors they are the reviewer of
 * record for (lower case; undefined: those they have stay) and their weekly
 * review duty (null: none; undefined: theirs stays), or takes them off
 * (`reviews` false). A contributor has one reviewer of record: checked
 * here, under a lock, so two planners saving at once can't both have them,
 * and what stays is read under it too. A change of the duty alone says so
 * in the history: "set alice's review duty: at least 20 a week".
 */
export async function setReviewer(
  db: Db,
  login: string,
  reviews: boolean,
  contributors: string[] | undefined,
  by: string,
  duty?: ReviewDuty | null,
): Promise<ReviewerResult> {
  const who = login.toLowerCase();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('reviewers', 0))`);
    const rows = await tx.select().from(reviewers);
    if (!reviews) {
      const gone = await tx.delete(reviewers).where(eq(reviewers.login, who)).returning();
      if (!gone.length) return 'none';
      // The contributors freed, so a planner who did it by mistake can name them again.
      const freed = gone[0]?.contributors ?? [];
      await tx.insert(queueLog).values({
        by,
        text: `took ${who} off the reviewers${freed.length ? `, no longer of record for ${freed.join(', ')}` : ''}`,
      });
      return 'done';
    }
    const was = rows.find((r) => r.login === who);
    const list = contributors ?? was?.contributors ?? [];
    for (const c of list) {
      const other = rows.find((r) => r.login !== who && r.contributors.includes(c));
      if (other) return { taken: c, by: other.login };
    }
    const before = was ? dutyOf(was.duty, was.dutyCount) : null;
    const next = duty === undefined ? before : duty;
    const at = new Date().toISOString();
    const stored = { duty: next?.kind ?? null, dutyCount: next && 'count' in next ? next.count : null };
    await tx
      .insert(reviewers)
      .values({ login: who, contributors: list, ...stored, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: reviewers.login, set: { contributors: list, ...stored, setBy: by, setAt: at } });
    // The same contributors in another order are the same.
    const sameContributors =
      !!was && was.contributors.length === list.length && list.every((c) => was.contributors.includes(c));
    const dutyChanged = !sameDuty(before, next);
    const dutyWords = next ? `, review duty: ${dutyText(next)}` : before ? ', review duty cleared' : '';
    const text =
      sameContributors && dutyChanged
        ? next
          ? `set ${whose(who, by)} review duty: ${dutyText(next)}`
          : `cleared ${whose(who, by)} review duty`
        : `named ${who} a reviewer${list.length ? `, of record for ${list.join(', ')}` : ''}${dutyWords}`;
    await tx.insert(queueLog).values({ by, text });
    return 'done';
  });
}

/** How the history names a person, from `by`'s side: "their" or "alice's". */
const whose = (login: string, by: string) => (login === by.toLowerCase() ? 'their' : `${login}'s`);

/**
 * Sets `login`'s Areas: their labels, and the epics they own (none: their
 * labels alone); no label and no epic removes them. False when there was
 * nothing to remove.
 */
export async function setAreas(
  db: Db,
  login: string,
  labels: string[],
  by: string,
  epics: number[] = [],
): Promise<boolean> {
  const owner = login.toLowerCase();
  return db.transaction(async (tx) => {
    if (!labels.length && !epics.length) {
      const gone = await tx.delete(personAreas).where(eq(personAreas.login, owner)).returning();
      if (!gone.length) return false;
      await tx.insert(queueLog).values({ by, text: `removed ${whose(owner, by)} assigned labels and epics` });
      return true;
    }
    const at = new Date().toISOString();
    await tx
      .insert(personAreas)
      .values({ login: owner, labels, epics, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: personAreas.login, set: { labels, epics, setBy: by, setAt: at } });
    const named = [...labels, ...epics.map((e) => `#${e}`)];
    await tx
      .insert(queueLog)
      .values({ by, text: `set ${whose(owner, by)} assigned labels and epics: ${named.join(', ')}` });
    return true;
  });
}
