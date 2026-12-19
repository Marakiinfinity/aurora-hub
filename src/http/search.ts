// Search across the Hub, for the page's Ctrl+K box: GET /api/search?q=
// PRs and issues (open first, then the latest closed), milestones and
// the Viewer's tasks (from It's a Plan), a few of each. The page adds its own cards.
//
// Every word must match. People are found by their login or their Hub
// nickname. A number (`4732` or `#4732`) also finds that PR or
// issue, which then comes first. Qualifiers (`author:me label:render
// -is:draft`, src/domain/search-query.ts) narrow each kind; one a kind can't
// have (`status:` on a PR) leaves that kind out.
//
// GET /api/search/values?key=label&q=ren gives the values a qualifier can
// take, for the box's suggestions.
//
// Only what the reader's access shows (src/access/) is found: the PRs and
// issues it leaves out, and the branches of PRs when it shows only some.

import { and, asc, desc, eq, ilike, inArray, ne, not, notInArray, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Visibility } from '../access/access.js';
import type {} from '../auth/routes.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, milestones, personProfiles, planTasks, pullRequests } from '../db/schema.js';
import { OPEN_STATES, type TaskState, taskUrl } from '../domain/plan-tasks.js';
import {
  FILTER_KEYS,
  type FilterKey,
  parseSearch,
  type SearchFilter,
  type SearchQuery,
  searchesSomething,
} from '../domain/search-query.js';
import { iso } from '../state/pr-state-store.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { like } from './browse.js';
import { viewerOf } from './viewer.js';

export interface SearchOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  widgets: WidgetService;
  /** The It's a Plan project the tasks come from; null: no tasks searched. */
  plan?: { webUrl: string; project: string } | null;
}

/**
 * For someone who sees only some PRs or issues: the matches read, newest
 * first, before keeping what they see. Their own among older ones are not
 * found: narrowing the words or a filter (`author:me`) finds them.
 */
const SCOPED_READ = 300;

/** Results of each kind at most. */
export const SEARCH_LIMITS = { prs: 8, issues: 8, milestones: 4, tasks: 5 } as const;
/** When the query asks for one kind only (`pr:`, `is:issue`…): a longer list of it. */
export const ONE_KIND_LIMIT = 25;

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
  /** AV-123. */
  identifier: string;
  title: string;
  section: string;
  state: TaskState;
  /** The task in It's a Plan. */
  url: string;
}

export interface SearchAnswer {
  /** What the Hub understood: the page shows the qualifiers, each removable. */
  query: SearchQuery;
  prs: SearchPr[];
  issues: SearchIssue[];
  milestones: SearchMilestone[];
  tasks: SearchTask[];
  /** People whose login holds the word: one word, no filter. Their pages show all they are on. */
  people: string[];
}

const empty = (query: SearchQuery): SearchAnswer => ({
  query,
  prs: [],
  issues: [],
  milestones: [],
  tasks: [],
  people: [],
});
/** People listed at most. */
const PEOPLE_LIMIT = 4;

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

/** A jsonb list of names (labels, assignees) holds this one, in any case. */
const holds = (list: SQL, v: string) =>
  sql`exists (select 1 from jsonb_array_elements_text(${list}) as x(v) where lower(x.v) = ${v})`;

/**
 * A kind's conditions for the qualifiers, or null when a qualifier it can't
 * have (`status:` on a PR) rules it out. `on` gives a qualifier's condition,
 * or undefined when the kind doesn't have it; excluding one it doesn't have
 * (`-status:x` on a PR) keeps every row.
 */
export function filterSql(filters: SearchFilter[], on: (f: SearchFilter) => SQL | undefined): SQL[] | null {
  const out: SQL[] = [];
  for (const f of filters) {
    if (f.key === 'kind') continue;
    const c = on(f);
    if (!c) {
      if (!f.not) return null;
      continue;
    }
    // A null column is not a match, and not a match to exclude either.
    const known = sql`coalesce(${c}, false)`;
    out.push(f.not ? not(known) : known);
  }
  return out;
}

export async function search(
  db: Db,
  repoId: number,
  q: unknown,
  o: Omit<SearchOptions, 'db' | 'widgets'> & { me?: string | null; v: Visibility },
): Promise<SearchAnswer> {
  const query = parseSearch(q, o.me ?? null);
  const { words, filters, kinds } = query;
  if (!searchesSomething(query)) return empty(query);
  const shown = (k: keyof typeof SEARCH_LIMITS) => (kinds.length === 1 ? ONE_KIND_LIMIT : SEARCH_LIMITS[k]);
  const scoped = !o.v.full;
  const t = planTasks;
  /** AV-123 is that task (its project's prefix too); 123 or #123, the task of that number. */
  const taskIs = (w: string): SQL | null => {
    if (/^[a-z]+-\d+$/i.test(w)) return sql`lower(${t.identifier}) = ${w.toLowerCase()}`;
    const n = numberOf(w);
    return n != null ? sql`${t.number} = ${n}` : null;
  };
  const named = words.map(taskIs).filter((x): x is SQL => x != null);
  const taskNamed = named.length ? [desc(sql`(${or(...named)})`)] : [];
  const limit = (k: keyof typeof SEARCH_LIMITS) => (scoped && (k === 'prs' || k === 'issues') ? SCOPED_READ : shown(k));
  const v = o.v;
  const lower = (c: SQL) => sql`lower(${c})`;

  const p = pullRequests;
  const prFilters = kinds.includes('pr')
    ? filterSql(filters, (f) => {
        if (f.key === 'author') return sql`${lower(sql`${p.authorLogin}`)} = ${f.value}`;
        if (f.key === 'label') return holds(sql`${p.labels}`, f.value);
        if (f.key === 'branch') return sql`${p.headRef} ilike ${like(f.value)}`;
        if (f.key === 'is' && f.value === 'open') return sql`${p.state} = 'open'`;
        if (f.key === 'is' && f.value === 'closed') return sql`${p.state} <> 'open'`;
        if (f.key === 'is' && f.value === 'merged') return sql`${p.state} = 'merged'`;
        if (f.key === 'is' && f.value === 'draft') return sql`${p.isDraft}`;
        return undefined;
      })
    : null;
  const i = issues;
  const issueFilters = kinds.includes('issue')
    ? filterSql(filters, (f) => {
        if (f.key === 'author') return sql`${lower(sql`${i.authorLogin}`)} = ${f.value}`;
        if (f.key === 'assignee') return holds(sql`${i.assignees}`, f.value);
        if (f.key === 'label') return holds(sql`${i.labels}`, f.value);
        if (f.key === 'status') return sql`${lower(sql`${i.boardStatus}`)} = ${f.value}`;
        if (f.key === 'type') return sql`${lower(sql`${i.issueType}`)} = ${f.value}`;
        if (f.key === 'priority') return sql`${lower(sql`${i.priority}`)} = ${f.value}`;
        if (f.key === 'milestone')
          return sql`${i.milestoneNumber} in (select ${milestones.number} from ${milestones} where ${milestones.repoId} = ${repoId} and lower(${milestones.title}) = ${f.value})`;
        if (f.key === 'is' && f.value === 'open') return sql`${i.state} = 'open'`;
        if (f.key === 'is' && f.value === 'closed') return sql`${i.state} = 'closed'`;
        return undefined;
      })
    : null;
  const m = milestones;
  const milestoneFilters = kinds.includes('milestone')
    ? filterSql(filters, (f) =>
        f.key === 'is' && (f.value === 'open' || f.value === 'closed') ? sql`${m.state} = ${f.value}` : undefined,
      )
    : null;
  const open = inArray(t.state, OPEN_STATES);
  const plan = o.plan ?? null;
  const taskFilters =
    plan && kinds.includes('task')
      ? filterSql(filters, (f) =>
          f.key === 'is' && f.value === 'open'
            ? open
            : f.key === 'is' && f.value === 'closed'
              ? sql`not ${open}`
              : f.key === 'label'
                ? holds(sql`${t.labels}`, f.value)
                : f.key === 'priority'
                  ? sql`lower(${t.priority}) = ${f.value}`
                  : undefined,
        )
      : null;

  const none = Promise.resolve([]);
  const [prRows, issueRows, milestoneRows, taskRows] = await Promise.all([
    prFilters
      ? db
          .select()
          .from(p)
          .where(
            and(
              eq(p.repoId, repoId),
              notBot(sql`${p.authorLogin}`, sql`${p.authorType}`, o.bots),
              ...prFilters,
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
          .limit(limit('prs'))
      : none,
    issueFilters
      ? db
          .select()
          .from(i)
          .where(
            and(
              eq(i.repoId, repoId),
              notBot(sql`${i.authorLogin}`, sql`${i.authorType}`, o.bots),
              ...issueFilters,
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
          .limit(limit('issues'))
      : none,
    milestoneFilters
      ? db
          .select()
          .from(m)
          .where(and(eq(m.repoId, repoId), ...milestoneFilters, ...words.map((w) => ilike(m.title, like(w)))))
          .orderBy(desc(sql`(${m.state} = 'open')`), desc(m.updatedAt))
          .limit(limit('milestones'))
      : none,
    taskFilters
      ? db
          .select({ number: t.number, identifier: t.identifier, title: t.title, section: t.section, state: t.state })
          .from(t)
          .where(
            and(
              ...taskFilters,
              // Like PRs and issues: the task itself, or the words in its text.
              ...words.map((w) => {
                const text = or(
                  sql`${t.title} ilike ${like(w.replace(/^#/, ''))}`,
                  sql`${t.text} ilike ${like(w.replace(/^#/, ''))}`,
                ) as SQL;
                const exact = taskIs(w);
                return exact ? (or(exact, text) as SQL) : text;
              }),
            ),
          )
          // The task named first (never past the limit), open tasks before done
          // ones, then in the board's order.
          .orderBy(...taskNamed, desc(open), t.rank)
          .limit(limit('tasks'))
      : none,
  ]);
  const repoUrl = `https://github.com/${o.repo.owner}/${o.repo.name}`;
  const word = words.length === 1 && !filters.length ? (words[0] ?? '').replace(/^@/, '') : null;
  let people: string[] = [];
  // Someone's Hub nickname finds them too, its words in order (docs/access.md, "Nicknames and custom roles").
  const nicknamed =
    words.length && !filters.length
      ? (
          await db
            .select({ login: personProfiles.login })
            .from(personProfiles)
            .where(ilike(personProfiles.nickname, like(words.join(' '))))
            .limit(PEOPLE_LIMIT)
        ).map((r) => r.login)
      : [];
  if ((word && /^[a-z0-9-]+$/i.test(word)) || nicknamed.length) {
    const found = [
      ...nicknamed,
      ...(word && /^[a-z0-9-]+$/i.test(word)
        ? (
            await Promise.all([
              searchValues(db, repoId, 'author', word, o.bots),
              searchValues(db, repoId, 'assignee', word, o.bots),
            ])
          ).flat()
        : []),
    ];
    const unique = [...new Map(found.map((l) => [l.toLowerCase(), l])).values()];
    // Those called by the words first, then those starting with the word, authors or assignees alike; no bot assigned.
    const first = (l: string) =>
      nicknamed.includes(l.toLowerCase()) ? 0 : word && l.toLowerCase().startsWith(word) ? 1 : 2;
    people = unique
      .filter((l) => !isBot({ bots: o.bots }, l))
      .sort((a, b) => first(a) - first(b) || a.localeCompare(b))
      .slice(0, PEOPLE_LIMIT);
  }

  return {
    query,
    people,
    prs: prRows
      .filter((r) =>
        v.pr({
          number: r.number,
          author: r.authorLogin,
          labels: r.labels,
          closesIssues: r.closesIssues,
          refsIssues: r.refsIssues,
        }),
      )
      .slice(0, shown('prs'))
      .map((r) => ({
        number: r.number,
        title: r.title,
        url: r.url,
        author: r.authorLogin,
        state: r.state,
        draft: r.isDraft,
        labels: r.labels,
        updatedAt: iso(r.updatedAt),
      })),
    issues: issueRows
      .filter((r) => v.issue(r))
      .slice(0, shown('issues'))
      .map((r) => ({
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
    tasks: plan ? taskRows.map(({ number, ...r }) => ({ ...r, url: taskUrl(plan, number) })) : [],
  };
}

/** Values suggested at most for a qualifier. */
export const VALUES_LIMIT = 8;
/** What was typed of a value, at most: longer is no name. */
const VALUE_QUERY_MAX = 100;

/**
 * The values a qualifier can take, containing `q`: people, labels, board
 * columns, types, priorities, milestones, open PRs' branches. Those starting
 * with `q` first. Bots' names left out.
 */
export async function searchValues(
  db: Db,
  repoId: number,
  key: FilterKey,
  q: string,
  bots: string[],
): Promise<string[]> {
  const typed = q.trim().toLowerCase().slice(0, VALUE_QUERY_MAX);
  const want = like(typed);
  // `text%`: like() gives `%text%`.
  const starts = like(typed).slice(1);
  const distinct = async (rows: Promise<{ v: string | null }[]>) =>
    (await rows).map((r) => r.v).filter((v): v is string => !!v);
  // Sorted in the database, those starting with what was typed first: with
  // hundreds of names, a cut before sorting would lose the best ones.
  // By the selected columns' names: DISTINCT orders only by what it selects.
  const best = [desc(sql.identifier('s')), asc(sql.identifier('l'))];
  const PICK = VALUES_LIMIT * 2;
  // A jsonb list's names, one row each.
  const names = (list: SQL, table: typeof issues | typeof pullRequests) => {
    const sub = db
      .select({ v: sql<string>`jsonb_array_elements_text(${list})`.as('v') })
      .from(table)
      .where(eq(table.repoId, repoId))
      .as('names');
    return distinct(
      db
        .selectDistinct({ v: sub.v, s: sql`${sub.v} ilike ${starts}`.as('s'), l: sql`lower(${sub.v})`.as('l') })
        .from(sub)
        .where(ilike(sub.v, want))
        .orderBy(...best)
        .limit(PICK),
    );
  };
  const column = (c: SQL, table: typeof issues | typeof pullRequests | typeof milestones, extra?: SQL) =>
    distinct(
      db
        .selectDistinct({
          v: sql<string | null>`${c}`,
          s: sql`${c} ilike ${starts}`.as('s'),
          l: sql`lower(${c})`.as('l'),
        })
        .from(table)
        .where(and(eq(table.repoId, repoId), sql`${c} ilike ${want}`, extra))
        .orderBy(...best)
        .limit(PICK),
    );
  let found: string[] = [];
  if (key === 'author')
    found = [
      ...(await column(
        sql`${pullRequests.authorLogin}`,
        pullRequests,
        notBot(sql`${pullRequests.authorLogin}`, sql`${pullRequests.authorType}`, bots),
      )),
      ...(await column(
        sql`${issues.authorLogin}`,
        issues,
        notBot(sql`${issues.authorLogin}`, sql`${issues.authorType}`, bots),
      )),
    ];
  else if (key === 'assignee') found = await names(sql`${issues.assignees}`, issues);
  else if (key === 'label')
    found = [
      ...(await names(sql`${issues.labels}`, issues)),
      ...(await names(sql`${pullRequests.labels}`, pullRequests)),
    ];
  else if (key === 'status') found = await column(sql`${issues.boardStatus}`, issues);
  else if (key === 'type') found = await column(sql`${issues.issueType}`, issues);
  else if (key === 'priority') found = await column(sql`${issues.priority}`, issues);
  else if (key === 'milestone')
    found = await column(sql`${milestones.title}`, milestones, ne(milestones.state, 'closed'));
  else if (key === 'branch')
    found = await column(sql`${pullRequests.headRef}`, pullRequests, eq(pullRequests.state, 'open'));
  const start = typed;
  const seen = new Set<string>();
  return found
    .filter((v) => !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
    .sort(
      (a, b) =>
        Number(!a.toLowerCase().startsWith(start)) - Number(!b.toLowerCase().startsWith(start)) || a.localeCompare(b),
    )
    .slice(0, VALUES_LIMIT);
}

export async function registerSearch(app: FastifyInstance, o: SearchOptions) {
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const guarded = { preHandler: [app.requireUser, noStore] };
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  app.get('/api/search', guarded, async (req): Promise<SearchAnswer> => {
    const q = (req.query as { q?: unknown }).q;
    const me = (req.user as { login: string } | null)?.login ?? null;
    const id = await repo();
    const { v } = await o.widgets.view(viewerOf(req));
    // Before GitHub's first read the repository has no row: no PR, issue or
    // milestone matches an id no row has, while the tasks (It's a Plan's) still do.
    return search(o.db, id ?? -1, q, { repo: o.repo, bots: o.bots, plan: o.plan, me, v });
  });
  app.get('/api/search/values', guarded, async (req, reply) => {
    const { key, q } = req.query as { key?: string; q?: string };
    if (!(FILTER_KEYS as readonly string[]).includes(key ?? ''))
      return reply.code(400).send({ error: `key: one of ${FILTER_KEYS.join(', ')}` });
    const id = await repo();
    // A branch names its PR.
    if (key === 'branch' && (await o.widgets.view(viewerOf(req))).v.access.prs.level !== 'all') return { values: [] };
    return { values: id == null ? [] : await searchValues(o.db, id, key as FilterKey, String(q ?? ''), o.bots) };
  });
}
