// The person, epic and milestone pages' data (src/widgets/pages.ts):
//
//   GET /api/people/:login       their work by stage, epics, agents, merges
//   GET /api/issues/:number      one issue: its column, Priority, people, epic and its PRs (closing or Refs)
//   GET /api/epics/:number       an epic's sub-issues by board column, with their PRs
//   GET /api/milestones/:number  a milestone's issues the same way, and its epics
//   GET /api/qa                  the issues given to a QA, and what each QA has done
//   GET /api/releases?count=     the newest stable releases and the PRs merged in each (&brief=1: counts only)
//
// The latest snapshot holds the open PRs and issues; these read what it
// doesn't: an epic's or a milestone's closed issues, someone's merges, and
// the QA issues done. Each holds only what the reader's access shows
// (src/access/): the snapshot as it scopes it, and the rows read here
// checked one by one.

import { and, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fixesGiven, givenToTest } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, milestones, pullRequests, releases, users } from '../db/schema.js';
import { withClaims } from '../domain/contribute.js';
import { prTests } from '../domain/pr-description.js';
import { QA_LABEL } from '../domain/qa.js';
import { iso } from '../state/pr-state-store.js';
import { type BenchFix, buildBench } from '../widgets/bench.js';
import { isEpic } from '../widgets/epics.js';
import {
  buildEpic,
  buildIssueDetail,
  buildMilestone,
  buildPerson,
  type IssueActions,
  type PageIssueRow,
  withoutPriorities,
} from '../widgets/pages.js';
import { buildQa } from '../widgets/qa.js';
import { buildReleases, RELEASES_SHOWN, type ReleasePr, readBackTo } from '../widgets/releases.js';
import type { Viewer, WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { type ViewAs, viewerOf } from './viewer.js';

export interface PagesOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  /** The sign-in teams' members and logins with their roles now: a person's hats (a maintainer's moves). */
  teamMembers?: () => Promise<TeamMember[]>;
  /** The planners' View as (src/http/viewer.ts). */
  viewAs?: ViewAs;
  /** What the reader may write on an issue from the Hub (src/http/issue-writes.ts). */
  issueActions?: (user: SessionUser, issue: IssueRow) => Promise<IssueActions | null>;
}

/** A GitHub login: letters, digits and single hyphens, at most 39. */
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** Someone's merges shown at most. */
const MERGED_LIMIT = 10;
/** How far back the Test bench reads merged fixes: one older than that is in every build. */
const FIX_DAYS = 120;
/** An epic's or a milestone's issues read at most: far more than any has. */
const ISSUES_LIMIT = 2000;
/** The releases one read of the Releases page asks for at most. */
const RELEASES_MAX = 200;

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
        labels: pullRequests.labels,
        // A label of an issue it closes or refers to shows it too (src/access/access.ts).
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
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
    const { snap, v } = await o.widgets.view(viewerOf(req));
    // Their roles, as the Team page has them: GitHub's answer now, else as they last signed in.
    const member = ((await o.teamMembers?.().catch(() => [])) ?? []).find(
      (m) => m.login.toLowerCase() === login.toLowerCase(),
    );
    const [user] = member
      ? [member]
      : await o.db
          .select({ roles: users.roles })
          .from(users)
          .where(sql`lower(${users.login}) = ${login.toLowerCase()}`)
          .limit(1);
    const person = buildPerson(
      login,
      snap,
      merged
        .filter(
          (m) =>
            m.at &&
            v.pr({
              number: m.number,
              author: login,
              labels: m.labels,
              closesIssues: m.closesIssues,
              refsIssues: m.refsIssues,
            }),
        )
        .map(({ labels: _, closesIssues: _c, refsIssues: _r, ...m }) => ({ ...m, at: iso(m.at as string) })),
      new Date(snap.computedAt),
      user?.roles ?? [],
    );
    // Their areas and what they placed: theirs and the planners' to see, nobody else's.
    const own = viewerOf(req).login.toLowerCase() === login.toLowerCase();
    return own || v.access.from === 'planner' ? person : { ...person, myWork: withoutPriorities(person.myWork) };
  });

  // The Releases page: what each stable release brought (src/widgets/releases.ts). `brief`: the
  // counts without the rows, for Pulse's tile.
  const releasesFor = async (viewer: Viewer, query: unknown) => {
    const q = query as { count?: string; brief?: string };
    const asked = Number(q.count);
    const count = Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, RELEASES_MAX) : RELEASES_SHOWN;
    const id = await repo();
    if (id == null) return buildReleases([], [], count);
    const rels = (
      await o.db
        .select({
          tag: releases.tag,
          name: releases.name,
          url: releases.url,
          prerelease: releases.prerelease,
          publishedAt: releases.publishedAt,
        })
        .from(releases)
        .where(
          and(
            eq(releases.repoId, id),
            eq(releases.draft, false),
            eq(releases.prerelease, false),
            isNotNull(releases.publishedAt),
          ),
        )
    ).map((r) => ({ ...r, publishedAt: r.publishedAt ? iso(r.publishedAt) : null }));
    const back = readBackTo(rels, count);
    const rows = await o.db
      .select({
        number: pullRequests.number,
        title: pullRequests.title,
        url: pullRequests.url,
        author: pullRequests.authorLogin,
        authorType: pullRequests.authorType,
        mergedBy: pullRequests.mergedBy,
        mergedAt: pullRequests.mergedAt,
        labels: pullRequests.labels,
        // A label of an issue it closes or refers to shows it too (src/access/access.ts).
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
      })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, id),
          eq(pullRequests.state, 'merged'),
          isNotNull(pullRequests.mergedAt),
          back ? gte(pullRequests.mergedAt, back) : undefined,
        ),
      );
    const { v } = await o.widgets.view(viewer);
    const merged = rows
      .filter((p) => !isBot({ bots: o.bots }, p.author, p.authorType) && v.pr(p))
      .map(
        (p): ReleasePr => ({
          number: p.number,
          title: p.title,
          url: p.url,
          author: p.author,
          mergedBy: p.mergedBy,
          mergedAt: iso(p.mergedAt as string),
        }),
      );
    const model = buildReleases(rels, merged, count);
    return q.brief === '1'
      ? {
          ...model,
          unreleased: { ...model.unreleased, prs: [] },
          releases: model.releases.map((r) => ({ ...r, prs: [] })),
        }
      : model;
  };
  app.get('/api/releases', guarded, (req) => releasesFor(viewerOf(req), req.query));
  // A planner's View as: the releases as the person's access shows them (src/http/viewer.ts).
  app.get('/api/plan/as/:login/releases', guarded, async (req, reply) => {
    const as = await o.viewAs?.(req);
    if (!as) return reply.code(404).send({ error: 'no View as here' });
    if ('status' in as) return reply.code(as.status).send({ error: as.error });
    return releasesFor(as.viewer, req.query);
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
    const { snap, v } = await o.widgets.view(viewerOf(req));
    if (!epic || !isEpic(epic) || !human(epic) || !v.issue(epic))
      return reply.code(404).send({ error: `no epic #${n}` });
    const subs = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, epic.repoId), eq(issues.parentNumber, n)))
      .limit(ISSUES_LIMIT);
    const shown = subs.filter((i) => human(i) && v.issue(i));
    // A claim counts as the assignment, as in the widgets (src/domain/contribute.ts); an epic is never offered.
    return buildEpic(pageRow(epic), withClaims(shown, snap.claims ?? []).map(pageRow), snap, new Date(snap.computedAt));
  });

  app.get('/api/issues/:number', guarded, async (req, reply) => {
    const n = number((req.params as { number: string }).number);
    if (n == null) return reply.code(400).send({ error: 'not an issue number' });
    const id = await repo();
    const [row] =
      id == null
        ? []
        : await o.db
            .select()
            .from(issues)
            .where(and(eq(issues.repoId, id), eq(issues.number, n)));
    const { snap, v } = await o.widgets.view(viewerOf(req));
    // A claim counts as the assignment, here as everywhere (src/domain/contribute.ts).
    const [i] = row ? withClaims([row], snap.claims ?? []) : [];
    // Not theirs to see, or a bot's: as if there were none.
    if (!i || !human(i) || !v.issue(i)) return reply.code(404).send({ error: `no issue #${n}` });
    const closing = await o.db
      .select({
        number: pullRequests.number,
        title: pullRequests.title,
        url: pullRequests.url,
        author: pullRequests.authorLogin,
        authorType: pullRequests.authorType,
        labels: pullRequests.labels,
        // A label of an issue it closes or refers to shows it too (src/access/access.ts).
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
        at: pullRequests.mergedAt,
      })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, i.repoId),
          eq(pullRequests.state, 'merged'),
          or(
            sql`${pullRequests.closesIssues} @> ${JSON.stringify([n])}::jsonb`,
            sql`${pullRequests.refsIssues} @> ${JSON.stringify([n])}::jsonb`,
          ),
        ),
      )
      // The latest: what a QA tests next.
      .orderBy(desc(pullRequests.mergedAt))
      .limit(MERGED_LIMIT);
    const [m] =
      i.milestoneNumber == null
        ? []
        : await o.db
            .select({ title: milestones.title })
            .from(milestones)
            .where(and(eq(milestones.repoId, i.repoId), eq(milestones.number, i.milestoneNumber)));
    const claim = (snap.claims ?? []).find((c) => c.number === n);
    // What the signed-in reader may write on it (null for a token's read: the page only writes).
    const github =
      req.user && req.authVia === 'session' && o.issueActions ? await o.issueActions(req.user, row as IssueRow) : null;
    const detail = buildIssueDetail(
      {
        number: i.number,
        title: i.title,
        url: i.url,
        state: i.state,
        stateReason: i.stateReason,
        author: i.authorLogin,
        status: i.boardStatus,
        type: i.issueType,
        priority: i.priority,
        labels: i.labels,
        assignees: i.assignees,
        claimedBy: claim && !row?.assignees.length ? claim.login : null,
        // Their QA field only where their QA work shows, as on the board.
        qa: v.qa(i) ? i.qa : null,
        createdAt: i.createdAt ? iso(i.createdAt) : null,
        updatedAt: iso(i.updatedAt),
        closedAt: i.closedAt ? iso(i.closedAt) : null,
        parentNumber: i.parentNumber,
        milestoneNumber: i.milestoneNumber,
        subTotal: i.subTotal,
        subDone: i.subDone,
      },
      snap,
      closing
        // Bots' left out, as from every list of PRs.
        .filter(
          (p) =>
            p.at &&
            !isBot({ bots: o.bots }, p.author, p.authorType) &&
            v.pr({
              number: p.number,
              author: p.author,
              labels: p.labels,
              closesIssues: p.closesIssues,
              refsIssues: p.refsIssues,
            }),
        )
        .map((p) => ({ number: p.number, title: p.title, url: p.url, at: iso(p.at as string) })),
      m?.title ?? null,
      new Date(snap.computedAt),
    );
    return { ...detail, github };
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
    const { snap, v } = await o.widgets.view(viewerOf(req));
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
      withClaims(
        rows.filter((i) => human(i) && v.issue(i)),
        snap.claims ?? [],
      ).map(pageRow),
      snap,
      new Date(snap.computedAt),
    );
  });
  // The QA page and the Test bench, as `viewer` sees them: theirs, or someone's a planner views as.
  const qaFor = async (viewer: Viewer, reply: FastifyReply) => {
    const { snap, v, full } = await o.widgets.view(viewer);
    if (v.access.qa === 'none') return reply.code(403).send({ error: 'QA work is not in your access' });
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
    // The Test bench's fixes: the PRs closing or referring to an issue given to them, whatever their PR level, and
    // only as the bench shows them (src/access/access.ts fixesGiven). Open ones from the snapshot,
    // merged ones from the last FIX_DAYS.
    const given = givenToTest(viewer.login, snap.board);
    const cutoff = new Date(Date.parse(snap.computedAt) - FIX_DAYS * 86_400_000).toISOString();
    const read =
      id == null || !given.size
        ? []
        : await o.db
            .select({
              number: pullRequests.number,
              title: pullRequests.title,
              url: pullRequests.url,
              author: pullRequests.authorLogin,
              authorType: pullRequests.authorType,
              closesIssues: pullRequests.closesIssues,
              refsIssues: pullRequests.refsIssues,
              mergedAt: pullRequests.mergedAt,
              createdAt: pullRequests.createdAt,
            })
            .from(pullRequests)
            .where(
              and(
                eq(pullRequests.repoId, id),
                eq(pullRequests.state, 'merged'),
                sql`${pullRequests.mergedAt} >= ${cutoff}`,
                or(
                  sql`jsonb_array_length(${pullRequests.closesIssues}) > 0`,
                  sql`jsonb_array_length(${pullRequests.refsIssues}) > 0`,
                ),
              ),
            );
    const found = [
      ...read
        .filter((p) => p.mergedAt && !isBot({ bots: o.bots }, p.author, p.authorType))
        .map((p) => ({
          number: p.number,
          title: p.title,
          url: p.url,
          mergedAt: iso(p.mergedAt as string),
          createdAt: p.createdAt ? iso(p.createdAt) : null,
          closesIssues: p.closesIssues ?? [],
          refsIssues: p.refsIssues ?? [],
        })),
      ...full.prs
        .filter((p) => !p.isBot)
        .map((p) => ({
          number: p.number,
          title: p.title,
          url: p.url,
          mergedAt: null,
          createdAt: p.createdAt ?? null,
          closesIssues: p.closesIssues,
          refsIssues: p.refsIssues ?? [],
        })),
    ].filter((f) => fixesGiven(f, given));
    // Their How to test, for those given alone: written for the testers, so shown whatever the
    // reader's PR level (the owner's choice; src/access/access.ts fixesGiven). Read once filtered:
    // the window holds many more PRs than are given to one QA.
    const merged = found.filter((f) => f.mergedAt).map((f) => f.number);
    const bodies = new Map<number, string | null>(
      full.prs.filter((p) => !p.isBot).map((p) => [p.number, p.body ?? null] as const),
    );
    if (id != null && merged.length)
      for (const r of await o.db
        .select({ number: pullRequests.number, body: pullRequests.body })
        .from(pullRequests)
        .where(and(eq(pullRequests.repoId, id), inArray(pullRequests.number, merged))))
        bodies.set(r.number, r.body);
    const fixes: BenchFix[] = found.map((f) => ({ ...f, ...prTests(bodies.get(f.number)) }));
    // The builds that may carry them: the snapshot keeps the latest 20 releases only, so read
    // back to the oldest fix, and the latest stable however old.
    const oldest = fixes.reduce<string | null>((m, f) => (f.mergedAt && (!m || f.mergedAt < m) ? f.mergedAt : m), null);
    const back =
      id == null
        ? []
        : await o.db
            .select()
            .from(releases)
            .where(
              and(
                eq(releases.repoId, id),
                eq(releases.draft, false),
                isNotNull(releases.publishedAt),
                oldest
                  ? or(sql`${releases.publishedAt} > ${oldest}`, eq(releases.prerelease, false))
                  : eq(releases.prerelease, false),
              ),
            )
            .orderBy(desc(releases.publishedAt));
    const rels = new Map(snap.releases.map((r) => [r.id, r]));
    for (const r of back)
      if (!rels.has(r.id))
        rels.set(r.id, {
          id: r.id,
          tag: r.tag,
          name: r.name,
          prerelease: r.prerelease,
          url: r.url,
          publishedAt: iso(r.publishedAt),
          updatedAt: iso(r.updatedAt),
          assets: r.assets,
        });
    const page = buildQa(
      // Only theirs, for a QA who sees their own.
      rows
        .filter((i) => v.qa(i))
        .map((i) => ({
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
    return { ...page, bench: buildBench(viewer.login, snap, fixes, [...rels.values()], new Date(snap.computedAt)) };
  };
  app.get('/api/qa', guarded, (req, reply) => qaFor(viewerOf(req), reply));
  // A planner's View as: the person's Test bench, read only (src/http/viewer.ts).
  app.get('/api/plan/as/:login/qa', guarded, async (req, reply) => {
    const as = await o.viewAs?.(req);
    if (!as) return reply.code(404).send({ error: 'no View as here' });
    if ('status' in as) return reply.code(as.status).send({ error: as.error });
    return qaFor(as.viewer, reply);
  });
}
