// The API for people's agents, version 1: a shape that holds still, for an
// agent asking for its human's Today with their personal token.
//
//   GET /api/v1/today?role=&stage=   their Today (src/widgets/agent-today.ts):
//       JSON, or Markdown on `Accept: text/markdown` or `format=md`. An ETag
//       on what it holds (not its time), so polling with If-None-Match gets
//       a 304 and no body while nothing changed.
//   GET /api/v1/today/events?role=&stage=   server-sent events: `today`
//       once at the start and whenever that Today changes, with its ETag (as
//       the event's id), its time and its counts; the agent then asks
//       /api/v1/today for it. The credential is checked again every 30 s,
//       and the stream ends with an `end` event once it no longer holds.
//   GET /api/v1/openapi.json         what v1 and the reads it leads to answer.
//
// The rest of the read API stays where it is: the OpenAPI file describes the
// reads an item leads to (`/api/issues/:n`, `/api/prs/:n`, `/api/search`).

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HATS, type Hat, workRoles } from '../access/access.js';
import { sameRoles } from '../auth/sessions.js';
import type { Bus } from '../redis.js';
import {
  AGENT_STAGES,
  type AgentStage,
  type AgentToday,
  agentToday,
  agentTodayMarkdown,
} from '../widgets/agent-today.js';
import { ACCESS_CHANNEL, SCOPE_CHANNEL, type Viewer, type WidgetService } from '../widgets/service.js';
import { openApi } from './openapi.js';
import { viewerOf } from './viewer.js';

export interface AgentApiOptions {
  widgets: WidgetService;
  bus: Bus;
  /** A session's stream is only taken from the Hub's own pages. */
  publicUrl: string;
  /** How often an open stream's credential is checked again (30 s). */
  checkMs?: number;
  /** How often a quiet stream sends a comment, for the proxies between (30 s). */
  pingMs?: number;
}

/** The open streams one person may hold at once: an agent that reconnects in a loop can't pile them up. */
export const MAX_STREAMS = 5;

/** What an agent asks of its Today: a role, stages. */
type Ask = { role: Hat | null; stages?: AgentStage[] };

/** The `role` and `stage` asked, checked against `roles`: an error to answer with 400 when wrong. */
function askOf(q: { role?: unknown; stage?: unknown }, roles: string[]): Ask | { error: string } {
  let role: Hat | null = null;
  if (q.role !== undefined && q.role !== '' && q.role !== 'all') {
    if (!(HATS as readonly unknown[]).includes(q.role)) return { error: `role is one of ${HATS.join(', ')}, or all` };
    if (!roles.includes(q.role as string)) return { error: `not one of your roles: ${roles.join(', ')}` };
    role = q.role as Hat;
  }
  let stages: AgentStage[] | undefined;
  if (q.stage !== undefined && q.stage !== '') {
    const asked = String(q.stage).split(',');
    if (!asked.every((s) => (AGENT_STAGES as readonly string[]).includes(s)))
      return { error: `stage is a list of ${AGENT_STAGES.join(', ')}` };
    stages = asked as AgentStage[];
  }
  return { role, stages };
}

/** One server-sent event: `data` on one line, JSON. */
export const sse = (event: string, data: unknown, id?: string) =>
  `event: ${event}\n${id ? `id: ${id}\n` : ''}data: ${JSON.stringify(data)}\n\n`;

interface Stream {
  viewer: Viewer;
  ask: Ask;
  /** The ETag of the Today last told, so a recompute that changed nothing tells nothing. */
  told: string | null;
  write: (chunk: string) => void;
  end: (error: string) => void;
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
    const ask = askOf(q, work.roles);
    if ('error' in ask) return reply.code(400).send(ask);

    const model = agentToday(work, work.computedAt, ask);
    const md = wantsMarkdown(req, q.format);
    const etag = etagOf(model, md ? 'md' : 'json');
    reply.header('etag', etag);
    if (notModified(req.headers['if-none-match'], etag)) return reply.code(304).send();
    if (md) return reply.type('text/markdown; charset=utf-8').send(agentTodayMarkdown(model));
    return model;
  });

  // The stream. Told on what the page's websocket is told on: a person's work
  // changed, or what their access lets them see.
  const streams = new Set<Stream>();
  /** Set once the Hub stops: a request still in its checks then would hold the server open. */
  let stopping = false;
  /** Logged once while building Today fails, not once per stream per change. */
  let failing = false;
  /** Tells `s` its Today when it changed since it was last told. */
  const tell = async (s: Stream) => {
    try {
      const work = await o.widgets.work(s.viewer);
      const model = agentToday(work, work.computedAt, s.ask);
      const etag = etagOf(model, 'json');
      failing = false;
      if (etag === s.told) return;
      s.told = etag;
      s.write(sse('today', { etag, computedAt: model.computedAt, counts: model.counts }, etag));
    } catch (err) {
      if (!failing) app.log.warn({ err }, 'today event failed');
      failing = true;
    }
  };
  const tellAll = () => {
    for (const s of streams) void tell(s);
  };
  await o.bus.subscribe((channel) => {
    if (channel === ACCESS_CHANNEL)
      // The websocket reloads them too: one read for both (WidgetService.reloadAccess).
      void o.widgets
        .reloadAccess()
        .then(tellAll)
        .catch((err) => app.log.warn({ err }, 'access reload failed'));
    else if (channel === SCOPE_CHANNEL || channel === 'widget:today') tellAll();
  });

  const origin = new URL(o.publicUrl).origin;
  // No HEAD: it would open a stream whose events are never sent.
  app.get('/api/v1/today/events', { exposeHeadRoute: false, preHandler: [app.requireUser] }, async (req, reply) => {
    if (stopping) return reply.code(503).header('retry-after', '10').send({ error: 'the Hub is stopping' });
    // A cookie rides along on another site's request: a session's stream only from the Hub's pages.
    if (req.authVia === 'session' && req.headers.origin !== undefined && req.headers.origin !== origin)
      return reply.code(403).send({ error: 'cross-origin stream refused' });
    const viewer = viewerOf(req);
    // The hats Today sorts by, as /api/v1/today checks them: a maintainer is a dev too.
    const ask = askOf(req.query as { role?: unknown; stage?: unknown }, workRoles(viewer.roles));
    if ('error' in ask) return reply.code(400).send(ask);
    if ([...streams].filter((s) => s.viewer.login === viewer.login).length >= MAX_STREAMS)
      return reply.code(429).send({ error: `at most ${MAX_STREAMS} open streams each: close one first` });

    reply.hijack();
    const res = reply.raw;
    // Gone while its credential was checked: its close came before anyone listened.
    if (res.destroyed || req.raw.socket.destroyed) return void res.destroy();
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      // nginx would otherwise hold the events back in its buffer.
      'x-accel-buffering': 'no',
    });
    let open = true;
    const s: Stream = {
      viewer,
      ask,
      // The Today the agent last saw: not told again on a reconnect while it holds.
      told: typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : null,
      write: (chunk) => {
        if (open) res.write(chunk);
      },
      end: (error) => {
        if (!open) return;
        res.write(sse('end', { error }));
        close();
      },
    };
    // A reconnect waits 10 s, not the browser's 3 s.
    res.write('retry: 10000\n\n');
    streams.add(s);
    const ping = setInterval(() => s.write(': ping\n\n'), o.pingMs ?? 30_000);
    // Checked at the start only, a token deleted or expired, or its owner
    // off the team, would keep hearing; their roles follow the recheck.
    let checking = false;
    let checkFailing = false;
    const recheck = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const user = await app.userHolds(req);
        if (!user)
          return s.end(
            'this credential no longer holds (signed out, deleted, expired, off the team, or membership ' +
              'unconfirmed for a day): connect again to be told which',
          );
        if (!sameRoles(user.roles, s.viewer.roles)) {
          s.viewer = { login: user.login, roles: user.roles };
          const hats = workRoles(user.roles);
          if (s.ask.role && !hats.includes(s.ask.role))
            return s.end(`${s.ask.role} is no longer one of your roles: ${hats.join(', ')}`);
          await tell(s);
        }
        checkFailing = false;
      } catch (err) {
        if (!checkFailing) app.log.warn({ err }, 'stream credential check failed');
        checkFailing = true;
      } finally {
        checking = false;
      }
    }, o.checkMs ?? 30_000);
    function close() {
      open = false;
      clearInterval(ping);
      clearInterval(recheck);
      streams.delete(s);
      res.end();
    }
    // The agent went: its response closes with the connection.
    res.on('close', close);
    await tell(s);
  });
  // Before the server waits for its connections to end: these never would.
  app.addHook('preClose', async () => {
    stopping = true;
    for (const s of streams) s.end('the Hub is stopping');
  });

  // No data in it: anyone may read what the API answers, as the docs say it.
  const spec = JSON.stringify(openApi());
  app.get('/api/v1/openapi.json', async (_req, reply) =>
    reply.header('cache-control', 'public, max-age=3600').type('application/json').send(spec),
  );
}
