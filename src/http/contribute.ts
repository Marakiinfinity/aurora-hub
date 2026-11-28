// The contributor view (/contribute, src/widgets/contribute.ts):
//
//   GET    /api/contribute                        your offered and own issues; a planner: everyone's
//   PUT    /api/contribute/offers/:number/:login  a planner offers an issue to someone
//   DELETE /api/contribute/offers/:number/:login  and withdraws it
//   PUT    /api/contribute/requests/:number       "I'd like this", for an issue offered to you
//   DELETE /api/contribute/requests/:number       no longer
//
// Nothing is written to GitHub: a planner assigns there, and the issue then
// leaves the offers. An offer is in the snapshot before the answer, so the
// next read follows it, and every page whose access it changes is sent its
// widgets again (src/widgets/service.ts). A request changes no one's view:
// it is read from the database, not the snapshot.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { GITHUB_LOGIN, isContributor, offeredIn } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import { loadRequests, offerIssue, setRequest, withdrawOffer } from '../contribute/store.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { buildContribute, type ContributeModel } from '../widgets/contribute.js';
import { isEpic } from '../widgets/epics.js';
import type { WidgetService } from '../widgets/service.js';
import { viewerOf } from './viewer.js';

export interface ContributeOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  planners: string[];
  /** The sign-in teams' members and the sign-in logins, with their roles: the contributors a planner sees. */
  teamMembers?: () => Promise<TeamMember[]>;
}

const number = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export async function registerContribute(app: FastifyInstance, o: ContributeOptions) {
  const origin = new URL(o.publicUrl).origin;
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const isPlanner = (req: FastifyRequest) => planners.has(user(req).login.toLowerCase());
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(req)) return reply.code(403).send({ error: 'only a planner can offer issues' });
  };
  const write = { preHandler: [sameOrigin, app.requireSession, noStore] };

  app.get('/api/contribute', { preHandler: [app.requireUser, noStore] }, async (req): Promise<ContributeModel> => {
    if (!isPlanner(req)) {
      const { snap } = await o.widgets.view(viewerOf(req));
      return buildContribute(
        snap,
        { login: user(req).login, roles: user(req).roles, planner: false },
        await loadRequests(o.db),
      );
    }
    let members: TeamMember[] = [];
    try {
      members = (await o.teamMembers?.()) ?? [];
    } catch (err) {
      // GitHub can't list the teams: who signed in and who has an offer are still listed.
      req.log.warn({ err }, 'could not list the contributors');
    }
    // GitHub's answer first (their roles now), then the roles of their last sign-in: a
    // contributor's profile offers them issues, as their own page shows.
    const signedIn = await o.db.select({ login: users.login, roles: users.roles }).from(users);
    const contributors = [...members, ...signedIn].filter((m) => isContributor(m.roles));
    return buildContribute(
      await o.widgets.current(),
      { login: user(req).login, roles: user(req).roles, planner: true },
      await loadRequests(o.db),
      contributors,
    );
  });

  /** The open issue `n` can be offered: on the board, nobody assigned, not an epic; or why not. */
  const offerable = async (n: number): Promise<string | null> => {
    const b = (await o.widgets.current()).board.find((x) => x.number === n);
    if (!b) return `#${n} is not an open issue on the board (bots' issues are not)`;
    if (isEpic(b)) return `#${n} is an epic`;
    if (b.assignees.length) return `#${n} is assigned already`;
    return null;
  };
  const params = (req: FastifyRequest) => {
    const p = req.params as { number: string; login?: string };
    return { n: number(p.number), login: p.login };
  };

  app.put(
    '/api/contribute/offers/:number/:login',
    { preHandler: [...write.preHandler, plannerOnly] },
    async (req, reply) => {
      const { n, login } = params(req);
      if (!n) return reply.code(400).send({ error: 'not an issue number' });
      if (!login || !GITHUB_LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
      const why = await offerable(n);
      if (why) return reply.code(409).send({ error: why });
      if (await offerIssue(o.db, n, login, user(req).login)) await o.widgets.refresh();
      return reply.code(204).send();
    },
  );

  app.delete(
    '/api/contribute/offers/:number/:login',
    { preHandler: [...write.preHandler, plannerOnly] },
    async (req, reply) => {
      const { n, login } = params(req);
      if (!n || !login) return reply.code(400).send({ error: 'not an issue number' });
      if (!(await withdrawOffer(o.db, n, login, user(req).login)))
        return reply.code(404).send({ error: `#${n} is not offered to ${login}` });
      await o.widgets.refresh();
      return reply.code(204).send();
    },
  );

  app.put('/api/contribute/requests/:number', write, async (req, reply) => {
    const { n } = params(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    const me = user(req).login;
    if (!offeredIn(me, user(req).roles, await o.widgets.current()).has(n))
      return reply.code(404).send({ error: `#${n} is not offered to you` });
    await setRequest(o.db, n, me, true);
    return reply.code(204).send();
  });

  app.delete('/api/contribute/requests/:number', write, async (req, reply) => {
    const { n } = params(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await setRequest(o.db, n, user(req).login, false)))
      return reply.code(404).send({ error: `you have not asked for #${n}` });
    return reply.code(204).send();
  });
}
