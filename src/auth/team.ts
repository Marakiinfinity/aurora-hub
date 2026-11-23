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
