// Who may sign in: the teams the planners list in the Access window, kept in
// the database. hub.config.yaml `signIn.teams` only seeds that list: each of
// its teams is added at start unless the planners removed it, then edited
// there like any other. Read on every membership check, so each hub
// process follows a change at once.

import { asc, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, apiTokens, sessions, signInTeams, syncMeta } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import type { SignInTeam } from './team.js';

/** A sign-in team: one the planners added, or the config's, added at start by `hub.config.yaml`. */
export interface HubTeam {
  /** The GitHub team's slug. */
  team: string;
  name: string;
  role: string;
  addedBy: string;
  addedAt: string;
}

export async function loadHubTeams(db: Db): Promise<HubTeam[]> {
  const rows = await db.select().from(signInTeams).orderBy(asc(signInTeams.team));
  return rows.map((r) => ({ ...r, addedAt: iso(r.addedAt) }));
}

/** Every sign-in team: what the membership checks ask GitHub about. */
export function signInTeamsOf(db: Db): () => Promise<SignInTeam[]> {
  return async () => (await loadHubTeams(db)).map((h) => ({ team: h.team, role: h.role }));
}

/** Adds a team, or gives it another role; what changed, for the history. */
export async function setHubTeam(
  db: Db,
  t: { team: string; name: string; role: string },
  by: string,
): Promise<'added' | 'changed' | 'same'> {
  const team = t.team.toLowerCase();
  return db.transaction(async (tx) => {
    const [was] = await tx.select().from(signInTeams).where(eq(signInTeams.team, team));
    if (was?.role === t.role) return 'same';
    if (was) {
      await tx.update(signInTeams).set({ role: t.role }).where(eq(signInTeams.team, team));
      await tx.insert(accessLog).values({ by, text: `gave the team ${was.name} the role ${t.role} (was ${was.role})` });
      return 'changed';
    }
    // Another planner may have added it since the read: theirs stands.
    const added = await tx
      .insert(signInTeams)
      .values({ team, name: t.name, role: t.role, addedBy: by })
      .onConflictDoNothing()
      .returning();
    if (!added.length) return 'same';
    const removed = await removedTeams(tx);
    if (removed.delete(team)) await saveRemoved(tx, removed);
    await tx.insert(accessLog).values({ by, text: `added the sign-in team ${t.name}, as ${t.role}` });
    return 'added';
  });
}

/** Removes a team the planners added; false when there was none. */
export async function removeHubTeam(db: Db, team: string, by: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [gone] = await tx.delete(signInTeams).where(eq(signInTeams.team, team.toLowerCase())).returning();
    if (!gone) return false;
    const removed = await removedTeams(tx);
    removed.add(gone.team);
    await saveRemoved(tx, removed);
    await tx.insert(accessLog).values({ by, text: `removed the sign-in team ${gone.name} (${gone.role})` });
    return true;
  });
}

/** Who added the teams hub.config.yaml names, in the list and the history. */
export const CONFIG_ADDER = 'hub.config.yaml';
/**
 * The teams the planners removed (lower-case slugs): the config doesn't add
 * them again. Removals, not additions, are kept: a team the database lost
 * (a rollback to an image that dropped the config's teams from it) comes
 * back at the next start.
 */
const REMOVED = 'sign-in-teams-removed';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function removedTeams(tx: Tx): Promise<Set<string>> {
  const [meta] = await tx.select().from(syncMeta).where(eq(syncMeta.key, REMOVED));
  return new Set((meta?.value as string[] | undefined) ?? []);
}

async function saveRemoved(tx: Tx, removed: Set<string>) {
  const value = [...removed].sort();
  await tx
    .insert(syncMeta)
    .values({ key: REMOVED, value })
    .onConflictDoUpdate({ target: syncMeta.key, set: { value, updatedAt: new Date().toISOString() } });
}

/**
 * Adds the teams of hub.config.yaml the list lacks, unless a planner removed
 * them: a team a planner removes, or gives another role, stays as they left
 * it across restarts. At start; the teams added, for the log.
 */
export async function seedConfigTeams(db: Db, config: SignInTeam[]): Promise<string[]> {
  return db.transaction(async (tx) => {
    const removed = await removedTeams(tx);
    const added: string[] = [];
    for (const c of config) {
      const team = c.team.toLowerCase();
      if (removed.has(team)) continue;
      const rows = await tx
        .insert(signInTeams)
        .values({ team, name: c.team, role: c.role, addedBy: CONFIG_ADDER })
        .onConflictDoNothing()
        .returning();
      if (!rows.length) continue;
      await tx
        .insert(accessLog)
        .values({ by: 'hub', text: `added the sign-in team ${c.team}, as ${c.role}, from hub.config.yaml` });
      added.push(team);
    }
    return added;
  });
}

/**
 * Makes every session and API token due for its membership recheck, so a
 * change of team reaches those signed in at their next request (an open
 * page: its next check), not within the hour. Only `checked_at` moves back,
 * to exactly one recheck ago: while GitHub can't answer, the grace period
 * ends at most that much sooner.
 */
export async function recheckSoon(db: Db, now: Date, recheckMs: number) {
  const due = new Date(now.getTime() - recheckMs).toISOString();
  await db.update(sessions).set({ checkedAt: due }).where(gt(sessions.checkedAt, due));
  await db.update(apiTokens).set({ checkedAt: due }).where(gt(apiTokens.checkedAt, due));
}
