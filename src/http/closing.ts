// The planners' closing queue (#183; src/qa/closing.ts, src/widgets/closing.ts):
//
//   GET  /api/plan/closing                                the QAs' Passes waiting for a planner
//   POST /api/plan/closing/:n/accept     {note?}           closes the issue (Done for a closed one)
//   POST /api/plan/closing/:n/send-back  {to, text}        `retest` (the QA's To test) or `back` (to the dev)
//
// For the planners only, with `writes.issues` on: an Accept is the App's
// close after the QA's report, or after the planner's note posted as them; a
// send-back posts why as them (their leave to comment as them), then does
// what a Fail does for `back`. Posting is the page's only (a session, the
// Hub's exact Origin), as the issue panel's.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPlanner } from '../access/access.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { draftProblems, MAX_COMMENT } from '../domain/draft-check.js';
import { withoutMarkers } from '../domain/qa-runs.js';
import { acceptPass, loadClosing, type Seen, sendBack } from '../qa/closing.js';
import { buildClosing, type ClosingItem, type ClosingModel, waitsForPlanner } from '../widgets/closing.js';
import type { SnapshotClosing } from '../widgets/model.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';

export interface ClosingOptions {
  db: Db;
  repo: { owner: string; name: string };
  widgets: WidgetService;
  /** `writes.issues` (the close, the comments) and `writes.status` (the board), and the worker to wake. */
  writes: { issues: boolean; status: boolean; queued?: () => void };
  /** Whether `userId` lets the Hub comment as them (src/auth/user-grants.ts); null: the Hub keeps no one's. */
  granted: ((userId: number) => Promise<boolean>) | null;
  publicUrl: string;
}

/**
 * What the page may do: `off` with `writes.issues` off; `grant` until they let the Hub comment as
 * them (a note, a send-back); `none` when the Hub keeps no one's leave: Accept alone.
 */
export type ClosingPosting = 'on' | 'grant' | 'none' | 'off';

export interface ClosingAnswer extends ClosingModel {
  posting: ClosingPosting;
  /** `writes.status`: the board moves with an answer. */
  board: boolean;
}

export const SEND_BACK = ['retest', 'back'] as const;

export async function registerClosing(app: FastifyInstance, o: ClosingOptions) {
  const origin = new URL(o.publicUrl).origin;
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };

  /** Read fresh, not from the snapshot: a planner's answer shows at once, and Accept checks what is true now. */
  const rows = async (): Promise<SnapshotClosing[]> => {
    const id = await repo();
    return id == null ? [] : loadClosing(o.db, id);
  };
  const postingOf = async (userId: number): Promise<ClosingPosting> => {
    if (!o.writes.issues) return 'off';
    if (!o.granted) return 'none';
    return (await o.granted(userId)) ? 'on' : 'grant';
  };

  const planner = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner((req.user as SessionUser).roles))
      return reply.code(403).send({ error: 'only a planner has the closing queue' });
  };

  app.get('/api/plan/closing', { preHandler: [app.requireUser, planner, noStore] }, async (req) => {
    const model = buildClosing({ closing: await rows(), computedAt: new Date().toISOString() }, o.writes.status);
    const answer: ClosingAnswer = {
      ...model,
      posting: await postingOf((req.user as SessionUser).id),
      board: o.writes.status,
    };
    return answer;
  });

  /** The checks both answers share: the page's Origin, the switch, the Pass still waiting. */
  const waiting = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ row: SnapshotClosing; item: ClosingItem; seen: Seen; user: SessionUser } | null> => {
    if (req.headers.origin !== origin) {
      reply.code(403).send({ error: 'cross-origin request refused' });
      return null;
    }
    const n = Number((req.params as { n: string }).n);
    if (!Number.isSafeInteger(n) || n < 1 || n >= 1e9) {
      reply.code(400).send({ error: 'not an issue number' });
      return null;
    }
    if (!o.writes.issues) {
      reply.code(403).send({ error: 'this Hub writes nothing on issues (writes.issues)', code: 'off' });
      return null;
    }
    const all = await rows();
    const row = all.find((r) => r.number === n && waitsForPlanner(r));
    const item = buildClosing({ closing: row ? [row] : [], computedAt: new Date().toISOString() }, o.writes.status)
      .items[0];
    if (!row || !item) {
      reply.code(409).send({ error: `#${n} is not waiting in the closing queue`, code: 'gone' });
      return null;
    }
    const seen: Seen =
      (row.closing === 'accepted' || row.closing === 'back') && row.closingWrite !== null
        ? { closing: row.closing, write: row.closingWrite }
        : { closing: null };
    return { row, item, seen, user: req.user as SessionUser };
  };

  /** A planner's words, as the panel takes a comment: no marker of the Hub's, the draft check passed. */
  const words = (raw: unknown, reply: FastifyReply, required: boolean): string | null | undefined => {
    if (raw != null && typeof raw !== 'string') {
      reply.code(400).send({ error: 'text is a string' });
      return undefined;
    }
    const text = withoutMarkers(raw ?? '');
    if (!text) {
      if (required) {
        reply.code(400).send({ error: 'say why first' });
        return undefined;
      }
      return null;
    }
    if (text.length > MAX_COMMENT) {
      reply.code(400).send({ error: `at most ${MAX_COMMENT} characters` });
      return undefined;
    }
    const problems = draftProblems(text);
    if (problems.length) {
      reply.code(422).send({ error: 'take out what the draft check found', problems });
      return undefined;
    }
    return text;
  };

  const done = (reply: FastifyReply) => {
    o.writes.queued?.();
    // The Control room's card, and the QA's To test after a Retest.
    o.widgets.schedule();
    return reply.code(202).send({ queued: true });
  };
  const taken = (reply: FastifyReply, n: number) =>
    reply.code(409).send({ error: `another planner answered #${n} first`, code: 'gone' });

  const changes = { preHandler: [app.requireSession, planner, noStore] };

  app.post('/api/plan/closing/:n/accept', changes, async (req, reply) => {
    const w = await waiting(req, reply);
    if (!w) return reply;
    if (w.item.accept.blocked) return reply.code(409).send({ error: w.item.accept.blocked, code: 'blocked' });
    const note = words((req.body as { note?: unknown } | null)?.note, reply, false);
    if (note === undefined) return reply;
    if (!note && w.item.needsNote)
      return reply
        .code(409)
        .send({ error: 'add a note: the close follows a comment the Hub posted, and the QA’s was not', code: 'note' });
    if (note && (await postingOf(w.user.id)) !== 'on')
      return reply.code(403).send({ error: 'let the Hub comment as you first (Settings)', code: 'grant' });
    const ok = await acceptPass(o.db, {
      run: w.row.run,
      reportWrite: w.row.reportWrite,
      issue: w.row.number,
      by: w.user.login,
      note,
      plan: w.item.accept,
      board: o.writes.status,
      seen: w.seen,
    });
    return ok ? done(reply) : taken(reply, w.row.number);
  });

  app.post('/api/plan/closing/:n/send-back', changes, async (req, reply) => {
    const w = await waiting(req, reply);
    if (!w) return reply;
    const body = (req.body ?? {}) as { to?: unknown; text?: unknown };
    if (!(SEND_BACK as readonly unknown[]).includes(body.to))
      return reply.code(400).send({ error: `to is one of ${SEND_BACK.join(', ')}` });
    const text = words(body.text, reply, true);
    if (!text) return reply;
    if ((await postingOf(w.user.id)) !== 'on')
      return reply.code(403).send({ error: 'let the Hub comment as you first (Settings)', code: 'grant' });
    const ok = await sendBack(o.db, {
      run: w.row.run,
      issue: w.row.number,
      by: w.user.login,
      to: body.to as (typeof SEND_BACK)[number],
      text,
      fail: w.item.back,
      board: o.writes.status,
      seen: w.seen,
    });
    return ok ? done(reply) : taken(reply, w.row.number);
  });
}
