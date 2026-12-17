// The sign-in gate: which of the sign-in teams is this login an active
// member of? Each team gives a role (the teams the planners list:
// ./sign-in-teams.ts), and
// the roles decide what someone sees (src/access/). Asked with the App's
// installation token (Organisation Members: read), so the answer does not
// depend on what the user's own token may see.

import type { GitHubApi } from '../github/client.js';

/** A sign-in team and the role its members get. */
export interface SignInTeam {
  team: string;
  role: string;
}

/** Active in at least one team (with the roles of all of them), invited only, or in none. */
export type Membership = { state: 'active'; roles: string[] } | { state: 'pending' } | { state: 'none' };

/**
 * Whether `login` may sign in, and with which roles. `id`, their GitHub user
 * id, where known (a sign-in, a session): the people the planners list are
 * matched by it (./sign-in-people.ts).
 */
export type MembershipCheck = (login: string, id?: number) => Promise<Membership>;

/** A member of one of the sign-in teams, with the roles their teams give. */
export interface TeamMember {
  login: string;
  roles: string[];
  /** The sign-in teams (slugs) they are on. */
  teams?: string[];
}

type TeamState = 'active' | 'pending' | 'none';

async function teamState(gh: Pick<GitHubApi, 'get'>, org: string, team: string, login: string): Promise<TeamState> {
  try {
    const m = await gh.get<{ state?: string }>('/orgs/{org}/teams/{team_slug}/memberships/{username}', {
      org,
      team_slug: team,
      username: login,
    });
    // An invitation not yet accepted is not membership.
    return m.state === 'active' ? 'active' : 'pending';
  } catch (e) {
    // 404: not a member (or no such team). Anything else is an outage or a
    // missing permission: let the caller decide, never read it as "member".
    if ((e as { status?: number }).status === 404) return 'none';
    throw e;
  }
}

/** The sign-in teams: a list, or read again on every check (the planners can add some). */
export type SignInTeams = SignInTeam[] | (() => Promise<SignInTeam[]>);

const listOf = async (teams: SignInTeams) => (typeof teams === 'function' ? teams() : teams);

export function teamMembership(gh: Pick<GitHubApi, 'get'>, org: string, teams: SignInTeams): MembershipCheck {
  return async (login) => {
    const roles: string[] = [];
    let pending = false;
    // Every team, even once one says yes: the roles of all of them count.
    for (const t of await listOf(teams)) {
      const state = await teamState(gh, org, t.team, login);
      if (state === 'active' && !roles.includes(t.role)) roles.push(t.role);
      if (state === 'pending') pending = true;
    }
    if (roles.length) return { state: 'active', roles };
    return { state: pending ? 'pending' : 'none' };
  };
}

/** One team's members, at most 1,000; none once GitHub has no such team. */
async function oneTeamMembers(gh: Pick<GitHubApi, 'get'>, org: string, team: string): Promise<string[]> {
  const logins: string[] = [];
  for (let page = 1; page <= 10; page++) {
    let batch: { login: string }[];
    try {
      batch = await gh.get<{ login: string }[]>('/orgs/{org}/teams/{team_slug}/members', {
        org,
        team_slug: team,
        per_page: 100,
        page,
      });
    } catch (e) {
      // A team deleted or renamed on GitHub: the other teams' members are
      // still listed, as the membership check reads it as no one (teamState).
      if ((e as { status?: number }).status === 404) return logins;
      throw e;
    }
    logins.push(...batch.map((m) => m.login));
    if (batch.length < 100) break;
  }
  return logins;
}

/**
 * One team's logins: the founders, whose moves a PR waiting on them is
 * (src/widgets/my-work.ts). Its slug lower-cased, as GitHub has it: a
 * hub.config.yaml `Founders` would answer 404, read as no members.
 */
export function teamLogins(gh: Pick<GitHubApi, 'get'>, org: string, team: string): Promise<string[]> {
  return oneTeamMembers(gh, org, team.toLowerCase());
}

/**
 * A list its first callers don't wait for: empty until the first read lands,
 * then `ready()` once (the widgets recompute with it) and the list. The
 * snapshot is computed at start-up without waiting on GitHub.
 */
export function withoutWaiting<T>(read: () => Promise<T[]>, ready: () => void): () => Promise<T[]> {
  let state: 'idle' | 'reading' | 'read' = 'idle';
  return async () => {
    if (state === 'read') return read();
    if (state === 'idle') {
      state = 'reading';
      void read()
        .catch(() => [])
        .then(() => {
          state = 'read';
          ready();
        });
    }
    return [];
  };
}

/**
 * The sign-in teams' members, each once with the roles of their teams: the
 * people the planners give areas or an access rule to.
 */
export async function teamMembers(gh: Pick<GitHubApi, 'get'>, org: string, teams: SignInTeams): Promise<TeamMember[]> {
  const byLogin = new Map<string, TeamMember>();
  for (const t of await listOf(teams)) {
    for (const login of await oneTeamMembers(gh, org, t.team)) {
      const key = login.toLowerCase();
      const m = byLogin.get(key) ?? { login, roles: [], teams: [] };
      if (!m.roles.includes(t.role)) m.roles.push(t.role);
      m.teams?.push(t.team);
      byLogin.set(key, m);
    }
  }
  return [...byLogin.values()];
}

/** A team of the organisation, one the planners may add as a sign-in team. */
export interface OrgTeam {
  slug: string;
  name: string;
}

/**
 * The organisation's visible teams, at most 1,000 (Members: read, like the
 * rest of this file). Not the secret ones: a sign-in team is named on the
 * sign-in page, which anyone can open.
 */
export async function orgTeams(gh: Pick<GitHubApi, 'get'>, org: string): Promise<OrgTeam[]> {
  const teams: OrgTeam[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh.get<{ slug: string; name: string; privacy?: string }[]>('/orgs/{org}/teams', {
      org,
      per_page: 100,
      page,
    });
    for (const t of batch) if (t.privacy !== 'secret') teams.push({ slug: t.slug, name: t.name });
    if (batch.length < 100) break;
  }
  return teams;
}

/**
 * The teams' members, read again at most every `ttlMs`. Only the first read
 * waits for GitHub: later ones answer with the last list and refresh it in
 * the background. A failed read keeps the last list (or none, and the roster
 * then lists only the sign-in logins and the owners) and is tried again a
 * minute later.
 * `clear()`, once the teams change, makes the next read wait for a new list
 * (the last one still standing in if GitHub fails). `onChange` hears of a
 * read that brings a list other than the last one: a background refresh
 * answers nobody, so whoever uses the list reads it again.
 */
export function cachedTeamMembers<T>(
  read: () => Promise<T[]>,
  ttlMs = 10 * 60_000,
  now: () => number = Date.now,
  onError?: (err: unknown) => void,
  onChange?: (members: T[]) => void,
): (() => Promise<T[]>) & { clear: () => void } {
  let cache: { at: number; members: T[] } | null = null;
  /** The list before a clear(): what a failed read falls back to then. */
  let previous: T[] = [];
  let pending: Promise<T[]> | null = null;
  // A read begun before a clear() answers its own callers, but isn't kept:
  // it may list the teams as they were.
  let generation = 0;
  const refresh = () => {
    if (pending) return pending;
    const mine = generation;
    const kept = (c: { at: number; members: T[] }) => {
      if (mine === generation) cache = c;
      return c.members;
    };
    const p: Promise<T[]> = read()
      .then((members) => {
        const last = cache?.members;
        if (last && JSON.stringify(last) !== JSON.stringify(members)) onChange?.(members);
        return kept({ at: now(), members });
      })
      .catch((err) => {
        onError?.(err);
        return kept({ at: now() - ttlMs + 60_000, members: cache?.members ?? previous });
      })
      .finally(() => {
        if (pending === p) pending = null;
      });
    pending = p;
    return p;
  };
  const members = async () => {
    if (!cache) return refresh();
    if (now() - cache.at >= ttlMs) void refresh();
    return cache.members;
  };
  const clear = () => {
    generation++;
    if (cache) previous = cache.members;
    cache = null;
    pending = null;
  };
  return Object.assign(members, { clear });
}
