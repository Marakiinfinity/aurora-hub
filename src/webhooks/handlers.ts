// Turns webhook payloads into rows. Each handler returns the PR numbers it
// touched, so the worker can recompute their state. What a payload does not
// carry (commit parent counts, queue position, reviewDecision, GitHub's own
// rollup) is filled by a GraphQL refresh of the PR, requested here.

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  checkRollups,
  issues,
  mergeQueueEntries,
  prComments,
  pullRequests,
  repos,
  type StoredContext,
} from '../db/schema.js';
import { rollupState, upsertContext } from '../domain/rollup.js';

/**
 * Comments prs.ps1 may read the body of; any other comment only keeps its
 * time. Wider than the rules' headings on purpose (both JavaScript's and
 * .NET's whitespace), so no body the rules could match is ever dropped.
 */
export const REVIEW_RELEVANT = /^[\s\u0085]*## (Review|Relecture|Maintainer review|Changes requested)/i;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
// biome-ignore lint/suspicious/noExplicitAny: webhook payloads are untyped JSON
type Payload = Record<string, any>;
export type Handler = (tx: Tx, p: Payload) => Promise<number[]>;

const now = () => new Date().toISOString();

async function upsertRepo(tx: Tx, p: Payload): Promise<number | null> {
  const r = p.repository;
  if (!r?.id) return null;
  await tx
    .insert(repos)
    .values({ id: r.id, owner: r.owner?.login ?? '', name: r.name, defaultBranch: r.default_branch ?? 'main' })
    .onConflictDoUpdate({
      target: repos.id,
      set: { owner: r.owner?.login ?? '', name: r.name, defaultBranch: r.default_branch ?? 'main', updatedAt: now() },
    });
  return r.id;
}

async function requestRefresh(tx: Tx, repoId: number, numbers: number[]) {
  if (numbers.length === 0) return;
  await tx
    .update(pullRequests)
    .set({ refreshRequestedAt: now() })
    .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, numbers)));
}

async function prsWithHead(tx: Tx, repoId: number, sha: string): Promise<number[]> {
  const rows = await tx
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.headSha, sha), eq(pullRequests.state, 'open')));
  return rows.map((r) => r.number);
}

const pullRequest: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const pr = p.pull_request;
  if (!repoId || !pr) return [];
  const row = {
    repoId,
    number: pr.number,
    githubId: pr.id,
    title: pr.title,
    url: pr.html_url,
    authorLogin: pr.user?.login ?? null,
    authorType: pr.user?.type ?? null,
    authorAssociation: pr.author_association ?? null,
    state: (pr.merged_at ? 'merged' : pr.state) as 'open' | 'closed' | 'merged',
    isDraft: !!pr.draft,
    labels: (pr.labels ?? []).map((l: { name: string }) => l.name),
    headSha: pr.head?.sha ?? null,
    headRef: pr.head?.ref ?? null,
    headRepoFullName: pr.head?.repo?.full_name ?? null,
    baseRef: pr.base?.ref ?? null,
    autoMerge: !!pr.auto_merge,
    additions: pr.additions ?? null,
    deletions: pr.deletions ?? null,
    createdAt: pr.created_at ?? null,
    updatedAt: pr.updated_at ?? now(),
    closedAt: pr.closed_at ?? null,
    mergedAt: pr.merged_at ?? null,
    refreshRequestedAt: now(),
  };
  const { repoId: _r, number: _n, ...set } = row;
  await tx
    .insert(pullRequests)
    .values(row)
    .onConflictDoUpdate({ target: [pullRequests.repoId, pullRequests.number], set });

  const entry = and(eq(mergeQueueEntries.repoId, repoId), eq(mergeQueueEntries.prNumber, pr.number));
  if (p.action === 'enqueued') {
    await tx.insert(mergeQueueEntries).values({ repoId, prNumber: pr.number, enqueuedAt: now() }).onConflictDoNothing();
  } else if (p.action === 'dequeued' || p.action === 'closed') {
    await tx.delete(mergeQueueEntries).where(entry);
  }
  return [pr.number];
};

const issueComment: Handler = async (tx, p) => {
  if (!p.issue?.pull_request) return []; // a plain issue: not a PR comment
  const repoId = await upsertRepo(tx, p);
  const c = p.comment;
  if (!repoId || !c) return [];
  const number = p.issue.number;
  if (p.action === 'deleted') {
    await tx.delete(prComments).where(eq(prComments.id, c.id));
    return [number];
  }
  const row = {
    id: c.id,
    repoId,
    prNumber: number,
    authorLogin: c.user?.login ?? null,
    body: typeof c.body === 'string' && REVIEW_RELEVANT.test(c.body) ? c.body : null,
    createdAt: c.created_at,
    updatedAt: c.updated_at ?? null,
  };
  await tx
    .insert(prComments)
    .values(row)
    .onConflictDoUpdate({ target: prComments.id, set: { body: row.body, updatedAt: row.updatedAt } });
  return [number];
};

async function storeContext(tx: Tx, repoId: number, sha: string, ctx: StoredContext) {
  const [existing] = await tx
    .select()
    .from(checkRollups)
    .where(and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, sha)));
  const contexts = upsertContext(existing?.contexts ?? [], ctx);
  const state = rollupState(contexts);
  await tx
    .insert(checkRollups)
    .values({ repoId, sha, contexts, state, source: 'webhook' })
    .onConflictDoUpdate({
      target: [checkRollups.repoId, checkRollups.sha],
      set: { contexts, state, source: 'webhook', updatedAt: now() },
    });
}

const checkRun: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const run = p.check_run;
  if (!repoId || !run?.head_sha) return [];
  await storeContext(tx, repoId, run.head_sha, {
    kind: 'CheckRun',
    name: run.name,
    status: run.status ? String(run.status).toUpperCase() : null,
    conclusion: run.conclusion ? String(run.conclusion).toUpperCase() : null,
    startedAt: run.started_at ?? null,
  });
  const numbers = await prsWithHead(tx, repoId, run.head_sha);
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

const status: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  if (!repoId || !p.sha || !p.context) return [];
  await storeContext(tx, repoId, p.sha, {
    kind: 'StatusContext',
    context: p.context,
    state: String(p.state).toUpperCase(),
  });
  const numbers = await prsWithHead(tx, repoId, p.sha);
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

const checkSuite: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const sha = p.check_suite?.head_sha;
  if (!repoId || !sha) return [];
  const numbers = await prsWithHead(tx, repoId, sha);
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

const pullRequestReview: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const number = p.pull_request?.number;
  if (!repoId || !number) return [];
  await requestRefresh(tx, repoId, [number]);
  return [number];
};

/** Queue positions move for every entry: refresh all queued PRs. */
const mergeGroup: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  if (!repoId) return [];
  const rows = await tx
    .select({ number: mergeQueueEntries.prNumber })
    .from(mergeQueueEntries)
    .where(eq(mergeQueueEntries.repoId, repoId));
  const numbers = rows.map((r) => r.number);
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

/** Issues (not PRs): kept for the "My queue" widget. Returns no PR numbers. */
const issuesEvent: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const i = p.issue;
  if (!repoId || !i || i.pull_request) return [];
  if (p.action === 'deleted' || p.action === 'transferred') {
    await tx.delete(issues).where(and(eq(issues.repoId, repoId), eq(issues.number, i.number)));
    return [];
  }
  const row = {
    repoId,
    number: i.number,
    githubId: i.id ?? null,
    title: i.title,
    url: i.html_url,
    state: (i.state === 'closed' ? 'closed' : 'open') as 'open' | 'closed',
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
  await tx
    .insert(issues)
    .values(row)
    .onConflictDoUpdate({ target: [issues.repoId, issues.number], set });
  return [];
};

/**
 * A workflow run started, awaits approval, or was approved: the refresh
 * reads the head commit's check suites again (runs awaiting approval).
 */
const workflowRun: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const r = p.workflow_run;
  if (!repoId || !r || r.event !== 'pull_request') return [];
  const named = (r.pull_requests ?? []).map((x: { number: number }) => x.number);
  const numbers = [...new Set([...named, ...(r.head_sha ? await prsWithHead(tx, repoId, r.head_sha) : [])])];
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

export const handlers: Record<string, Handler> = {
  workflow_run: workflowRun,
  issues: issuesEvent,
  pull_request: pullRequest,
  issue_comment: issueComment,
  check_run: checkRun,
  check_suite: checkSuite,
  status,
  pull_request_review: pullRequestReview,
  merge_group: mergeGroup,
};

/** Keeps the comment table small: only the last 10 per PR matter (prs.ps1). */
export async function pruneComments(db: Db) {
  await db.execute(sql`
    delete from pr_comments c using (
      select id, row_number() over (partition by repo_id, pr_number order by created_at desc) as rn
      from pr_comments
    ) r where c.id = r.id and r.rn > 10`);
}
