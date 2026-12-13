// Turns webhook payloads into rows. Each handler returns the PR numbers it
// touched, so the worker can recompute their state. What a payload does not
// carry (commit parent counts, queue position, reviewDecision, GitHub's own
// rollup) is filled by a GraphQL refresh of the PR, requested here.

import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  checkRollups,
  issues,
  mergeQueueEntries,
  milestones,
  prComments,
  pullRequests,
  repos,
  type StoredContext,
  syncMeta,
} from '../db/schema.js';
import { refsIssues } from '../domain/issue-refs.js';
import { isTeamComment } from '../domain/pr-state.js';
import { hasQaLabel } from '../domain/qa.js';
import { FOR_REPORTER } from '../domain/reporter.js';
import { rollupState, upsertContext } from '../domain/rollup.js';
import { readBackReport } from '../qa/runs.js';
import {
  deleteCrash,
  deleteRelease,
  requestHeadRefresh,
  requestIssueRefresh,
  storeCrashRest,
  storeIssueRest,
  storeMilestoneRest,
  storeQueueRun,
  storeReleaseRest,
  storeRunnerJob,
} from '../sync/repo-store.js';
import { logReviews, TEAM_REVIEW, unlogReviews } from '../sync/review-log.js';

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
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.headSha, sha), eq(pullRequests.state, 'open')))
    .orderBy(pullRequests.number);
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
    // '' for an empty description, as GraphQL gives it: null stays "not read yet".
    ...('body' in pr ? { body: pr.body ?? '', refsIssues: refsIssues(pr.body, pr.html_url) } : {}),
    authorLogin: pr.user?.login ?? null,
    authorType: pr.user?.type ?? null,
    authorAssociation: pr.author_association ?? null,
    state: (pr.merged_at ? 'merged' : pr.state) as 'open' | 'closed' | 'merged',
    isDraft: !!pr.draft,
    labels: (pr.labels ?? []).map((l: { name: string }) => l.name),
    headSha: pr.head?.sha ?? null,
    headRef: pr.head?.ref ?? null,
    // true / false once GitHub has worked it out; null leaves the stored value.
    ...(typeof pr.mergeable === 'boolean' ? { mergeable: pr.mergeable ? 'MERGEABLE' : 'CONFLICTING' } : {}),
    headRepoFullName: pr.head?.repo?.full_name ?? null,
    baseRef: pr.base?.ref ?? null,
    autoMerge: !!pr.auto_merge,
    additions: pr.additions ?? null,
    deletions: pr.deletions ?? null,
    createdAt: pr.created_at ?? null,
    updatedAt: pr.updated_at ?? now(),
    closedAt: pr.closed_at ?? null,
    mergedAt: pr.merged_at ?? null,
    // Absent from some payloads: left as stored, and the refresh reads it.
    ...('merged_by' in pr ? { mergedBy: pr.merged_by?.login ?? null } : {}),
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
  if (!p.issue?.pull_request) {
    // A QA's report the Hub posted, back from GitHub (#101, PR 9b): its comment kept, or withdrawn
    // once deleted or its verdict edited out. Only the Hub's own: matched to the write that posted it,
    // then by its id (an edit may take the Hub's lines out with the rest).
    const c = p.comment;
    if (c?.id && p.issue?.number && (p.action !== 'created' || /<!-- aurora-hub write \d+ -->/.test(c.body ?? '')))
      await readBackReport(tx, {
        issue: p.issue.number,
        action: p.action ?? '',
        id: c.id,
        body: typeof c.body === 'string' ? c.body : null,
        author: c.user?.login ?? null,
        url: typeof c.html_url === 'string' ? c.html_url : null,
        updatedAt: typeof c.updated_at === 'string' ? c.updated_at : null,
      });
    // A QA's note on their issue takes it off their Today, and a reporter's
    // answer on one waiting for them is the Control room's: the refresh reads
    // its comments again. Other plain issues' comments aren't kept.
    const labels = (p.issue?.labels ?? []).map((l: { name: string }) => l.name);
    const node = p.issue?.node_id;
    if (node && hasQaLabel(labels)) await requestIssueRefresh(tx, node);
    else if (node && p.comment?.user?.login && p.comment.user.login === p.issue?.user?.login)
      await requestIssueRefresh(tx, node, FOR_REPORTER);
    return [];
  }
  const repoId = await upsertRepo(tx, p);
  const c = p.comment;
  if (!repoId || !c) return [];
  const number = p.issue.number;
  // A refresh that read the PR before this comment would write its older list
  // over it: asked for again, the refresh after it brings the comment back.
  await requestRefresh(tx, repoId, [number]);
  if (p.action === 'deleted') {
    await tx.delete(prComments).where(eq(prComments.id, c.id));
    await unlogReviews(tx, [c.id]);
    return [number];
  }
  const row = {
    id: c.id,
    repoId,
    prNumber: number,
    authorLogin: c.user?.login ?? null,
    // The team's words only (isTeamComment): anyone else's comment keeps its time.
    body:
      typeof c.body === 'string' &&
      REVIEW_RELEVANT.test(c.body) &&
      isTeamComment({ authorAssociation: c.author_association, author: c.user?.login })
        ? c.body
        : null,
    createdAt: c.created_at,
    updatedAt: c.updated_at ?? null,
  };
  await tx
    .insert(prComments)
    .values(row)
    .onConflictDoUpdate({ target: prComments.id, set: { body: row.body, updatedAt: row.updatedAt } });
  // The review log (src/sync/review-log.ts): a review logged, an edit that made it something else taken out.
  if (row.body && TEAM_REVIEW.test(row.body)) await logReviews(tx, [row]);
  else await unlogReviews(tx, [c.id]);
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
  // The PRs first, then the rollup: the order the sync writes them in
  // (storePrNode), so the two never wait on each other.
  const numbers = await prsWithHead(tx, repoId, run.head_sha);
  await requestRefresh(tx, repoId, numbers);
  await storeContext(tx, repoId, run.head_sha, {
    kind: 'CheckRun',
    name: run.name,
    status: run.status ? String(run.status).toUpperCase() : null,
    conclusion: run.conclusion ? String(run.conclusion).toUpperCase() : null,
    startedAt: run.started_at ?? null,
    url: run.html_url ?? run.details_url ?? null,
  });
  await requestHeadRefresh(tx, repoId, run.head_sha);
  return numbers;
};

const status: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  if (!repoId || !p.sha || !p.context) return [];
  // The PRs first, then the rollup, as for check runs.
  const numbers = await prsWithHead(tx, repoId, p.sha);
  await requestRefresh(tx, repoId, numbers);
  await storeContext(tx, repoId, p.sha, {
    kind: 'StatusContext',
    context: p.context,
    state: String(p.state).toUpperCase(),
    url: p.target_url ?? null,
  });
  await requestHeadRefresh(tx, repoId, p.sha);
  return numbers;
};

const checkSuite: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const sha = p.check_suite?.head_sha;
  if (!repoId || !sha) return [];
  await requestHeadRefresh(tx, repoId, sha);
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

/** Issues (not PRs), with the milestone counts their payload carries. Returns no PR numbers. */
const issuesEvent: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const i = p.issue;
  if (!repoId || !i || i.pull_request) return [];
  if (p.action === 'deleted' || p.action === 'transferred') {
    await tx.delete(issues).where(and(eq(issues.repoId, repoId), eq(issues.number, i.number)));
    await deleteCrash(tx, repoId, i.number);
    return [];
  }
  // Its body: a crash report, and the signature the triage wrote.
  await storeCrashRest(tx, repoId, i);
  // Demilestoned: the old milestone's counts changed too (unless the payload is older than what is stored).
  if ((await storeIssueRest(tx, repoId, i)) && p.milestone && p.milestone.number !== i.milestone?.number)
    await storeMilestoneRest(tx, repoId, p.milestone);
  return [];
};

const milestone: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const m = p.milestone;
  if (!repoId || !m) return [];
  if (p.action === 'deleted') {
    await tx.delete(milestones).where(and(eq(milestones.repoId, repoId), eq(milestones.number, m.number)));
  } else {
    await storeMilestoneRest(tx, repoId, m);
  }
  return [];
};

const release: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const r = p.release;
  if (!repoId || !r?.id) return [];
  if (p.action === 'deleted') await deleteRelease(tx, r.id);
  else await storeReleaseRest(tx, repoId, r);
  return [];
};

/** A push to the default branch moves its head; one touching TASKS.md has it read again. */
const push: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const branch = p.repository?.default_branch ?? 'main';
  if (!repoId || p.ref !== `refs/heads/${branch}` || !p.after || p.deleted) return [];
  await tx
    .update(repos)
    .set({
      headSha: p.after,
      headCommittedAt: p.head_commit?.timestamp ?? now(),
      headMessage: String(p.head_commit?.message ?? '').split('\n')[0],
      headRefreshRequestedAt: now(),
    })
    .where(eq(repos.id, repoId));
  const touched = (p.commits ?? []).some((c: Record<string, string[]>) =>
    [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])].includes('TASKS.md'),
  );
  if (touched) {
    await tx
      .insert(syncMeta)
      .values({ key: 'tasks-requested', value: true })
      .onConflictDoUpdate({ target: syncMeta.key, set: { value: true, updatedAt: now() } });
  }
  return [];
};

/** Organisation event: a board item changed. Its issue is read again by node id. */
const projectsV2Item: Handler = async (tx, p) => {
  const item = p.projects_v2_item;
  if (item?.content_type === 'Issue' && item.content_node_id) await requestIssueRefresh(tx, item.content_node_id);
  return [];
};

/**
 * A workflow run started, awaits approval, or was approved: the refresh
 * reads the head commit's check suites again (runs awaiting approval).
 */
const workflowRun: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  const r = p.workflow_run;
  if (!repoId || !r) return [];
  if (r.event === 'merge_group') await storeQueueRun(tx, repoId, r);
  if (r.event !== 'pull_request') return [];
  const named = (r.pull_requests ?? []).map((x: { number: number }) => x.number);
  const numbers = [...new Set([...named, ...(r.head_sha ? await prsWithHead(tx, repoId, r.head_sha) : [])])];
  await requestRefresh(tx, repoId, numbers);
  return numbers;
};

/** A CI job queued, started or finished: kept when it asked for a self-hosted runner. */
const workflowJob: Handler = async (tx, p) => {
  const repoId = await upsertRepo(tx, p);
  if (repoId && p.workflow_job) await storeRunnerJob(tx, repoId, p.workflow_job);
  return [];
};

export const handlers: Record<string, Handler> = {
  workflow_run: workflowRun,
  workflow_job: workflowJob,
  milestone,
  release,
  push,
  projects_v2_item: projectsV2Item,
  issues: issuesEvent,
  pull_request: pullRequest,
  issue_comment: issueComment,
  check_run: checkRun,
  check_suite: checkSuite,
  status,
  pull_request_review: pullRequestReview,
  merge_group: mergeGroup,
};
