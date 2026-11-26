// POST /api/github/webhook: verify, dedupe, enqueue, answer fast. The work
// itself happens in the queue worker (src/worker/queue.ts). Only the Hub's
// own repository (and its organisation's board events) is kept: an App
// registered on a personal account is public, so anyone may install it and
// its deliveries carry the same valid signature.

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/client.js';
import { webhookDeliveries } from '../db/schema.js';
import { verifySignature } from './signature.js';

export interface WebhookRouteOptions {
  db: Db;
  secret: string;
  /** Called after a new delivery is stored, to wake the worker. */
  onEnqueued?: () => void;
  /** The Hub's repository: deliveries about any other are answered and dropped. */
  repo: { owner: string; name: string };
}

/**
 * Whether a delivery is about the Hub's repository: its `repository`, or,
 * for organisation events (the board's `projects_v2_item`), its
 * `organization`. A ping is always welcome; anything else (installations,
 * other accounts) is not.
 */
export function forThisRepo(event: string, payload: Record<string, unknown>, repo: { owner: string; name: string }) {
  const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  // biome-ignore lint/suspicious/noExplicitAny: webhook payloads are untyped JSON
  const r = payload.repository as Record<string, any> | undefined;
  if (r && typeof r === 'object') {
    const full = r.full_name ?? (r.owner?.login && r.name ? `${r.owner.login}/${r.name}` : null);
    return same(full, `${repo.owner}/${repo.name}`);
  }
  if (event === 'ping') return true;
  // biome-ignore lint/suspicious/noExplicitAny: webhook payloads are untyped JSON
  const org = payload.organization as Record<string, any> | undefined;
  return same(org?.login, repo.owner);
}

export async function webhookRoute(app: FastifyInstance, opts: WebhookRouteOptions) {
  // Keep the raw bytes: the signature covers them, not a re-serialised object.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 25 * 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  app.post('/api/github/webhook', async (req, reply) => {
    const body = req.body as Buffer | undefined;
    if (!Buffer.isBuffer(body) || !verifySignature(opts.secret, body, req.headers['x-hub-signature-256'] as string)) {
      return reply.code(401).send({ error: 'bad signature' });
    }
    const id = req.headers['x-github-delivery'];
    const event = req.headers['x-github-event'];
    if (typeof id !== 'string' || typeof event !== 'string') {
      return reply.code(400).send({ error: 'missing delivery or event header' });
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'body is not JSON' });
    }
    if (!forThisRepo(event, payload, opts.repo)) {
      req.log.warn({ event, delivery: id }, 'webhook for another repository ignored');
      return reply.code(202).send({ ignored: true });
    }
    const action = typeof payload.action === 'string' ? payload.action : null;
    const inserted = await opts.db
      .insert(webhookDeliveries)
      .values({ id, event, action, payload, status: event === 'ping' ? 'done' : 'pending' })
      .onConflictDoNothing()
      .returning({ id: webhookDeliveries.id });
    if (inserted.length === 0) return reply.code(200).send({ duplicate: true });
    if (event !== 'ping') opts.onEnqueued?.();
    return reply.code(202).send({ queued: true });
  });
}
