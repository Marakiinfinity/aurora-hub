// Entry point: config, database (migrations on start), Redis, the webhook
// worker and the HTTP server, in one process.

import pino from 'pino';
import { loadConfig } from './config/config.js';
import { openDb } from './db/client.js';
import { buildServer } from './http/server.js';
import { openRedis } from './redis.js';
import { QueueWorker } from './worker/queue.js';

const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const config = loadConfig();
const { db, close: closeDb } = await openDb(config.databaseUrl);
log.info('database migrated');
const bus = openRedis(config.redisUrl);

const worker = new QueueWorker(
  db,
  // Step 6 recomputes PR state and widgets here, then publishes widget:<id>.
  (p) => log.debug({ delivery: p.id, event: p.event, prs: p.prs }, 'delivery processed'),
  (msg, err) => log.error({ err }, msg),
);
const app = await buildServer({
  db,
  bus,
  webhookSecret: config.github.webhookSecret,
  onEnqueued: () => worker.wake(),
  logger: log,
});

worker.start();
await app.listen({ host: '0.0.0.0', port: config.port });

async function shutdown(signal: string) {
  log.info(`${signal}: shutting down`);
  await app.close();
  await worker.stop();
  await bus.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
