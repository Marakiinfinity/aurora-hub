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
import { type BenchItem, buildBench } from '../widgets/bench.js';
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
  type Context = { row: typeof issues.$inferSelect; mayTest: boolean; item: BenchItem | null; builds: TestBuild[] };

  /** What the reader may see and do on the issue's test, or why not. */
  async function context(viewer: Viewer, n: number): Promise<Context | Refusal> {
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
    if (!row || !v.qa(row)) return { status: 404, error: 'no such issue in your QA work' };
    const mayTest = givenToTest(viewer.login, snap.board).has(n);
    let item: BenchItem | null = null;
    let builds: TestBuild[] = [];
    if (mayTest) {
      // The fix, its steps and its builds, as their Test bench has them.
      const inputs = await benchInputs(o, id, viewer.login, snap, full);
      const bench = buildBench(viewer.login, snap, inputs.fixes, inputs.releases, new Date(snap.computedAt));
      item = [...bench.ready, ...bench.notInBuild, ...bench.coming].find((i) => i.number === n) ?? null;
      builds = buildsFor(item, inputs.releases);
    }
    return { row, mayTest, item, builds };
  }

  async function page(viewer: Viewer, n: number): Promise<TestPage | Refusal> {
    const c = await context(viewer, n);
    if ('status' in c) return c;
    const run = c.mayTest ? await openRun(o.db, n, viewer.login) : null;
    const fix = c.item?.fix ?? null;
    const changed =
      run && fix?.steps.length && (run.prNumber !== fix.number || stepsChanged(run.steps, fix.steps))
        ? { pr: fix.number, steps: fix.steps }
        : null;
    return {
      issue: {
        number: c.row.number,
        title: c.row.title,
        url: c.row.url,
        state: c.row.state,
        status: c.row.boardStatus,
        qa: c.row.qa,
      },
      mayTest: c.mayTest,
      fix,
      builds: c.builds,
      run: run ? viewOf(run) : null,
      newSteps: changed,
      lastEnvironment: c.mayTest ? await lastEnvironment(o.db, viewer.login) : '',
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
  async function tester(req: FastifyRequest, reply: FastifyReply): Promise<(Context & { n: number }) | null> {
    const n = numberOf(req);
    if (!n) {
      reply.code(400).send({ error: 'not an issue number' });
      return null;
    }
    const c = await context(viewerOf(req), n);
    if ('status' in c) {
      reply.code(c.status).send({ error: c.error });
      return null;
    }
    if (!c.mayTest) {
      reply.code(403).send({ error: 'only the QA the board gives this issue to runs its test' });
      return null;
    }
    return { n, ...c };
  }

  app.post('/api/qa/test/:n/run', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const fix = t.item?.fix ?? null;
    const { started } = await startRun(o.db, {
      issue: t.n,
      login: viewer.login,
      prNumber: fix?.number ?? null,
      steps: fix?.steps ?? [],
      // The build that brings the fix, as the bench names it; the tester changes it.
      build: t.item?.nightly?.tag ?? t.item?.stable?.tag ?? '',
      environment: await lastEnvironment(o.db, viewer.login),
    });
    const p = await page(viewer, t.n);
    if ('status' in p) return reply.code(p.status).send({ error: p.error });
    return reply.code(started ? 201 : 200).send(p);
  });

  app.patch('/api/qa/test/:n/run', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const run = await openRun(o.db, t.n, viewer.login);
    if (!run) return reply.code(409).send({ error: 'you have no test of this issue under way' });
    const change = runChangeOf(req.body, run.outcomes.length);
    if ('error' in change) return reply.code(400).send({ error: change.error });
    const out = await changeRun(o.db, t.n, viewer.login, change);
    if (!out) return reply.code(409).send({ error: 'you have no test of this issue under way' });
    return viewOf(out);
  });

  app.post('/api/qa/test/:n/run/steps', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    const viewer = viewerOf(req);
    const fix = t.item?.fix;
    if (!fix?.steps.length) return reply.code(409).send({ error: 'the fix gives no steps to move to' });
    const moved = await useSteps(o.db, t.n, viewer.login, fix.number, fix.steps);
    if (!moved) return reply.code(409).send({ error: 'you have no test of this issue under way' });
    return { run: viewOf(moved.run), kept: moved.kept, cleared: moved.cleared };
  });

  app.post('/api/qa/test/:n/run/drop', changes, async (req, reply) => {
    const t = await tester(req, reply);
    if (!t) return reply;
    if (!(await dropRun(o.db, t.n, viewerOf(req).login)))
      return reply.code(409).send({ error: 'you have no test of this issue under way' });
    return reply.code(204).send();
  });
}
