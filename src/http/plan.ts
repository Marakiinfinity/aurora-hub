// The planners' Control room (src/widgets/control-room.ts):
//
//   GET /api/plan             the project manager's items, the Triage inbox, each person's load, the flow
//   GET /api/plan/as/:login   View as: who they are, their roles and access; their home's reads are
//                             /api/plan/as/:login/widgets/:id, /qa, /contribute, /releases and /plan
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
import type { Viewer, WidgetService } from '../widgets/service.js';
import type { ViewAs } from './viewer.js';

export interface PlanOptions {
  widgets: WidgetService;
  planners: string[];
  /** The sign-in teams' members and the sign-in logins, with their roles: whose load is shown. */
  teamMembers?: () => Promise<TeamMember[]>;
  /** The planners' View as (src/http/viewer.ts). */
  viewAs?: ViewAs;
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

  // The Control room as the planner `me` has it: their own, or another planner's a planner views as.
  const planFor = async (me: Viewer, req: FastifyRequest): Promise<ControlRoomModel> => {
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
  };
  app.get('/api/plan', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const me = user(req);
    if (!planners.has(me.login.toLowerCase()))
      return reply.code(403).send({ error: 'only a planner has the Control room' });
    return planFor({ login: me.login, roles: me.roles }, req);
  });

  // View as (/plan/as/<login>): who they are to the Hub, their roles and what their access shows, for
  // the web app to draw their home; then each home's reads under the same address (src/http/viewer.ts).
  const viewAs = async (req: FastifyRequest, reply: FastifyReply): Promise<Viewer | null> => {
    const as = await o.viewAs?.(req);
    if (!as) {
      reply.code(404).send({ error: 'no View as here' });
      return null;
    }
    if ('status' in as) {
      reply.code(as.status).send({ error: as.error });
      return null;
    }
    return as.viewer;
  };
  app.get('/api/plan/as/:login', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const v = await viewAs(req, reply);
    if (!v) return reply;
    return { login: v.login, roles: v.roles, access: await o.widgets.accessFor(v) };
  });
  app.get('/api/plan/as/:login/plan', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const v = await viewAs(req, reply);
    if (!v) return reply;
    if (!planners.has(v.login.toLowerCase())) return reply.code(404).send({ error: `${v.login} isn't a planner` });
    return planFor(v, req);
  });
}
