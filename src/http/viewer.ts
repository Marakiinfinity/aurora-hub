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
