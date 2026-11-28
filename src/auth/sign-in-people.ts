// Who may sign in besides the sign-in teams: the people the planners list in
// the Access window by their GitHub login (contributors outside the
// organisation, say), each with a role. Kept by GitHub user id, which a
// rename doesn't change: whoever takes up a freed login later is not let in.
// Read on every membership check, so each hub process follows a change at
// once. Taking someone off ends their sessions and API tokens there and
// then: unlike a team's change, it needs no answer from GitHub to hold.

import { and, asc, eq, gt, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, apiTokens, sessions, signInPeople } from '../db/schema.js';
import type { GitHubApi } from '../github/client.js';
import { iso } from '../state/pr-state-store.js';
import type { Membership, MembershipCheck, TeamMember } from './team.js';

/** Someone the planners let sign in by their login. */
export interface HubPerson {
  githubId: number;
  /** As GitHub last gave it: when added, then at each of their sign-ins. */
  login: string;
  role: string;
  addedBy: string;
  addedAt: string;
}

/** A GitHub account, as its login is looked up. */
export interface GitHubAccount {
  id: number;
  login: string;
}

export async function loadHubPeople(db: Db): Promise<HubPerson[]> {
  const rows = await db.select().from(signInPeople).orderBy(asc(signInPeople.login));
  return rows.map((r) => ({ ...r, addedAt: iso(r.addedAt) }));
}

/** Whether anyone is listed: the sign-in pages then say so. */
export async function hasHubPeople(db: Db): Promise<boolean> {
  return (await db.select({ id: signInPeople.githubId }).from(signInPeople).limit(1)).length > 0;
}

/** Lists someone, or gives them another role; what changed, for the history. */
export async function setHubPerson(
  db: Db,
  p: GitHubAccount & { role: string },
  by: string,
): Promise<'added' | 'changed' | 'same'> {
  return db.transaction(async (tx) => {
    const [was] = await tx.select().from(signInPeople).where(eq(signInPeople.githubId, p.id));
    if (was?.role === p.role && was.login === p.login) return 'same';
    if (was) {
      await tx.update(signInPeople).set({ role: p.role, login: p.login }).where(eq(signInPeople.githubId, p.id));
      if (was.role === p.role) return 'same';
      await tx.insert(accessLog).values({ by, text: `gave ${p.login} the role ${p.role} (was ${was.role})` });
      return 'changed';
    }
    // Another planner may have listed them since the read: theirs stands.
    const added = await tx
      .insert(signInPeople)
      .values({ githubId: p.id, login: p.login, role: p.role, addedBy: by })
      .onConflictDoNothing()
      .returning();
    if (!added.length) return 'same';
    await tx.insert(accessLog).values({ by, text: `let ${p.login} sign in, as ${p.role}` });
    return 'added';
  });
}

/**
 * Takes someone off the list, by their login as listed, and ends their
 * sessions and API tokens: while GitHub can't answer, the membership
 * recheck would keep them in for up to a day. Someone a sign-in team still
 * lets in signs in again. Who it was, or null when nobody listed has it.
 */
export async function removeHubPerson(db: Db, login: string, by: string): Promise<HubPerson | null> {
  return db.transaction(async (tx) => {
    const listed = await tx.select().from(signInPeople);
    const found = listed.find((p) => p.login.toLowerCase() === login.toLowerCase());
    if (!found) return null;
    await tx.delete(signInPeople).where(eq(signInPeople.githubId, found.githubId));
    await tx.delete(sessions).where(eq(sessions.userId, found.githubId));
    await tx.delete(apiTokens).where(eq(apiTokens.userId, found.githubId));
    await tx.insert(accessLog).values({ by, text: `no longer lets ${found.login} sign in (${found.role})` });
    return { ...found, addedAt: iso(found.addedAt) };
  });
}

/**
 * The teams' check, with the listed people let in too: someone listed is
 * active with the list's role, added to the roles of the teams they are on.
 * The teams are still asked (and a failure there still fails the check, as
 * for everyone), so their roles don't drop while GitHub can't answer. It
 * writes nothing: the login a recheck gives is the one of their last
 * sign-in, which may be older than the list's (renameHubPerson).
 */
export function withHubPeople(db: Db, teams: MembershipCheck): MembershipCheck {
  return async (login, id) => {
    const fromTeams = await teams(login, id);
    if (id === undefined) return fromTeams;
    const [listed] = await db.select().from(signInPeople).where(eq(signInPeople.githubId, id));
    if (!listed) return fromTeams;
    const roles = fromTeams.state === 'active' ? [...fromTeams.roles] : [];
    if (!roles.includes(listed.role)) roles.push(listed.role);
    return { state: 'active', roles } satisfies Membership;
  };
}

/** Their login as GitHub gave it at sign-in, for the Access window and the history. */
export async function renameHubPerson(db: Db, id: number, login: string) {
  await db
    .update(signInPeople)
    .set({ login })
    .where(and(eq(signInPeople.githubId, id), ne(signInPeople.login, login)));
}

/** The teams' members, and the listed people with their role: the People lists. */
export function membersWithHubPeople(db: Db, teams?: () => Promise<TeamMember[]>): () => Promise<TeamMember[]> {
  return async () => {
    const byLogin = new Map<string, TeamMember>();
    for (const m of (await teams?.()) ?? [])
      byLogin.set(m.login.toLowerCase(), { login: m.login, roles: [...m.roles] });
    for (const p of await loadHubPeople(db)) {
      const m = byLogin.get(p.login.toLowerCase()) ?? { login: p.login, roles: [] };
      if (!m.roles.includes(p.role)) m.roles.push(p.role);
      byLogin.set(p.login.toLowerCase(), m);
    }
    return [...byLogin.values()];
  };
}

/**
 * A GitHub user's account by login (a public read, nothing written); null
 * when there is no such user, or the login is an organisation's or a bot's.
 */
export async function githubAccount(gh: Pick<GitHubApi, 'get'>, login: string): Promise<GitHubAccount | null> {
  try {
    const u = await gh.get<{ id: number; login: string; type?: string }>('/users/{username}', { username: login });
    return u.type === 'User' ? { id: u.id, login: u.login } : null;
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

/**
 * Makes one person's sessions and API tokens due for their membership
 * recheck, so a change of their listing reaches them at their next request.
 * As recheckSoon (./sign-in-teams.ts): `checked_at` moves back to exactly
 * one recheck ago, no further.
 */
export async function recheckPersonSoon(db: Db, userId: number, now: Date, recheckMs: number) {
  const due = new Date(now.getTime() - recheckMs).toISOString();
  await db
    .update(sessions)
    .set({ checkedAt: due })
    .where(and(eq(sessions.userId, userId), gt(sessions.checkedAt, due)));
  await db
    .update(apiTokens)
    .set({ checkedAt: due })
    .where(and(eq(apiTokens.userId, userId), gt(apiTokens.checkedAt, due)));
}
