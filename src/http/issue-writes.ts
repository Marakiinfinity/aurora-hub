// Comment, close and reopen from the issue panel (#101, PR 6), with
// `writes.issues` on: queued for the write path (src/issues/store.ts), as
// the person with their leave to comment as them (src/auth/user-grants.ts).
//
//   POST /api/issues/:n/comments {text}                     anyone who sees the issue
//   POST /api/issues/:n/close   {text, reason, duplicateOf?} planners and maintainers
//   POST /api/issues/:n/reopen  {text}                      planners and maintainers
//
// The page only (a session, the Hub's exact Origin): an agent drafts, its
// human posts (#101). A comment the draft check refuses (src/domain/
// draft-check.ts) is a 422 that says what to take out. What each person may
// do on an issue is given with it (`github` in GET /api/issues/:n).

import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPlanner, MAINTAINER_ROLE } from '../access/access.js';
import type { SessionUser } from '../auth/sessions.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests } from '../db/schema.js';
import { withClaims } from '../domain/contribute.js';
import { draftProblems, MAX_COMMENT } from '../domain/draft-check.js';
import { withoutMarkers } from '../domain/qa-runs.js';
import { CLOSE_REASONS, type CloseReason } from '../github/writes.js';
import { queueClose, queueReopen, queueReply } from '../issues/store.js';
import { isEpic } from '../widgets/epics.js';
import type { IssueActions } from '../widgets/pages.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { viewerOf } from './viewer.js';

export interface IssueWritesOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  /** `writes.issues` and `writes.status` (the board's Done and Todo with a close or a reopen), and the worker to wake. */
  writes: { issues: boolean; status: boolean; queued?: () => void };
  /** Whether `userId` lets the Hub comment as them (src/auth/user-grants.ts); null: the Hub keeps no one's. */
  granted: ((userId: number) => Promise<boolean>) | null;
  publicUrl: string;
}

type IssueRow = typeof issues.$inferSelect;

const may = (roles: readonly string[]) => isPlanner(roles) || roles.includes(MAINTAINER_ROLE);

export function issueWrites(o: IssueWritesOptions) {
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));

  /** An open PR closing or referring to the issue: closing it now would be ahead of the fix. */
  async function namedByOpenPr(number: number): Promise<number | null> {
    const id = await repo();
    if (id == null) return null;
    const [pr] = await o.db
      .select({ n: pullRequests.number })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, id),
          eq(pullRequests.state, 'open'),
          sql`(${pullRequests.closesIssues} @> ${JSON.stringify([number])}::jsonb or ${pullRequests.refsIssues} @> ${JSON.stringify([number])}::jsonb)`,
        ),
      )
      .limit(1);
    return pr?.n ?? null;
  }

  /** What `user` may write on `issue` from the Hub; null when the Hub writes nothing on issues. */
  async function actionsFor(user: SessionUser, issue: IssueRow): Promise<IssueActions | null> {
    if (!o.writes.issues || !o.granted) return null;
    if (!(await o.granted(user.id)))
      return { comment: false, close: false, reopen: false, needs: 'grant', noClose: null };
    const mayClose = may(user.roles);
    let noClose: string | null = null;
    if (mayClose && issue.state === 'open') {
      const pr = await namedByOpenPr(issue.number);
      // Not the PR's number: the reader's access may not show it.
      noClose = isEpic(issue)
        ? 'an epic is closed by its sub-issues'
        : pr !== null
          ? 'an open PR names it, and its merge closes it'
          : null;
    }
    return {
      comment: true,
      close: mayClose && issue.state === 'open' && noClose === null,
      reopen: mayClose && issue.state === 'closed',
      needs: null,
      noClose,
    };
  }

  /** The issue `req`'s reader may see, as GET /api/issues/:n shows it; null otherwise. */
  async function visible(req: FastifyRequest, number: number): Promise<IssueRow | null> {
    const id = await repo();
    if (id == null) return null;
    const [row] = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, id), eq(issues.number, number)));
    if (!row || isBot({ bots: o.bots }, row.authorLogin, row.authorType)) return null;
    const { snap, v } = await o.widgets.view(viewerOf(req));
    const [shown] = withClaims([row], snap.claims ?? []);
    return shown && v.issue(shown) ? row : null;
  }

  async function register(app: FastifyInstance) {
    const origin = new URL(o.publicUrl).origin;
    /** The checks every write from the panel shares; the issue, its actions and the text when they pass. */
    const gate = async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.headers.origin !== origin) {
        reply.code(403).send({ error: 'cross-origin request refused' });
        return null;
      }
      const number = Number((req.params as { number: string }).number);
      if (!Number.isSafeInteger(number) || number < 1) {
        reply.code(400).send({ error: 'not an issue number' });
        return null;
      }
      const issue = await visible(req, number);
      if (!issue) {
        reply.code(404).send({ error: `no issue #${number}` });
        return null;
      }
      const actions = await actionsFor(req.user as SessionUser, issue);
      if (!actions) {
        reply.code(403).send({ error: 'this Hub writes nothing on issues (writes.issues)' });
        return null;
      }
      if (actions.needs === 'grant') {
        reply.code(403).send({ error: 'let the Hub comment as you first (Settings)', code: 'grant' });
        return null;
      }
      const body = (req.body ?? {}) as { text?: unknown };
      // A marker of the Hub's is its own to add: none in a person's words (a QA report's verdict, #101).
      const text = typeof body.text === 'string' ? withoutMarkers(body.text) : '';
      if (!text) {
        reply.code(400).send({ error: 'write the comment first' });
        return null;
      }
      if (text.length > MAX_COMMENT) {
        reply.code(400).send({ error: `at most ${MAX_COMMENT} characters` });
        return null;
      }
      const problems = draftProblems(text);
      if (problems.length) {
        reply.code(422).send({ error: 'take out what the draft check found', problems });
        return null;
      }
      return { issue, actions, text, login: (req.user as SessionUser).login };
    };
    const done = (reply: FastifyReply) => {
      o.writes.queued?.();
      return reply.code(202).send({ queued: true });
    };

    app.post('/api/issues/:number/comments', { preHandler: app.requireSession }, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      await queueReply(o.db, g.issue.number, g.login, g.text);
      return done(reply);
    });

    app.post('/api/issues/:number/close', { preHandler: app.requireSession }, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      if (!g.actions.close)
        return reply.code(g.actions.noClose ? 409 : 403).send({
          error:
            g.actions.noClose ?? (g.issue.state === 'closed' ? 'already closed' : 'planners and maintainers close'),
        });
      const body = req.body as { reason?: unknown; duplicateOf?: unknown };
      if (!(CLOSE_REASONS as readonly unknown[]).includes(body.reason))
        return reply.code(400).send({ error: `reason is one of ${CLOSE_REASONS.join(', ')}` });
      const reason = body.reason as CloseReason;
      let duplicateOf: number | null = null;
      if (reason === 'duplicate') {
        duplicateOf = Number(body.duplicateOf);
        if (!Number.isSafeInteger(duplicateOf) || duplicateOf < 1 || duplicateOf === g.issue.number)
          return reply.code(400).send({ error: 'a duplicate names the issue it repeats' });
        // An issue of this repository the Hub has: otherwise the summary would be posted, then the close fail.
        const [target] = await o.db
          .select({ n: issues.number })
          .from(issues)
          .where(and(eq(issues.repoId, g.issue.repoId), eq(issues.number, duplicateOf)));
        if (!target) return reply.code(400).send({ error: `no issue #${duplicateOf} here to be a duplicate of` });
      }
      await queueClose(o.db, g.issue.number, g.login, g.text, { reason, duplicateOf, board: o.writes.status });
      return done(reply);
    });

    app.post('/api/issues/:number/reopen', { preHandler: app.requireSession }, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      if (!g.actions.reopen)
        return reply
          .code(403)
          .send({ error: g.issue.state === 'open' ? 'already open' : 'planners and maintainers reopen' });
      await queueReopen(o.db, g.issue.number, g.login, g.text, o.writes.status);
      return done(reply);
    });
  }

  return { actionsFor, register };
}
