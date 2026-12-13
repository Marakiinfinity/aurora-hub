// The person, epic and milestone pages' data (src/widgets/pages.ts):
//
//   GET /api/people/:login       their work by stage, epics, agents, merges
//   GET /api/issues/:number      one issue: its column, Priority, people, epic and its PRs (closing or Refs)
//   GET /api/epics/:number       an epic's sub-issues by board column, with their PRs, and which the reader may claim
//   GET /api/milestones/:number  a milestone's issues the same way, and its epics
//   GET /api/qa                  the issues given to a QA, and what each QA has done
//   GET /api/releases?count=     the newest stable releases and the PRs merged in each (&brief=1: counts only)
//   GET /api/showcase?count=     the same releases told in words a user reads (src/widgets/showcase.ts)
//   GET /api/showcase/todo       the editors' to-do count, for the sidebar (none for a reader)
//
// The latest snapshot holds the open PRs and issues; these read what it
// doesn't: an epic's or a milestone's closed issues, someone's merges, and
// the QA issues done. Each holds only what the reader's access shows
// (src/access/): the snapshot as it scopes it, and the rows read here
// checked one by one.

import { and, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { epicOpenIn } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { featureIdeas, ideaVotes, issues, milestones, pullRequests, releases, users } from '../db/schema.js';
import { withClaims } from '../domain/contribute.js';
import { QA_LABEL } from '../domain/qa.js';
import { progressOf } from '../domain/qa-runs.js';
import { openRunsOf, reportedBy } from '../qa/runs.js';
import { loadDrafts } from '../showcase/drafter.js';
import { loadPlans } from '../showcase/plans.js';
import { loadCommunityHighlights, loadEntries, loadMarks, loadRoadmap, loadWorks } from '../showcase/store.js';
import { iso } from '../state/pr-state-store.js';
import { buildBench } from '../widgets/bench.js';
import { isEpic } from '../widgets/epics.js';
import { buildMyPrs } from '../widgets/my-prs.js';
import {
  buildEpic,
  buildIssueDetail,
  buildMilestone,
  buildPerson,
  type IssueActions,
  type PageIssueRow,
  type QaPick,
  withoutPriorities,
} from '../widgets/pages.js';
import { buildQa, type QaAssign } from '../widgets/qa.js';
import { buildReleases, RELEASES_SHOWN, type ReleasePr, readBackTo } from '../widgets/releases.js';
import { buildReviews } from '../widgets/reviews.js';
import type { Viewer, WidgetService } from '../widgets/service.js';
import { buildShowcase, canEditShowcase, canHighlightShowcase } from '../widgets/showcase.js';
import { findRepoId } from '../widgets/snapshot.js';
import { benchInputs, withClosedToTest } from './bench-data.js';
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
  /**
   * Whether the reader may claim an issue nobody holds, and so start it on one of their PCs
   * (src/http/take.ts): the panel's Claim, as the claim itself decides.
   */
  mayTake?: (user: SessionUser, n: number) => Promise<boolean>;
  /** A planner's QA picker on an issue (src/http/issue-writes.ts). */
  qaPick?: (user: SessionUser, issue: IssueRow) => Promise<QaPick | null>;
  /** A planner's QA picker on the QA page (src/http/issue-writes.ts). */
  qaAssign?: (user: SessionUser) => Promise<QaAssign | null>;
  /**
   * Whether the Showcase drafts its entries: off (no key), the drafts kept
   * aren't shown, as nothing keeps them up to date with their PRs.
   */
  showcaseDrafts?: boolean;
  /** Whether the Hub drafts test steps for a QA (src/qa/steps-drafter.ts): the bench offers them. */
  stepsDrafting?: boolean;
}

/** A GitHub login: letters, digits and single hyphens, at most 39. */
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** Someone's merges shown at most. */
const MERGED_LIMIT = 10;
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

/** The releases the Showcase page reads first (web/src/Showcase.tsx `FIRST`). */
const SHOWCASE_FIRST = 10;

/** The Feature ideas that became an issue, by issue: their title and score (votes up less down). */
async function ideasByIssue(db: Db) {
  const rows = await db
    .select({
      id: featureIdeas.id,
      title: featureIdeas.title,
      issue: featureIdeas.issueNumber,
      score: sql<number>`coalesce(sum(${ideaVotes.value}), 0)::int`,
    })
    .from(featureIdeas)
    .leftJoin(ideaVotes, eq(ideaVotes.ideaId, featureIdeas.id))
    .where(isNotNull(featureIdeas.issueNumber))
    .groupBy(featureIdeas.id)
    // Two ideas of one issue: the first proposed.
    .orderBy(desc(featureIdeas.id));
  return new Map(rows.map((r) => [r.issue as number, { id: r.id, title: r.title, score: r.score }] as const));
}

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
      // Every merged PR, whatever the reader's access (the owner's choice): what a release brought is
      // everyone's to read. The Hub's PR panel still follows it: the rest open on GitHub.
      .filter((p) => !isBot({ bots: o.bots }, p.author, p.authorType))
      .map(
        (p): ReleasePr => ({
          number: p.number,
          title: p.title,
          url: p.url,
          author: p.author,
          mergedBy: p.mergedBy,
          mergedAt: iso(p.mergedAt as string),
          ...(v.pr(p) ? {} : { githubOnly: true as const }),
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
  // The Showcase (#146): everyone reads it; the planners and the community managers get what
  // waits to be written and what is left out too, and write it (src/http/showcase.ts); the
  // planners, the devs and the maintainers highlight for the community managers.
  const showcaseFor = async (viewer: Viewer, count: string | undefined) => {
    const canEdit = canEditShowcase(viewer.roles);
    const canHighlight = canHighlightShowcase(viewer.roles);
    const [rels, entries, marks, drafts, plans, roadmap, forCommunity, works, ideas] = await Promise.all([
      releasesFor(viewer, { count }),
      loadEntries(o.db),
      loadMarks(o.db),
      // The drafts are the editors' to accept: never read for anyone else.
      canEdit && o.showcaseDrafts ? loadDrafts(o.db) : undefined,
      loadPlans(o.db),
      loadRoadmap(o.db),
      // The highlights are the editors' to read, and the highlighters': never for anyone else.
      canEdit || canHighlight ? loadCommunityHighlights(o.db) : undefined,
      loadWorks(o.db),
      ideasByIssue(o.db),
    ]);
    const id = await repo();
    // The PRs read: their descriptions (the auto entries' blurbs) and the issues they name (the roadmap's,
    // the Feature ideas'), In the works' too.
    const numbers = [...new Set([...rels.unreleased.prs, ...rels.releases.flatMap((r) => r.prs)].map((p) => p.number))];
    const working = works.map((w) => w.pr);
    const all = [...new Set([...numbers, ...working])];
    const read =
      id == null || !all.length
        ? []
        : await o.db
            .select({
              number: pullRequests.number,
              body: pullRequests.body,
              closes: pullRequests.closesIssues,
              refs: pullRequests.refsIssues,
              state: pullRequests.state,
              url: pullRequests.url,
              author: pullRequests.authorLogin,
              labels: pullRequests.labels,
            })
            .from(pullRequests)
            .where(and(eq(pullRequests.repoId, id), inArray(pullRequests.number, all)));
    const onIt = roadmap.map((r) => r.issue);
    // The roadmap's issues, and those a merged PR names, whenever it merged: shipped.
    const [issueRows, naming] =
      id == null || !onIt.length
        ? [[], []]
        : await Promise.all([
            o.db
              .select()
              .from(issues)
              .where(and(eq(issues.repoId, id), inArray(issues.number, onIt))),
            o.db
              .select({ closes: pullRequests.closesIssues, refs: pullRequests.refsIssues })
              .from(pullRequests)
              .where(
                and(
                  eq(pullRequests.repoId, id),
                  eq(pullRequests.state, 'merged'),
                  or(
                    ...onIt.flatMap((n) => [
                      sql`${pullRequests.closesIssues} @> ${JSON.stringify([n])}::jsonb`,
                      sql`${pullRequests.refsIssues} @> ${JSON.stringify([n])}::jsonb`,
                    ]),
                  ),
                ),
              ),
          ]);
    const { v } = await o.widgets.view(viewer);
    const shipped = new Set(naming.flatMap((p) => [...p.closes, ...p.refs]).filter((n) => onIt.includes(n)));
    return buildShowcase({
      releases: rels,
      entries,
      marks,
      bodies: new Map(read.map((r) => [r.number, r.body] as const)),
      drafts,
      plans,
      canEdit,
      drafting: !!o.showcaseDrafts,
      roadmap,
      // An issue the reader's access hides keeps its words on the roadmap, not its address.
      issues: new Map(
        issueRows.map((i) => [
          i.number,
          { state: i.state, boardStatus: i.boardStatus, url: human(i) && v.issue(i) ? i.url : null },
        ]),
      ),
      shipped,
      names: new Map(read.map((r) => [r.number, [...r.closes, ...r.refs]] as const)),
      forCommunity,
      canHighlight,
      works,
      // A PR the reader's access hides keeps its words In the works, not its address.
      worksPrs: new Map(
        read
          .filter((r) => working.includes(r.number))
          .map((r) => [
            r.number,
            {
              state: r.state,
              url: v.pr({
                number: r.number,
                author: r.author,
                labels: r.labels,
                closesIssues: r.closes,
                refsIssues: r.refs,
              })
                ? r.url
                : null,
            },
          ]),
      ),
      ideas,
    });
  };
  app.get('/api/showcase', guarded, (req) => showcaseFor(viewerOf(req), (req.query as { count?: string }).count));
  // The sidebar's count on the Showcase: what its to-do lists. The releases the page reads first: a roadmap
  // item is shared by a PR in what is read, so the count and the page's To do agree.
  app.get('/api/showcase/todo', guarded, async (req) => {
    const viewer = viewerOf(req);
    if (!canEditShowcase(viewer.roles)) return { count: 0 };
    return { count: (await showcaseFor(viewer, String(SHOWCASE_FIRST))).todo.length };
  });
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
    const viewer = viewerOf(req);
    const { snap, v } = await o.widgets.view(viewer);
    if (!epic || !isEpic(epic) || !human(epic) || !v.issue(epic))
      return reply.code(404).send({ error: `no epic #${n}` });
    const subs = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, epic.repoId), eq(issues.parentNumber, n)))
      .limit(ISSUES_LIMIT);
    const shown = subs.filter((i) => human(i) && v.issue(i));
    // A claim counts as the assignment, as in the widgets (src/domain/contribute.ts); an epic is never offered.
    // Claim on a free one, as PUT /api/contribute/claims takes it (src/http/contribute.ts).
    return buildEpic(
      pageRow(epic),
      withClaims(shown, snap.claims ?? []).map(pageRow),
      snap,
      new Date(snap.computedAt),
      epicOpenIn(viewer.roles, snap),
    );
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
    const qaPick = req.user && req.authVia === 'session' && o.qaPick ? await o.qaPick(req.user, row as IssueRow) : null;
    // Theirs to claim, for the page only (a token's read claims nothing): an open issue, never an epic.
    const claimable =
      !!req.user &&
      req.authVia === 'session' &&
      !!o.mayTake &&
      i.state === 'open' &&
      !isEpic(i) &&
      // Someone holds it (a claim counts): nobody may take it, so the check isn't run.
      !i.assignees.length &&
      (await o.mayTake(req.user, n));
    return { ...detail, github, qaPick, claimable };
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
  /** `user`: the signed-in planner on their own page, who may name a QA from it; never a View as. */
  const qaFor = async (viewer: Viewer, reply: FastifyReply, user?: SessionUser) => {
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
    // The closed issues still waiting for their test are on their bench too (#101, PR 9a).
    const benchSnap = await withClosedToTest(o, id, snap, (i) => v.qa(i));
    const { fixes, releases: rels, drafted } = await benchInputs(o, id, viewer.login, benchSnap, full);
    // Their runs under way: the bench says how far each is (src/qa/runs.ts).
    const runs = new Map([...(await openRunsOf(o.db, viewer.login))].map(([n, r]) => [n, progressOf(r.outcomes)]));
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
    const reported = await reportedBy(o.db, viewer.login);
    return {
      ...page,
      bench: buildBench(
        viewer.login,
        benchSnap,
        fixes,
        rels,
        new Date(snap.computedAt),
        runs,
        reported,
        drafted,
        !!o.stepsDrafting,
      ),
      assign: user && o.qaAssign ? await o.qaAssign(user) : null,
    };
  };
  app.get('/api/qa', guarded, (req, reply) =>
    qaFor(viewerOf(req), reply, req.authVia === 'session' ? (req.user as SessionUser | undefined) : undefined),
  );
  // The Reviews page (#101, PR 11b): their review queue, from the PRs their access shows.
  // At the request's time: stale days and holds move on between snapshots.
  app.get('/api/reviews', guarded, async (req) => {
    const viewer = viewerOf(req);
    return buildReviews(viewer.login, (await o.widgets.view(viewer)).snap, new Date());
  });
  // The My PRs page: their own PRs, from the snapshot their access shows; claims go stale with time.
  app.get('/api/my-prs', guarded, async (req) => {
    const viewer = viewerOf(req);
    return buildMyPrs(viewer.login, (await o.widgets.view(viewer)).snap, new Date());
  });
  // A planner's View as: the person's Test bench, read only (src/http/viewer.ts).
  app.get('/api/plan/as/:login/qa', guarded, async (req, reply) => {
    const as = await o.viewAs?.(req);
    if (!as) return reply.code(404).send({ error: 'no View as here' });
    if ('status' in as) return reply.code(as.status).send({ error: as.error });
    return qaFor(as.viewer, reply);
  });
  return { showcase: (req: FastifyRequest, count?: string) => showcaseFor(viewerOf(req), count) };
}
