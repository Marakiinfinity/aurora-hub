// The contributor view (/contribute, src/widgets/contribute.ts):
//
//   GET    /api/contribute                        your offered and own issues; a planner: everyone's
//   PUT    /api/contribute/offers/:number/:login  a planner offers an issue to someone
//   DELETE /api/contribute/offers/:number/:login  and withdraws it
//   PUT    /api/contribute/claims/:number         claim an issue offered to you, open in a dev's Areas (devOffers),
//                                                 or free under an epic (a dev, a maintainer or a contributor)
//   DELETE /api/contribute/claims/:number         let your claim go; a planner: anyone's
//
// A claim counts as the assignment in the Hub, and takes the issue from
// everyone else's offers; with `writes.claims` on it is queued as their
// GitHub assignment too, and letting it go unassigns them; with `writes.status` on it moves
// the issue to In progress on the board, and back to Todo once let go (docs/writes.md). An offer or a
// claim is in the snapshot before the answer, so the next read follows it,
// and every page whose access it changes is sent its widgets again
// (src/widgets/service.ts).

import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { areaOpenIn, epicOpenIn, GITHUB_LOGIN, isContributor, isPlanner, offeredIn } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import { claimIssue, offerIssue, releaseClaim, withdrawOffer } from '../contribute/store.js';
import type { Db } from '../db/client.js';
import { pullRequests } from '../db/schema.js';
import { buildContribute, type ContributeModel } from '../widgets/contribute.js';
import { isEpic } from '../widgets/epics.js';
import { namedFor, type Snapshot } from '../widgets/model.js';
import type { Viewer, WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { type ViewAs, viewerOf } from './viewer.js';

export interface ContributeOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  /** The sign-in teams' members and the sign-in logins, with their roles: the contributors a planner sees. */
  teamMembers?: () => Promise<TeamMember[]>;
  /** The planners' View as (src/http/viewer.ts). */
  viewAs?: ViewAs;
  /**
   * The write path (docs/writes.md): whether claims are made GitHub
   * assignments, whether they move the board's Status, whether a claimer's
   * "I'm taking this one." may go as them, and the worker to wake.
   */
  writes?: { claims: boolean; status?: boolean; asPerson?: boolean; queued?: () => void };
}

const number = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export async function registerContribute(app: FastifyInstance, o: ContributeOptions) {
  const origin = new URL(o.publicUrl).origin;
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const switches = { claims: !!o.writes?.claims, status: !!o.writes?.status, asPerson: !!o.writes?.asPerson };
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(user(req).roles)) return reply.code(403).send({ error: 'only a planner can offer issues' });
  };
  const write = { preHandler: [sameOrigin, app.requireSession, noStore] };

  // Contribute as `viewer` has it: theirs, or a planner's Offers; for someone a planner views as too.
  const contributeFor = async (viewer: Viewer, req: FastifyRequest): Promise<ContributeModel> => {
    if (!isPlanner(viewer.roles)) {
      const { snap } = await o.widgets.view(viewer);
      const model = buildContribute(snap, { login: viewer.login, roles: viewer.roles, planner: false });
      // GitHub didn't call them a contributor yet: a merged PR of theirs the Hub has, then.
      if (model.yours && !model.yours.merged) model.yours.merged = await hasMerged(viewer.login, snap.repo);
      return model;
    }
    // The sign-in teams' members and the listed logins, with their roles now: not
    // the roles of a last sign-in, which stay after someone is taken off.
    let contributors: TeamMember[] = [];
    try {
      contributors = ((await o.teamMembers?.()) ?? []).filter((m) => isContributor(m.roles));
    } catch (err) {
      // GitHub can't list the teams: those with an offer are still listed.
      req.log.warn({ err }, 'could not list the contributors');
    }
    return buildContribute(
      await o.widgets.current(),
      { login: viewer.login, roles: viewer.roles, planner: true },
      contributors,
    );
  };
  app.get('/api/contribute', { preHandler: [app.requireUser, noStore] }, (req) => contributeFor(viewerOf(req), req));
  // A planner's View as: the person's Contribute, read only (src/http/viewer.ts).
  app.get('/api/plan/as/:login/contribute', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const as = await o.viewAs?.(req);
    if (!as) return reply.code(404).send({ error: 'no View as here' });
    if ('status' in as) return reply.code(as.status).send({ error: as.error });
    return contributeFor(as.viewer, req);
  });

  /** A merged PR of theirs in the repository, among those the Hub has (the history read keeps every one, and webhooks every merge since). */
  const hasMerged = async (login: string, repo: { owner: string; name: string } | null): Promise<boolean> => {
    const id = repo ? await findRepoId(o.db, repo.owner, repo.name) : null;
    if (id == null) return false;
    const [row] = await o.db
      .select({ n: pullRequests.number })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, id),
          eq(pullRequests.state, 'merged'),
          sql`lower(${pullRequests.authorLogin}) = ${login.toLowerCase()}`,
        ),
      )
      .limit(1);
    return !!row;
  };

  /** The open issue `n` can be offered: on the board, nobody assigned or claiming it, not an epic; or why not. */
  const offerable = async (n: number): Promise<string | null> => {
    const b = (await o.widgets.current()).board.find((x) => x.number === n);
    if (!b) return `#${n} is not an open issue on the board (bots' issues are not)`;
    if (isEpic(b)) return `#${n} is an epic`;
    // A claim is among the assignees (src/domain/contribute.ts).
    if (b.assignees.length)
      return `#${n} is ${(await o.widgets.current()).claims?.some((c) => c.number === n) ? 'claimed' : 'assigned'} already`;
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

  app.put('/api/contribute/claims/:number', write, async (req, reply) => {
    const { n } = params(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    const me = user(req).login;
    const snap = await o.widgets.current();
    // Already theirs: offered no more, as anything claimed.
    if (snap.claims?.some((c) => c.number === n && c.login.toLowerCase() === me.toLowerCase()))
      return reply.code(204).send();
    // Offered to them, or open in a dev's Areas with the team's switch on, or
    // highlighted for them by name with nobody on it, or free under an epic
    // (its page's Claim), among what their rule shows.
    const roles = user(req).roles;
    const seen = (await o.widgets.view({ login: me, roles })).snap;
    const highlightedFree = (own: Snapshot) => {
      const b = own.board.find((x) => x.number === n);
      return !!b && !isEpic(b) && !b.assignees.length && namedFor(me, own).has(n);
    };
    const takes = (s: Snapshot, own: Snapshot) =>
      offeredIn(me, roles, s).has(n) ||
      areaOpenIn(me, roles, own).has(n) ||
      epicOpenIn(roles, own).has(n) ||
      highlightedFree(own);
    if (!takes(snap, seen)) {
      // Someone else's claim took it from their offers: told so, but only if it would be offered to them.
      const unclaim = (s: Snapshot) => ({
        ...s,
        board: s.board.map((x) => (x.number === n ? { ...x, assignees: [] } : x)),
      });
      const claimed = snap.claims?.some((c) => c.number === n);
      if (claimed && takes(unclaim(snap), unclaim(seen)))
        return reply.code(409).send({ error: `#${n} is claimed already` });
      return reply.code(404).send({ error: `#${n} is not offered to you` });
    }
    // Two at once: the first wins, at the database.
    const got = await claimIssue(o.db, n, me, switches);
    if (got === 'taken') return reply.code(409).send({ error: `#${n} is claimed already` });
    if (got === 'claimed') {
      o.writes?.queued?.();
      await o.widgets.refresh();
    }
    return reply.code(204).send();
  });

  app.delete('/api/contribute/claims/:number', write, async (req, reply) => {
    const { n } = params(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await releaseClaim(o.db, n, user(req).login, isPlanner(user(req).roles), switches)))
      return reply
        .code(404)
        .send({ error: isPlanner(user(req).roles) ? `nobody claimed #${n}` : `you have not claimed #${n}` });
    o.writes?.queued?.();
    await o.widgets.refresh();
    return reply.code(204).send();
  });
}
