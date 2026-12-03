// The roster: everyone who may sign in to the Hub, once each, with their
// roles and how they get in. Three ways, all feeding the one list: a sign-in
// team (./sign-in-teams.ts), a sign-in login (./sign-in-people.ts), and
// hub.config.yaml `owners`, the planners nobody can take off in the Hub. Every
// page that names the team's people reads it (Access, Priorities, the Control
// room, View as), so they all list the same people.

import { eq } from 'drizzle-orm';
import { PLANNER_ROLE } from '../access/access.js';
import type { Db } from '../db/client.js';
import { syncMeta, users } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { loadHubPeople } from './sign-in-people.js';
import type { Membership, MembershipCheck, TeamMember } from './team.js';

/** How someone gets in: a sign-in team (its slug), a planner listing their login, or the config's owners. */
export type RosterSource = { kind: 'team'; team: string } | { kind: 'login'; addedBy: string } | { kind: 'owner' };

export interface RosterEntry {
  login: string;
  roles: string[];
  sources: RosterSource[];
  /** Their last sign-in, or null before their first. */
  lastSignInAt: string | null;
}

const key = (login: string) => login.toLowerCase();
const add = (list: string[], x: string) => {
  if (!list.includes(x)) list.push(x);
};

/**
 * The roster: the teams' members (GitHub's answer, read at most every 10
 * minutes: `teams`), the sign-in logins, and the owners. A failure to list
 * the teams is thrown: whom they let in isn't known then.
 */
export function rosterOf(db: Db, owners: Owners, teams?: () => Promise<TeamMember[]>): () => Promise<RosterEntry[]> {
  return async () => {
    const byLogin = new Map<string, RosterEntry>();
    const entry = (login: string) => {
      const found = byLogin.get(key(login));
      if (found) return found;
      const e: RosterEntry = { login, roles: [], sources: [], lastSignInAt: null };
      byLogin.set(key(login), e);
      return e;
    };
    for (const m of (await teams?.()) ?? []) {
      const e = entry(m.login);
      for (const r of m.roles) add(e.roles, r);
      for (const team of m.teams ?? []) e.sources.push({ kind: 'team', team });
    }
    for (const p of await loadHubPeople(db)) {
      const e = entry(p.login);
      add(e.roles, p.role);
      e.sources.push({ kind: 'login', addedBy: p.addedBy });
    }
    for (const o of owners.logins) {
      const e = entry(o);
      add(e.roles, PLANNER_ROLE);
      e.sources.push({ kind: 'owner' });
    }
    if (byLogin.size) {
      for (const u of await db.select({ login: users.login, at: users.lastSignInAt }).from(users)) {
        const e = byLogin.get(key(u.login));
        if (!e) continue;
        e.lastSignInAt = iso(u.at);
        // As GitHub spells it: the config's owners may be written in another case.
        e.login = u.login;
      }
    }
    return [...byLogin.values()].sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }));
  };
}

/**
 * hub.config.yaml `owners`, each pinned to the GitHub account that first
 * signs in with that login through GitHub (`pin`, at the OAuth callback,
 * where the login is GitHub's answer now, never a session's older one): a
 * login given up and taken by someone else then makes nobody an owner, as
 * sign-in logins are kept by id (./sign-in-people.ts). The pins live in
 * `sync_meta`, one row each, so every process agrees on the first; to move
 * one, delete its row (`owner-id:<login>`).
 */
export interface Owners {
  /** As the config lists them: for the roster. */
  logins: string[];
  /** Pins `login` to account `id` if it is an owner's and not pinned yet: at sign-in only. */
  pin(login: string, id: number): Promise<void>;
  /** Whether `login`, as account `id`, is an owner: pinned to that account. */
  has(login: string, id: number | undefined): Promise<boolean>;
}

const PIN = 'owner-id:';

export function ownersOf(db: Db, logins: string[]): Owners {
  const listed = new Set(logins.map(key));
  return {
    logins,
    async pin(login, id) {
      if (!listed.has(key(login))) return;
      await db
        .insert(syncMeta)
        .values({ key: PIN + key(login), value: id })
        .onConflictDoNothing();
    },
    // Read each time, not cached: a pin deleted to move it holds at once, in every process.
    async has(login, id) {
      if (id === undefined || !listed.has(key(login))) return false;
      const [row] = await db
        .select()
        .from(syncMeta)
        .where(eq(syncMeta.key, PIN + key(login)));
      return row !== undefined && Number(row.value) === id;
    },
  };
}

/** No owners: for tests and a Hub that lists none. */
export const NO_OWNERS: Owners = { logins: [], pin: async () => {}, has: async () => false };

/**
 * The owners let in by any check, with the roles the teams and logins give
 * them (the planner role is added when they are read: `ownerRoles`, so
 * taking someone out of `owners` holds from the next start). The way back in
 * if the Access page has locked everyone out. The other checks are still
 * asked, and a failure there still fails the check, so an owner's other
 * roles don't drop while GitHub can't answer.
 */
export function withOwners(owners: Owners, check: MembershipCheck): MembershipCheck {
  return async (login, id) => {
    const m = await check(login, id);
    if (m.state === 'active' || !(await owners.has(login, id))) return m;
    return { state: 'active', roles: [] } satisfies Membership;
  };
}

/** `roles`, with the planner role added for an owner: on every read, never stored. */
export async function ownerRoles(owners: Owners, user: { id: number; login: string }, roles: string[]) {
  if (roles.includes(PLANNER_ROLE) || !(await owners.has(user.login, user.id))) return roles;
  return [...roles, PLANNER_ROLE];
}
