// The queue profiles, the team focus and each person's pick, in the
// database, with a line in the history for every change.

import { and, asc, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { queueChoices, queueLog, queueProfiles } from '../db/schema.js';
import {
  entryName,
  isReviewEntry,
  type LabelOverlap,
  labelsOf,
  overlapsOf,
  type ProfileEntry,
  type QueueChoice,
  type QueueProfile,
} from '../domain/priorities.js';
import { iso } from '../state/pr-state-store.js';

/** The team focus's scope: not a GitHub login, which can't contain `*`. */
export const TEAM = '*team';
export const MAX_PROFILES = 30;
/** Labels of a profile; the review entry comes on top. */
export const MAX_LABELS = 30;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 300;
const MAX_LABEL = 50;

export interface ProfileInput {
  name: string;
  description: string;
  entries: ProfileEntry[];
}

/**
 * Entries as sent by the page, checked and tidied: a label once (the first
 * spelling), the review entry once, each a limit if any of its copies is; a
 * string says what is wrong.
 */
export function cleanEntries(raw: unknown): ProfileEntry[] | string {
  if (!Array.isArray(raw)) return 'entries is a list';
  if (raw.length > MAX_LABELS * 2) return `at most ${MAX_LABELS} labels`;
  const entries: ProfileEntry[] = [];
  for (const x of raw) {
    const e = (x ?? {}) as { label?: unknown; review?: unknown; hard?: unknown };
    if (e.hard !== undefined && typeof e.hard !== 'boolean') return 'hard is true or false';
    const hard = e.hard === true;
    if (e.review === true && e.label === undefined) {
      const same = entries.find(isReviewEntry);
      if (same) same.hard ||= hard;
      else entries.push({ review: true, hard });
      continue;
    }
    if (typeof e.label !== 'string' || e.review !== undefined)
      return 'each entry is {label, hard} or {review: true, hard}';
    const t = e.label.trim();
    if (!t || t.length > MAX_LABEL) return `each label has 1 to ${MAX_LABEL} characters`;
    // Once, where it first comes; a limit if either is, as profiles combine (rankingEntries).
    const same = entries.find((x) => !isReviewEntry(x) && x.label.toLowerCase() === t.toLowerCase());
    if (same) same.hard ||= hard;
    else entries.push({ label: t, hard });
  }
  if (labelsOf(entries).length > MAX_LABELS) return `at most ${MAX_LABELS} labels`;
  return entries;
}

/** A profile as sent by the page, checked and tidied; a string says what is wrong. */
export function cleanProfile(body: unknown): ProfileInput | string {
  const b = (body ?? {}) as { name?: unknown; description?: unknown; entries?: unknown };
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > MAX_NAME) return `a name of 1 to ${MAX_NAME} characters is needed`;
  // `@login` names people's own labels.
  if (name.startsWith('@')) return 'a name starts with a letter or a digit, not @';
  const description = typeof b.description === 'string' ? b.description.trim() : '';
  if (description.length > MAX_DESCRIPTION) return `the description is at most ${MAX_DESCRIPTION} characters`;
  const entries = cleanEntries(b.entries);
  if (typeof entries === 'string') return entries;
  return { name, description, entries };
}

/** Entries as the history writes them: "PR review (limit), ui". */
export const describeEntries = (entries: ProfileEntry[]) =>
  entries.map((e) => `${entryName(e)}${e.hard ? ' (limit)' : ''}`).join(', ') || 'none';

const toProfile = (r: typeof queueProfiles.$inferSelect): QueueProfile & { updatedBy: string; updatedAt: string } => ({
  id: r.id,
  name: r.name,
  description: r.description,
  entries: r.entries,
  owner: r.owner,
  updatedBy: r.updatedBy,
  updatedAt: iso(r.updatedAt),
});

export async function listProfiles(db: Db) {
  return (await db.select().from(queueProfiles).orderBy(asc(queueProfiles.name))).map(toProfile);
}

export async function loadQueueChoice(db: Db): Promise<QueueChoice> {
  const profiles = (await listProfiles(db)).map(({ id, name, description, entries, owner }) => ({
    id,
    name,
    description,
    entries,
    owner,
  }));
  const choices = await db.select().from(queueChoices);
  const picks: Record<string, number> = {};
  let teamProfileId: number | null = null;
  for (const c of choices) {
    if (c.scope === TEAM) teamProfileId = c.profileId;
    else picks[c.scope] = c.profileId;
  }
  return { profiles, teamProfileId, picks };
}

async function log(db: Db, by: string, text: string) {
  await db.insert(queueLog).values({ by, text });
}

export async function recentLog(db: Db, limit = 20) {
  const rows = await db.select().from(queueLog).orderBy(desc(queueLog.at), desc(queueLog.id)).limit(limit);
  return rows.map((r) => ({ at: iso(r.at), by: r.by, text: r.text }));
}

/** The Postgres error code of a failed query (postgres-js and PGlite both set it, under drizzle's `cause`). */
const pgCode = (e: unknown) => {
  const x = e as { code?: unknown; cause?: { code?: unknown } };
  return String(x?.cause?.code ?? x?.code ?? '');
};
const nameTaken = (e: unknown) => pgCode(e) === '23505';

/** The new profile's id; `taken` when the name is used, `full` past MAX_PROFILES. */
export async function createProfile(db: Db, p: ProfileInput, by: string): Promise<number | 'taken' | 'full'> {
  const shared = await db.select({ id: queueProfiles.id }).from(queueProfiles).where(isNull(queueProfiles.owner));
  if (shared.length >= MAX_PROFILES) return 'full';
  try {
    const [row] = await db
      .insert(queueProfiles)
      .values({ ...p, labels: labelsOf(p.entries), updatedBy: by })
      .returning({ id: queueProfiles.id });
    await log(db, by, `created the profile "${p.name}": ${describeEntries(p.entries)}`);
    return row?.id as number;
  } catch (e) {
    if (nameTaken(e)) return 'taken';
    throw e;
  }
}

export async function updateProfile(
  db: Db,
  id: number,
  p: ProfileInput,
  by: string,
): Promise<'ok' | 'missing' | 'taken'> {
  const [before] = await db
    .select()
    .from(queueProfiles)
    .where(and(eq(queueProfiles.id, id), isNull(queueProfiles.owner)));
  if (!before) return 'missing';
  try {
    const done = await db
      .update(queueProfiles)
      .set({ ...p, labels: labelsOf(p.entries), updatedBy: by, updatedAt: new Date().toISOString() })
      .where(and(eq(queueProfiles.id, id), isNull(queueProfiles.owner)))
      .returning({ id: queueProfiles.id });
    if (!done.length) return 'missing';
  } catch (e) {
    if (nameTaken(e)) return 'taken';
    throw e;
  }
  await log(
    db,
    by,
    before.name === p.name
      ? `changed the profile "${p.name}": ${describeEntries(p.entries)}`
      : `changed the profile "${before.name}" (now "${p.name}"): ${describeEntries(p.entries)}`,
  );
  return 'ok';
}

/** Deletes a shared profile; the team focus and the picks that used it go with it. */
export async function deleteProfile(db: Db, id: number, by: string): Promise<boolean> {
  const [gone] = await db
    .delete(queueProfiles)
    .where(and(eq(queueProfiles.id, id), isNull(queueProfiles.owner)))
    .returning({ name: queueProfiles.name });
  if (!gone) return false;
  await log(db, by, `deleted the profile "${gone.name}"`);
  return true;
}

/** How the history names a person, from `by`'s side: "their" or "alice's". */
const whose = (login: string, by: string) => (login === by.toLowerCase() ? 'their' : `${login}'s`);

/** A profile as the history names it. */
const named = (p: { name: string; owner: string | null }, by: string) =>
  p.owner ? `${whose(p.owner, by)} own labels` : `"${p.name}"`;

/**
 * Sets `scope` (TEAM or a lower-case login) to a profile, or clears it with
 * null. The team focus takes a shared profile; a person, a shared one or
 * their own labels.
 */
export async function setChoice(
  db: Db,
  scope: string,
  profileId: number | null,
  by: string,
): Promise<'ok' | 'missing' | 'not-allowed'> {
  const target = scope === TEAM ? 'the team focus' : `${whose(scope, by)} profile`;
  if (profileId == null) {
    await db.delete(queueChoices).where(eq(queueChoices.scope, scope));
    await log(db, by, `cleared ${target}`);
    return 'ok';
  }
  const [p] = await db
    .select({ name: queueProfiles.name, owner: queueProfiles.owner })
    .from(queueProfiles)
    .where(eq(queueProfiles.id, profileId));
  if (!p) return 'missing';
  if (p.owner && p.owner !== scope) return 'not-allowed';
  const at = new Date().toISOString();
  try {
    await db
      .insert(queueChoices)
      .values({ scope, profileId, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: queueChoices.scope, set: { profileId, setBy: by, setAt: at } });
  } catch (e) {
    // Deleted in the meantime.
    if (pgCode(e) === '23503') return 'missing';
    throw e;
  }
  await log(db, by, `set ${target} to ${named(p, by)}`);
  return 'ok';
}

/**
 * Sets `login`'s own labels (creating them the first time) and makes them
 * their profile. Two people's own labels never share a label, in use or not
 * (picking them again is not checked): the areas a planner gives each
 * person don't overlap. Returns the profile's id, `taken` when a shared
 * profile already has their `@login` name (made before own labels existed),
 * or the labels someone else already has. The review entry is anyone's.
 */
export async function saveOwnLabels(
  db: Db,
  login: string,
  entries: ProfileEntry[],
  by: string,
): Promise<number | 'taken' | { overlaps: LabelOverlap[] }> {
  const owner = login.toLowerCase();
  const at = new Date().toISOString();
  try {
    return await db.transaction(async (tx) => {
      // One save of own labels at a time: two at once could both take a label.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'priorities:own-labels'}, 0))`);
      const others = await tx
        .select({ owner: queueProfiles.owner, entries: queueProfiles.entries })
        .from(queueProfiles)
        .where(and(isNotNull(queueProfiles.owner), ne(queueProfiles.owner, owner)))
        .orderBy(asc(queueProfiles.name));
      const overlaps = overlapsOf(labelsOf(entries), owner, others);
      if (overlaps.length) return { overlaps };
      // By owner, never by name: a shared profile is never touched from here.
      const [row] = await tx
        .insert(queueProfiles)
        .values({ name: `@${owner}`, owner, entries, labels: labelsOf(entries), updatedBy: by, updatedAt: at })
        .onConflictDoUpdate({
          target: queueProfiles.owner,
          set: { entries, labels: labelsOf(entries), updatedBy: by, updatedAt: at },
        })
        .returning({ id: queueProfiles.id });
      const id = row?.id as number;
      await tx
        .insert(queueChoices)
        .values({ scope: owner, profileId: id, setBy: by, setAt: at })
        .onConflictDoUpdate({ target: queueChoices.scope, set: { profileId: id, setBy: by, setAt: at } });
      await tx.insert(queueLog).values({ by, text: `set ${whose(owner, by)} own labels: ${describeEntries(entries)}` });
      return id;
    });
  } catch (e) {
    if (nameTaken(e)) return 'taken';
    throw e;
  }
}

/** Removes `login`'s own labels; if they were their profile, it becomes none. False when they had none. */
export async function deleteOwnLabels(db: Db, login: string, by: string): Promise<boolean> {
  const owner = login.toLowerCase();
  const gone = await db.delete(queueProfiles).where(eq(queueProfiles.owner, owner)).returning({ id: queueProfiles.id });
  if (!gone.length) return false;
  await log(db, by, `removed ${whose(owner, by)} own labels`);
  return true;
}
