// A QA's test run of an issue (#101, PR 8; docs/dashboard.md, "The test
// page"):
//
//   GET  /api/qa/test/:n             the issue, its fix and steps, the builds that carry it,
//                                    your run under way and the issue's runs
//   POST /api/qa/test/:n/run         start your run (or get the one already open)
//   PATCH /api/qa/test/:n/run        save a change: a step's result or note, the build, the
//                                    environment, the notes
//   POST /api/qa/test/:n/run/steps   move your run to the fix PR's current steps
//   POST /api/qa/test/:n/run/drop    drop your run: kept as history
//   POST /api/qa/test/:n/run/report  post your report, Pass or Fail (PR 9a): your comment,
//                                    then Pass waits for a planner to close it (#183), Fail sends it back to Todo
//   POST /api/qa/test/:n/run/draft   your agent's report drafted, for you to post (PR 10)
//   POST /api/qa/test/:n/steps       test steps the Hub drafts, when the fix PR gives none (202:
//                                    drafted in the background, `draftRun` says how it goes)
//
// Anyone whose QA access shows the issue reads it; only the QA the board's
// QA field gives it to runs a test (the owner's choice), from the Hub's page
// (a session, its exact Origin). Only the report writes to GitHub, through
// the write path with `writes.issues` on, as the tester (docs/writes.md).
// Drafted steps stay in the Hub (src/qa/steps-drafter.ts).

import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { givenToTest } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests } from '../db/schema.js';
import { isStableRelease } from '../domain/builds.js';
import { draftProblems, MAX_COMMENT } from '../domain/draft-check.js';
import { type DraftView, draftFrom } from '../domain/drafts.js';
import type { TestStep } from '../domain/pr-description.js';
import {
  noPass,
  progressOf,
  type ReportPlan,
  reportMarker,
  reportPlan,
  runChangeOf,
  type StepOutcome,
  stepsChanged,
  VERDICTS,
  type Verdict,
  verdictHead,
  withoutMarkers,
} from '../domain/qa-runs.js';
import { HINT_MAX } from '../domain/steps-draft.js';
import { draftOn, dropDraft, saveDraft } from '../issues/drafts.js';
import {
  changeRun,
  dropRun,
  lastEnvironment,
  openRun,
  type RunRow,
  reportRun,
  reportWrites,
  runsOf,
  startRun,
  useSteps,
} from '../qa/runs.js';
import type { DraftRun, StepsDrafter } from '../qa/steps-drafter.js';
import { iso } from '../state/pr-state-store.js';
import { type BenchItem, benchItemOf, stepsOf } from '../widgets/bench.js';
import { isEpic } from '../widgets/epics.js';
import type { Snapshot } from '../widgets/model.js';
import type { Viewer, WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { benchInputs, withClosedToTest } from './bench-data.js';
import { viewerOf } from './viewer.js';

export interface QaRunsOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  publicUrl: string;
  /** `writes.issues` (the report's comment, close and reopen) and `writes.status` (the board), and the worker to wake. */
  writes?: { issues: boolean; status: boolean; queued?: () => void };
  /** Whether `userId` lets the Hub comment as them (src/auth/user-grants.ts); null: the Hub keeps no one's. */
  granted?: ((userId: number) => Promise<boolean>) | null;
  /** Drafts test steps for a fix PR that gives none (a Claude API key); none: not offered. */
  steps?: Pick<StepsDrafter, 'start' | 'state'>;
}

/** Builds offered to pick from: the latest that carry the fix. */
export const BUILDS_OFFERED = 8;

export interface TestBuild {
  tag: string;
  name: string | null;
  url: string | null;
  publishedAt: string | null;
  kind: 'nightly' | 'stable';
}

export interface RunView {
  id: number;
  login: string;
  state: 'open' | 'dropped' | 'reported';
  /** A reported run's verdict. */
  verdict: Verdict | null;
  /** A reported run's comment on GitHub: queued, done (with its address), failed (with why)… */
  report: { state: string; url: string | null; error: string | null } | null;
  prNumber: number | null;
  steps: TestStep[];
  /** Whether its steps are the Hub's draft, the fix PR giving none: the report says so. */
  drafted: boolean;
  outcomes: StepOutcome[];
  build: string;
  environment: string;
  notes: string;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
  progress: { done: number; total: number };
  /** One more at each change: the latest of two answers is the one with the higher. */
  revision: number;
}

export interface TestPage {
  issue: { number: number; title: string; url: string; state: string; status: string | null; qa: string | null };
  /** Whether the reader runs this test: the QA it is given to. */
  mayTest: boolean;
  /** The fix and its How to test, as their Test bench shows it: for the QA it is given to only. */
  fix: BenchItem['fix'];
  /** The steps the Hub drafted, standing in for a How to test the fix lacks: for the QA it is given to only. */
  drafted: BenchItem['drafted'];
  /**
   * Whether they may ask the Hub to draft steps: the QA it is given to, on
   * their bench (no epic), the fix giving none and not saying there is
   * nothing to test, and a Hub that drafts.
   */
  drafting: boolean;
  /** The draft under way for the issue, or the last one that failed: for the QA it is given to only. */
  draftRun: DraftRun | null;
  /** The builds that carry the fix, newest first; with no merged fix, the latest nightly and stable. */
  builds: TestBuild[];
  /** Their run under way. */
  run: RunView | null;
  /**
   * The steps to follow when they are no longer the ones their run started
   * from: the fix PR's, or the Hub's draft (`drafted`) when the PR gives none.
   */
  newSteps: { pr: number | null; steps: TestStep[]; drafted: boolean } | null;
  /** The environment their last run gave: a new run starts from it. */
  lastEnvironment: string;
  /** The issue's runs, everyone's, their own open one aside, the latest first. */
  history: RunView[];
  /** Posting their report: for the QA the issue is given to, with a run under way. */
  report: ReportInfo | null;
}

export interface ReportInfo {
  /** `off`: this Hub posts nothing (`writes.issues`); `grant`: they haven't let the Hub comment as them. */
  posting: 'on' | 'off' | 'grant';
  /** What a Pass and a Fail will do once the comment is posted. */
  plan: ReportPlan;
  /** The fix PRs the report names: the merged ones that close or refer to the issue, else the run's. */
  fixes: number[];
  /** Why Pass isn't offered (a step failed, blocked or not done), or null. */
  noPass: string | null;
  /** Their agent's report drafted for this test (#101, PR 10), for them to read, edit and post, or discard. */
  draft: DraftView | null;
}

const viewOf = (r: RunRow, report: RunView['report'] = null): RunView => ({
  id: r.id,
  login: r.login,
  state: r.state,
  verdict: r.verdict,
  report,
  prNumber: r.prNumber,
  steps: r.steps,
  drafted: r.stepsDrafted,
  outcomes: r.outcomes,
  build: r.build,
  environment: r.environment,
  notes: r.notes,
  startedAt: iso(r.startedAt),
  updatedAt: iso(r.updatedAt),
  endedAt: r.endedAt ? iso(r.endedAt) : null,
  progress: progressOf(r.outcomes),
  revision: r.revision,
});

/** The builds a QA picks from: those published after the fix merged, nightlies and stable releases, newest first. */
export function buildsFor(
  item: Pick<BenchItem, 'fix'> | null,
  releases: readonly {
    tag: string;
    name: string | null;
    url: string | null;
    publishedAt: string | null;
    prerelease: boolean;
  }[],
): TestBuild[] {
  const builds = releases
    .filter((r) => r.publishedAt && (r.prerelease || isStableRelease(r)))
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    .map((r) => ({
      tag: r.tag,
      name: r.name,
      url: r.url,
      publishedAt: r.publishedAt,
      kind: r.prerelease ? ('nightly' as const) : ('stable' as const),
    }));
  const merged = item?.fix?.mergedAt;
  if (merged) return builds.filter((b) => (b.publishedAt ?? '') > merged).slice(0, BUILDS_OFFERED);
  // No merged fix to place: the latest of each.
  return [builds.find((b) => b.kind === 'nightly'), builds.find((b) => b.kind === 'stable')].filter(
    (b): b is TestBuild => !!b,
  );
}

/**
 * A new fix PR, its author's edit, or the Hub's steps drafted or redrafted:
 * the run's steps, or its PR, are no longer the ones to follow (stepsOf).
 */
const newFix = (
  run: { prNumber: number | null; steps: TestStep[]; stepsDrafted: boolean },
  now: { pr: number | null; steps: TestStep[]; drafted: boolean } | null,
): now is { pr: number | null; steps: TestStep[]; drafted: boolean } =>
  !!now && (run.prNumber !== now.pr || run.stepsDrafted !== now.drafted || stepsChanged(run.steps, now.steps));

export async function registerQaRuns(app: FastifyInstance, o: QaRunsOptions) {
  const origin = new URL(o.publicUrl).origin;
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  // A person's own session from the Hub's page: an agent drafts, it doesn't test (#101).
  const changes = { preHandler: [sameOrigin, app.requireSession, noStore] };
  const userOf = (req: FastifyRequest) => (req.user as SessionUser).id;
  const numberOf = (req: FastifyRequest) => {
    const n = Number((req.params as { n: string }).n);
    return Number.isSafeInteger(n) && n > 0 && n < 1e9 ? n : null;
  };

  /** The PRs that close or refer to issue `n`, merged and open: the fixes the report names. */
  async function prsNaming(id: number | null, n: number) {
    if (id == null) return { merged: [] as number[], open: false };
    const rows = await o.db
      .select({ number: pullRequests.number, state: pullRequests.state })
      .from(pullRequests)
      .where(
        and(
          eq(pullRequests.repoId, id),
          sql`(${pullRequests.closesIssues} @> ${JSON.stringify([n])}::jsonb or ${pullRequests.refsIssues} @> ${JSON.stringify([n])}::jsonb)`,
        ),
      );
    return {
      merged: rows
        .filter((r) => r.state === 'merged')
        .map((r) => r.number)
        .sort((a, b) => a - b),
      open: rows.some((r) => r.state === 'open'),
    };
  }

  /** Whether they can post: the switch, then their leave for the Hub to comment as them. */
  async function postingOf(userId: number): Promise<ReportInfo['posting']> {
    if (!o.writes?.issues || !o.granted) return 'off';
    return (await o.granted(userId)) ? 'on' : 'grant';
  }

  /** What posting their report on issue `row` would be like, and do. */
  async function reportOf(userId: number, a: Access, run: RunRow): Promise<ReportInfo> {
    const prs = await prsNaming(a.id, a.row.number);
    return {
      posting: await postingOf(userId),
      plan: reportPlan({
        state: a.row.state === 'closed' ? 'closed' : 'open',
        epic: isEpic(a.row),
        merged: prs.merged,
        openPr: prs.open,
        board: !!o.writes?.status,
        status: a.row.boardStatus,
      }),
      fixes: prs.merged.length ? prs.merged : run.prNumber ? [run.prNumber] : [],
      noPass: noPass(run.outcomes),
      draft: await draftOn(o.db, run.login, a.row.number, ['report']),
    };
  }

  type Refusal = { status: 403 | 404; error: string };
  /** The issue as the reader may see it, and whether the board gives it to them to test: the snapshot and one row. */
  type Access = {
    row: typeof issues.$inferSelect;
    mayTest: boolean;
    id: number | null;
    snap: Snapshot;
    full: Snapshot;
  };
  /** The fix, its steps and the builds that carry it, as their bench has them. */
  type Fix = { item: BenchItem | null; builds: TestBuild[] };

  async function access(viewer: Viewer, n: number): Promise<Access | Refusal> {
    const view = await o.widgets.view(viewer);
    const { v, full } = view;
    if (v.access.qa === 'none') return { status: 403, error: 'QA work is not in your access' };
    const id = await repo();
    const [row] =
      id == null
        ? []
        : await o.db
            .select()
            .from(issues)
            .where(and(eq(issues.repoId, id), eq(issues.number, n)));
    // Their own test under way stays theirs to see and drop, though the issue is no longer in their QA work.
    if (!row || (!v.qa(row) && !(await openRun(o.db, n, viewer.login))))
      return { status: 404, error: 'no such issue in your QA work' };
    // A closed issue still waiting for its test is given to its QA too, as their bench has it: read
    // only for a closed one, not at each save of an open one's test.
    const snap = row.state === 'closed' ? await withClosedToTest(o, id, view.snap, (i) => v.qa(i)) : view.snap;
    return { row, mayTest: givenToTest(viewer.login, snap.board).has(n), id, snap, full };
  }

  /**
   * For the QA given the issue only (the steps' exception, src/access/access.ts
   * fixesGiven); whatever their bench shows of it: one they answered or whose
   * test is done keeps its fix here.
   */
  async function fixOf(viewer: Viewer, n: number, a: Access): Promise<Fix> {
    if (!a.mayTest) return { item: null, builds: [] };
    const inputs = await benchInputs(o, a.id, viewer.login, a.snap, a.full);
    const item = benchItemOf(viewer.login, n, a.snap, inputs.fixes, inputs.releases, inputs.drafted);
    return { item, builds: buildsFor(item, inputs.releases) };
  }

  async function page(
    viewer: Viewer,
    userId: number,
    n: number,
    known?: { a: Access; f: Fix },
  ): Promise<TestPage | Refusal> {
    const a = known?.a ?? (await access(viewer, n));
    if ('status' in a) return a;
    const f = known?.f ?? (await fixOf(viewer, n, a));
    // Their own run, even once the issue is no longer theirs to test: they may still drop it.
    const run = await openRun(o.db, n, viewer.login);
    const fix = f.item?.fix ?? null;
    const now = f.item ? stepsOf(f.item) : null;
    const history = (await runsOf(o.db, n)).filter((r) => r.id !== run?.id);
    const reports = await reportWrites(
      o.db,
      history.flatMap((r) => (r.reportWrite ? [r.reportWrite] : [])),
    );
    return {
      issue: {
        number: a.row.number,
        title: a.row.title,
        url: a.row.url,
        state: a.row.state,
        status: a.row.boardStatus,
        qa: a.row.qa,
      },
      mayTest: a.mayTest,
      fix,
      drafted: f.item?.drafted ?? null,
      drafting: !!o.steps && !!f.item && !fix?.steps.length && !fix?.notApplicable,
      draftRun: f.item ? (o.steps?.state(n) ?? null) : null,
      builds: f.builds,
      run: run ? viewOf(run) : null,
      newSteps: run && a.mayTest && newFix(run, now) ? now : null,
      lastEnvironment: a.mayTest ? await lastEnvironment(o.db, viewer.login) : '',
      history: history.map((r) => viewOf(r, (r.reportWrite && reports.get(r.reportWrite)) || null)),
      report: run && a.mayTest ? await reportOf(userId, a, run) : null,
    };
  }

  const send = (reply: FastifyReply, p: Awaited<ReturnType<typeof page>>) =>
    'status' in p ? reply.code(p.status).send({ error: p.error }) : p;

  app.get('/api/qa/test/:n', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    return send(reply, await page(viewerOf(req), userOf(req), n));
  });

  /** The issue's test, for the QA it is given to; null once the refusal is sent. */
  async function tester(req: FastifyRequest, reply: FastifyReply): Promise<(Access & { n: number }) | null> {
    const n = numberOf(req);
    if (!n) {
      reply.code(400).send({ error: 'not an issue number' });
      return null;
    }
    const a = await access(viewerOf(req), n);
    if ('status' in a) {
      reply.code(a.status).send({ error: a.error });
      return null;
    }
    if (!a.mayTest) {
      reply.code(403).send({ error: 'only the QA the board gives this issue to runs its test' });
      return null;
    }
    return { n, ...a };
  }
  const none = (reply: FastifyReply) =>
    reply.code(409).send({ error: 'you have no test of this issue under way', code: 'none' });

  app.post('/api/qa/test/:n/run', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const f = await fixOf(viewer, t.n, t);
    // The fix PR's steps, else the Hub's draft.
    const now = f.item ? stepsOf(f.item) : null;
    const { started } = await startRun(o.db, {
      issue: t.n,
      login: viewer.login,
      prNumber: now?.pr ?? null,
      steps: now?.steps ?? [],
      drafted: !!now?.drafted,
      // The build that brings the fix, as the bench names it; the tester changes it.
      build: f.item?.nightly?.tag ?? f.item?.stable?.tag ?? '',
      environment: await lastEnvironment(o.db, viewer.login),
    });
    return send(reply.code(started ? 201 : 200), await page(viewer, userOf(req), t.n, { a: t, f }));
  });

  // A save: the cheap check alone, never the bench's reads.
  app.patch('/api/qa/test/:n/run', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const run = await openRun(o.db, t.n, viewer.login);
    if (!run) return none(reply);
    const change = runChangeOf(req.body, run.outcomes.length);
    if ('error' in change) return reply.code(400).send({ error: change.error });
    const out = await changeRun(o.db, t.n, viewer.login, change);
    if (out === 'moved')
      return reply
        .code(409)
        .send({ error: 'the steps changed meanwhile (on another device?): reload to see them', code: 'moved' });
    if (!out) return none(reply);
    return viewOf(out);
  });

  app.post('/api/qa/test/:n/run/steps', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const run = await openRun(o.db, t.n, viewer.login);
    if (!run) return none(reply);
    const item = (await fixOf(viewer, t.n, t)).item;
    const now = item ? stepsOf(item) : null;
    if (!newFix(run, now))
      return reply.code(409).send({ error: 'your test has the steps to follow already', code: 'same' });
    const moved = await useSteps(o.db, t.n, viewer.login, now.pr, now.steps, now.drafted);
    if (!moved) return none(reply);
    return { run: viewOf(moved.run), kept: moved.kept, cleared: moved.cleared };
  });

  // Their report (#101, PR 9a): their comment as them, then what its verdict does (src/qa/runs.ts reportRun).
  app.post('/api/qa/test/:n/run/report', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const run = await openRun(o.db, t.n, viewer.login);
    if (!run) return none(reply);
    const posting = await postingOf(userOf(req));
    if (posting === 'off')
      return reply.code(403).send({ error: 'this Hub posts no reports (writes.issues)', code: 'off' });
    if (posting === 'grant')
      return reply.code(403).send({ error: 'let the Hub comment as you first (Settings)', code: 'grant' });
    const body = (req.body ?? {}) as { verdict?: unknown; text?: unknown };
    if (!(VERDICTS as readonly unknown[]).includes(body.verdict))
      return reply.code(400).send({ error: `verdict is one of ${VERDICTS.join(', ')}` });
    const verdict = body.verdict as Verdict;
    const text = typeof body.text === 'string' ? withoutMarkers(body.text) : '';
    if (!text) return reply.code(400).send({ error: 'write the report first' });
    // Room for the marker the Hub adds under it.
    const max = MAX_COMMENT - reportMarker(verdict).length - 2;
    if (text.length > max) return reply.code(400).send({ error: `at most ${max} characters` });
    const problems = draftProblems(text);
    if (problems.length) return reply.code(422).send({ error: 'take out what the draft check found', problems });
    // The report is of the steps the fix PR gives now: new ones are taken first, results kept.
    const f = await fixOf(viewer, t.n, t);
    if (newFix(run, f.item ? stepsOf(f.item) : null))
      return reply.code(409).send({ error: 'the steps changed: use the new steps before reporting', code: 'steps' });
    const info = await reportOf(userOf(req), t, run);
    const out = await reportRun(o.db, {
      issue: t.n,
      login: viewer.login,
      verdict,
      text,
      plan: info.plan,
      board: !!o.writes?.status,
    });
    if (out === 'none') return none(reply);
    if ('notClean' in out) return reply.code(409).send({ error: out.notClean, code: 'not-clean' });
    if (await dropDraft(o.db, viewer.login, t.n, ['report'])) o.widgets.schedule();
    o.writes?.queued?.();
    return send(reply.code(201), await page(viewer, userOf(req), t.n, { a: t, f }));
  });

  // Their agent's report, drafted for this test (#101, PR 10): Pass or Fail and its text, for them to read and post.
  // With their read token or MCP sign-in; a session's from the Hub's page only.
  const sameOriginForSession = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.authVia !== 'token' && req.headers.origin !== origin)
      return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  app.post(
    '/api/qa/test/:n/run/draft',
    { preHandler: [app.requireUser, sameOriginForSession, noStore] },
    async (req, reply) => {
      const t = await tester(req, reply);
      if (!t) return reply;
      const viewer = viewerOf(req);
      if (!o.writes?.issues || !o.granted)
        return reply.code(403).send({ error: 'this Hub posts no reports (writes.issues)', code: 'off' });
      const run = await openRun(o.db, t.n, viewer.login);
      if (!run) return none(reply);
      const d = draftFrom(req.body, ['report']);
      if ('error' in d) return reply.code(400).send({ error: d.error });
      const verdict = d.verdict as Verdict;
      // As posting it would be: Pass on a clean checklist only, and room for the Hub's marker.
      if (verdict === 'pass' && noPass(run.outcomes))
        return reply.code(409).send({ error: noPass(run.outcomes), code: 'not-clean' });
      // Its verdict line, as the Hub's own draft starts: the page keeps it in step with the verdict.
      if (!d.text.includes(verdictHead('pass')) && !d.text.includes(verdictHead('fail')))
        d.text = `${verdictHead(verdict)}\n\n${d.text}`;
      const max = MAX_COMMENT - reportMarker(verdict).length - 2;
      if (d.text.length > max) return reply.code(400).send({ error: `text is at most ${max} characters` });
      const problems = draftProblems(d.text);
      if (problems.length) return reply.code(422).send({ error: 'take out what the draft check found', problems });
      const draft = await saveDraft(o.db, viewer.login, t.n, d, req.authVia === 'token' ? 'agent' : 'page');
      o.widgets.schedule();
      return reply.code(201).send({ issue: t.n, draft });
    },
  );

  // Test steps the Hub drafts for them (src/qa/steps-drafter.ts), when the fix PR gives none: kept in the Hub,
  // for every test of the issue. The QA it is given to, from the Hub's page: an agent doesn't spend on it.
  app.post('/api/qa/test/:n/steps', changes, async (req, reply) => {
    if (!o.steps) return reply.code(404).send({ error: 'this Hub drafts no test steps', code: 'off' });
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const body = (req.body ?? {}) as { hint?: unknown };
    if (body.hint != null && (typeof body.hint !== 'string' || body.hint.length > HINT_MAX))
      return reply.code(400).send({ error: `hint is text of at most ${HINT_MAX} characters` });
    const f = await fixOf(viewer, t.n, t);
    // Not on their bench (an epic): nothing would show the steps.
    if (!f.item) return reply.code(409).send({ error: 'this issue is not on your Test bench', code: 'bench' });
    const fix = f.item.fix;
    if (fix?.steps.length) return reply.code(409).send({ error: `PR #${fix.number} gives its own steps`, code: 'own' });
    if (fix?.notApplicable)
      return reply.code(409).send({ error: `PR #${fix.number} says there is nothing to test`, code: 'own' });
    // In the background: a draft takes longer than the proxy waits (nginx's 60 s); the page asks how it goes.
    const got = o.steps.start(t.n, fix?.number ?? null, (body.hint as string | undefined) ?? null, viewer.login);
    if (got !== 'started') return reply.code(409).send(got);
    return send(reply.code(202), await page(viewer, userOf(req), t.n, { a: t, f }));
  });

  // Their own run, whatever the board says now: an issue closed or given to someone else leaves it to drop.
  app.post('/api/qa/test/:n/run/drop', changes, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await dropRun(o.db, n, viewerOf(req).login))) return none(reply);
    // A report drafted for it reports nothing now.
    if (await dropDraft(o.db, viewerOf(req).login, n, ['report'])) o.widgets.schedule();
    return reply.code(204).send();
  });
}
