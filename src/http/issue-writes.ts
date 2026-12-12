// Comment, close and reopen from the issue panel (#101, PR 6), with
// `writes.issues` on: queued for the write path (src/issues/store.ts), as
// the person with their leave to comment as them (src/auth/user-grants.ts).
//
//   POST /api/issues/:n/comments {text}                     anyone who sees the issue
//   POST /api/issues/:n/close   {text, reason, duplicateOf?} planners and maintainers
//   POST /api/issues/:n/reopen  {text}                      planners and maintainers
//   POST /api/issues/:n/draft   {kind, text, reason?, duplicateOf?}  an agent's draft of one of these
//   POST /api/issues/:n/draft/discard                        drops it
//   POST /api/issues/:n/qa      {qa: login | null}             planners: the issue's QA (writes.status)
//
// Posting is the page's only (a session, the Hub's exact Origin): an agent
// drafts, with its person's read token or MCP sign-in, and its human posts
// (#101). A comment the draft check refuses (src/domain/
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
import { type DraftKind, draftFrom } from '../domain/drafts.js';
import { hasQaLabel } from '../domain/qa.js';
import { withoutMarkers } from '../domain/qa-runs.js';
import { CLOSE_REASONS, type CloseReason } from '../github/writes.js';
import { draftOn, dropDraft, saveDraft } from '../issues/drafts.js';
import { pendingQa, pendingQas, queueClose, queueQa, queueReopen, queueReply } from '../issues/store.js';
import { isEpic } from '../widgets/epics.js';
import type { IssueActions, QaPick } from '../widgets/pages.js';
import type { QaAssign } from '../widgets/qa.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { viewerOf } from './viewer.js';

export interface IssueWritesOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  /**
   * `writes.issues` and `writes.status` (the board's Done and Todo with a close or a reopen, and a
   * planner's QA), and the worker to wake.
   */
  writes: { issues: boolean; status: boolean; queued?: () => void };
  /** The board's QA field's options (src/github/board-qa.ts): none, no QA picker. */
  qaOptions?: () => Promise<string[]>;
  /** Whether `userId` lets the Hub comment as them (src/auth/user-grants.ts); null: the Hub keeps no one's. */
  granted: ((userId: number) => Promise<boolean>) | null;
  publicUrl: string;
}

type IssueRow = typeof issues.$inferSelect;

const may = (roles: readonly string[]) => isPlanner(roles) || roles.includes(MAINTAINER_ROLE);

/** The drafts the issue panel posts: a report is the test page's. */
const PANEL_KINDS: readonly DraftKind[] = ['comment', 'close', 'reopen'];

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

  /** What `user`'s role and the issue allow, their leave to comment as them aside: a draft needs no more. */
  async function rightsOf(user: Pick<SessionUser, 'roles'>, issue: IssueRow) {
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
      close: mayClose && issue.state === 'open' && noClose === null,
      reopen: mayClose && issue.state === 'closed',
      noClose,
    };
  }

  /** What `user` may write on `issue` from the Hub, and their agent's draft waiting; null when the Hub writes nothing on issues. */
  async function actionsFor(user: SessionUser, issue: IssueRow): Promise<IssueActions | null> {
    if (!o.writes.issues || !o.granted) return null;
    const draft = await draftOn(o.db, user.login, issue.number, PANEL_KINDS);
    if (!(await o.granted(user.id)))
      return { comment: false, close: false, reopen: false, needs: 'grant', noClose: null, draft };
    return { comment: true, needs: null, ...(await rightsOf(user, issue)), draft };
  }

  /**
   * A planner's QA picker on `issue` (the owner's choice: planners only, with `writes.status`); null
   * when they may not name one, or the issue isn't on the board, whose QA field it sets.
   */
  async function qaPickFor(user: Pick<SessionUser, 'roles'>, issue: IssueRow): Promise<QaPick | null> {
    if (!o.writes.status || !o.qaOptions || !isPlanner(user.roles) || issue.boardStatus === null) return null;
    // None read (the board's field missing, or GitHub not answering): no picker with nothing to pick.
    const options = await o.qaOptions();
    if (!options.length) return null;
    const pending = await pendingQa(o.db, issue.number);
    return { options, ...(pending ? { pending: pending.to } : {}) };
  }

  /** The QA page's picker on its rows with no QA named, for a planner; null otherwise. */
  async function qaAssignFor(user: Pick<SessionUser, 'roles'>): Promise<QaAssign | null> {
    if (!o.writes.status || !o.qaOptions || !isPlanner(user.roles)) return null;
    const options = await o.qaOptions();
    if (!options.length) return null;
    return { options, pending: Object.fromEntries(await pendingQas(o.db)) };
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
      // Their draft's Today item, gone with it.
      o.widgets.schedule();
      return reply.code(202).send({ queued: true });
    };

    // Agents' drafts (#101, PR 10): an agent drafts with its person's read token or MCP sign-in, and its
    // person posts it from the panel, or discards it. A session's comes from the Hub's page only.
    const sameOriginForSession = async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.authVia !== 'token' && req.headers.origin !== origin)
        return reply.code(403).send({ error: 'cross-origin request refused' });
    };
    const drafting = { preHandler: [app.requireUser, sameOriginForSession] };
    const numberOf = (req: FastifyRequest) => {
      const n = Number((req.params as { number: string }).number);
      return Number.isSafeInteger(n) && n > 0 && n < 1e9 ? n : null;
    };

    app.post('/api/issues/:number/draft', drafting, async (req, reply) => {
      const number = numberOf(req);
      if (!number) return reply.code(400).send({ error: 'not an issue number' });
      if (!o.writes.issues || !o.granted)
        return reply.code(403).send({ error: 'this Hub writes nothing on issues (writes.issues)', code: 'off' });
      const issue = await visible(req, number);
      if (!issue) return reply.code(404).send({ error: `no issue #${number}` });
      const d = draftFrom(req.body, PANEL_KINDS);
      if ('error' in d)
        return reply.code(400).send({
          error: `${d.error}${(req.body as { kind?: unknown })?.kind === 'report' ? ': a report is drafted on the test (/api/qa/test/:number/run/draft)' : ''}`,
        });
      const user = req.user as SessionUser;
      // What their person may post: a close or a reopen is a planner's or a maintainer's, on an issue that allows it.
      if (d.kind === 'close' || d.kind === 'reopen') {
        const r = await rightsOf(user, issue);
        if (!r[d.kind])
          return reply.code(r.noClose && d.kind === 'close' ? 409 : 403).send({
            error:
              d.kind === 'close' && r.noClose
                ? r.noClose
                : issue.state === (d.kind === 'close' ? 'closed' : 'open')
                  ? `already ${d.kind === 'close' ? 'closed' : 'open'}`
                  : `planners and maintainers ${d.kind}`,
          });
        if (d.duplicateOf !== null) {
          const [target] = await o.db
            .select({ n: issues.number })
            .from(issues)
            .where(and(eq(issues.repoId, issue.repoId), eq(issues.number, d.duplicateOf)));
          if (!target || d.duplicateOf === number)
            return reply.code(400).send({ error: `no issue #${d.duplicateOf} here to be a duplicate of` });
        }
      }
      const problems = draftProblems(d.text);
      if (problems.length) return reply.code(422).send({ error: 'take out what the draft check found', problems });
      const draft = await saveDraft(o.db, user.login, number, d, req.authVia === 'token' ? 'agent' : 'page');
      o.widgets.schedule();
      return reply.code(201).send({ issue: number, draft });
    });

    // Theirs, whatever its kind: the person (or their agent) takes it back.
    app.post('/api/issues/:number/draft/discard', drafting, async (req, reply) => {
      const number = numberOf(req);
      if (!number) return reply.code(400).send({ error: 'not an issue number' });
      if (!(await dropDraft(o.db, (req.user as SessionUser).login, number)))
        return reply.code(404).send({ error: `no draft of yours on #${number}` });
      o.widgets.schedule();
      return { issue: number, discarded: true };
    });

    // A planner names the issue's QA, or takes it off (null): the board's QA field and its label.
    app.post('/api/issues/:number/qa', { preHandler: app.requireSession }, async (req, reply) => {
      if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
      const number = numberOf(req);
      if (!number) return reply.code(400).send({ error: 'not an issue number' });
      const user = req.user as SessionUser;
      if (!isPlanner(user.roles)) return reply.code(403).send({ error: 'planners name an issue’s QA' });
      if (!o.writes.status || !o.qaOptions)
        return reply.code(403).send({ error: 'this Hub moves nothing on the board (writes.status)', code: 'off' });
      const issue = await visible(req, number);
      if (!issue) return reply.code(404).send({ error: `no issue #${number}` });
      if (issue.boardStatus === null)
        return reply.code(409).send({ error: 'not on the board: its QA field is the board’s' });
      const asked = (req.body as { qa?: unknown } | null)?.qa;
      if (asked !== null && typeof asked !== 'string')
        return reply.code(400).send({ error: 'qa is a login from the board’s QA field, or null' });
      let to: string | null = null;
      if (asked !== null) {
        // As the board spells it: its option's name.
        to = (await o.qaOptions()).find((q) => q.toLowerCase() === asked.toLowerCase()) ?? null;
        if (!to) return reply.code(400).send({ error: `the board’s QA field has no option for ${asked}` });
      }
      const pending = await pendingQa(o.db, number);
      const from = pending ? pending.to : issue.qa;
      const sameQa = to === null ? from === null : from !== null && from.toLowerCase() === to.toLowerCase();
      // Named already, labelled too: nothing to write. Named without the label: the label is what's left.
      if (sameQa && (pending || hasQaLabel(issue.labels) === (to !== null)))
        return reply.code(409).send({ error: to ? `${to} is its QA already` : 'it has no QA' });
      await queueQa(o.db, number, user.login, to, from);
      o.writes.queued?.();
      return reply.code(202).send({ queued: true });
    });

    app.post('/api/issues/:number/comments', { preHandler: app.requireSession }, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      await queueReply(o.db, g.issue.number, g.login, g.text);
      await dropDraft(o.db, g.login, g.issue.number, ['comment']);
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
      await dropDraft(o.db, g.login, g.issue.number, ['close']);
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
      await dropDraft(o.db, g.login, g.issue.number, ['reopen']);
      return done(reply);
    });
  }

  return { actionsFor, qaPickFor, qaAssignFor, register };
}
