// The reporters' endpoints, for `report` tokens:
//   GET /api/work/repo    → {owner, name}: the repository whose checkout the
//                           reporter may report (it checks its remotes)
//   PUT /api/work/report  → the worktrees of one PC (src/work/report.ts);
//                           the Work in progress widget recomputes.

import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { reportSchema, storeReport } from './report.js';

export interface WorkRouteOptions {
  db: Db;
  /** The Hub's repository (hub.config.yaml `repo`). */
  repo: { owner: string; name: string };
  /** Recomputes the widgets after a report. */
  onReport?: () => void;
  now?: () => Date;
}

export async function registerWork(app: FastifyInstance, o: WorkRouteOptions) {
  const now = o.now ?? (() => new Date());
  app.get('/api/work/repo', { preHandler: app.requireReporter, logLevel: 'warn' }, async () => ({
    owner: o.repo.owner,
    name: o.repo.name,
  }));
  // The body limit holds 100 tasks at their longest, each with 20 sessions (~360 KB).
  app.put(
    '/api/work/report',
    { preHandler: app.requireReporter, bodyLimit: 512 * 1024, logLevel: 'warn' },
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
}
