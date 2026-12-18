// The Hub's own health, for the status panel: GET /api/status. When GitHub
// was last read, the webhooks received and failed, the quota left, the
// reporters, and the last Discord and push deliveries.

import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { Db } from '../db/client.js';
import { agentReporters, pushSubscriptions, syncMeta, users, webhookDeliveries } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';

export interface StatusOptions {
  db: Db;
  /** How the Hub reads GitHub: `app`, `token` or `none`. */
  access: string;
  startedAt: string;
  /** Minutes between reconciles: later than twice that is a warning. */
  reconcileMinutes?: number;
  now?: () => Date;
}

type Delivery = { lastOkAt?: string; lastErrorAt?: string; lastError?: string } | null;

export interface HubStatus {
  health: 'ok' | 'warn' | 'down';
  notes: string[];
  access: string;
  startedAt: string;
  sync: {
    backfillAt: string | null;
    reconcileAt: string | null;
    issuesAt: string | null;
    tasksAt: string | null;
    quota: { remaining: number; at: string } | null;
  };
  webhooks: {
    lastAt: string | null;
    lastEvent: string | null;
    day: { done: number; pending: number; failed: number };
    failures: { event: string; at: string; error: string | null }[];
  };
  reporters: { login: string; machine: string; version: string | null; reportedAt: string }[];
  discord: Delivery;
  push: Delivery & { devices: number };
}

/** The health and its reasons, from the facts. Pure, for the tests. */
export function judge(
  s: Omit<HubStatus, 'health' | 'notes'>,
  now: Date,
  reconcileMinutes: number,
): { health: HubStatus['health']; notes: string[] } {
  const notes: string[] = [];
  let health: HubStatus['health'] = 'ok';
  const warn = (n: string) => {
    notes.push(n);
    if (health === 'ok') health = 'warn';
  };
  const age = (t: string | null) => (t ? (now.getTime() - Date.parse(t)) / 60_000 : Number.POSITIVE_INFINITY);
  if (s.access === 'none') {
    health = 'down';
    notes.push('No GitHub access: no App and no token.');
  } else if (!s.sync.backfillAt) {
    warn('The first fill from GitHub hasn’t finished.');
  } else {
    const last = age(s.sync.reconcileAt ?? s.sync.backfillAt);
    if (last > 6 * reconcileMinutes) {
      health = 'down';
      notes.push(`GitHub hasn’t been read for ${Math.round(last)} minutes.`);
    } else if (last > 2 * reconcileMinutes) warn(`The last read of GitHub was ${Math.round(last)} minutes ago.`);
  }
  if (s.sync.quota && s.sync.quota.remaining < 500)
    warn(`Only ${s.sync.quota.remaining} GitHub points left this hour.`);
  if (s.webhooks.day.failed) warn(`${s.webhooks.day.failed} webhook deliveries failed in the last day.`);
  if (s.webhooks.day.pending > 20) warn(`${s.webhooks.day.pending} webhook deliveries waiting.`);
  const failing = (d: Delivery) => !!d?.lastErrorAt && (!d.lastOkAt || d.lastErrorAt > d.lastOkAt);
  if (failing(s.discord)) warn('The last Discord message failed.');
  if (failing(s.push)) warn(`The last push failed: ${s.push?.lastError ?? 'unknown error'}.`);
  return { health, notes };
}

export async function registerStatus(app: FastifyInstance, o: StatusOptions) {
  const now = o.now ?? (() => new Date());
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };

  app.get('/api/status', { preHandler: [app.requireUser, noStore] }, async (): Promise<HubStatus> => {
    const t = now();
    const metaRows = await o.db
      .select()
      .from(syncMeta)
      .where(inArray(syncMeta.key, ['backfill', 'reconcile', 'issues', 'tasks', 'quota', 'discord', 'push']));
    const meta = (k: string) => metaRows.find((r) => r.key === k)?.value as Record<string, unknown> | undefined;
    const at = (k: string, field = 'at') => (meta(k)?.[field] as string | undefined) ?? null;

    const dayAgo = new Date(t.getTime() - 86_400_000).toISOString();
    const counts = await o.db
      .select({ status: webhookDeliveries.status, n: sql<number>`count(*)`.mapWith(Number) })
      .from(webhookDeliveries)
      .where(gte(webhookDeliveries.receivedAt, dayAgo))
      .groupBy(webhookDeliveries.status);
    const n = (st: string) => counts.find((c) => c.status === st)?.n ?? 0;
    const [last] = await o.db
      .select({ at: webhookDeliveries.receivedAt, event: webhookDeliveries.event })
      .from(webhookDeliveries)
      .orderBy(desc(webhookDeliveries.receivedAt))
      .limit(1);
    const failures = await o.db
      .select({ event: webhookDeliveries.event, at: webhookDeliveries.receivedAt, error: webhookDeliveries.error })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.status, 'failed'), gte(webhookDeliveries.receivedAt, dayAgo)))
      .orderBy(desc(webhookDeliveries.receivedAt))
      .limit(5);

    const reporters = await o.db
      .select({
        login: users.login,
        machine: agentReporters.machine,
        version: agentReporters.version,
        reportedAt: agentReporters.reportedAt,
      })
      .from(agentReporters)
      .innerJoin(users, eq(users.githubId, agentReporters.userId))
      .orderBy(desc(agentReporters.reportedAt));
    const [devices] = await o.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(pushSubscriptions);

    const quota = meta('quota');
    const facts = {
      access: o.access,
      startedAt: o.startedAt,
      sync: {
        backfillAt: at('backfill'),
        reconcileAt: at('reconcile'),
        issuesAt: at('issues'),
        // A read of It's a Plan's (it counts its tasks), not the TASKS.md read a Hub kept before.
        tasksAt: typeof meta('tasks')?.count === 'number' ? at('tasks', 'fetchedAt') : null,
        quota: quota ? { remaining: Number(quota.remaining), at: String(quota.at) } : null,
      },
      webhooks: {
        lastAt: last ? iso(last.at) : null,
        lastEvent: last?.event ?? null,
        day: { done: n('done'), pending: n('pending') + n('processing'), failed: n('failed') },
        // The error's first line: the stack is for the server log, not every member and read token.
        failures: failures.map((f) => ({ event: f.event, at: iso(f.at), error: f.error?.split('\n')[0] || null })),
      },
      reporters: reporters.map((r) => ({ ...r, reportedAt: iso(r.reportedAt) })),
      discord: (meta('discord') as Delivery) ?? null,
      push: { ...((meta('push') as Delivery) ?? {}), devices: devices?.n ?? 0 },
    };
    return { ...judge(facts, t, o.reconcileMinutes ?? 10), ...facts };
  });
}
