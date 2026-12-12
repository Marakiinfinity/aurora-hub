// The contributor view (/contribute, src/widgets/contribute.ts):
//
//   GET    /api/contribute                        your offered and own issues; a planner: everyone's
//   PUT    /api/contribute/offers/:number/:login  a planner offers an issue to someone
//   DELETE /api/contribute/offers/:number/:login  and withdraws it
//   PUT    /api/contribute/claims/:number         claim an issue offered to you, open in a dev's Areas (devOffers),
//                                                 or free under an epic (a dev, a maintainer or a contributor)
//   DELETE /api/contribute/claims/:number         let your claim go; a planner: anyone's
//   GET    /api/work/starts                       your PCs asking for tasks (and reviews), and your start requests
//   POST   /api/work/starts {number, machine}     asks one of your PCs to start a task on an issue you may take
//   GET    /api/work/starts/next?machine=&can=    (report token) what waits for that PC; can=review: reviews too
//   PUT    /api/work/starts/:id                   (report token) the PC's answer; started: the Hub claims it
//                                                 (a review: its PR's review, src/http/review-claims.ts)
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
import { z } from 'zod';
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
import { machineName } from '../work/report.js';
import { StartStore, settleBody, taskKind, taskName } from '../work/starts.js';
import { mayReview } from './review-claims.js';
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
  /** Start requests to PCs (src/work/starts.ts): this process's own, shared with the reviews'. */
  starts?: StartStore;
  /**
   * A review started on one of their PCs: claims its review as the PR panel does
   * (src/http/review-claims.ts); why not, or null once claimed or theirs already.
   */
  reviewStarted?: (user: Pick<SessionUser, 'login' | 'roles'>, number: number) => Promise<string | null>;
}

const startBody = z.object({ number: z.number().int().positive(), machine: machineName });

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

  /**
   * Whether `me` may take issue `n`: theirs already (`mine`: they claimed it), or theirs to claim
   * (`free`: offered to them, open in a dev's Areas with the team's switch on, highlighted for
   * them by name with nobody on it, or free under an epic (its page's Claim), among what their
   * rule shows); else why not.
   */
  const takeCheck = async (
    n: number,
    me: string,
    roles: string[],
  ): Promise<{ ok: 'mine' | 'free' } | { code: 404 | 409; error: string }> => {
    const snap = await o.widgets.current();
    // Already theirs: offered no more, as anything claimed.
    if (snap.claims?.some((c) => c.number === n && c.login.toLowerCase() === me.toLowerCase())) return { ok: 'mine' };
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
    if (takes(snap, seen)) return { ok: 'free' };
    // Someone else's claim took it from their offers: told so, but only if it would be offered to them.
    const unclaim = (s: Snapshot) => ({
      ...s,
      board: s.board.map((x) => (x.number === n ? { ...x, assignees: [] } : x)),
    });
    const claimed = snap.claims?.some((c) => c.number === n);
    if (claimed && takes(unclaim(snap), unclaim(seen))) return { code: 409, error: `#${n} is claimed already` };
    return { code: 404, error: `#${n} is not offered to you` };
  };

  app.put('/api/contribute/claims/:number', write, async (req, reply) => {
    const { n } = params(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    const me = user(req).login;
    const check = await takeCheck(n, me, user(req).roles);
    if ('code' in check) return reply.code(check.code).send({ error: check.error });
    if (check.ok === 'mine') return reply.code(204).send();
    // Two at once: the first wins, at the database.
    const got = await claimIssue(o.db, n, me, switches);
    if (got === 'taken') return reply.code(409).send({ error: `#${n} is claimed already` });
    if (got === 'claimed') {
      o.writes?.queued?.();
      await o.widgets.refresh();
    }
    return reply.code(204).send();
  });

  // Start work from the Hub (C3, src/work/starts.ts): on an issue they may take, one of their PCs
  // whose desktop app asks for requests is asked to start a task; the PC confirms with them, makes
  // the worktree and starts Claude, then says how it went. Once started, the Hub claims it for them.
  const starts = o.starts ?? new StartStore();
  const now = () => Date.now();
  app.get('/api/work/starts', { preHandler: [app.requireSession, noStore] }, async (req) => {
    const id = user(req).id;
    // Reviews only where the Hub claims them (writes.claims), for whom it offers them: it claims one once started.
    const reviews = !!o.reviewStarted && !!o.writes?.claims && mayReview(user(req).roles);
    return {
      pcs: starts.pcs(id, now()),
      reviewPcs: reviews ? starts.pcs(id, now(), 'review') : [],
      starts: starts.of(id, now()),
    };
  });
  app.post('/api/work/starts', write, async (req, reply) => {
    const body = startBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'number and machine: an issue and one of your PCs' });
    const { number: n, machine } = body.data;
    const me = user(req);
    if (!starts.pcs(me.id, now()).includes(machine))
      return reply.code(409).send({
        error: `${machine} isn't asking for tasks: the desktop app runs there, with Let me start tasks from the Hub ticked`,
      });
    const b = (await o.widgets.current()).board.find((x) => x.number === n);
    if (!b || isEpic(b)) return reply.code(404).send({ error: `#${n} is not an open issue on the board` });
    // Theirs: claimed, or assigned to them on GitHub; else one they may claim.
    const assigned = b.assignees.some((a) => a.toLowerCase() === me.login.toLowerCase());
    if (!assigned) {
      const check = await takeCheck(n, me.login, me.roles);
      if ('code' in check) return reply.code(check.code).send({ error: check.error });
    }
    const start = starts.ask(
      me.id,
      machine,
      { number: n, title: b.title, url: b.url, name: taskName(b.title, n), kind: taskKind(b.issueType, b.labels) },
      now(),
    );
    if (!start) return reply.code(429).send({ error: 'five requests already wait for your PCs' });
    return reply.code(202).send(start);
  });
  // The PC's tray, with its report token: what waits for it, and its answer to one.
  app.get(
    '/api/work/starts/next',
    { preHandler: [app.requireReporter, noStore], logLevel: 'warn' },
    async (req, reply) => {
      const q = req.query as { machine?: unknown; can?: unknown };
      const machine = machineName.safeParse(q.machine);
      if (!machine.success) return reply.code(400).send({ error: 'machine: the PC name the reports use' });
      return { starts: starts.forPc(user(req).id, machine.data, now(), q.can === 'review') };
    },
  );
  app.put(
    '/api/work/starts/:id',
    { preHandler: [app.requireReporter, noStore], logLevel: 'warn' },
    async (req, reply) => {
      const body = settleBody.safeParse(req.body);
      if (!body.success)
        return reply.code(400).send({ error: 'state: opened (desktop only), started, refused or failed' });
      const me = user(req);
      const id = (req.params as { id: string }).id;
      const start = starts.settle(me.id, id, body.data, now());
      if (!start) return reply.code(404).send({ error: 'no such request waiting for this PC' });
      if (start.state === 'started' && start.what === 'review') {
        // Its review claimed as the PR panel's Claim does; another's claim meanwhile is said, not fought.
        const why = o.reviewStarted ? await o.reviewStarted(me, start.number) : 'this Hub claims no reviews';
        if (why) starts.noteClaim(me.id, id, why);
      } else if (start.state === 'started') {
        const b = (await o.widgets.current()).board.find((x) => x.number === start.number);
        const assigned = b?.assignees.some((a) => a.toLowerCase() === me.login.toLowerCase());
        if (!assigned) {
          // As Claim does: the same rule, now; another's claim meanwhile is said, not fought.
          const check = await takeCheck(start.number, me.login, me.roles);
          const got =
            'code' in check
              ? null
              : check.ok === 'mine'
                ? 'mine'
                : await claimIssue(o.db, start.number, me.login, switches);
          if (got === 'claimed') {
            o.writes?.queued?.();
            await o.widgets.refresh();
          } else if (got !== 'mine') {
            starts.noteClaim(me.id, id, 'code' in check ? check.error : `#${start.number} is claimed already`);
          }
        }
      }
      return reply.code(204).send();
    },
  );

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
