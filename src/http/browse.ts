// Browsing the board and TASKS.md, for the Board and Tasks widgets: one list
// at a time, searched on the Hub (the page only draws what comes back).
//
//   GET /api/board?list=Todo&q=crash&mine=1
//     list: a board Status, `epics` (open issues of type Epic) or `all`
//     → { lists: [{key, label, count}], items: [...], total }
//   GET /api/tasks?marker=open&section=Priority&q=fog
//     marker: ⬜ 🔧 🟡 ✅, `open` (all but ✅) or `all`; section: a `## ` name
//     → { markers: {…counts}, sections: [{name, open, total}], items: [...], total, fileUrl }
//
// The board holds only the issues the reader's access shows (src/access/),
// and links only the PRs it shows.

import { and, asc, eq, ilike, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests, taskLines } from '../db/schema.js';
import { withClaims } from '../domain/contribute.js';
import { linkedIssues } from '../domain/issue-refs.js';
import type { TaskMarker } from '../domain/tasks.js';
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
}

/** Rows a list returns at most; the total says how many matched. */
export const LIST_LIMIT = 200;
const MARKERS: TaskMarker[] = ['⬜', '🔧', '🟡', '✅'];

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
  line: number;
  section: string;
  marker: TaskMarker;
  depth: number;
  text: string;
}

export interface TasksAnswer {
  markers: Record<TaskMarker, number>;
  sections: { name: string; open: number; total: number }[];
  items: TaskItem[];
  total: number;
  /** TASKS.md on GitHub; `#L<line>` points at a task. */
  fileUrl: string;
}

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
    const q = req.query as { marker?: string; section?: string; q?: string };
    const fileUrl = `https://github.com/${o.repo.owner}/${o.repo.name}/blob/main/TASKS.md`;
    const empty = { '⬜': 0, '🔧': 0, '🟡': 0, '✅': 0 };
    const id = await repo();
    if (id == null) return { markers: empty, sections: [], items: [], total: 0, fileUrl };

    const sections = await o.db
      .select({
        name: taskLines.section,
        open: sql<number>`count(*) filter (where ${taskLines.marker} <> '✅')`.mapWith(Number),
        total: sql<number>`count(*)`.mapWith(Number),
        first: sql<number>`min(${taskLines.line})`.mapWith(Number),
      })
      .from(taskLines)
      .where(eq(taskLines.repoId, id))
      .groupBy(taskLines.section)
      .orderBy(sql`min(${taskLines.line})`);

    const base = and(
      eq(taskLines.repoId, id),
      q.section ? eq(taskLines.section, q.section) : undefined,
      ...terms(q.q).map((w) => ilike(taskLines.text, like(w))),
    );
    const counts = await o.db
      .select({ marker: taskLines.marker, n: sql<number>`count(*)`.mapWith(Number) })
      .from(taskLines)
      .where(base)
      .groupBy(taskLines.marker);
    const markers = { ...empty };
    for (const c of counts) markers[c.marker] = c.n;

    const marker = q.marker ?? 'all';
    const wanted: TaskMarker[] | null =
      marker === 'open' ? ['⬜', '🔧', '🟡'] : (MARKERS as string[]).includes(marker) ? [marker as TaskMarker] : null;
    const where = and(base, wanted ? inArray(taskLines.marker, wanted) : undefined);
    const items = await o.db
      .select({
        line: taskLines.line,
        section: taskLines.section,
        marker: taskLines.marker,
        depth: taskLines.depth,
        text: taskLines.text,
      })
      .from(taskLines)
      .where(where)
      .orderBy(asc(taskLines.line))
      .limit(LIST_LIMIT);
    const total = wanted
      ? wanted.reduce((n, m) => n + markers[m], 0)
      : Object.values(markers).reduce((a, b) => a + b, 0);
    return {
      markers,
      sections: sections.map(({ name, open, total: t }) => ({ name, open, total: t })),
      items,
      total,
      fileUrl,
    };
  });
}
