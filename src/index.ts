// Entry point: config, database (migrations on start), Redis, the webhook
// worker, the GitHub sync jobs and the HTTP server, in one process.

import pino from 'pino';
import { githubOAuth } from './auth/github-oauth.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import { teamMembership } from './auth/team.js';
import { loadConfig } from './config/config.js';
import { openDb } from './db/client.js';
import { type AppClient, createAppClient } from './github/client.js';
import { buildServer } from './http/server.js';
import { openRedis } from './redis.js';
import { recomputePrStates } from './state/pr-state-store.js';
import { backfill, getMeta, reconcile, redeliverFailed, type SyncContext, SyncJobs } from './sync/sync.js';
import { QueueWorker } from './worker/queue.js';

const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const config = loadConfig();
const { db, close: closeDb } = await openDb(config.databaseUrl);
log.info('database migrated');
const bus = openRedis(config.redisUrl);

// Step 6 recomputes widgets here and publishes widget:<id> on Redis.
const onPrsChanged = (repoId: number, numbers: number[]) => log.debug({ repoId, numbers }, 'prs changed');

const worker = new QueueWorker(
  db,
  async (p) => {
    // What the webhook carried counts at once; the GraphQL refresh completes it.
    if (p.repoId && p.prs.length) {
      await recomputePrStates(db, p.repoId, config.hiddenLabels, p.prs);
      await onPrsChanged(p.repoId, p.prs);
    }
  },
  (msg, err) => log.error({ err }, msg),
);

let gh: AppClient | null = null;
let jobs: SyncJobs | null = null;
if (config.github.appId && config.github.privateKey) {
  gh = await createAppClient({
    appId: config.github.appId,
    privateKey: config.github.privateKey,
    owner: config.repo.owner,
    repo: config.repo.name,
  });
  const ctx: SyncContext = {
    db,
    gh,
    owner: config.repo.owner,
    name: config.repo.name,
    hiddenLabels: config.hiddenLabels,
    onPrsChanged,
    log: (msg, extra) => log.info({ extra }, msg),
  };
  jobs = new SyncJobs(ctx);
  const appClient = gh;
  // In the background: the webhook endpoint answers from the first second.
  void (async () => {
    try {
      // First start: the full backfill. A restart: catch up on what changed while down.
      if (!(await getMeta(db, 'backfill'))) await backfill(ctx);
      else await reconcile(ctx);
      if (process.env.REDELIVER_ON_START !== 'false') await redeliverFailed(db, appClient, 24, ctx.log);
    } catch (err) {
      log.error({ err }, 'start-up sync failed; the reconcile will retry');
    }
    jobs?.start();
  })();
} else {
  log.warn('GITHUB_APP_ID or the App private key is missing: no backfill, refresh or reconcile');
}

const app = await buildServer({
  db,
  bus,
  webhookSecret: config.github.webhookSecret,
  onEnqueued: () => worker.wake(),
  logger: log,
  auth: {
    publicUrl: config.publicUrl,
    org: config.signIn.org,
    team: config.signIn.team,
    sessionSecret: config.sessionSecret,
    oauth:
      config.github.clientId && config.github.clientSecret
        ? githubOAuth({ clientId: config.github.clientId, clientSecret: config.github.clientSecret })
        : null,
    isMember: gh ? teamMembership(gh, config.signIn.org, config.signIn.team) : null,
  },
});
if (!config.github.clientId || !config.github.clientSecret || !config.sessionSecret || !gh) {
  log.warn('sign-in is off: it needs the App, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and SESSION_SECRET');
}
const purge = () => purgeExpiredSessions(db, new Date()).catch((err) => log.error({ err }, 'session purge failed'));
void purge();
const purgeTimer = setInterval(purge, 86_400_000);
purgeTimer.unref();

worker.start();
await app.listen({ host: '0.0.0.0', port: config.port });

async function shutdown(signal: string) {
  log.info(`${signal}: shutting down`);
  jobs?.stop();
  clearInterval(purgeTimer);
  await app.close();
  await worker.stop();
  await bus.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
