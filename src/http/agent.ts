// The API for people's agents, version 1: a shape that holds still, for an
// agent asking for its human's Today with their personal token.
//
//   GET /api/v1/today?role=&stage=   their Today (src/widgets/agent-today.ts):
//       JSON, or Markdown on `Accept: text/markdown` or `format=md`. An ETag
//       on what it holds (not its time), so polling with If-None-Match gets
//       a 304 and no body while nothing changed.
//   GET /api/v1/openapi.json         what v1 and the reads it leads to answer.
//
// The rest of the read API stays where it is: the OpenAPI file describes the
// reads an item leads to (`/api/issues/:n`, `/api/prs/:n`, `/api/search`).

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HATS, type Hat } from '../access/access.js';
import {
  AGENT_STAGES,
  type AgentStage,
  type AgentToday,
  agentToday,
  agentTodayMarkdown,
} from '../widgets/agent-today.js';
import type { WidgetService } from '../widgets/service.js';
import { openApi } from './openapi.js';
import { viewerOf } from './viewer.js';

export interface AgentApiOptions {
  widgets: WidgetService;
}

/** The ETag of what an answer holds: its time left out, so a recompute that changed nothing keeps it. */
export function etagOf(model: AgentToday, format: 'json' | 'md'): string {
  const { computedAt: _, ...held } = model;
  const hash = createHash('sha256').update(JSON.stringify(held)).digest('base64url').slice(0, 22);
  return `W/"${format}-${hash}"`;
}

/** Whether `If-None-Match` names `etag` (weak comparison, a list, or `*`). */
export function notModified(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const bare = (t: string) => t.trim().replace(/^W\//, '');
  return ifNoneMatch.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}

const wantsMarkdown = (req: FastifyRequest, format: unknown) =>
  format === 'md' || (format === undefined && /\btext\/markdown\b/.test(req.headers.accept ?? ''));

export async function registerAgentApi(app: FastifyInstance, o: AgentApiOptions) {
  // A cache may keep it, but must ask first: the ETag answers that.
  const revalidate = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'private, no-cache').header('vary', 'Accept, Authorization');
  };

  app.get('/api/v1/today', { preHandler: [app.requireUser, revalidate] }, async (req, reply) => {
    const q = req.query as { role?: unknown; stage?: unknown; format?: unknown };
    if (q.format !== undefined && q.format !== 'md' && q.format !== 'json')
      return reply.code(400).send({ error: 'format is md or json' });
    const work = await o.widgets.work(viewerOf(req));

    let role: Hat | null = null;
    if (q.role !== undefined && q.role !== '' && q.role !== 'all') {
      if (!(HATS as readonly unknown[]).includes(q.role))
        return reply.code(400).send({ error: `role is one of ${HATS.join(', ')}, or all` });
      if (!work.roles.includes(q.role as Hat))
        return reply.code(400).send({ error: `not one of your roles: ${work.roles.join(', ')}` });
      role = q.role as Hat;
    }
    let stages: AgentStage[] | undefined;
    if (q.stage !== undefined && q.stage !== '') {
      const asked = String(q.stage).split(',');
      if (!asked.every((s) => (AGENT_STAGES as readonly string[]).includes(s)))
        return reply.code(400).send({ error: `stage is a list of ${AGENT_STAGES.join(', ')}` });
      stages = asked as AgentStage[];
    }

    const model = agentToday(work, work.computedAt, { role, stages });
    const md = wantsMarkdown(req, q.format);
    const etag = etagOf(model, md ? 'md' : 'json');
    reply.header('etag', etag);
    if (notModified(req.headers['if-none-match'], etag)) return reply.code(304).send();
    if (md) return reply.type('text/markdown; charset=utf-8').send(agentTodayMarkdown(model));
    return model;
  });

  // No data in it: anyone may read what the API answers, as the docs say it.
  const spec = JSON.stringify(openApi());
  app.get('/api/v1/openapi.json', async (_req, reply) =>
    reply.header('cache-control', 'public, max-age=3600').type('application/json').send(spec),
  );
}
