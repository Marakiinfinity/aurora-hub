// Rows for everything that is not a PR: issues (with their board Status),
// milestones, releases, the default branch's head and its CI, merge-queue
// runs. Each has a GraphQL shape (backfill, reconcile, refresh) and, where a
// webhook carries it, the REST shape of the payload. Crash reports keep what
// the triage wrote in their body.

import { and, desc, eq, gte, lt, ne, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  checkRollups,
  crashReports,
  issues,
  milestones,
  type ReleaseAsset,
  releases,
  repos,
  runnerJobs,
  type StoredContext,
  taskLines,
  workflowRuns,
} from '../db/schema.js';
import { osFamily, readCrashReport, TRIAGED_LABEL, triageSignature } from '../domain/crash-report.js';
import type { GqlContext } from '../domain/pr-input.js';
import { hasQaLabel } from '../domain/qa.js';
import { FOR_REPORTER } from '../domain/reporter.js';
import type { TaskLine } from '../domain/tasks.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;
// biome-ignore lint/suspicious/noExplicitAny: REST payloads are untyped JSON
type Rest = Record<string, any>;

const now = () => new Date().toISOString();

// --- CI rollups -------------------------------------------------------------

export interface GqlRollup {
  state: string;
  contexts?: { nodes: GqlContext[] } | null;
}

/** GitHub's own rollup of a commit (authoritative over the one webhooks build). */
export async function storeGraphqlRollup(db: Conn, repoId: number, sha: string, rollup: GqlRollup | null | undefined) {
  const key = and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, sha));
  if (!rollup) {
    await db.delete(checkRollups).where(key);
    return;
  }
  const contexts: StoredContext[] = (rollup.contexts?.nodes ?? []).map((c) =>
    c.__typename === 'StatusContext' || (!c.__typename && 'context' in c)
      ? { kind: 'StatusContext', context: c.context ?? '', state: c.state ?? '', url: c.targetUrl ?? null }
      : {
          kind: 'CheckRun',
          name: c.name ?? '',
          status: c.status ?? null,
          conclusion: c.conclusion ?? null,
          startedAt: c.startedAt ?? null,
          url: c.detailsUrl ?? null,
        },
  );
  await db
    .insert(checkRollups)
    .values({ repoId, sha, state: rollup.state, contexts, source: 'graphql' })
    .onConflictDoUpdate({
      target: [checkRollups.repoId, checkRollups.sha],
      set: { state: rollup.state, contexts, source: 'graphql', updatedAt: now() },
    });
}

// --- The default branch's head ----------------------------------------------

export interface GqlHead {
  oid: string;
  committedDate: string;
  messageHeadline: string;
  statusCheckRollup?: GqlRollup | null;
}

export async function storeHead(db: Conn, repoId: number, head: GqlHead | null | undefined) {
  if (!head?.oid) return;
  await db
    .update(repos)
    .set({
      headSha: head.oid,
      headCommittedAt: head.committedDate,
      headMessage: head.messageHeadline,
      headRefreshRequestedAt: null,
      updatedAt: now(),
    })
    .where(eq(repos.id, repoId));
  await storeGraphqlRollup(db, repoId, head.oid, head.statusCheckRollup);
}

/** A check on the default branch's head changed: read GitHub's rollup again soon. */
export async function requestHeadRefresh(db: Conn, repoId: number, sha: string) {
  await db
    .update(repos)
    .set({ headRefreshRequestedAt: now() })
    .where(and(eq(repos.id, repoId), eq(repos.headSha, sha)));
}

// --- Issues -----------------------------------------------------------------

export interface GqlIssue {
  id?: string;
  databaseId?: number;
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  stateReason?: string | null;
  createdAt?: string;
  updatedAt: string;
  closedAt?: string | null;
  author?: { login: string; __typename?: string } | null;
  assignees?: { nodes: { login: string }[] };
  labels?: { nodes: { name: string }[] };
  milestone?: { number: number } | null;
  issueType?: { name: string } | null;
  parent?: { number: number; repository?: { databaseId: number } } | null;
  subIssuesSummary?: { total: number; completed: number } | null;
  issueFieldValues?: {
    nodes: ({ name?: string; field?: { name?: string; options?: { name: string }[] } | null } | null)[];
  } | null;
  projectItems?: {
    nodes: {
      createdAt: string;
      project: { title: string } | null;
      status?: { name?: string } | null;
      qa?: { name?: string } | null;
    }[];
  } | null;
  repository?: { databaseId: number };
  /** With QaFields (src/github/queries/qa-fields.graphql) only. */
  statusChanges?: { nodes: ({ createdAt?: string; project?: { title: string } | null } | null)[] } | null;
  comments?: { nodes: ({ author?: { login: string } | null; createdAt: string } | null)[] } | null;
}

/** The latest of these times, or null. */
const latest = (times: (string | undefined)[]) =>
  times.filter((t): t is string => !!t).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;

/**
 * From QaFields: when its Status last changed on project `projectName` (when
 * it was added to it, if the timeline shows no change: added with its
 * Status), and when its QA and its reporter last commented among the latest
 * comments. Without them (any other read): nothing, the stored values kept.
 */
function qaFieldsOf(
  i: GqlIssue,
  projectName: string,
  item: { createdAt: string } | undefined,
  qa: string | null | undefined,
) {
  const out: { statusSince?: string | null; qaCommentedAt?: string | null; reporterCommentedAt?: string | null } = {};
  const reporter = i.author?.login?.toLowerCase();
  if (i.comments !== undefined)
    out.reporterCommentedAt = reporter
      ? latest(
          (i.comments?.nodes ?? []).filter((c) => c?.author?.login.toLowerCase() === reporter).map((c) => c?.createdAt),
        )
      : null;
  if (i.statusChanges !== undefined)
    out.statusSince =
      latest(
        (i.statusChanges?.nodes ?? [])
          .filter((e) => e?.project?.title.toLowerCase() === projectName.toLowerCase())
          .map((e) => e?.createdAt),
      ) ??
      item?.createdAt ??
      null;
  if (i.comments !== undefined && qa !== undefined)
    out.qaCommentedAt = qa
      ? latest(
          (i.comments?.nodes ?? [])
            .filter((c) => c?.author?.login.toLowerCase() === qa.toLowerCase())
            .map((c) => c?.createdAt),
        )
      : null;
  return out;
}

/** The Priority field's value and its rank among the options (0 is the most urgent). */
export function priorityOf(i: Pick<GqlIssue, 'issueFieldValues'>): { name: string | null; rank: number | null } {
  const v = (i.issueFieldValues?.nodes ?? []).find((n) => n?.field?.name === 'Priority' && n.name);
  if (!v?.name) return { name: null, rank: null };
  const rank = (v.field?.options ?? []).findIndex((o) => o.name === v.name);
  return { name: v.name, rank: rank < 0 ? null : rank };
}

/** Stores an issue node; its board Status and QA are those on project `projectName`. */
export async function storeIssueNode(db: Conn, repoId: number, i: GqlIssue, projectName: string) {
  const item = (i.projectItems?.nodes ?? []).find((n) => n.project?.title.toLowerCase() === projectName.toLowerCase());
  const row = {
    repoId,
    number: i.number,
    githubId: i.databaseId ?? null,
    nodeId: i.id ?? null,
    title: i.title,
    url: i.url,
    state: i.state.toLowerCase() as 'open' | 'closed',
    authorLogin: i.author?.login ?? null,
    authorType: i.author?.__typename ?? null,
    assignees: (i.assignees?.nodes ?? []).map((a) => a.login),
    labels: (i.labels?.nodes ?? []).map((l) => l.name),
    milestoneNumber: i.milestone?.number ?? null,
    createdAt: i.createdAt ?? null,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt ?? null,
    boardStatus: item ? (item.status?.name ?? null) : null,
    boardAddedAt: item?.createdAt ?? null,
    // Absent from older recordings (undefined): left as stored.
    ...(!item ? { qa: null } : item.qa !== undefined ? { qa: item.qa?.name ?? null } : {}),
    ...qaFieldsOf(i, projectName, item, !item ? null : item.qa === undefined ? undefined : (item.qa?.name ?? null)),
    ...(i.stateReason !== undefined ? { stateReason: i.stateReason?.toLowerCase() ?? null } : {}),
    ...(i.issueFieldValues !== undefined ? { priority: priorityOf(i).name, priorityRank: priorityOf(i).rank } : {}),
    ...(i.issueType !== undefined ? { issueType: i.issueType?.name ?? null } : {}),
    // A parent in another repository would match an unrelated issue of ours by number.
    ...(i.parent !== undefined
      ? {
          parentNumber: i.parent && (i.parent.repository?.databaseId ?? repoId) === repoId ? i.parent.number : null,
        }
      : {}),
    ...(i.subIssuesSummary !== undefined
      ? { subTotal: i.subIssuesSummary?.total ?? null, subDone: i.subIssuesSummary?.completed ?? null }
      : {}),
  };
  const { repoId: _r, number: _n, ...rest } = row;
  // A list read before a webhook stored newer data doesn't put the older back;
  // the board's Status and the issue fields webhooks don't carry are taken anyway.
  const set: Record<string, unknown> = { ...rest };
  for (const key of WEBHOOK_FIELDS) set[key] = keepNewer(key);
  const values: typeof issues.$inferInsert = { ...row };
  // A QA's issue: when its QA last commented, and when its Status changed
  // (Today's To test). The SET expressions see the row as stored.
  const qaChanged = sql`lower(${issues.qa}) is distinct from lower(excluded.qa)`;
  if (i.statusChanges !== undefined) {
    // Read with QaFields. A QA's note older than the latest comments read
    // is kept: more than 20 comments after it don't bring the issue back.
    if ('qaCommentedAt' in row)
      set.qaCommentedAt = sql`case when ${qaChanged} then excluded.qa_commented_at else greatest(${issues.qaCommentedAt}, excluded.qa_commented_at) end`;
    // The reporter's too: never older than what was read before.
    if ('reporterCommentedAt' in row)
      set.reporterCommentedAt = sql`greatest(${issues.reporterCommentedAt}, excluded.reporter_commented_at)`;
  } else if (hasQaLabel(row.labels) || row.boardStatus === FOR_REPORTER) {
    // A QA's issue, or one waiting for its reporter, read without them (the
    // open issues list), its Status or its QA changed: read again with them
    // (the refresh), as a board webhook would ask. Another QA meanwhile: the
    // last one's note isn't theirs.
    const changed =
      'qa' in row
        ? sql`(${issues.boardStatus} is distinct from excluded.board_status or ${qaChanged})`
        : sql`${issues.boardStatus} is distinct from excluded.board_status`;
    const asked = new Date().toISOString();
    set.refreshRequestedAt = sql`case when ${changed} then ${asked}::timestamptz else ${issues.refreshRequestedAt} end`;
    if ('qa' in row) set.qaCommentedAt = sql`case when ${qaChanged} then null else ${issues.qaCommentedAt} end`;
    // New to the Hub: not read with them yet.
    values.refreshRequestedAt = asked;
  }
  await db
    .insert(issues)
    .values(values)
    .onConflictDoUpdate({ target: [issues.repoId, issues.number], set });
}

/** The issue fields an `issues` webhook writes too: those a list read before it mustn't overwrite. */
const WEBHOOK_FIELDS = [
  'githubId',
  'nodeId',
  'title',
  'url',
  'state',
  'authorLogin',
  'authorType',
  'assignees',
  'labels',
  'milestoneNumber',
  'createdAt',
  'updatedAt',
  'closedAt',
] as const;

/** The incoming value, unless the stored row is newer by GitHub's updated_at. */
function keepNewer(key: (typeof WEBHOOK_FIELDS)[number]) {
  const column = issues[key];
  return sql`case when excluded.updated_at >= ${issues.updatedAt} then excluded.${sql.identifier(column.name)} else ${column} end`;
}

/**
 * Issues stored open that GitHub no longer lists open: closed (or moved)
 * meanwhile. Not one a webhook updated after the list was asked for
 * (`listedAt`): the list may predate the change, and the next one decides.
 */
export async function closeIssuesNotIn(db: Conn, repoId: number, openNumbers: number[], listedAt: string) {
  const mine = and(eq(issues.repoId, repoId), eq(issues.state, 'open'), lt(issues.updatedAt, listedAt));
  const where = openNumbers.length ? and(mine, notInArray(issues.number, openNumbers)) : mine;
  const gone = await db.update(issues).set({ state: 'closed' }).where(where).returning({ n: issues.number });
  return gone.map((g) => g.n);
}

/**
 * A board item changed, or a QA's issue was commented on: the issue is read
 * again by node id (see the refresh). With `onlyIn`, only an issue the Hub
 * holds in that board column (a reporter's answer on one waiting for them).
 */
export async function requestIssueRefresh(db: Conn, nodeId: string, onlyIn?: string) {
  const hit = await db
    .update(issues)
    .set({ refreshRequestedAt: now() })
    .where(onlyIn ? and(eq(issues.nodeId, nodeId), eq(issues.boardStatus, onlyIn)) : eq(issues.nodeId, nodeId))
    .returning({ n: issues.number });
  if (hit.length || onlyIn) return;
  // An issue the Hub has not seen yet (just added to the board): remember the node.
  await db.execute(sql`
    insert into sync_meta (key, value) values ('issue-nodes', ${JSON.stringify([nodeId])}::jsonb)
    on conflict (key) do update set value = (
      select coalesce(jsonb_agg(distinct x), '[]'::jsonb)
      from jsonb_array_elements(coalesce(sync_meta.value, '[]'::jsonb) || excluded.value) x
    ), updated_at = now()`);
}

/** Board nodes read by the refresh: no longer waiting, the others left as they are. */
export async function forgetIssueNodes(db: Conn, nodeIds: string[]) {
  await db.execute(sql`
    update sync_meta set value = (
      select coalesce(jsonb_agg(x), '[]'::jsonb)
      from jsonb_array_elements(value) x
      where not exists (select 1 from jsonb_array_elements_text(${JSON.stringify(nodeIds)}::jsonb) y where y = x #>> '{}')
    ), updated_at = now()
    where key = 'issue-nodes'`);
  await db.execute(sql`delete from sync_meta where key = 'issue-nodes' and value = '[]'::jsonb`);
}

/**
 * The issue part of an `issues` payload. Board Status is left as it is:
 * payloads don't carry it. False when newer data was already stored (the
 * payload is older): nothing of it was written.
 */
export async function storeIssueRest(db: Conn, repoId: number, i: Rest): Promise<boolean> {
  const row = {
    repoId,
    number: i.number,
    githubId: i.id ?? null,
    nodeId: i.node_id ?? null,
    title: i.title,
    url: i.html_url,
    state: (i.state === 'closed' ? 'closed' : 'open') as 'open' | 'closed',
    stateReason: i.state_reason ?? null,
    authorLogin: i.user?.login ?? null,
    authorType: i.user?.type ?? null,
    assignees: (i.assignees ?? []).map((a: { login: string }) => a.login),
    labels: (i.labels ?? []).map((l: { name: string }) => l.name),
    milestoneNumber: i.milestone?.number ?? null,
    createdAt: i.created_at ?? null,
    updatedAt: i.updated_at ?? now(),
    closedAt: i.closed_at ?? null,
  };
  const { repoId: _r, number: _n, ...set } = row;
  const written = await db
    .insert(issues)
    .values(row)
    // Not over newer data: deliveries arrive out of order, and a redelivery
    // asked for at start may be a day old.
    .onConflictDoUpdate({
      target: [issues.repoId, issues.number],
      set,
      setWhere: sql`excluded.updated_at >= ${issues.updatedAt}`,
    })
    .returning({ n: issues.number });
  if (!written.length) return false;
  // The milestone's counts in an old payload are as old.
  if (i.milestone) await storeMilestoneRest(db, repoId, i.milestone);
  return true;
}

// --- Crash reports ------------------------------------------------------------

/** A crash report issue as CrashIssues gives it: it carries `crash-triaged` (the query's filter). */
export interface GqlCrashIssue {
  number: number;
  title: string;
  url: string;
  state: string;
  stateReason?: string | null;
  createdAt?: string | null;
  updatedAt: string;
  closedAt?: string | null;
  body?: string | null;
}

interface CrashIssue {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  stateReason: string | null;
  createdAt: string | null;
  updatedAt: string;
  closedAt: string | null;
  body: string | null;
  /** Carries `crash-triaged`. */
  triaged: boolean;
}

/**
 * Keeps what the Hub reads of a crash report issue, or forgets an issue that
 * is none (any more). A signature counts only on an issue the triage
 * labelled. Never over newer data: a list and a webhook can cross.
 */
async function storeCrash(db: Conn, repoId: number, c: CrashIssue) {
  const report = readCrashReport(c.body);
  const triaged = c.triaged;
  const key = and(eq(crashReports.repoId, repoId), eq(crashReports.number, c.number));
  if (!report && !triaged) {
    await db.delete(crashReports).where(and(key, sql`${crashReports.updatedAt} <= ${c.updatedAt}`));
    return;
  }
  const row = {
    repoId,
    number: c.number,
    title: c.title,
    url: c.url,
    state: c.state,
    stateReason: c.stateReason,
    triaged,
    signature: triaged ? triageSignature(c.body) : null,
    version: report?.version ?? null,
    kind: report?.kind ?? null,
    os: report ? osFamily(report.system) : null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    closedAt: c.closedAt,
  };
  const { repoId: _r, number: _n, ...set } = row;
  await db
    .insert(crashReports)
    .values(row)
    .onConflictDoUpdate({
      target: [crashReports.repoId, crashReports.number],
      set,
      setWhere: sql`excluded.updated_at >= ${crashReports.updatedAt}`,
    });
}

export function storeCrashNode(db: Conn, repoId: number, c: GqlCrashIssue) {
  return storeCrash(db, repoId, {
    number: c.number,
    title: c.title,
    url: c.url,
    state: c.state === 'CLOSED' ? 'closed' : 'open',
    stateReason: c.stateReason ? c.stateReason.toLowerCase() : null,
    createdAt: c.createdAt ?? null,
    updatedAt: c.updatedAt,
    closedAt: c.closedAt ?? null,
    body: c.body ?? null,
    triaged: true,
  });
}

/** An `issues` webhook's issue. */
export function storeCrashRest(db: Conn, repoId: number, i: Rest) {
  return storeCrash(db, repoId, {
    number: i.number,
    title: i.title,
    url: i.html_url,
    state: i.state === 'closed' ? 'closed' : 'open',
    stateReason: typeof i.state_reason === 'string' ? i.state_reason.toLowerCase() : null,
    createdAt: i.created_at ?? null,
    updatedAt: i.updated_at ?? now(),
    closedAt: i.closed_at ?? null,
    body: typeof i.body === 'string' ? i.body : null,
    // -contains ignores case; GitHub's label names do too.
    triaged: (i.labels ?? []).some((l: { name: string }) => String(l.name).toLowerCase() === TRIAGED_LABEL),
  });
}

export async function deleteCrash(db: Conn, repoId: number, number: number) {
  await db.delete(crashReports).where(and(eq(crashReports.repoId, repoId), eq(crashReports.number, number)));
}

// --- Milestones ---------------------------------------------------------------

export interface GqlMilestone {
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED';
  url: string;
  dueOn: string | null;
  closedAt: string | null;
  updatedAt: string;
  openIssues: { totalCount: number };
  closedIssues: { totalCount: number };
}

async function upsertMilestone(db: Conn, row: typeof milestones.$inferInsert) {
  const { repoId: _r, number: _n, ...set } = row;
  await db
    .insert(milestones)
    .values(row)
    .onConflictDoUpdate({ target: [milestones.repoId, milestones.number], set });
}

export async function storeMilestoneNode(db: Conn, repoId: number, m: GqlMilestone) {
  await upsertMilestone(db, {
    repoId,
    number: m.number,
    title: m.title,
    state: m.state === 'CLOSED' ? 'closed' : 'open',
    url: m.url,
    dueOn: m.dueOn,
    openIssues: m.openIssues.totalCount,
    closedIssues: m.closedIssues.totalCount,
    closedAt: m.closedAt,
    updatedAt: m.updatedAt,
  });
}

/** A milestone object from a `milestone` or `issues` payload (they carry the counts). */
export async function storeMilestoneRest(db: Conn, repoId: number, m: Rest) {
  await upsertMilestone(db, {
    repoId,
    number: m.number,
    title: m.title,
    state: m.state === 'closed' ? 'closed' : 'open',
    url: m.html_url ?? null,
    dueOn: m.due_on ?? null,
    openIssues: m.open_issues ?? 0,
    closedIssues: m.closed_issues ?? 0,
    closedAt: m.closed_at ?? null,
    updatedAt: m.updated_at ?? now(),
  });
}

/** The milestones GitHub lists are all there are: drop the others (deleted). */
/**
 * Deletes the milestones `numbers` doesn't hold. With `from`, only from that
 * number up: the list then holds the newest ones only, and the older are
 * kept as the webhooks left them.
 */
export async function keepOnlyMilestones(db: Conn, repoId: number, numbers: number[], from?: number) {
  const mine =
    from === undefined
      ? eq(milestones.repoId, repoId)
      : and(eq(milestones.repoId, repoId), gte(milestones.number, from));
  await db.delete(milestones).where(numbers.length ? and(mine, notInArray(milestones.number, numbers)) : mine);
}

// --- Releases -----------------------------------------------------------------

export interface GqlRelease {
  databaseId: number;
  tagName: string;
  name: string | null;
  isPrerelease: boolean;
  isDraft: boolean;
  url: string;
  publishedAt: string | null;
  updatedAt: string;
  releaseAssets?: {
    nodes: { name: string; size: number; downloadCount: number; downloadUrl: string }[];
  } | null;
}

async function upsertRelease(db: Conn, row: typeof releases.$inferInsert) {
  const { id: _i, ...set } = row;
  await db.insert(releases).values(row).onConflictDoUpdate({ target: releases.id, set });
}

export async function storeReleaseNode(db: Conn, repoId: number, r: GqlRelease) {
  await upsertRelease(db, {
    id: r.databaseId,
    repoId,
    tag: r.tagName,
    name: r.name,
    prerelease: r.isPrerelease,
    draft: r.isDraft,
    url: r.url,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    assets: (r.releaseAssets?.nodes ?? []).map(
      (a): ReleaseAsset => ({ name: a.name, size: a.size, downloads: a.downloadCount, url: a.downloadUrl }),
    ),
  });
}

export async function storeReleaseRest(db: Conn, repoId: number, r: Rest) {
  await upsertRelease(db, {
    id: r.id,
    repoId,
    tag: r.tag_name,
    name: r.name ?? null,
    prerelease: !!r.prerelease,
    draft: !!r.draft,
    url: r.html_url ?? null,
    publishedAt: r.published_at ?? null,
    updatedAt: r.updated_at ?? r.published_at ?? now(),
    assets: (r.assets ?? []).map(
      (a: Rest): ReleaseAsset => ({
        name: a.name,
        size: a.size ?? null,
        downloads: a.download_count ?? null,
        url: a.browser_download_url ?? null,
      }),
    ),
  });
}

export async function deleteRelease(db: Conn, id: number) {
  await db.delete(releases).where(eq(releases.id, id));
}

// --- Merge-queue runs ---------------------------------------------------------

/** Keeps a merge_group workflow run (REST shape: webhook or the runs list). */
export async function storeQueueRun(db: Conn, repoId: number, r: Rest) {
  if (r.event !== 'merge_group' || !r.id) return;
  const row = {
    id: r.id,
    repoId,
    name: r.name ?? null,
    event: r.event,
    status: r.status ?? null,
    conclusion: r.conclusion ?? null,
    headSha: r.head_sha ?? null,
    headBranch: r.head_branch ?? null,
    url: r.html_url ?? null,
    createdAt: r.created_at ?? null,
    updatedAt: r.updated_at ?? null,
  };
  const { id: _i, ...set } = row;
  await db.insert(workflowRuns).values(row).onConflictDoUpdate({ target: workflowRuns.id, set });
}

/** Only the newest runs matter. */
export async function pruneQueueRuns(db: Conn, repoId: number, keep = 30) {
  const newest = await db
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(eq(workflowRuns.repoId, repoId))
    .orderBy(desc(workflowRuns.createdAt))
    .limit(keep);
  if (!newest.length) return;
  await db.delete(workflowRuns).where(
    and(
      eq(workflowRuns.repoId, repoId),
      notInArray(
        workflowRuns.id,
        newest.map((n) => n.id),
      ),
    ),
  );
}

/** Replaces the repository's TASKS.md lines (src/domain/tasks.ts parseTaskLines). */
export async function storeTaskLines(db: Db, repoId: number, lines: TaskLine[]) {
  await db.transaction(async (tx) => {
    await tx.delete(taskLines).where(eq(taskLines.repoId, repoId));
    // In chunks: thousands of lines, well under Postgres's parameter limit each.
    for (let i = 0; i < lines.length; i += 500) {
      const chunk = lines.slice(i, i + 500).map((l) => ({ repoId, ...l }));
      if (chunk.length) await tx.insert(taskLines).values(chunk);
    }
  });
}

export async function hasTaskLines(db: Conn, repoId: number): Promise<boolean> {
  const [row] = await db.select({ line: taskLines.line }).from(taskLines).where(eq(taskLines.repoId, repoId)).limit(1);
  return !!row;
}

// --- Self-hosted runner jobs --------------------------------------------------

/** Whether a job asked for a self-hosted runner (its `runs-on` labels). */
export const selfHosted = (labels: unknown) =>
  Array.isArray(labels) && labels.some((l) => typeof l === 'string' && l.toLowerCase() === 'self-hosted');

/** How far a job has got: a late webhook never moves it back. */
const STAGE: Record<string, number> = { queued: 0, waiting: 0, pending: 0, requested: 0, in_progress: 1, completed: 2 };

/**
 * A `workflow_job` payload's job (or the REST job read again), when it asked
 * for a self-hosted runner. Others are ignored: hosted runners are GitHub's.
 */
export async function storeRunnerJob(db: Conn, repoId: number, job: Rest, workflow: string | null = null) {
  if (!job?.id || !selfHosted(job.labels)) return;
  const [old] = await db.select({ status: runnerJobs.status }).from(runnerJobs).where(eq(runnerJobs.id, job.id));
  const status = String(job.status ?? 'queued');
  if (old && (STAGE[old.status] ?? 0) > (STAGE[status] ?? 0)) return;
  const row = {
    id: job.id,
    repoId,
    runId: job.run_id ?? null,
    name: String(job.name ?? 'job'),
    workflow: job.workflow_name ?? workflow,
    labels: (job.labels as string[]).filter((l) => typeof l === 'string'),
    runnerName: job.runner_name ?? null,
    status,
    conclusion: job.conclusion ?? null,
    url: job.html_url ?? null,
    createdAt: job.created_at ?? job.started_at ?? now(),
    startedAt: status === 'queued' || status === 'waiting' ? null : (job.started_at ?? null),
    completedAt: job.completed_at ?? null,
    updatedAt: now(),
  };
  const { id: _i, ...set } = row;
  await db.insert(runnerJobs).values(row).onConflictDoUpdate({ target: runnerJobs.id, set });
}

/** Jobs finished more than a week ago, and open ones GitHub gave up on long ago. */
export async function pruneRunnerJobs(db: Conn, repoId: number, at = new Date()) {
  const week = new Date(at.getTime() - 7 * 86_400_000).toISOString();
  await db.delete(runnerJobs).where(and(eq(runnerJobs.repoId, repoId), lt(runnerJobs.createdAt, week)));
}

/** Open jobs no webhook has touched for `minutes`: the reconcile reads them again. */
export async function staleRunnerJobs(db: Conn, repoId: number, minutes: number, at = new Date(), limit = 10) {
  const before = new Date(at.getTime() - minutes * 60_000).toISOString();
  return db
    .select({ id: runnerJobs.id })
    .from(runnerJobs)
    .where(and(eq(runnerJobs.repoId, repoId), ne(runnerJobs.status, 'completed'), lt(runnerJobs.updatedAt, before)))
    .orderBy(runnerJobs.updatedAt)
    .limit(limit);
}

export async function deleteRunnerJob(db: Conn, id: number) {
  await db.delete(runnerJobs).where(eq(runnerJobs.id, id));
}
