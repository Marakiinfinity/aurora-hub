// The queue profiles, the team focus and each person's pick, in the
// database, with a line in the history for every change.

import { asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { queueChoices, queueLog, queueProfiles } from '../db/schema.js';
import type { QueueChoice, QueueProfile } from '../domain/priorities.js';
import { iso } from '../state/pr-state-store.js';

/** The team focus's scope: not a GitHub login, which can't contain `*`. */
export const TEAM = '*team';
export const MAX_PROFILES = 30;
export const MAX_LABELS = 30;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 300;
const MAX_LABEL = 50;

export interface ProfileInput {
  name: string;
  description: string;
  labels: string[];
}

/** A profile as sent by the page, checked and tidied; a string says what is wrong. */
export function cleanProfile(body: unknown): ProfileInput | string {
  const b = (body ?? {}) as { name?: unknown; description?: unknown; labels?: unknown };
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > MAX_NAME) return `a name of 1 to ${MAX_NAME} characters is needed`;
  const description = typeof b.description === 'string' ? b.description.trim() : '';
  if (description.length > MAX_DESCRIPTION) return `the description is at most ${MAX_DESCRIPTION} characters`;
  if (!Array.isArray(b.labels)) return 'labels is a list';
  if (b.labels.length > MAX_LABELS * 2) return `at most ${MAX_LABELS} labels`;
  const labels: string[] = [];
  for (const l of b.labels) {
    if (typeof l !== 'string') return 'each label is text';
    const t = l.trim();
    if (!t || t.length > MAX_LABEL) return `each label has 1 to ${MAX_LABEL} characters`;
    if (!labels.some((x) => x.toLowerCase() === t.toLowerCase())) labels.push(t);
  }
  if (labels.length > MAX_LABELS) return `at most ${MAX_LABELS} labels`;
  return { name, description, labels };
}

const toProfile = (r: typeof queueProfiles.$inferSelect): QueueProfile & { updatedBy: string; updatedAt: string } => ({
  id: r.id,
  name: r.name,
  description: r.description,
  labels: r.labels,
  updatedBy: r.updatedBy,
  updatedAt: iso(r.updatedAt),
});

export async function listProfiles(db: Db) {
  return (await db.select().from(queueProfiles).orderBy(asc(queueProfiles.name))).map(toProfile);
}

export async function loadQueueChoice(db: Db): Promise<QueueChoice> {
  const profiles = (await listProfiles(db)).map(({ id, name, description, labels }) => ({
    id,
    name,
    description,
    labels,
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
  if ((await db.select({ id: queueProfiles.id }).from(queueProfiles)).length >= MAX_PROFILES) return 'full';
  try {
    const [row] = await db
      .insert(queueProfiles)
      .values({ ...p, updatedBy: by })
      .returning({ id: queueProfiles.id });
    await log(db, by, `created the profile "${p.name}"`);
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
  const [before] = await db.select().from(queueProfiles).where(eq(queueProfiles.id, id));
  if (!before) return 'missing';
  try {
    const done = await db
      .update(queueProfiles)
      .set({ ...p, updatedBy: by, updatedAt: new Date().toISOString() })
      .where(eq(queueProfiles.id, id))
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
      ? `changed the profile "${p.name}"`
      : `changed the profile "${before.name}" (now "${p.name}")`,
  );
  return 'ok';
}

/** Deletes it; the team focus and the picks that used it go with it. */
export async function deleteProfile(db: Db, id: number, by: string): Promise<boolean> {
  const [gone] = await db.delete(queueProfiles).where(eq(queueProfiles.id, id)).returning({ name: queueProfiles.name });
  if (!gone) return false;
  await log(db, by, `deleted the profile "${gone.name}"`);
  return true;
}

/**
 * Sets `scope` (TEAM or a lower-case login) to a profile, or clears it with
 * null. False when the profile doesn't exist.
 */
export async function setChoice(db: Db, scope: string, profileId: number | null, by: string): Promise<boolean> {
  const whose =
    scope === TEAM ? 'the team focus' : scope === by.toLowerCase() ? 'their own profile' : `${scope}'s profile`;
  if (profileId == null) {
    await db.delete(queueChoices).where(eq(queueChoices.scope, scope));
    await log(db, by, `cleared ${whose}`);
    return true;
  }
  const [p] = await db.select({ name: queueProfiles.name }).from(queueProfiles).where(eq(queueProfiles.id, profileId));
  if (!p) return false;
  const at = new Date().toISOString();
  try {
    await db
      .insert(queueChoices)
      .values({ scope, profileId, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: queueChoices.scope, set: { profileId, setBy: by, setAt: at } });
  } catch (e) {
    // Deleted in the meantime.
    if (pgCode(e) === '23503') return false;
    throw e;
  }
  await log(db, by, `set ${whose} to "${p.name}"`);
  return true;
}
