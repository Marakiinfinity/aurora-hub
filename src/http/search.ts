// Search across the Hub, for the page's Ctrl+K box: GET /api/search?q=
// PRs and issues (open first, then the latest closed), milestones and
// TASKS.md lines, a few of each. The page adds its own cards.
//
// Every word must match. A number (`4732` or `#4732`) also finds that PR or
// issue, which then comes first.

import { and, desc, eq, ilike, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {} from '../auth/routes.js';
import type { Db } from '../db/client.js';
import { issues, milestones, pullRequests, taskLines } from '../db/schema.js';
import type { TaskMarker } from '../domain/tasks.js';
import { iso } from '../state/pr-state-store.js';
import { findRepoId } from '../widgets/snapshot.js';
import { like, terms } from './browse.js';

export interface SearchOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
}

/** Results of each kind at most. */
export const SEARCH_LIMITS = { prs: 8, issues: 8, milestones: 4, tasks: 5 } as const;

export interface SearchPr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  labels: string[];
  updatedAt: string;
}

export interface SearchIssue {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  type: string | null;
  status: string | null;
  assignees: string[];
  labels: string[];
  updatedAt: string;
}

export interface SearchMilestone {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  dueOn: string | null;
  open: number;
  closed: number;
}

export interface SearchTask {
  line: number;
  section: string;
  marker: TaskMarker;
  text: string;
  /** TASKS.md on GitHub at that line. */
  url: string;
}

export interface SearchAnswer {
  prs: SearchPr[];
  issues: SearchIssue[];
  milestones: SearchMilestone[];
  tasks: SearchTask[];
}

const EMPTY: SearchAnswer = { prs: [], issues: [], milestones: [], tasks: [] };

/** A word that is a number, `#` or not: the number. */
export function numberOf(word: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(word);
  return m ? Number(m[1]) : null;
}

/** A word matches one of the columns, or is the row's number. */
function wordMatch(word: string, number: SQL | null, columns: SQL[]): SQL {
  const n = numberOf(word);
  const text = or(...columns.map((c) => sql`${c} ilike ${like(word.replace(/^#/, ''))}`)) as SQL;
  return n != null && number ? (or(sql`${number} = ${n}`, text) as SQL) : text;
}

/** The asked number first, then open rows, then the latest. */
function rank(number: SQL, words: string[], state: SQL) {
  const n = words.map(numberOf).find((x) => x != null);
  return [...(n != null ? [desc(sql`(${number} = ${n})`)] : []), desc(sql`(${state} = 'open')`)];
}

/**
 * Not a bot's, as isBot decides (src/config/config.ts), in the query itself:
 * left out afterwards, many bot rows (a dependency bump touches dozens)
 * could fill the limit and hide the people's.
 */
function notBot(login: SQL, type: SQL, bots: string[]): SQL {
  const l = sql`lower(coalesce(${login}, ''))`;
  return and(
    sql`coalesce(${type}, '') <> 'Bot'`,
    sql`${l} not like '%[bot]'`,
    bots.length
      ? notInArray(
          l,
          bots.map((b) => b.toLowerCase()),
        )
      : undefined,
  ) as SQL;
}

export async function search(db: Db, repoId: number, q: unknown, o: Omit<SearchOptions, 'db'>): Promise<SearchAnswer> {
  // A lone `#` would match everything.
  const words = terms(q).filter((w) => w.replace(/^#/, ''));
  if (!words.length) return EMPTY;
  const p = pullRequests;
  const i = issues;
  const m = milestones;
  const t = taskLines;
  const [prRows, issueRows, milestoneRows, taskRows] = await Promise.all([
    db
      .select()
      .from(p)
      .where(
        and(
          eq(p.repoId, repoId),
          notBot(sql`${p.authorLogin}`, sql`${p.authorType}`, o.bots),
          ...words.map((w) =>
            wordMatch(w, sql`${p.number}`, [
              sql`${p.title}`,
              sql`${p.authorLogin}`,
              sql`${p.headRef}`,
              sql`${p.labels}::text`,
            ]),
          ),
        ),
      )
      .orderBy(...rank(sql`${p.number}`, words, sql`${p.state}`), desc(p.updatedAt))
      .limit(SEARCH_LIMITS.prs),
    db
      .select()
      .from(i)
      .where(
        and(
          eq(i.repoId, repoId),
          notBot(sql`${i.authorLogin}`, sql`${i.authorType}`, o.bots),
          ...words.map((w) =>
            wordMatch(w, sql`${i.number}`, [
              sql`${i.title}`,
              sql`${i.assignees}::text`,
              sql`${i.labels}::text`,
              sql`coalesce(${i.issueType}, '')`,
              sql`coalesce(${i.priority}, '')`,
              sql`coalesce(${i.boardStatus}, '')`,
            ]),
          ),
        ),
      )
      .orderBy(...rank(sql`${i.number}`, words, sql`${i.state}`), desc(i.updatedAt))
      .limit(SEARCH_LIMITS.issues),
    db
      .select()
      .from(m)
      .where(and(eq(m.repoId, repoId), ...words.map((w) => ilike(m.title, like(w)))))
      .orderBy(desc(sql`(${m.state} = 'open')`), desc(m.updatedAt))
      .limit(SEARCH_LIMITS.milestones),
    db
      .select({ line: t.line, section: t.section, marker: t.marker, text: t.text })
      .from(t)
      .where(and(eq(t.repoId, repoId), ...words.map((w) => ilike(t.text, like(w)))))
      // Open tasks before done ones, then in file order.
      .orderBy(sql`(${t.marker} = '✅')`, t.line)
      .limit(SEARCH_LIMITS.tasks),
  ]);
  const repoUrl = `https://github.com/${o.repo.owner}/${o.repo.name}`;

  return {
    prs: prRows.map((r) => ({
      number: r.number,
      title: r.title,
      url: r.url,
      author: r.authorLogin,
      state: r.state,
      draft: r.isDraft,
      labels: r.labels,
      updatedAt: iso(r.updatedAt),
    })),
    issues: issueRows.map((r) => ({
      number: r.number,
      title: r.title,
      url: r.url,
      state: r.state,
      type: r.issueType,
      status: r.boardStatus,
      assignees: r.assignees,
      labels: r.labels,
      updatedAt: iso(r.updatedAt),
    })),
    milestones: milestoneRows.map((r) => ({
      number: r.number,
      title: r.title,
      // Stored from a payload without one: GitHub's address is known anyway.
      url: r.url ?? `${repoUrl}/milestone/${r.number}`,
      state: r.state,
      dueOn: r.dueOn ? iso(r.dueOn) : null,
      open: r.openIssues,
      closed: r.closedIssues,
    })),
    tasks: taskRows.map((r) => ({ ...r, url: `${repoUrl}/blob/main/TASKS.md#L${r.line}` })),
  };
}

export async function registerSearch(app: FastifyInstance, o: SearchOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  let repoId: number | null = null;
  app.get('/api/search', { preHandler: [app.requireUser, noStore] }, async (req): Promise<SearchAnswer> => {
    repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name);
    if (repoId == null) return EMPTY;
    return search(o.db, repoId, (req.query as { q?: unknown }).q, o);
  });
}
