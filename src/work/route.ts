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

import { eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { collisionsSeen, users } from '../db/schema.js';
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
  /** The Hub's address: a write from a page elsewhere is refused. */
  publicUrl?: string;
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
  // A collision marked seen (src/widgets/collisions.ts): what it holds now, as their Today shows it, so
  // that it leaves Act now until it grows. The person's own, from the page: never a report token's.
  const origin = new URL(o.publicUrl ?? 'http://localhost:8080').origin;
  const seenBody = z.object({ key: z.string().min(1).max(300) });
  app.put(
    '/api/work/collisions/seen',
    {
      preHandler: [
        async (req, reply) => {
          if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
        },
        app.requireSession,
      ],
    },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      if (!o.workOf) return reply.code(404).send({ error: 'no work here' });
      const body = seenBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'key: a collision item of yours' });
      const user = req.user as SessionUser;
      const work = await o.workOf({ login: user.login, roles: user.roles });
      const c = work.items.find((i) => i.key === body.data.key && i.reason === 'collision')?.collision;
      if (!c) return reply.code(404).send({ error: 'no such collision in your work' });
      const seen = {
        issues: c.issues,
        prs: c.prs,
        paths: c.paths,
        pathCount: c.pathCount,
        seenAt: now().toISOString(),
      };
      await o.db
        .insert(collisionsSeen)
        .values({ login: user.login.toLowerCase(), key: body.data.key, ...seen })
        .onConflictDoUpdate({ target: [collisionsSeen.login, collisionsSeen.key], set: seen });
      // What the seen ones were once their collision is gone: forgotten after a month.
      await o.db
        .delete(collisionsSeen)
        .where(lt(collisionsSeen.seenAt, new Date(now().getTime() - 30 * 86_400_000).toISOString()));
      o.onReport?.();
      return reply.code(204).send();
    },
  );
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
