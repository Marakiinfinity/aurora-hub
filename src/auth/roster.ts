// The roster: everyone who may sign in to the Hub, once each, with their
// roles and how they get in. Three ways, all feeding the one list: a sign-in
// team (./sign-in-teams.ts), a sign-in login (./sign-in-people.ts), and
// hub.config.yaml `owners`, the planners nobody can take off in the Hub. Every
// page that names the team's people reads it (Access, Priorities, the Control
// room, View as), so they all list the same people.

import { PLANNER_ROLE } from '../access/access.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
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
export function rosterOf(db: Db, owners: string[], teams?: () => Promise<TeamMember[]>): () => Promise<RosterEntry[]> {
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
    for (const o of owners) {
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
 * The owners let in by any check, with the planner role added to whatever
 * the teams and logins give them: the way back in if the Access page has
 * locked everyone out. The other checks are still asked, and a failure there
 * still fails the check, so an owner's other roles don't drop while GitHub
 * can't answer.
 */
export function withOwners(owners: string[], check: MembershipCheck): MembershipCheck {
  return async (login, id) => {
    const m = await check(login, id);
    if (!owners.some((o) => key(o) === key(login))) return m;
    return {
      state: 'active',
      roles: ownerRoles(owners, login, m.state === 'active' ? m.roles : []),
    } satisfies Membership;
  };
}

/** `roles`, with the planner role added for an owner. */
export function ownerRoles(owners: string[], login: string, roles: string[]): string[] {
  if (!owners.some((o) => key(o) === key(login)) || roles.includes(PLANNER_ROLE)) return roles;
  return [...roles, PLANNER_ROLE];
}
