// Who may sign in: the teams of hub.config.yaml `signIn.teams`, which only
// whoever runs the server changes, and the teams the planners added in the
// Access window, kept in the database. Read on every membership check, so
// each hub process follows a change at once.

import { asc, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, apiTokens, sessions, signInTeams } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import type { SignInTeam } from './team.js';

/** A sign-in team the planners added. */
export interface HubTeam {
  /** The GitHub team's slug. */
  team: string;
  name: string;
  role: string;
  addedBy: string;
  addedAt: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function loadHubTeams(db: Db): Promise<HubTeam[]> {
  const rows = await db.select().from(signInTeams).orderBy(asc(signInTeams.team));
  return rows.map((r) => ({ ...r, addedAt: iso(r.addedAt) }));
}

/**
 * The config's teams, then the planners' that the config doesn't name: a
 * team the config takes over gives the config's role.
 */
export function mergeTeams(config: SignInTeam[], hub: Pick<HubTeam, 'team' | 'role'>[]): SignInTeam[] {
  const extra = hub.filter((h) => !config.some((c) => same(c.team, h.team)));
  return [...config, ...extra.map((h) => ({ team: h.team, role: h.role }))];
}

/** Every sign-in team: what the membership checks ask GitHub about. */
export function signInTeamsOf(db: Db, config: SignInTeam[]): () => Promise<SignInTeam[]> {
  return async () => mergeTeams(config, await loadHubTeams(db));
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
    await tx.insert(accessLog).values({ by, text: `added the sign-in team ${t.name}, as ${t.role}` });
    return 'added';
  });
}

/** Removes a team the planners added; false when there was none. */
export async function removeHubTeam(db: Db, team: string, by: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [gone] = await tx.delete(signInTeams).where(eq(signInTeams.team, team.toLowerCase())).returning();
    if (!gone) return false;
    await tx.insert(accessLog).values({ by, text: `removed the sign-in team ${gone.name} (${gone.role})` });
    return true;
  });
}

/**
 * Forgets the planners' teams that hub.config.yaml now names: the config's
 * role is the one given, and a team taken out of the config later must not
 * come back with the planners' old role. At start, in the history.
 */
export async function dropConfigTeams(db: Db, config: SignInTeam[]): Promise<string[]> {
  const dropped: string[] = [];
  for (const h of await loadHubTeams(db)) {
    if (!config.some((c) => same(c.team, h.team))) continue;
    await db.transaction(async (tx) => {
      await tx.delete(signInTeams).where(eq(signInTeams.team, h.team));
      await tx.insert(accessLog).values({
        by: 'hub',
        text: `forgot the sign-in team ${h.name} (${h.role}) added here: hub.config.yaml now names it`,
      });
    });
    dropped.push(h.team);
  }
  return dropped;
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
