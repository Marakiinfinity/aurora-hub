// Browsing the board and the Viewer's tasks (its It's a Plan project, read
// by src/plan/sync.ts), for the Board and Tasks widgets: one list at a
// time, searched on the Hub (the page only draws what comes back).
//
//   GET /api/board?list=Todo&q=crash&mine=1
//     list: a board Status, `epics` (open issues of type Epic) or `all`
//     → { lists: [{key, label, count}], items: [...], total }
//   GET /api/tasks?state=open&section=Priority&q=fog
//     state: todo, inProgress, gridCheck, done, canceled, `open` (todo,
//     in progress and grid check) or `all`; section: a section label
//     → { states: {…counts}, sections: [{name, open, total}], items: [...], total, source }
//
// The board holds only the issues the reader's access shows (src/access/),
// and links only the PRs it shows.

import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, planTasks, pullRequests } from '../db/schema.js';
import { withClaims } from '../domain/contribute.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { OPEN_STATES, sectionOrder, TASK_STATES, type TaskState, taskUrl } from '../domain/plan-tasks.js';
import { iso } from '../state/pr-state-store.js';
import { BOARD_STATUSES } from '../widgets/phase2.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { viewerOf } from './viewer.js';

export interface BrowseOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  /** The It's a Plan project the tasks come from (hub.config.yaml `plan`); null: none. */
  plan: { webUrl: string; project: string } | null;
}

/** Rows a list returns at most; the total says how many matched. */
export const LIST_LIMIT = 200;

export interface BoardItem {
  number: number;
  title: string;
  url: string;
  status: string | null;
  type: string | null;
  priority: string | null;
  assignees: string[];
  labels: string[];
  createdAt: string | null;
  updatedAt: string;
  /** An epic's sub-issues. */
  sub: { total: number; done: number } | null;
  parent: number | null;
  /** The open PR that closes it or refers to it. */
  pr: { number: number; url: string } | null;
}

export interface BoardList {
  key: string;
  label: string;
  count: number;
}

export interface BoardAnswer {
  lists: BoardList[];
  items: BoardItem[];
  total: number;
}

export interface TaskItem {
  identifier: string;
  title: string;
  section: string;
  state: TaskState;
  /** The column's own name (Backlog, Todo…). */
  column: string;
  priority: string | null;
  depth: number;
  /** The task in It's a Plan. */
  url: string;
}

export interface TasksAnswer {
  states: Record<TaskState, number>;
  sections: { name: string; open: number; total: number }[];
  items: TaskItem[];
  total: number;
  /** The project, in It's a Plan; null when the Hub reads none. */
  source: { project: string; url: string } | null;
}

/** A search word in a task: its identifier, title or description. */
const taskWord = (w: string) =>
  or(
    sql`${planTasks.identifier} ilike ${like(w)}`,
    sql`${planTasks.title} ilike ${like(w)}`,
    sql`${planTasks.text} ilike ${like(w)}`,
  );

/** Search words, lower case; every one must match. */
export function terms(q: unknown): string[] {
  if (typeof q !== 'string') return [];
  return q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

type IssueRow = typeof issues.$inferSelect;

/** Whether an issue matches every search word: number, title, labels, assignees, type, priority, Status. */
export function issueMatches(i: IssueRow, words: string[]): boolean {
  if (!words.length) return true;
  const hay = [
    `#${i.number}`,
    i.title,
    ...i.labels,
    ...i.assignees,
    i.issueType ?? '',
    i.priority ?? '',
    i.boardStatus ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return words.every((w) => (/^#?\d+$/.test(w) ? hay.includes(`#${w.replace('#', '')}`) : hay.includes(w)));
}

const byPriority = (a: IssueRow, b: IssueRow) => (a.priorityRank ?? 99) - (b.priorityRank ?? 99);

/** Board rows for one list, sorted as the team works them. */
export function boardList(
  open: IssueRow[],
  list: string,
  words: string[],
  mine: string | null,
  prs: Map<number, { number: number; url: string }>,
): BoardAnswer {
  const me = mine?.toLowerCase();
  const matching = open.filter(
    (i) => issueMatches(i, words) && (!me || i.assignees.some((a) => a.toLowerCase() === me)),
  );
  const counts = new Map<string, number>();
  for (const i of matching) if (i.boardStatus) counts.set(i.boardStatus, (counts.get(i.boardStatus) ?? 0) + 1);
  const statuses = [...BOARD_STATUSES, ...[...counts.keys()].filter((k) => !BOARD_STATUSES.includes(k)).sort()];
  const lists: BoardList[] = [
    ...statuses.map((st) => ({ key: st, label: st, count: counts.get(st) ?? 0 })),
    { key: 'epics', label: 'Epics', count: matching.filter((i) => i.issueType === 'Epic').length },
    { key: 'all', label: 'All open', count: matching.length },
  ];

  const chosen = matching.filter((i) =>
    list === 'all' ? true : list === 'epics' ? i.issueType === 'Epic' : i.boardStatus === list,
  );
  chosen.sort(
    list === 'Triage'
      ? // The QA's sorting list: oldest first.
        (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
      : (a, b) => byPriority(a, b) || b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    lists,
    total: chosen.length,
    items: chosen.slice(0, LIST_LIMIT).map((i) => ({
      number: i.number,
      title: i.title,
      url: i.url,
      status: i.boardStatus,
      type: i.issueType,
      priority: i.priority,
      assignees: i.assignees,
      labels: i.labels,
      createdAt: i.createdAt ? iso(i.createdAt) : null,
      updatedAt: iso(i.updatedAt),
      sub: i.subTotal ? { total: i.subTotal, done: i.subDone ?? 0 } : null,
      parent: i.parentNumber,
      pr: prs.get(i.number) ?? null,
    })),
  };
}

/** `%` and `_` searched as themselves. */
export const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function registerBrowse(app: FastifyInstance, o: BrowseOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const guarded = { preHandler: [app.requireUser, noStore] };
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));

  app.get('/api/board', guarded, async (req): Promise<BoardAnswer> => {
    const q = req.query as { list?: string; q?: string; mine?: string };
    const id = await repo();
    if (id == null) return { lists: [], items: [], total: 0 };
    const rows = await o.db
      .select()
      .from(issues)
      .where(and(eq(issues.repoId, id), eq(issues.state, 'open')));
    const { snap, v } = await o.widgets.view(viewerOf(req));
    // A claim counts as the assignment, as in the widgets (src/domain/contribute.ts).
    const open = withClaims(rows, snap.claims ?? []).filter(
      (i) => !isBot({ bots: o.bots }, i.authorLogin, i.authorType) && v.issue(i),
    );
    const shownPrs = new Set(snap.prs.map((p) => p.number));
    const prRows = await o.db
      .select({
        number: pullRequests.number,
        url: pullRequests.url,
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
      })
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, id), eq(pullRequests.state, 'open')));
    const prs = new Map<number, { number: number; url: string }>();
    for (const p of prRows) {
      if (!v.full && !shownPrs.has(p.number)) continue;
      for (const n of linkedIssues(p)) if (!prs.has(n)) prs.set(n, { number: p.number, url: p.url });
    }
    const mine = q.mine === '1' ? ((req.user as { login: string } | null)?.login ?? null) : null;
    return boardList(open, q.list || 'Triage', terms(q.q), mine, prs);
  });

  app.get('/api/tasks', guarded, async (req): Promise<TasksAnswer> => {
    const q = req.query as { state?: string; section?: string; q?: string };
    const empty = Object.fromEntries(TASK_STATES.map((st) => [st, 0])) as Record<TaskState, number>;
    const plan = o.plan;
    if (!plan) return { states: empty, sections: [], items: [], total: 0, source: null };
    const source = {
      project: plan.project,
      url: `${plan.webUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(plan.project)}`,
    };

    const sections = (
      await o.db
        .select({
          name: planTasks.section,
          open: sql<number>`count(*) filter (where ${inArray(planTasks.state, OPEN_STATES)})`.mapWith(Number),
          total: sql<number>`count(*)`.mapWith(Number),
        })
        .from(planTasks)
        .groupBy(planTasks.section)
    ).sort((a, b) => sectionOrder(a.name, b.name));

    const base = and(q.section ? eq(planTasks.section, q.section) : undefined, ...terms(q.q).map(taskWord));
    const counts = await o.db
      .select({ state: planTasks.state, n: sql<number>`count(*)`.mapWith(Number) })
      .from(planTasks)
      .where(base)
      .groupBy(planTasks.state);
    const states = { ...empty };
    for (const c of counts) states[c.state] = c.n;

    const state = q.state ?? 'all';
    const wanted: TaskState[] | null =
      state === 'open' ? OPEN_STATES : (TASK_STATES as string[]).includes(state) ? [state as TaskState] : null;
    const rows = await o.db
      .select({
        identifier: planTasks.identifier,
        number: planTasks.number,
        title: planTasks.title,
        section: planTasks.section,
        state: planTasks.state,
        column: planTasks.column,
        priority: planTasks.priority,
        depth: planTasks.depth,
      })
      .from(planTasks)
      .where(and(base, wanted ? inArray(planTasks.state, wanted) : undefined))
      .orderBy(asc(planTasks.rank))
      .limit(LIST_LIMIT);
    const total = (wanted ?? TASK_STATES).reduce((n, st) => n + states[st], 0);
    return {
      states,
      sections,
      items: rows.map(({ number, ...r }) => ({ ...r, url: taskUrl(plan, number) })),
      total,
      source,
    };
  });
}
