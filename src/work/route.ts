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
//                           reporter's Claude hook (the app's or the script's).
// And for the signed-in page:
//   GET /api/agents/lanes?days=1|7|14 → the Agents page's lanes (./lanes.ts):
//                           the team's for the team, one's own for anyone else.
//   GET /api/work/links   → {links: [{machine, session, url}]}: the reader's
//                           own sessions connected to Remote Control (./links.ts).
//   GET /api/work/asks    → {asks}: what the reader's own sessions wait on, which
//                           they may answer from here (./asks.ts);
//   POST /api/work/asks/:id/answer {behavior, message?, answers?} answers one.
//   POST /api/work/machines/forget {machine, login?} → 204: forgets an offline PC
//                           with its tasks and lane (./report.ts): one's own, or,
//                           for a maintainer or a planner, anyone's.
// And for the desktop app's tray, with a `report` token:
//   PUT /api/work/asks {machine, asks} → {answers}: the PC's asks, and the
//                           answers given to them here.

import { and, eq, notInArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { GITHUB_LOGIN, isPlanner, MAINTAINER_ROLE, onTeam } from '../access/access.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { collisionsSeen, users } from '../db/schema.js';
import { reasonsOf } from '../push/reasons.js';
import { collisionKey, sharedOf } from '../widgets/collisions.js';
import type { Snapshot } from '../widgets/model.js';
import type { MyWork } from '../widgets/my-work.js';
import { OFFLINE_MS } from '../widgets/work.js';
import { actAnswer } from './act.js';
import { AskStore, answerBody, asksBody, readAsks } from './asks.js';
import { buildBriefing } from './briefing.js';
import { buildLanes, LANE_DAYS, type LanePrInput, loadSpans } from './lanes.js';
import { loadLinks } from './links.js';
import { forgetMachine, machineName, reportSchema, storeReport } from './report.js';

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
  /** What sessions wait on that their owners may answer here (./asks.ts): this process's own. */
  asks?: AskStore;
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
      const viewer = { login: user.login, roles: user.roles };
      const work = await o.workOf(viewer);
      const theirs = work.items.filter((i) => i.reason === 'collision' && i.collisions?.length);
      const shown = theirs.find((i) => i.key === body.data.key)?.collisions;
      if (!shown) return reply.code(404).send({ error: 'no such collision in your work' });
      // Every shared file, as the server has them, for someone who is shown files: the first 20 alone
      // would make one dropped call it grown, and a new one past them go unseen.
      const full = shown.some((c) => c.pathCount)
        ? (await o.snapshotOf?.(viewer))?.collisions?.filter(
            (x) =>
              x.login.toLowerCase() === user.login.toLowerCase() &&
              collisionKey(x) === body.data.key &&
              shown.some((c) => c.with.toLowerCase() === x.with.toLowerCase()),
          )
        : undefined;
      const seen = { ...sharedOf(full?.length ? full : shown), seenAt: now().toISOString() };
      const login = user.login.toLowerCase();
      await o.db
        .insert(collisionsSeen)
        .values({ login, key: body.data.key, ...seen })
        .onConflictDoUpdate({ target: [collisionsSeen.login, collisionsSeen.key], set: seen });
      // Their marks of collisions gone since: a later one under the same key is news.
      await o.db.delete(collisionsSeen).where(
        and(
          eq(collisionsSeen.login, login),
          notInArray(
            collisionsSeen.key,
            theirs.map((i) => i.key),
          ),
        ),
      );
      o.onReport?.();
      return reply.code(204).send();
    },
  );
  // The Agents page (./lanes.ts): everyone's PCs for the team, one's own for anyone else, with the
  // PRs they see opened and merged on them.
  const lanesQuery = z.object({
    days: z.coerce
      .number()
      .refine((d) => (LANE_DAYS as readonly number[]).includes(d))
      .default(1),
  });
  // The reader's own sessions' Remote Control links (./links.ts): theirs alone, never anyone else's.
  app.get('/api/work/links', { preHandler: app.requireSession }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const user = req.user as SessionUser;
    return { links: await loadLinks(o.db, user.id) };
  });
  // Answering a waiting Claude session from the Hub (./asks.ts): the tray passes its PC's asks with
  // the report token; the owner alone reads and answers them, from the page (never with a token).
  const asks = o.asks ?? new AskStore();
  const fromHere = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  app.put(
    '/api/work/asks',
    { preHandler: app.requireReporter, bodyLimit: 512 * 1024, logLevel: 'warn' },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const parsed = asksBody.safeParse(req.body);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return reply.code(400).send({ error: `${first?.path.join('.') || 'body'}: ${first?.message ?? 'invalid'}` });
      }
      const user = req.user as SessionUser;
      const { asks: list, refused } = readAsks(parsed.data.asks);
      const answers = asks.pass(user.id, parsed.data.machine, list, now().getTime());
      if (!answers) return reply.code(429).send({ error: 'asks on too many PCs at once' });
      return { answers, refused };
    },
  );
  app.get('/api/work/asks', { preHandler: app.requireSession }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const user = req.user as SessionUser;
    return { asks: asks.of(user.id, now().getTime()) };
  });
  app.post('/api/work/asks/:id/answer', { preHandler: [fromHere, app.requireSession] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const id = (req.params as { id: string }).id;
    const body = answerBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'behavior: allow or deny' });
    const user = req.user as SessionUser;
    const r = asks.answer(user.id, id, body.data, now().getTime());
    if (!r.ok) return reply.code(r.code).send({ error: r.error });
    return reply.code(204).send();
  });
  // Forgetting a PC before its two weeks of silence (./report.ts): from the page, never with a token.
  const forgetBody = z.object({ machine: machineName, login: z.string().regex(GITHUB_LOGIN).optional() });
  app.post('/api/work/machines/forget', { preHandler: [fromHere, app.requireSession] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const body = forgetBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'machine: the PC name; login: whose PC' });
    const user = req.user as SessionUser;
    const login = body.data.login ?? user.login;
    const own = login.toLowerCase() === user.login.toLowerCase();
    const anyones = isPlanner(user.roles) || user.roles.includes(MAINTAINER_ROLE);
    if (!own && !anyones)
      return reply.code(403).send({ error: "only a maintainer or a planner can forget someone else's PC" });
    let owners = [user.id];
    if (anyones) {
      // A login can name two accounts here: one renamed keeps its old login until it signs in again,
      // and the Agents page shows the PCs of both under it (./lanes.ts buildLanes). Under their own
      // login too, for a maintainer or a planner; anyone else forgets their own account's alone.
      const rows = await o.db
        .select({ id: users.githubId })
        .from(users)
        .where(sql`lower(${users.login}) = ${login.toLowerCase()}`);
      if (!own && !rows.length) return reply.code(404).send({ error: `no PC of ${login} here` });
      const ids = rows.map((row) => row.id);
      owners = own ? [...new Set([user.id, ...ids])] : ids;
    }
    // Of all these accounts or of none (./report.ts): a PC one of them still reports stays whole.
    const r = await forgetMachine(o.db, owners, body.data.machine, now());
    if (r === 'online')
      return reply.code(409).send({
        error: 'it is still reporting: stop its reporter first, then forget it once it shows offline (20 minutes)',
      });
    if (r === 'unknown') return reply.code(404).send({ error: `no PC named ${body.data.machine} here` });
    req.log.info({ login: user.login, owner: login, machine: body.data.machine }, 'PC forgotten');
    o.onReport?.();
    return reply.code(204).send();
  });
  app.get('/api/agents/lanes', { preHandler: app.requireSession }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = lanesQuery.safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: `days: ${LANE_DAYS.join(', ')}` });
    const user = req.user as SessionUser;
    const team = onTeam(user.roles);
    const at = now();
    const since = new Date(at.getTime() - q.data.days * 86_400_000);
    const [rows, snap] = await Promise.all([
      loadSpans(o.db, since, team ? undefined : user.id),
      o.snapshotOf?.({ login: user.login, roles: user.roles }),
    ]);
    const prs: LanePrInput[] = [
      ...(snap?.prs ?? [])
        .filter((p) => !p.isBot)
        .map((p) => ({
          number: p.number,
          title: p.title,
          author: p.author,
          headRef: p.headRef,
          createdAt: p.createdAt ?? null,
          mergedAt: null,
        })),
      ...(snap?.mergedRecent ?? []).map((p) => ({
        number: p.number,
        title: p.title,
        author: p.author,
        headRef: p.headRef ?? null,
        createdAt: p.createdAt,
        mergedAt: p.mergedAt,
      })),
    ];
    const forgetsAll = isPlanner(user.roles) || user.roles.includes(MAINTAINER_ROLE);
    return { ...buildLanes(rows, prs, { since, now: at, days: q.data.days, team }), forgetsAll, offlineMs: OFFLINE_MS };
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
