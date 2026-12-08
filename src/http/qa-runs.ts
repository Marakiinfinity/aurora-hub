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
//
// Anyone whose QA access shows the issue reads it; only the QA the board's
// QA field gives it to runs a test (the owner's choice), from the Hub's page
// (a session, its exact Origin). Nothing is written to GitHub: posting the
// report is PR 9.

import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { givenToTest } from '../access/access.js';
import type {} from '../auth/routes.js';
import type { Db } from '../db/client.js';
import { issues } from '../db/schema.js';
import { isStableRelease } from '../domain/builds.js';
import type { TestStep } from '../domain/pr-description.js';
import { progressOf, runChangeOf, type StepOutcome, stepsChanged } from '../domain/qa-runs.js';
import { changeRun, dropRun, lastEnvironment, openRun, type RunRow, runsOf, startRun, useSteps } from '../qa/runs.js';
import { iso } from '../state/pr-state-store.js';
import { type BenchItem, benchItemOf } from '../widgets/bench.js';
import type { Snapshot } from '../widgets/model.js';
import type { Viewer, WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { benchInputs } from './bench-data.js';
import { viewerOf } from './viewer.js';

export interface QaRunsOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  publicUrl: string;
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
  state: 'open' | 'dropped';
  prNumber: number | null;
  steps: TestStep[];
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
  /** The builds that carry the fix, newest first; with no merged fix, the latest nightly and stable. */
  builds: TestBuild[];
  /** Their run under way. */
  run: RunView | null;
  /** The fix PR's steps when they are no longer the ones their run started from. */
  newSteps: { pr: number; steps: TestStep[] } | null;
  /** The environment their last run gave: a new run starts from it. */
  lastEnvironment: string;
  /** The issue's runs, everyone's, their own open one aside, the latest first. */
  history: RunView[];
}

const viewOf = (r: RunRow): RunView => ({
  id: r.id,
  login: r.login,
  state: r.state,
  prNumber: r.prNumber,
  steps: r.steps,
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

/** A new fix PR, or its author's edit: the run's steps, or its PR, are no longer the fix's. */
const newFix = (run: { prNumber: number | null; steps: TestStep[] }, fix: { number: number; steps: TestStep[] }) =>
  run.prNumber !== fix.number || stepsChanged(run.steps, fix.steps);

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
  const numberOf = (req: FastifyRequest) => {
    const n = Number((req.params as { n: string }).n);
    return Number.isSafeInteger(n) && n > 0 && n < 1e9 ? n : null;
  };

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
    const { snap, v, full } = await o.widgets.view(viewer);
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
    const item = benchItemOf(viewer.login, n, a.snap, inputs.fixes, inputs.releases);
    return { item, builds: buildsFor(item, inputs.releases) };
  }

  async function page(viewer: Viewer, n: number, known?: { a: Access; f: Fix }): Promise<TestPage | Refusal> {
    const a = known?.a ?? (await access(viewer, n));
    if ('status' in a) return a;
    const f = known?.f ?? (await fixOf(viewer, n, a));
    // Their own run, even once the issue is no longer theirs to test: they may still drop it.
    const run = await openRun(o.db, n, viewer.login);
    const fix = f.item?.fix ?? null;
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
      builds: f.builds,
      run: run ? viewOf(run) : null,
      newSteps: run && a.mayTest && fix && newFix(run, fix) ? { pr: fix.number, steps: fix.steps } : null,
      lastEnvironment: a.mayTest ? await lastEnvironment(o.db, viewer.login) : '',
      history: (await runsOf(o.db, n)).filter((r) => r.id !== run?.id).map(viewOf),
    };
  }

  const send = (reply: FastifyReply, p: Awaited<ReturnType<typeof page>>) =>
    'status' in p ? reply.code(p.status).send({ error: p.error }) : p;

  app.get('/api/qa/test/:n', { preHandler: [app.requireUser, noStore] }, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    return send(reply, await page(viewerOf(req), n));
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
    const fix = f.item?.fix ?? null;
    const { started } = await startRun(o.db, {
      issue: t.n,
      login: viewer.login,
      prNumber: fix?.number ?? null,
      steps: fix?.steps ?? [],
      // The build that brings the fix, as the bench names it; the tester changes it.
      build: f.item?.nightly?.tag ?? f.item?.stable?.tag ?? '',
      environment: await lastEnvironment(o.db, viewer.login),
    });
    return send(reply.code(started ? 201 : 200), await page(viewer, t.n, { a: t, f }));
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
    const fix = (await fixOf(viewer, t.n, t)).item?.fix;
    if (!fix || !newFix(run, fix))
      return reply.code(409).send({ error: "the fix PR's steps are the ones your test has", code: 'same' });
    const moved = await useSteps(o.db, t.n, viewer.login, fix.number, fix.steps);
    if (!moved) return none(reply);
    return { run: viewOf(moved.run), kept: moved.kept, cleared: moved.cleared };
  });

  // Their own run, whatever the board says now: an issue closed or given to someone else leaves it to drop.
  app.post('/api/qa/test/:n/run/drop', changes, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await dropRun(o.db, n, viewerOf(req).login))) return none(reply);
    return reply.code(204).send();
  });
}
