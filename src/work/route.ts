// The reporters' endpoints, for `report` tokens:
//   GET /api/work/repo    → {owner, name}: the repository whose checkout the
//                           reporter may report (it checks its remotes)
//   PUT /api/work/report  → the worktrees of one PC (src/work/report.ts);
//                           the Work in progress widget recomputes.
//   GET /api/work/act     → {act, notices}: the Act now count and, for the
//                           reasons they chose, opaque ids to notify of
//                           (./act.ts): the desktop app's tray.
//   GET /api/work/briefing?machine= → {at, tasks: [{name, lines}]}: where each
//                           task of that PC stands (./briefing.ts), for the
//                           desktop app's Claude hook.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { reasonsOf } from '../push/reasons.js';
import type { Snapshot } from '../widgets/model.js';
import type { MyWork } from '../widgets/my-work.js';
import { actAnswer } from './act.js';
import { buildBriefing } from './briefing.js';
import { machineName, reportSchema, storeReport } from './report.js';

export interface WorkRouteOptions {
  db: Db;
  /** The Hub's repository (hub.config.yaml `repo`). */
  repo: { owner: string; name: string };
  /** Recomputes the widgets after a report. */
  onReport?: () => void;
  now?: () => Date;
  /** The person's work, as their access scopes it: for the tray (GET /api/work/act). */
  workOf?: (viewer: { login: string; roles: string[] }) => Promise<MyWork>;
  /** The server's secret the tray's ids are keyed with: an id names nothing to whoever lacks it. */
  idSecret?: string;
  /** The snapshot as the person's access scopes it: their tasks and the PRs they see (GET /api/work/briefing). */
  snapshotOf?: (viewer: { login: string; roles: string[] }) => Promise<Snapshot>;
}

export async function registerWork(app: FastifyInstance, o: WorkRouteOptions) {
  const now = o.now ?? (() => new Date());
  app.get('/api/work/repo', { preHandler: app.requireReporter, logLevel: 'warn' }, async () => ({
    owner: o.repo.owner,
    name: o.repo.name,
  }));
  // The body limit holds 100 tasks at their longest, each with 20 sessions (~360 KB), and the
  // desktop app's 3,000 changed paths a report at their longest (~1 MB).
  app.put(
    '/api/work/report',
    { preHandler: app.requireReporter, bodyLimit: 2 * 1024 * 1024, logLevel: 'warn' },
    async (req, reply) => {
      const parsed = reportSchema.safeParse(req.body);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return reply.code(400).send({ error: `${first?.path.join('.') || 'body'}: ${first?.message ?? 'invalid'}` });
      }
      const user = req.user as SessionUser;
      const stored = await storeReport(o.db, user.id, parsed.data, now());
      o.onReport?.();
      return { ok: true, tasks: stored };
    },
  );
  app.get('/api/work/act', { preHandler: app.requireReporter, logLevel: 'warn' }, async (req, reply) => {
    if (!o.workOf || !o.idSecret) return reply.code(404).send({ error: 'no work here' });
    reply.header('cache-control', 'no-store');
    const user = req.user as SessionUser;
    const [work, [row]] = await Promise.all([
      o.workOf({ login: user.login, roles: user.roles }),
      o.db.select({ r: users.pushReasons }).from(users).where(eq(users.githubId, user.id)),
    ]);
    return actAnswer(user.login, work, reasonsOf(row?.r), o.idSecret);
  });
  app.get('/api/work/briefing', { preHandler: app.requireReporter, logLevel: 'warn' }, async (req, reply) => {
    if (!o.workOf || !o.snapshotOf) return reply.code(404).send({ error: 'no work here' });
    // Cleaned as the report's: a name cut or with a control character matches its tasks.
    const machine = machineName.safeParse((req.query as { machine?: unknown }).machine);
    if (!machine.success) return reply.code(400).send({ error: 'machine: the PC name the reports use' });
    reply.header('cache-control', 'no-store');
    const user = req.user as SessionUser;
    const viewer = { login: user.login, roles: user.roles };
    const [work, snap] = await Promise.all([o.workOf(viewer), o.snapshotOf(viewer)]);
    return buildBriefing(work, snap, user.login, machine.data);
  });
}
