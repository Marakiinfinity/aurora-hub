// The planners' Control room (src/widgets/control-room.ts):
//
//   GET /api/plan   the project manager's items, the Triage inbox, each person's load, the flow
//
// For the planners only (hub.config.yaml `planners`), on the full snapshot:
// a planner sees everything already. Each person's load is their own work
// on that snapshot, computed once per snapshot and kept until the next.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import { buildControlRoom, type ControlRoomModel, type PersonLoad, personLoad } from '../widgets/control-room.js';
import type { Snapshot } from '../widgets/model.js';
import type { WidgetService } from '../widgets/service.js';

export interface PlanOptions {
  widgets: WidgetService;
  planners: string[];
  /** The sign-in teams' members and the sign-in logins, with their roles: whose load is shown. */
  teamMembers?: () => Promise<TeamMember[]>;
}

export async function registerPlan(app: FastifyInstance, o: PlanOptions) {
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  // Each person's load, per snapshot: a new snapshot drops them all.
  const loads = new WeakMap<Snapshot, Map<string, PersonLoad>>();
  const loadOf = (snap: Snapshot, login: string, roles: string[]) => {
    const byLogin = loads.get(snap) ?? new Map<string, PersonLoad>();
    loads.set(snap, byLogin);
    const key = `${login.toLowerCase()} ${[...roles].sort().join(',')}`;
    const l = byLogin.get(key) ?? personLoad(login, roles, snap);
    byLogin.set(key, l);
    return l;
  };

  app.get('/api/plan', { preHandler: [app.requireUser, noStore] }, async (req, reply): Promise<ControlRoomModel> => {
    const me = user(req);
    if (!planners.has(me.login.toLowerCase()))
      return reply.code(403).send({ error: 'only a planner has the Control room' });
    const snap = await o.widgets.current();
    let members: TeamMember[] = [];
    try {
      members = (await o.teamMembers?.()) ?? [];
    } catch (err) {
      // GitHub can't list the teams: the planners are still listed.
      req.log.warn({ err }, 'could not list the sign-in people');
    }
    // Everyone who signs in, and the planners, once each.
    const people = new Map<string, { login: string; roles: string[] }>();
    for (const m of members) people.set(m.login.toLowerCase(), { login: m.login, roles: m.roles });
    for (const p of o.planners) if (!people.has(p.toLowerCase())) people.set(p.toLowerCase(), { login: p, roles: [] });
    return buildControlRoom(
      { login: me.login, roles: me.roles },
      snap,
      [...people.values()].map((p) => loadOf(snap, p.login, p.roles)),
    );
  });
}
