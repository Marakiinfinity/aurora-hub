// The sign-in gate: is this login an active member of the configured team?
// Asked with the App's installation token (Organisation Members: read), so
// the answer does not depend on what the user's own token may see.

import type { GitHubApi } from '../github/client.js';

export type Membership = 'active' | 'pending' | 'none';

export type MembershipCheck = (login: string) => Promise<Membership>;

export function teamMembership(gh: Pick<GitHubApi, 'get'>, org: string, team: string): MembershipCheck {
  return async (login) => {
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
  };
}

/** A team's members, at most 1,000: the logins the planners can give a profile to. */
export async function teamMembers(gh: Pick<GitHubApi, 'get'>, org: string, team: string): Promise<string[]> {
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
 * The team's members, read again at most every `ttlMs`. Only the first read
 * waits for GitHub: later ones answer with the last list and refresh it in
 * the background. A failed read keeps the last list (or none, and the People
 * list then shows who has signed in) and is tried again a minute later.
 */
export function cachedTeamMembers(
  read: () => Promise<string[]>,
  ttlMs = 10 * 60_000,
  now: () => number = Date.now,
  onError?: (err: unknown) => void,
): () => Promise<string[]> {
  let cache: { at: number; logins: string[] } | null = null;
  let pending: Promise<string[]> | null = null;
  const refresh = () =>
    (pending ??= read()
      .then((logins) => {
        cache = { at: now(), logins };
        return logins;
      })
      .catch((err) => {
        onError?.(err);
        cache = { at: now() - ttlMs + 60_000, logins: cache?.logins ?? [] };
        return cache.logins;
      })
      .finally(() => {
        pending = null;
      }));
  return async () => {
    if (!cache) return refresh();
    if (now() - cache.at >= ttlMs) void refresh();
    return cache.logins;
  };
}
