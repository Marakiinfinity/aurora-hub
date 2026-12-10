// The Showcase's writes (#146, docs/showcase.md); GET /api/showcase is in
// ./pages.ts, beside the releases it builds on:
//
//   POST   /api/showcase/entries       {kind, title, blurb, held, prs, replaces}: an entry of merged PRs,
//                                      folding together the written entries `replaces` names
//   PATCH  /api/showcase/entries/:id   the same, changed
//   DELETE /api/showcase/entries/:id   its PRs go back to To write
//   PUT    /api/showcase/prs/:number   {mark: 'hidden' | 'shown' | null}: left out, shown, or as its type says
//   PUT    /api/showcase/roadmap/:issue {kind, title, blurb}: an open issue on the roadmap, or its words changed
//   DELETE /api/showcase/roadmap/:issue  off the roadmap
//
// The planners and the community managers write, from the Hub's own page
// (a session, the same origin): no agent's token. Kept in the Hub's
// database: nothing reaches GitHub.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import {
  createEntry,
  deleteEntry,
  deleteRoadmap,
  type EntryResult,
  editEntry,
  markPr,
  putRoadmap,
} from '../showcase/store.js';
import { canEditShowcase, entryDraftOf, roadmapDraftOf } from '../widgets/showcase.js';
import { findRepoId } from '../widgets/snapshot.js';

export interface ShowcaseOptions {
  db: Db;
  publicUrl: string;
  repo: { owner: string; name: string };
}

export async function registerShowcase(app: FastifyInstance, o: ShowcaseOptions) {
  const origin = new URL(o.publicUrl).origin;
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const editors = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!canEditShowcase(user(req).roles))
      return reply.code(403).send({ error: 'only a planner or a community manager writes the Showcase' });
  };
  const writes = { preHandler: [sameOrigin, app.requireSession, noStore, editors] };
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  const idOf = (req: FastifyRequest, key: 'id' | 'number' | 'issue') => {
    const n = Number((req.params as Record<string, string>)[key]);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const answer = (reply: FastifyReply, r: EntryResult, created = false) => {
    if (r === 'missing') return reply.code(404).send({ error: 'no such entry' });
    if ('notMerged' in r)
      return reply.code(400).send({ error: `not merged PRs: ${r.notMerged.map((n) => `#${n}`).join(', ')}` });
    if ('gone' in r)
      return reply
        .code(409)
        .send({ error: `entries changed meanwhile: ${r.gone.join(', ')} no longer there; read the Showcase again` });
    if ('taken' in r)
      return reply
        .code(409)
        .send({ error: `another entry tells of ${r.taken.map((n) => `#${n}`).join(', ')}`, taken: r.taken });
    return created ? reply.code(201).send(r) : reply.code(204).send();
  };

  app.post('/api/showcase/entries', writes, async (req, reply) => {
    const draft = entryDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    return answer(reply, await createEntry(o.db, id, draft, user(req).login), true);
  });

  app.patch('/api/showcase/entries/:id', writes, async (req, reply) => {
    const entry = idOf(req, 'id');
    if (!entry) return reply.code(400).send({ error: 'not an entry' });
    const draft = entryDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    return answer(reply, await editEntry(o.db, id, entry, draft, user(req).login));
  });

  app.delete('/api/showcase/entries/:id', writes, async (req, reply) => {
    const entry = idOf(req, 'id');
    if (!entry) return reply.code(400).send({ error: 'not an entry' });
    if (!(await deleteEntry(o.db, entry))) return reply.code(404).send({ error: 'no such entry' });
    return reply.code(204).send();
  });

  app.put('/api/showcase/prs/:number', writes, async (req, reply) => {
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR number' });
    const mark = (req.body as { mark?: unknown } | undefined)?.mark;
    if (mark !== 'hidden' && mark !== 'shown' && mark !== null)
      return reply.code(400).send({ error: "mark is 'hidden', 'shown' or null" });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const got = await markPr(o.db, id, number, mark, user(req).login);
    if (got === 'missing') return reply.code(404).send({ error: `#${number} is not a merged PR` });
    if (got === 'told') return reply.code(409).send({ error: `an entry tells of #${number}: take it out first` });
    return reply.code(204).send();
  });

  app.put('/api/showcase/roadmap/:issue', writes, async (req, reply) => {
    const issue = idOf(req, 'issue');
    if (!issue) return reply.code(400).send({ error: 'not an issue number' });
    const draft = roadmapDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const got = await putRoadmap(o.db, id, issue, draft, user(req).login);
    if (got === 'missing') return reply.code(404).send({ error: `no issue #${issue}` });
    if (got === 'closed')
      return reply.code(409).send({ error: `#${issue} is closed: only an open issue joins the roadmap` });
    return reply.code(got === 'added' ? 201 : 204).send();
  });

  app.delete('/api/showcase/roadmap/:issue', writes, async (req, reply) => {
    const issue = idOf(req, 'issue');
    if (!issue) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await deleteRoadmap(o.db, issue))) return reply.code(404).send({ error: `#${issue} is not on the roadmap` });
    return reply.code(204).send();
  });
}
