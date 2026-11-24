// GET /calendar/<token>.ics: Nextcloud's calendar subscription can't sign
// in, so the long random token in the URL is the key. A wrong one answers
// 404, like a missing page.

import { timingSafeEqual } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/client.js';
import { milestones, releases } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { findRepoId } from '../widgets/snapshot.js';
import { buildCalendar } from './ics.js';

export interface CalendarRouteOptions {
  db: Db;
  token: string;
  repo: { owner: string; name: string };
  publicUrl: string;
  includeNightlies: boolean;
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function registerCalendar(app: FastifyInstance, o: CalendarRouteOptions) {
  if (o.token.length < 32) throw new Error('CALENDAR_TOKEN must be at least 32 characters');
  app.get('/calendar/:file', { logLevel: 'warn' }, async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!file.endsWith('.ics') || !same(file.slice(0, -4), o.token))
      return reply.code(404).send({ error: 'not found' });
    const repoId = await findRepoId(o.db, o.repo.owner, o.repo.name);
    const ms = repoId ? await o.db.select().from(milestones).where(eq(milestones.repoId, repoId)) : [];
    const rels = repoId
      ? await o.db
          .select()
          .from(releases)
          .where(eq(releases.repoId, repoId))
          .orderBy(desc(releases.publishedAt))
          .limit(200)
      : [];
    const body = buildCalendar(
      ms.map((m) => ({ ...m, dueOn: iso(m.dueOn), updatedAt: iso(m.updatedAt) })),
      rels.filter((r) => !r.draft).map((r) => ({ ...r, publishedAt: iso(r.publishedAt), updatedAt: iso(r.updatedAt) })),
      {
        host: new URL(o.publicUrl).hostname,
        name: `${o.repo.name} (Aurora Hub)`,
        includeNightlies: o.includeNightlies,
        hubUrl: o.publicUrl,
      },
    );
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('cache-control', 'no-cache').send(body);
  });
}
