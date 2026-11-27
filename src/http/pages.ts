// The person, epic and milestone pages' data (src/widgets/pages.ts):
//
//   GET /api/people/:login       their PRs with where each stands, reviews, issues, agents, merges
//   GET /api/epics/:number       an epic's sub-issues by board column, with the PRs closing them
//   GET /api/milestones/:number  a milestone's issues the same way, and its epics
//   GET /api/qa                  the issues given to a QA, and what each QA has done
//
// The latest snapshot holds the open PRs and issues; these read what it
// doesn't: an epic's or a milestone's closed issues, someone's merges, and
// the QA issues done.

import { and, desc, eq, isNotNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, milestones, pullRequests } from '../db/schema.js';
import { QA_LABEL } from '../domain/qa.js';
import { iso } from '../state/pr-state-store.js';
import { isEpic } from '../widgets/epics.js';
import { buildEpic, buildMilestone, buildPerson, type PageIssueRow } from '../widgets/pages.js';
import { buildQa } from '../widgets/qa.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';

export interface PagesOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
}

/** A GitHub login: letters, digits and single hyphens, at most 39. */
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** Someone's merges shown at most. */
const MERGED_LIMIT = 10;
/** An epic's or a milestone's issues read at most: far more than any has. */
const ISSUES_LIMIT = 2000;

const number = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

type IssueRow = typeof issues.$inferSelect;
const pageRow = (i: IssueRow): PageIssueRow => ({
  number: i.number,
  title: i.title,
  url: i.url,
  state: i.state,
  assignees: i.assignees,
  labels: i.labels,
  boardStatus: i.boardStatus,
  issueType: i.issueType,
  subTotal: i.subTotal,
  subDone: i.subDone,
  updatedAt: iso(i.updatedAt),
  closedAt: i.closedAt ? iso(i.closedAt) : null,
});

export async function registerPages(app: FastifyInstance, o: PagesOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const guarded = { preHandler: [app.requireUser, noStore] };
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  const human = (i: IssueRow) => !isBot({ bots: o.bots }, i.authorLogin, i.authorType);

  app.get('/api/people/:login', guarded, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const merged = await o.db
      .select({
        number: pullRequests.number,
        title: pullRequests.title,
        url: pullRequests.url,
        at: pullRequests.mergedAt,
      })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, id),
          eq(pullRequests.state, 'merged'),
          sql`lower(${pullRequests.authorLogin}) = ${login.toLowerCase()}`,
        ),
      )
      .orderBy(desc(pullRequests.mergedAt))
      .limit(MERGED_LIMIT);
    const snap = await o.widgets.current();
    return buildPerson(
      login,
      snap,
      merged.filter((m) => m.at).map((m) => ({ ...m, at: iso(m.at as string) })),
      new Date(snap.computedAt),
    );
  });

  app.get('/api/epics/:number', guarded, async (req, reply) => {
    const n = number((req.params as { number: string }).number);
    if (n == null) return reply.code(400).send({ error: 'not an issue number' });
    const id = await repo();
    const [epic] =
      id == null
        ? []
        : await o.db
            .select()
            .from(issues)
            .where(and(eq(issues.repoId, id), eq(issues.number, n)));
    if (!epic || !isEpic(epic) || !human(epic)) return reply.code(404).send({ error: `no epic #${n}` });
    const subs = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, epic.repoId), eq(issues.parentNumber, n)))
      .limit(ISSUES_LIMIT);
    const snap = await o.widgets.current();
    return buildEpic(pageRow(epic), subs.filter(human).map(pageRow), snap, new Date(snap.computedAt));
  });

  app.get('/api/milestones/:number', guarded, async (req, reply) => {
    const n = number((req.params as { number: string }).number);
    if (n == null) return reply.code(400).send({ error: 'not a milestone number' });
    const id = await repo();
    const [m] =
      id == null
        ? []
        : await o.db
            .select()
            .from(milestones)
            .where(and(eq(milestones.repoId, id), eq(milestones.number, n)));
    if (!m) return reply.code(404).send({ error: `no milestone #${n}` });
    const rows = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, m.repoId), eq(issues.milestoneNumber, n)))
      .limit(ISSUES_LIMIT);
    const snap = await o.widgets.current();
    return buildMilestone(
      {
        number: m.number,
        title: m.title,
        // Stored from a payload without one: GitHub's address is known anyway.
        url: m.url ?? `https://github.com/${o.repo.owner}/${o.repo.name}/milestone/${m.number}`,
        state: m.state,
        dueOn: m.dueOn ? iso(m.dueOn) : null,
        openIssues: m.openIssues,
        closedIssues: m.closedIssues,
      },
      rows.filter(human).map(pageRow),
      snap,
      new Date(snap.computedAt),
    );
  });
  app.get('/api/qa', guarded, async () => {
    const id = await repo();
    const rows =
      id == null
        ? []
        : await o.db
            .select()
            .from(issues)
            .where(
              and(
                eq(issues.repoId, id),
                // Labels compare as GitHub does, whatever the case; buildQa checks again.
                or(
                  isNotNull(issues.qa),
                  sql`exists (select 1 from jsonb_array_elements_text(${issues.labels}) l where lower(l) = ${QA_LABEL})`,
                ),
              ),
            )
            // A QA's login spelled as their latest issue has it, the same each time.
            .orderBy(desc(issues.updatedAt), issues.number);
    return buildQa(
      rows.map((i) => ({
        number: i.number,
        title: i.title,
        url: i.url,
        state: i.state,
        stateReason: i.stateReason,
        boardStatus: i.boardStatus,
        qa: i.qa,
        assignees: i.assignees,
        labels: i.labels,
        updatedAt: iso(i.updatedAt),
        closedAt: i.closedAt ? iso(i.closedAt) : null,
      })),
      new Date(),
    );
  });
}
