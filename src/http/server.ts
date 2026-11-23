import { sql } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { type AuthOptions, registerAuth } from '../auth/routes.js';
import type { Db } from '../db/client.js';
import { webhookRoute } from '../webhooks/route.js';

export interface ServerDeps {
  db: Db;
  webhookSecret: string;
  /** Redis; health reports it when given. */
  bus?: { ping(): Promise<unknown> };
  onEnqueued?: () => void;
  /** A pino logger; none in tests. */
  logger?: FastifyBaseLogger;
  /** Sign-in; without it every protected route refuses. */
  auth?: Omit<AuthOptions, 'db'>;
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = deps.logger
    ? Fastify({ loggerInstance: deps.logger, trustProxy: true })
    : Fastify({ logger: false, trustProxy: true });

  // Docker polls it every 30 s: keep it out of the info log.
  app.get('/healthz', { logLevel: 'warn' }, async (_req, reply) => {
    const checks: Record<string, string> = {};
    try {
      await deps.db.execute(sql`select 1`);
      checks.db = 'ok';
    } catch (e) {
      checks.db = (e as Error).message;
    }
    if (deps.bus) {
      try {
        await deps.bus.ping();
        checks.redis = 'ok';
      } catch (e) {
        checks.redis = (e as Error).message;
      }
    }
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply.code(ok ? 200 : 503).send({ ok, checks });
  });

  // Encapsulated: its raw-body parser applies to the webhook route only.
  await registerAuth(app, {
    db: deps.db,
    publicUrl: 'http://localhost:8080',
    org: '',
    team: '',
    sessionSecret: null,
    oauth: null,
    isMember: null,
    ...deps.auth,
  });

  await app.register(webhookRoute, { db: deps.db, secret: deps.webhookSecret, onEnqueued: deps.onEnqueued });

  return app;
}
