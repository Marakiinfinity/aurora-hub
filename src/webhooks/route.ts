// POST /api/github/webhook: verify, dedupe, enqueue, answer fast. The work
// itself happens in the queue worker (src/worker/queue.ts).

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/client.js';
import { webhookDeliveries } from '../db/schema.js';
import { verifySignature } from './signature.js';

export interface WebhookRouteOptions {
  db: Db;
  secret: string;
  /** Called after a new delivery is stored, to wake the worker. */
  onEnqueued?: () => void;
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
