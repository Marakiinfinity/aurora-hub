// The team's feature ideas (docs/ideas.md):
//
//   GET    /api/ideas                 every idea, its score, your vote, its issue and PRs
//   GET    /api/ideas/similar?q=      open issues and ideas that look like a title: duplicates to check first
//   POST   /api/ideas                 propose one {title, body, areas}: with your vote up; by your agent
//                                      (a read token), with none
//   PATCH  /api/ideas/:id             its author or a planner edits it, while voting
//   DELETE /api/ideas/:id             its author or a planner withdraws it, while voting
//   PUT    /api/ideas/:id/vote        {value: 1 | -1 | 0}
//   POST   /api/ideas/:id/decline     a planner declines it {reason}
//   POST   /api/ideas/:id/retry       a planner tries its issue again, after a failure
//   PUT    /api/ideas/threshold       a planner sets the score that approves {threshold}
//
// Everyone signed in reads them; the team (src/domain/ideas.ts canVote)
// proposes and votes. A team member's agent proposes with their read token
// too, and nothing else: votes, edits and the planners' moves need the
// person's own session, so a person's vote always opens an issue. A vote that brings an idea's net score to the
// threshold approves it, and with `writes.ideas` on queues its feature
// request issue (docs/writes.md).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPlanner } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { canVote, draftOf, thresholdOf, voteOf } from '../domain/ideas.js';
import {
  type ChangeResult,
  declineIdea,
  editIdea,
  findSimilar,
  type IdeaView,
  loadIdeas,
  loadThreshold,
  proposeIdea,
  retryIdeaIssue,
  setThreshold,
  voteOnIdea,
  withdrawIdea,
} from '../ideas/store.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';

export interface IdeasOptions {
  db: Db;
  publicUrl: string;
  repo: { owner: string; name: string };
  /** The area labels an idea picks from (hub.config.yaml `ideas.areas`). */
  areas: readonly string[];
  /** The reader's access rule, for the PRs an idea's issue leads to. */
  widgets: WidgetService;
  /** The write path (docs/writes.md): whether approved ideas get their issue, and the worker to wake. */
  writes?: { ideas?: boolean; queued?: () => void };
}

export interface IdeasAnswer {
  ideas: IdeaView[];
  threshold: number;
  /** Whether the reader proposes and votes: the team. */
  canVote: boolean;
  planner: boolean;
  /** The areas an idea picks from. */
  areas: string[];
  /** Whether an approved idea gets its issue opened on GitHub here (`writes.ideas`). */
  opensIssues: boolean;
}

const REASON_MAX = 500;

export async function registerIdeas(app: FastifyInstance, o: IdeasOptions) {
  const origin = new URL(o.publicUrl).origin;
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const write = !!o.writes?.ideas;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const teamOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!canVote(user(req).roles)) return reply.code(403).send({ error: 'only the team proposes and votes on ideas' });
  };
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(user(req).roles)) return reply.code(403).send({ error: 'only a planner can do that' });
  };
  const changes = { preHandler: [sameOrigin, app.requireSession, noStore, teamOnly] };
  /** A session's write comes from the Hub's own page; a token's (an agent's) has no page to come from. */
  const sameOriginForSession = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.authVia !== 'token') return sameOrigin(req, reply);
  };
  const planners = { preHandler: [sameOrigin, app.requireSession, noStore, plannerOnly] };
  const idOf = (req: FastifyRequest) => {
    const n = Number((req.params as { id: string }).id);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const answer = (reply: FastifyReply, r: ChangeResult) =>
    r === 'done'
      ? reply.code(204).send()
      : r === 'missing'
        ? reply.code(404).send({ error: 'no such idea' })
        : r === 'forbidden'
          ? reply.code(403).send({ error: 'only its author or a planner can change an idea' })
          : reply.code(409).send({ error: 'the voting on this idea is over' });
  /** A vote or a threshold approved an idea: its issue is queued, the worker woken. */
  const approved = () => {
    if (write) o.writes?.queued?.();
  };

  app.get('/api/ideas', { preHandler: [app.requireUser, noStore] }, async (req): Promise<IdeasAnswer> => {
    const me = user(req);
    const { v } = await o.widgets.view({ login: me.login, roles: me.roles ?? [] });
    return {
      ideas: await loadIdeas(o.db, await findRepoId(o.db, o.repo.owner, o.repo.name), me.login, (p) => v.pr(p)),
      threshold: await loadThreshold(o.db),
      canVote: canVote(me.roles),
      planner: isPlanner(me.roles),
      areas: [...o.areas],
      opensIssues: write,
    };
  });

  const similarFor = async (req: FastifyRequest, title: string) => {
    const me = user(req);
    const { v } = await o.widgets.view({ login: me.login, roles: me.roles ?? [] });
    return findSimilar(o.db, await findRepoId(o.db, o.repo.owner, o.repo.name), title, (i) => v.issue(i));
  };

  app.get('/api/ideas/similar', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const q = (req.query as { q?: unknown }).q;
    if (typeof q !== 'string' || !q.trim()) return reply.code(400).send({ error: 'q is a title' });
    return similarFor(req, q.slice(0, 200));
  });

  app.post(
    '/api/ideas',
    { preHandler: [app.requireUser, sameOriginForSession, noStore, teamOnly] },
    async (req, reply) => {
      const draft = draftOf(req.body, o.areas);
      if (typeof draft === 'string') return reply.code(400).send({ error: draft });
      // What already looks like it, before it is one of them: the agent (or the page) checks.
      const similar = await similarFor(req, draft.title);
      const via = req.authVia === 'token' ? 'agent' : 'page';
      const got = await proposeIdea(o.db, draft, user(req).login, write, via);
      if (got.approved) approved();
      return reply.code(201).send({ id: got.id, similar });
    },
  );

  app.patch('/api/ideas/:id', changes, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ error: 'not an idea' });
    const draft = draftOf(req.body, o.areas);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    return answer(reply, await editIdea(o.db, id, draft, user(req).login, isPlanner(user(req).roles)));
  });

  app.delete('/api/ideas/:id', changes, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ error: 'not an idea' });
    return answer(reply, await withdrawIdea(o.db, id, user(req).login, isPlanner(user(req).roles)));
  });

  app.put('/api/ideas/:id/vote', changes, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ error: 'not an idea' });
    const value = voteOf((req.body as { value?: unknown } | undefined)?.value);
    if (value === null) return reply.code(400).send({ error: 'a vote is 1, -1, or 0 to take it back' });
    const got = await voteOnIdea(o.db, id, user(req).login, value, write);
    if (got === 'missing') return reply.code(404).send({ error: 'no such idea' });
    if (got === 'closed') return reply.code(409).send({ error: 'the voting on this idea is over' });
    if (got === 'approved') approved();
    return reply.code(204).send();
  });

  app.post('/api/ideas/:id/decline', planners, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ error: 'not an idea' });
    const reason = (req.body as { reason?: unknown } | undefined)?.reason;
    if (typeof reason !== 'string' || !reason.trim()) return reply.code(400).send({ error: 'say why it is declined' });
    if (reason.length > REASON_MAX)
      return reply.code(400).send({ error: `the reason is longer than ${REASON_MAX} characters` });
    return answer(reply, await declineIdea(o.db, id, user(req).login, reason.trim()));
  });

  app.post('/api/ideas/:id/retry', planners, async (req, reply) => {
    const id = idOf(req);
    if (!id) return reply.code(400).send({ error: 'not an idea' });
    if (!write) return reply.code(409).send({ error: 'the Hub does not open issues here (writes.ideas is off)' });
    if (!(await retryIdeaIssue(o.db, id, user(req).login)))
      return reply.code(409).send({ error: 'its issue is not waiting for another try' });
    o.writes?.queued?.();
    return reply.code(204).send();
  });

  app.put('/api/ideas/threshold', planners, async (req, reply) => {
    const threshold = thresholdOf((req.body as { threshold?: unknown } | undefined)?.threshold);
    if (threshold === null) return reply.code(400).send({ error: 'the threshold is a whole number from 1 to 50' });
    if ((await setThreshold(o.db, threshold, write)).length) approved();
    return reply.code(204).send();
  });
}
