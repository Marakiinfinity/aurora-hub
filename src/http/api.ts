// The read API and the live websocket. The read API takes a session or a
// personal API token (`Authorization: Bearer hub_…`); the websocket is for
// the Hub's own page, so a session only.
//
// Websocket protocol, JSON both ways:
//   client → {"type":"subscribe","widgets":["decisions","me",...]}
//   server → {"type":"widget","id":"decisions","data":<model>}, at once for
//            each subscribed widget, then whenever its model changes.

import type { WebSocket } from '@fastify/websocket';
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import type { Bus } from '../redis.js';
import { PER_USER_WIDGETS, WIDGETS, type WidgetId } from '../widgets/model.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { prDetail } from './pr-detail.js';

export interface ApiOptions {
  db: Db;
  repo: { owner: string; name: string };
  /** Logins left out like everywhere (hub.config.yaml `bots`): a closed PR is checked here. */
  bots?: string[];
  widgets: WidgetService;
  bus: Bus;
  /** Websocket upgrades are only accepted from the Hub's own pages. */
  publicUrl: string;
  pingMs?: number;
  /** How often an open websocket's session is checked again (30 s). */
  sessionCheckMs?: number;
}

/** Close code for a session that no longer holds; the page then checks /api/me and goes to sign-in. */
export const SIGNED_OUT = 4401;

const isWidget = (id: unknown): id is WidgetId => typeof id === 'string' && (WIDGETS as readonly string[]).includes(id);

interface Client {
  socket: WebSocket;
  login: string;
  subs: Set<WidgetId>;
}

export async function registerApi(app: FastifyInstance, o: ApiOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const guarded = { preHandler: [app.requireUser, noStore] };
  const login = (req: FastifyRequest) => (req.user as { login: string }).login;

  app.get('/api/widgets/:id', guarded, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isWidget(id)) return reply.code(404).send({ error: `no widget ${id}`, widgets: WIDGETS });
    return o.widgets.get(id, login(req));
  });
  app.get('/api/prs', guarded, async () => o.widgets.prs());
  // One PR in full, for the side panel and the PR page; merged and closed ones too.
  app.get('/api/prs/:number', guarded, async (req, reply) => {
    const number = Number((req.params as { number: string }).number);
    if (!Number.isSafeInteger(number) || number < 1) return reply.code(400).send({ error: 'not a PR number' });
    const view = (await o.widgets.prs()).items.find((p) => p.number === number) ?? null;
    const repoId = await findRepoId(o.db, o.repo.owner, o.repo.name);
    const detail = repoId != null ? await prDetail(o.db, repoId, number, view, o.bots) : null;
    if (!detail) return reply.code(404).send({ error: `no PR #${number}` });
    return detail;
  });
  app.get('/api/me/queue', guarded, async (req) => o.widgets.get('me', login(req)));

  // Live push.
  await app.register(websocket, { options: { maxPayload: 4096 } });
  const clients = new Set<Client>();
  const send = (c: Client, id: WidgetId, data: string) => {
    if (c.socket.readyState === c.socket.OPEN) c.socket.send(`{"type":"widget","id":"${id}","data":${data}}`);
  };
  const sendModel = async (c: Client, id: WidgetId) => {
    try {
      send(c, id, JSON.stringify(await o.widgets.get(id, c.login)));
    } catch (err) {
      app.log.warn({ err, id }, 'widget push failed');
    }
  };

  await o.bus.subscribe((channel, message) => {
    const id = channel.slice('widget:'.length);
    if (!isWidget(id)) return;
    for (const c of clients) {
      if (!c.subs.has(id)) continue;
      // Shared models arrive whole; per-user ones are rebuilt for each user.
      if ((PER_USER_WIDGETS as readonly string[]).includes(id)) void sendModel(c, id);
      else send(c, id, message);
    }
  });

  const origin = new URL(o.publicUrl).origin;
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    // Cookies ride along on a cross-site websocket handshake unless refused here.
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin websocket refused' });
  };

  app.get('/api/ws', { websocket: true, preHandler: [sameOrigin, app.requireSession] }, (socket, req) => {
    const c: Client = { socket, login: login(req), subs: new Set() };
    const asked = new Set<WidgetId>();
    clients.add(c);
    let alive = true;
    socket.on('pong', () => {
      alive = true;
    });
    // Keeps proxies from closing an idle connection, and drops dead ones.
    const ping = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, o.pingMs ?? 30_000);
    // The session was checked at the upgrade only: without this, a page left
    // open would keep receiving after sign-out, expiry or removal from the
    // team, and a page used only through the socket would never have its
    // membership rechecked.
    let checking = false;
    let failing = false;
    const recheck = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        if (!(await app.sessionHolds(req))) {
          // Stopped now: a client that never answers the close keeps the
          // socket closing for up to 30 s, with nothing left to check.
          clearInterval(recheck);
          clearInterval(ping);
          socket.close(SIGNED_OUT, 'session ended');
        }
        failing = false;
      } catch (err) {
        // The database is down, say: the next check decides. Logged once
        // per outage, not every 30 s for every open page.
        if (!failing) app.log.warn({ err }, 'websocket session check failed');
        failing = true;
      } finally {
        checking = false;
      }
    }, o.sessionCheckMs ?? 30_000);
    socket.on('message', (raw: unknown) => {
      let msg: { type?: string; widgets?: unknown[] };
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (msg.type !== 'subscribe' || !Array.isArray(msg.widgets)) return;
      for (const id of msg.widgets.filter(isWidget)) {
        if (c.subs.has(id) || asked.has(id)) continue;
        asked.add(id);
        // Subscribed once its current model is sent: a first recompute
        // publishing meanwhile doesn't send the same model twice.
        void o.widgets.get(id, c.login).then(
          (model) => {
            c.subs.add(id);
            send(c, id, JSON.stringify(model));
          },
          (err) => app.log.warn({ err, id }, 'widget push failed'),
        );
      }
    });
    socket.on('close', () => {
      clearInterval(ping);
      clearInterval(recheck);
      clients.delete(c);
    });
  });

  app.addHook('onClose', async () => {
    for (const c of clients) c.socket.terminate();
  });
}
