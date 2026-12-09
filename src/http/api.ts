// The read API and the live websocket. The read API takes a session or a
// personal API token (`Authorization: Bearer hub_…`); the websocket is for
// the Hub's own page, so a session only.
//
// Websocket protocol, JSON both ways:
//   client → {"type":"subscribe","widgets":["decisions","me",...]}
//   server → {"type":"widget","id":"decisions","data":<model>}, at once for
//            each subscribed widget, then whenever its model changes.
//   server → {"type":"access"} when what the user sees changed (the rules,
//            or their roles): the page reads /api/me again.
//
// Every model is the user's as their access scopes it (src/access/): a
// shared model is sent as published only to those who see everything.

import type { WebSocket } from '@fastify/websocket';
import websocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SessionUser } from '../auth/sessions.js';
import { sameRoles } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import type { Bus } from '../redis.js';
import { PER_USER_WIDGETS, WIDGETS, type WidgetId } from '../widgets/model.js';
import { ACCESS_CHANNEL, content, SCOPE_CHANNEL, type Viewer, type WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { prDetail } from './pr-detail.js';
import type { PrClaimView } from './review-claims.js';
import { type ViewAs, viewerOf } from './viewer.js';

export interface ApiOptions {
  db: Db;
  repo: { owner: string; name: string };
  /** The planners' View as (src/http/viewer.ts). */
  viewAs?: ViewAs;
  /** Logins left out like everywhere (hub.config.yaml `bots`): a closed PR is checked here. */
  bots?: string[];
  widgets: WidgetService;
  bus: Bus;
  /** Websocket upgrades are only accepted from the Hub's own pages. */
  publicUrl: string;
  pingMs?: number;
  /** How often an open websocket's session is checked again (30 s). */
  sessionCheckMs?: number;
  /** A PR's review claims for the signed-in reader (src/http/review-claims.ts). */
  prClaim?: (user: SessionUser, number: number) => Promise<PrClaimView | null>;
}

/** Close code for a session that no longer holds; the page then checks /api/me and goes to sign-in. */
export const SIGNED_OUT = 4401;

const isWidget = (id: unknown): id is WidgetId => typeof id === 'string' && (WIDGETS as readonly string[]).includes(id);

interface Client {
  socket: WebSocket;
  /** Their roles follow the session's recheck. */
  viewer: Viewer;
  subs: Set<WidgetId>;
  /** What each widget last sent them held (without its time): a model built again the same is not sent. */
  sent: Map<WidgetId, string>;
}

export async function registerApi(app: FastifyInstance, o: ApiOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const guarded = { preHandler: [app.requireUser, noStore] };
  const viewer = viewerOf;

  app.get('/api/widgets/:id', guarded, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isWidget(id)) return reply.code(404).send({ error: `no widget ${id}`, widgets: WIDGETS });
    return o.widgets.get(id, viewer(req));
  });
  // A planner's View as: the person's widgets, as their access scopes them, read only (src/http/viewer.ts).
  app.get('/api/plan/as/:login/widgets/:id', guarded, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isWidget(id)) return reply.code(404).send({ error: `no widget ${id}`, widgets: WIDGETS });
    const as = await o.viewAs?.(req);
    if (!as) return reply.code(404).send({ error: 'no View as here' });
    if ('status' in as) return reply.code(as.status).send({ error: as.error });
    return o.widgets.get(id, as.viewer);
  });
  app.get('/api/prs', guarded, async (req) => o.widgets.prs(viewer(req)));
  // One PR in full, for the side panel and the PR page; merged and closed ones too.
  app.get('/api/prs/:number', guarded, async (req, reply) => {
    const number = Number((req.params as { number: string }).number);
    if (!Number.isSafeInteger(number) || number < 1) return reply.code(400).send({ error: 'not a PR number' });
    const { v } = await o.widgets.view(viewer(req));
    const view = (await o.widgets.prs(viewer(req))).items.find((p) => p.number === number) ?? null;
    const repoId = await findRepoId(o.db, o.repo.owner, o.repo.name);
    const detail = repoId != null ? await prDetail(o.db, repoId, number, view, o.bots, v) : null;
    // Not theirs to see: as if there were no such PR.
    if (!detail) return reply.code(404).send({ error: `no PR #${number}` });
    // Its review claims, and what the signed-in reader may do (the page only writes).
    const claim = req.authVia === 'session' && o.prClaim ? await o.prClaim(req.user as SessionUser, number) : null;
    return { ...detail, claim };
  });
  app.get('/api/me/queue', guarded, async (req) => o.widgets.get('me', viewer(req)));
  app.get('/api/me/work', guarded, async (req) => o.widgets.work(viewer(req)));

  // Live push.
  await app.register(websocket, { options: { maxPayload: 4096 } });
  const clients = new Set<Client>();
  const send = (c: Client, id: WidgetId, data: string) => {
    if (c.socket.readyState === c.socket.OPEN) c.socket.send(`{"type":"widget","id":"${id}","data":${data}}`);
  };
  /**
   * `onlyIfChanged`: for a resend nothing published asked for (the rules or
   * what they read changed); a published change is always sent, its time
   * with it (the Board asks for its list again on it).
   */
  const sendModel = async (c: Client, id: WidgetId, onlyIfChanged = false) => {
    try {
      const model = await o.widgets.get(id, c.viewer);
      const key = content(model);
      if (onlyIfChanged && c.sent.get(id) === key) return;
      c.sent.set(id, key);
      send(c, id, JSON.stringify(model));
    } catch (err) {
      app.log.warn({ err, id }, 'widget push failed');
    }
  };
  /** Their access changed (the rules, or their roles): the page is told, and sent every widget it follows again. */
  const accessChanged = (c: Client) => {
    if (c.socket.readyState === c.socket.OPEN) c.socket.send('{"type":"access"}');
    for (const id of c.subs) void sendModel(c, id, true);
  };

  await o.bus.subscribe((channel, message) => {
    if (channel === ACCESS_CHANNEL) {
      void o.widgets
        .reloadAccess()
        .then(() => {
          for (const c of clients) accessChanged(c);
        })
        .catch((err) => app.log.warn({ err }, 'access reload failed'));
      return;
    }
    if (channel === SCOPE_CHANNEL) {
      // What the rules read changed: the shared models may not have, theirs may.
      for (const c of clients)
        void o.widgets.seesAll(c.viewer).then(
          (all) => {
            // Theirs only: the per-user widgets of those who see everything have their own keys.
            for (const id of c.subs) {
              const perUser = (PER_USER_WIDGETS as readonly string[]).includes(id);
              if (!all || perUser) void sendModel(c, id, true);
            }
          },
          (err) => app.log.warn({ err }, 'widget push failed'),
        );
      return;
    }
    const id = channel.slice('widget:'.length);
    if (!isWidget(id)) return;
    for (const c of clients) {
      if (!c.subs.has(id)) continue;
      // Shared models arrive whole, for those who see everything; per-user
      // ones, and everyone else's, are built for each.
      if ((PER_USER_WIDGETS as readonly string[]).includes(id)) {
        void sendModel(c, id);
        continue;
      }
      void o.widgets.seesAll(c.viewer).then(
        (all) => {
          if (!all) return sendModel(c, id);
          // Not compared: the next model of theirs, if their access narrows, is always sent.
          c.sent.delete(id);
          send(c, id, message);
        },
        (err) => app.log.warn({ err, id }, 'widget push failed'),
      );
    }
  });

  const origin = new URL(o.publicUrl).origin;
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    // Cookies ride along on a cross-site websocket handshake unless refused here.
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin websocket refused' });
  };

  app.get('/api/ws', { websocket: true, preHandler: [sameOrigin, app.requireSession] }, (socket, req) => {
    const c: Client = { socket, viewer: viewer(req), subs: new Set(), sent: new Map() };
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
        const user = await app.sessionHolds(req);
        if (!user) {
          // Stopped now: a client that never answers the close keeps the
          // socket closing for up to 30 s, with nothing left to check.
          clearInterval(recheck);
          clearInterval(ping);
          socket.close(SIGNED_OUT, 'session ended');
        } else if (!sameRoles(user.roles, c.viewer.roles)) {
          // Moved to another team: what its role shows, from now on.
          c.viewer = { login: user.login, roles: user.roles };
          accessChanged(c);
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
        void o.widgets.get(id, c.viewer).then(
          (model) => {
            c.subs.add(id);
            c.sent.set(id, content(model));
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
