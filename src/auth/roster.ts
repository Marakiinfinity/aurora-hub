// The roster: everyone who may sign in to the Hub, once each, with their
// roles and how they get in. Three ways, all feeding the one list: a sign-in
// team (./sign-in-teams.ts), a sign-in login (./sign-in-people.ts), and
// hub.config.yaml `owners`, whom nobody can take off in the Hub, planners
// unless they turn it off themselves. Every
// page that names the team's people reads it (Access, Priorities, the Control
// room, View as), so they all list the same people.

import { eq, like, sql } from 'drizzle-orm';
import { PLANNER_ROLE } from '../access/access.js';
import type { Db } from '../db/client.js';
import { syncMeta, users } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { loadHubPeople } from './sign-in-people.js';
import type { Membership, MembershipCheck, TeamMember } from './team.js';

/**
 * How someone gets in: a sign-in team (its slug), a planner listing their
 * login, or the config's owners (with whether they left their planner role on).
 */
export type RosterSource =
  | { kind: 'team'; team: string }
  | { kind: 'login'; addedBy: string }
  | { kind: 'owner'; planner: boolean };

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
    const off = await owners.plannerOff();
    for (const o of owners.logins) {
      const e = entry(o);
      const planner = !off.has(key(o));
      if (planner) add(e.roles, PLANNER_ROLE);
      e.sources.push({ kind: 'owner', planner });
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
  /** Whether that owner has the planner role their owning gives: on until they turn it off. */
  planner(login: string, id: number): Promise<boolean>;
  /** Turns it on or off, for that owner only: false when they aren't one. */
  setPlanner(login: string, id: number, on: boolean): Promise<boolean>;
  /** The owners (lower case) who turned it off: for the roster. */
  plannerOff(): Promise<Set<string>>;
}

const PIN = 'owner-id:';
/**
 * An owner who turned their planner role off: one row each, holding the
 * account that did, so a pin moved to another account starts with it on.
 */
const OFF = 'owner-planner-off:';

export function ownersOf(db: Db, logins: string[]): Owners {
  const listed = new Set(logins.map(key));
  // Read each time, not cached: a pin deleted to move it holds at once, in every process.
  const has = async (login: string, id: number | undefined) => {
    if (id === undefined || !listed.has(key(login))) return false;
    const [row] = await db
      .select()
      .from(syncMeta)
      .where(eq(syncMeta.key, PIN + key(login)));
    return row !== undefined && Number(row.value) === id;
  };
  return {
    logins,
    async pin(login, id) {
      if (!listed.has(key(login))) return;
      await db
        .insert(syncMeta)
        .values({ key: PIN + key(login), value: id })
        .onConflictDoNothing();
    },
    has,
    async planner(login, id) {
      if (!(await has(login, id))) return false;
      const [row] = await db
        .select()
        .from(syncMeta)
        .where(eq(syncMeta.key, OFF + key(login)));
      return row === undefined || Number(row.value) !== id;
    },
    async setPlanner(login, id, on) {
      if (!(await has(login, id))) return false;
      if (on) await db.delete(syncMeta).where(eq(syncMeta.key, OFF + key(login)));
      else
        await db
          .insert(syncMeta)
          .values({ key: OFF + key(login), value: id })
          .onConflictDoUpdate({ target: syncMeta.key, set: { value: id, updatedAt: sql`now()` } });
      return true;
    },
    async plannerOff() {
      const rows = await db
        .select({ key: syncMeta.key })
        .from(syncMeta)
        .where(like(syncMeta.key, `${OFF}%`));
      return new Set(rows.map((r) => r.key.slice(OFF.length)).filter((l) => listed.has(l)));
    },
  };
}

/** No owners: for tests and a Hub that lists none. */
export const NO_OWNERS: Owners = {
  logins: [],
  pin: async () => {},
  has: async () => false,
  planner: async () => false,
  setPlanner: async () => false,
  plannerOff: async () => new Set(),
};

/**
 * The owners let in by any check, with the roles the teams and logins give
 * them (the planner role is added when they are read: `ownerRoles`, so
 * taking someone out of `owners` holds from the next start). The way back in
 * if the Team page has locked everyone out. The other checks are still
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

/**
 * `roles`, with the planner role added for an owner who hasn't turned it
 * off: on every read, never stored, so the switch holds at the next request.
 * A planner role from a team or a login stays whatever the switch says.
 */
export async function ownerRoles(owners: Owners, user: { id: number; login: string }, roles: string[]) {
  if (roles.includes(PLANNER_ROLE) || !(await owners.planner(user.login, user.id))) return roles;
  return [...roles, PLANNER_ROLE];
}
