// Keeping the Viewer's tasks in step with its It's a Plan project: every few
// minutes (hub.config.yaml `plan.everyMinutes`) one small request asks for
// the issue changed last; when it is another one, or an hour went by (an
// issue deleted changes nothing else), the project's setup and its whole
// board are read again and replace the stored tasks (plan_tasks), with
// their summary in sync_meta `tasks` for the Tasks widget. The stored tasks
// name their project: another one configured, they are dropped at start,
// never shown with the new project's links.

import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { planTasks, syncMeta } from '../db/schema.js';
import { type PlanTask, summarize, type TaskRules, toTasks } from '../domain/plan-tasks.js';
import { getMeta, setMeta } from '../sync/sync.js';
import type { PlanApi, PlanNewest } from './client.js';

/** A full read at least this often, whatever the newest change says. */
export const FULL_READ_MS = 60 * 60_000;

export interface PlanSyncContext {
  db: Db;
  plan: PlanApi;
  /** The project's ref (hub.config.yaml `plan.project`): what the stored tasks belong to. */
  project: string;
  rules: TaskRules;
  /** After the stored tasks changed: the widgets recompute. */
  onChanged?: () => Promise<void> | void;
  log?: (msg: string, extra?: unknown) => void;
}

/** What sync_meta `tasks` holds. */
export interface StoredTasksMeta {
  /** The project read. */
  project: string;
  fetchedAt: string;
  newest: PlanNewest | null;
  count: number;
}

/**
 * Replaces the stored tasks with these, and their summary with `meta` in the
 * same transaction: stored tasks never outlive or miss the summary that names
 * their project.
 */
export async function storePlanTasks(db: Db, tasks: PlanTask[], meta?: StoredTasksMeta) {
  await db.transaction(async (tx) => {
    await tx.delete(planTasks);
    // In chunks: thousands of tasks, well under Postgres's parameter limit each.
    for (let i = 0; i < tasks.length; i += 500) {
      const chunk = tasks.slice(i, i + 500);
      if (chunk.length) await tx.insert(planTasks).values(chunk);
    }
    if (meta) await setMeta(tx, 'tasks', meta);
  });
}

/**
 * Reads the project again when it changed (or `force`, or an hour after the
 * last full read). True when it read it.
 */
export async function syncPlanTasks(ctx: PlanSyncContext, force = false, at = new Date()): Promise<boolean> {
  const stored = (await getMeta(ctx.db, 'tasks')) as Partial<StoredTasksMeta> | null;
  const newest = await ctx.plan.newest();
  const fresh =
    stored?.project === ctx.project &&
    !!stored?.fetchedAt &&
    at.getTime() - new Date(stored.fetchedAt).getTime() < FULL_READ_MS &&
    stored.newest?.id === newest?.id &&
    stored.newest?.updatedAt === newest?.updatedAt;
  if (fresh && !force) return false;
  const [setup, issues] = await Promise.all([ctx.plan.setup(), ctx.plan.board()]);
  const tasks = toTasks(issues, setup, ctx.rules);
  const meta: StoredTasksMeta & ReturnType<typeof summarize> = {
    project: ctx.project,
    fetchedAt: at.toISOString(),
    newest,
    count: tasks.length,
    ...summarize(tasks),
  };
  await storePlanTasks(ctx.db, tasks, meta);
  await ctx.onChanged?.();
  return true;
}

/**
 * Drops the stored tasks and their summary unless the summary names the
 * configured project: another project's (the configuration changed), TASKS.md's
 * kept by a Hub from before, or tasks with no summary at all. True when it
 * dropped them.
 */
export async function forgetOtherProject(db: Db, project: string): Promise<boolean> {
  const stored = (await getMeta(db, 'tasks')) as Partial<StoredTasksMeta> | null;
  if (stored?.project === project) return false;
  await forgetPlanTasks(db);
  return true;
}

/**
 * Drops the stored tasks and their summary: at start with no project to read
 * (no plan block or no key), so the Tasks card, like the Tasks page and the
 * search, shows none.
 */
export async function forgetPlanTasks(db: Db) {
  await db.transaction(async (tx) => {
    await tx.delete(planTasks);
    await tx.delete(syncMeta).where(eq(syncMeta.key, 'tasks'));
  });
}

/** The read on its timer, one at a time; a failed one is logged and tried at the next tick. */
export class PlanTaskJobs {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private ctx: PlanSyncContext,
    private everyMs: number,
  ) {}

  /** Before the routes answer: the stored tasks are the configured project's, or none. */
  async prepare() {
    await forgetOtherProject(this.ctx.db, this.ctx.project);
  }

  start() {
    void this.tick(true);
    this.timer = setInterval(() => void this.tick(), this.everyMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(force = false) {
    if (this.busy) return;
    this.busy = true;
    try {
      await syncPlanTasks(this.ctx, force);
    } catch (err) {
      this.ctx.log?.("reading the tasks from It's a Plan failed", err);
    } finally {
      this.busy = false;
    }
  }
}
