// The sign-in gate: which of the configured teams is this login an active
// member of? Each team gives a role (hub.config.yaml `signIn.teams`), and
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

export type MembershipCheck = (login: string) => Promise<Membership>;

/** A member of one of the sign-in teams, with the roles their teams give. */
export interface TeamMember {
  login: string;
  roles: string[];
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

export function teamMembership(gh: Pick<GitHubApi, 'get'>, org: string, teams: SignInTeam[]): MembershipCheck {
  return async (login) => {
    const roles: string[] = [];
    let pending = false;
    // Every team, even once one says yes: the roles of all of them count.
    for (const t of teams) {
      const state = await teamState(gh, org, t.team, login);
      if (state === 'active' && !roles.includes(t.role)) roles.push(t.role);
      if (state === 'pending') pending = true;
    }
    if (roles.length) return { state: 'active', roles };
    return { state: pending ? 'pending' : 'none' };
  };
}

/** One team's members, at most 1,000. */
async function oneTeamMembers(gh: Pick<GitHubApi, 'get'>, org: string, team: string): Promise<string[]> {
  const logins: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh.get<{ login: string }[]>('/orgs/{org}/teams/{team_slug}/members', {
      org,
      team_slug: team,
      per_page: 100,
      page,
    });
    logins.push(...batch.map((m) => m.login));
    if (batch.length < 100) break;
  }
  return logins;
}

/**
 * The sign-in teams' members, each once with the roles of their teams: the
 * people the planners give a profile or an access rule to.
 */
export async function teamMembers(gh: Pick<GitHubApi, 'get'>, org: string, teams: SignInTeam[]): Promise<TeamMember[]> {
  const byLogin = new Map<string, TeamMember>();
  for (const t of teams) {
    for (const login of await oneTeamMembers(gh, org, t.team)) {
      const key = login.toLowerCase();
      const m = byLogin.get(key) ?? { login, roles: [] };
      if (!m.roles.includes(t.role)) m.roles.push(t.role);
      byLogin.set(key, m);
    }
  }
  return [...byLogin.values()];
}

/**
 * The teams' members, read again at most every `ttlMs`. Only the first read
 * waits for GitHub: later ones answer with the last list and refresh it in
 * the background. A failed read keeps the last list (or none, and the People
 * lists then show who has signed in) and is tried again a minute later.
 */
export function cachedTeamMembers<T>(
  read: () => Promise<T[]>,
  ttlMs = 10 * 60_000,
  now: () => number = Date.now,
  onError?: (err: unknown) => void,
): () => Promise<T[]> {
  let cache: { at: number; members: T[] } | null = null;
  let pending: Promise<T[]> | null = null;
  const refresh = () =>
    (pending ??= read()
      .then((members) => {
        cache = { at: now(), members };
        return members;
      })
      .catch((err) => {
        onError?.(err);
        cache = { at: now() - ttlMs + 60_000, members: cache?.members ?? [] };
        return cache.members;
      })
      .finally(() => {
        pending = null;
      }));
  return async () => {
    if (!cache) return refresh();
    if (now() - cache.at >= ttlMs) void refresh();
    return cache.members;
  };
}
