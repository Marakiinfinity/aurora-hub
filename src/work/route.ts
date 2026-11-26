// The reporters' endpoint: a `report` token sends the Aurora worktrees of
// one PC (src/work/report.ts), and the Work in progress widget recomputes.

import type { FastifyInstance } from 'fastify';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { reportSchema, storeReport } from './report.js';

export interface WorkRouteOptions {
  db: Db;
  /** Recomputes the widgets after a report. */
  onReport?: () => void;
  now?: () => Date;
}

export async function registerWork(app: FastifyInstance, o: WorkRouteOptions) {
  const now = o.now ?? (() => new Date());
  app.put(
    '/api/work/report',
    { preHandler: app.requireReporter, bodyLimit: 256 * 1024, logLevel: 'warn' },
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
