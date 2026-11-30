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
export type ViewAs = (req: FastifyRequest) => Promise<{ viewer: Viewer } | { status: 403 | 404; error: string }>;

/**
 * The planners' View as: the reader must be a planner (hub.config.yaml
 * `planners`), and the login someone who signs in (a sign-in team's member,
 * a sign-in login), a planner, or someone who signed in before, read with
 * the roles they sign in with (their last sign-in's, for the last). Only
 * reads take it: a write is always the signed-in planner's own, so nobody
 * acts as someone else. A planner sees everything already: this shows what
 * that person's own access lets them see, nothing more.
 */
export function viewAsOf(o: {
  planners: string[];
  teamMembers?: () => Promise<{ login: string; roles: string[] }[]>;
  /** Someone who signed in before, with the roles of their last sign-in: whom no list names now. */
  signedIn?: (login: string) => Promise<{ login: string; roles: string[] } | null>;
}): ViewAs {
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  return async (req) => {
    const me = req.user as SessionUser;
    if (!planners.has(me.login.toLowerCase())) return { status: 403, error: 'only a planner can view as someone' };
    const login = (req.params as { login?: string }).login ?? '';
    const member = ((await o.teamMembers?.().catch(() => [])) ?? []).find(
      (m) => m.login.toLowerCase() === login.toLowerCase(),
    );
    if (member) return { viewer: { login: member.login, roles: member.roles } };
    const planner = o.planners.find((p) => p.toLowerCase() === login.toLowerCase());
    if (planner) return { viewer: { login: planner, roles: [] } };
    const known = /^[A-Za-z0-9-]{1,39}$/.test(login) ? await o.signedIn?.(login) : null;
    if (known) return { viewer: { login: known.login, roles: known.roles } };
    return { status: 404, error: `${login} doesn't sign in to the Hub` };
  };
}
