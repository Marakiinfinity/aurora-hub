// Turning notifications on and off, from the signed-in page only, and what
// the service worker shows when a push arrives.
//
//   GET    /api/push/key        → {publicKey}: for pushManager.subscribe
//   POST   /api/push/subscribe  {endpoint} → 204; 409 {code: "limit" | "taken"}
//   DELETE /api/push/subscribe  {endpoint} → 204
//   GET    /api/push/status     → {devices}: how many of yours are on
//   GET    /api/push/waiting    → {items, act}: your sessions waiting now (each with
//                                  its Remote Control link, `url`, or null), and your
//                                  Act now items for the reasons you picked
//   GET    /api/push/reasons    → {reasons, choices}: what your devices tell you of
//   PUT    /api/push/reasons    {reasons} → 204
//   POST   /api/push/test       → {devices}: a push to your devices, to try them

import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { pushSubscriptions, users } from '../db/schema.js';
import type { MyWork } from '../widgets/my-work.js';
import { loadAgentRows } from '../widgets/snapshot.js';
import { waitingSessions } from '../widgets/work.js';
import { loadLinks } from '../work/links.js';
import { myWaits } from './pusher.js';
import { announced, PUSH_REASON_NAMES, PUSH_REASONS, type PushReason, reasonsOf } from './reasons.js';
import { allowedEndpoint, canonicalEndpoint, type Vapid } from './vapid.js';

export interface PushRouteOptions {
  db: Db;
  /** Sends a push to one person's devices; for the Settings test button. */
  test?: (userId: number) => Promise<number>;
  vapid: Vapid;
  publicUrl: string;
  now?: () => Date;
  /** A person's work from what they may see (WidgetService.work): what the notification lists. */
  workOf?: (viewer: { login: string; roles: string[] }) => Promise<MyWork>;
}

/** A person's devices at most: phones, laptops, a desktop app or two. */
export const MAX_DEVICES = 10;

/**
 * Turns notifications on for `endpoint`, as `userId`'s: `limit` at the device
 * limit, `taken` when the endpoint is someone else's. An endpoint is never
 * moved to another person: anyone who learned its address could otherwise
 * take a teammate's notifications. A browser that someone else signed in to
 * before makes a fresh subscription instead (Settings), which only that
 * browser can do; the push service then refuses the old one, and the pusher
 * drops it.
 */
export async function addDevice(db: Db, userId: number, endpoint: string): Promise<'added' | 'limit' | 'taken'> {
  return db.transaction(async (tx) => {
    // One at a time per person: two requests at once would both count under the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`push-devices:${userId}`}, 0))`);
    const [owner] = await tx
      .select({ userId: pushSubscriptions.userId })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, endpoint));
    if (owner?.userId === userId) return 'added';
    const mine = await tx
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    // The limit before `taken`: at the limit, the page shouldn't end someone
    // else's subscription to make a fresh one it can't add anyway.
    if (mine.length >= MAX_DEVICES) return 'limit';
    if (owner) return 'taken';
    // Another person's request for the same new endpoint, at the same moment: theirs.
    const added = await tx
      .insert(pushSubscriptions)
      .values({ userId, endpoint })
      .onConflictDoNothing({ target: pushSubscriptions.endpoint })
      .returning({ id: pushSubscriptions.id });
    return added.length ? 'added' : 'taken';
  });
}

export async function registerPush(app: FastifyInstance, o: PushRouteOptions) {
  const now = o.now ?? (() => new Date());
  const origin = new URL(o.publicUrl).origin;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const endpointOf = (req: FastifyRequest) => (req.body as { endpoint?: unknown } | undefined)?.endpoint;

  app.get('/api/push/key', { preHandler: [app.requireSession, noStore] }, async () => ({
    publicKey: o.vapid.publicKey,
  }));

  app.get('/api/push/status', { preHandler: [app.requireSession, noStore] }, async (req) => {
    const rows = await o.db
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, user(req).id));
    return { devices: rows.length, endpoints: rows.map((r) => r.endpoint) };
  });

  app.post('/api/push/subscribe', { preHandler: [sameOrigin, app.requireSession] }, async (req, reply) => {
    const endpoint = endpointOf(req);
    if (!allowedEndpoint(endpoint)) return reply.code(400).send({ error: 'not a browser push service address' });
    const result = await addDevice(o.db, user(req).id, canonicalEndpoint(endpoint));
    if (result === 'limit')
      return reply.code(409).send({ code: 'limit', error: `at most ${MAX_DEVICES} devices: turn one off first` });
    if (result === 'taken')
      return reply.code(409).send({
        code: 'taken',
        error: "this browser's notifications are another account's: make a fresh subscription",
      });
    req.log.info({ login: user(req).login, host: new URL(endpoint).host }, 'notifications on');
    return reply.code(204).send();
  });

  app.delete('/api/push/subscribe', { preHandler: [sameOrigin, app.requireSession] }, async (req, reply) => {
    const endpoint = endpointOf(req);
    if (allowedEndpoint(endpoint))
      await o.db
        .delete(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.userId, user(req).id), eq(pushSubscriptions.endpoint, canonicalEndpoint(endpoint))),
        );
    return reply.code(204).send();
  });

  app.post('/api/push/test', { preHandler: [sameOrigin, app.requireSession, noStore] }, async (req, reply) => {
    if (!o.test) return reply.code(503).send({ error: 'notifications are off on this Hub' });
    return { devices: await o.test(user(req).id) };
  });

  const reasonsFor = async (id: number) =>
    reasonsOf((await o.db.select({ r: users.pushReasons }).from(users).where(eq(users.githubId, id)))[0]?.r);

  app.get('/api/push/waiting', { preHandler: [app.requireSession, noStore] }, async (req) => {
    const t = now();
    const u = user(req);
    const reasons = await reasonsFor(u.id);
    // Without the work (a failure), the waits still show.
    const work =
      o.workOf && reasons.some((r) => r !== 'session')
        ? await o.workOf(u).catch((err) => {
            req.log.warn({ err: String(err) }, 'push: work not built');
            return null;
          })
        : null;
    // Their own waits, each with its link while connected to Remote Control (src/work/links.ts): theirs to open.
    const waits = reasons.includes('session') ? myWaits(waitingSessions(await loadAgentRows(o.db)), u.login, t) : [];
    const links = waits.length ? await loadLinks(o.db, u.id) : [];
    const urlOf = (w: (typeof waits)[number]) =>
      links.find((l) => l.machine === w.machine && l.session === w.id)?.url ?? null;
    return {
      items: waits.map((w) => ({ ...w, url: urlOf(w) })),
      // What the notification needs, no more: the PR or issue, and why.
      act: announced(work?.items ?? [], reasons).map((i) => ({
        key: i.key,
        reason: i.reason,
        why: i.why,
        number: i.pr?.number ?? i.issue?.number ?? null,
        title: i.pr?.title ?? i.issue?.title ?? null,
      })),
    };
  });

  app.get('/api/push/reasons', { preHandler: [app.requireSession, noStore] }, async (req) => ({
    reasons: await reasonsFor(user(req).id),
    choices: PUSH_REASONS.map((id) => ({ id, name: PUSH_REASON_NAMES[id] })),
  }));

  app.put('/api/push/reasons', { preHandler: [sameOrigin, app.requireSession] }, async (req, reply) => {
    const r = (req.body as { reasons?: unknown } | undefined)?.reasons;
    if (!Array.isArray(r) || r.some((x) => !(PUSH_REASONS as readonly unknown[]).includes(x)))
      return reply.code(400).send({ error: `reasons: a list of ${PUSH_REASONS.join(', ')}` });
    const reasons = reasonsOf(r as PushReason[]);
    await o.db
      .update(users)
      .set({ pushReasons: reasons })
      .where(eq(users.githubId, user(req).id));
    return reply.code(204).send();
  });
}
