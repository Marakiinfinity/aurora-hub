// Who a read is for: the signed-in user's login and roles, as the widget
// service takes them to scope what they see (src/access/).

import type { FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Viewer } from '../widgets/service.js';

/** For a route behind requireUser or requireSession, which set `req.user`. */
export function viewerOf(req: FastifyRequest): Viewer {
  const u = req.user as SessionUser;
  return { login: u.login, roles: u.roles };
}

/** View as (`/plan/as/<login>`): who a planner reads someone's home as, or why not. */
export type ViewAs = (req: FastifyRequest) => Promise<{ viewer: Viewer } | { status: 403 | 404 | 503; error: string }>;

/**
 * The planners' View as: the reader must be a planner (hub.config.yaml
 * `planners`), and the login someone who signs in now (a sign-in team's
 * member, a sign-in login) or a planner, read with the roles they sign in
 * with now: not a last sign-in's, which stay after someone is taken off. Only
 * reads take it: a write is always the signed-in planner's own, so nobody
 * acts as someone else. A planner sees everything already: this shows what
 * that person's own access lets them see, nothing more.
 */
export function viewAsOf(o: {
  planners: string[];
  teamMembers?: () => Promise<{ login: string; roles: string[] }[]>;
}): ViewAs {
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  return async (req) => {
    const me = req.user as SessionUser;
    if (!planners.has(me.login.toLowerCase())) return { status: 403, error: 'only a planner can view as someone' };
    const login = (req.params as { login?: string }).login ?? '';
    let members: { login: string; roles: string[] }[];
    try {
      members = (await o.teamMembers?.()) ?? [];
    } catch {
      // GitHub can't list the teams now: whom they are, and their roles, aren't known.
      return { status: 503, error: "who signs in can't be read from GitHub now: try again in a minute" };
    }
    const member = members.find((m) => m.login.toLowerCase() === login.toLowerCase());
    if (member) return { viewer: { login: member.login, roles: member.roles } };
    const planner = o.planners.find((p) => p.toLowerCase() === login.toLowerCase());
    if (planner) return { viewer: { login: planner, roles: [] } };
    return { status: 404, error: `${login} doesn't sign in to the Hub` };
  };
}
