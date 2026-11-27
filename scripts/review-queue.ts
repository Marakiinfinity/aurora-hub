// The review queue of this repository: for each open pull request, where it
// stands and whose move it is (docs/reviewing.md). It reads the answer of
// the Hub's own OpenPrs query (scripts/review-pr.sh --list sends it with
// gh) and classifies each PR with the dashboard's rules (src/domain/pr-state.ts,
// the port of prs.ps1), so `## Review`, `## Changes requested` and the
// `Verdict:` line mean here what they mean on the dashboard.
//
// CI is read per check, from its latest run: GitHub's rollup (and so the
// dashboard's CI state) counts every run of the head commit, and the PR
// conventions check cancels its older run when a description is edited
// right after a push, which the rollup calls a failure.
//
// Two differences, because here the author is not on the team: only
// comments by the reviewers count (a contributor's own "## Review /
// Verdict: ✅" must not move their PR along), and a review holds only for the
// head it names ("Reviewed at `<sha>`"): commit dates are the author's to
// set, and a merge commit can carry code too.
//
// Usage: gh api graphql … | npx tsx scripts/review-queue.ts [--markdown] [reviewer…]

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromGraphQl, type GqlPullRequest } from '../src/domain/pr-input.js';
import { classify, lastReviewComment, orderPrs, type PrState } from '../src/domain/pr-state.js';
import { code, visible } from './review-flags.mjs';

/** The checks of this repository's workflows, by job name. */
const CONVENTIONS = 'title-and-description';
/** The head a review was written for (docs/reviewing.md, step 7). */
const REVIEWED_AT = /Reviewed at `?([0-9a-f]{7,40})\b/i;

export interface QueueRow {
  number: number;
  title: string;
  author: string;
  association: string;
  /** Whose move it is, and what. */
  next: string;
  /** CI from each check's latest run: `CI OK`, `CI RUN`, `CI FAIL <check>`, `NO CI`. */
  ci: string;
  /** The dashboard's view: CI, review. */
  state: PrState;
}

/** The logins of `.github/CODEOWNERS` (teams aside): the reviewers by default. */
export function codeOwners(text: string): string[] {
  const owners = new Set<string>();
  for (const line of text.split('\n')) {
    // A comment starts at a `#` that isn't escaped (`\#` is part of a path).
    const rule = line.replace(/(^|[^\\])#.*/, '$1').trim();
    for (const token of rule.split(/\s+/).slice(1)) {
      const m = /^@([A-Za-z0-9-]+)$/.exec(token);
      if (m) owners.add(m[1].toLowerCase());
    }
  }
  return [...owners];
}

/** The PR as the dashboard's rules see it, with only the reviewers' comments. */
function reviewersOnly(pr: GqlPullRequest, reviewers: string[]): GqlPullRequest {
  const nodes = (pr.comments?.nodes ?? []).filter((c) => reviewers.includes(c.author?.login?.toLowerCase() ?? ''));
  return { ...pr, comments: { nodes } };
}

/** Workflow runs of the head commit that wait for a maintainer's approval (fork PRs). */
export function awaitingApproval(pr: GqlPullRequest): string[] {
  const suites = pr.commits.nodes[0]?.commit.checkSuites?.nodes ?? [];
  return suites
    .filter((s) => s.conclusion === 'ACTION_REQUIRED' && s.workflowRun)
    .map((s) => s.workflowRun?.workflow?.name ?? s.workflowRun?.url ?? 'a workflow');
}

type Latest = { name: string; status: string; conclusion: string };

/** Each check of the head commit by its latest run (statuses by their latest state). */
export function latestChecks(pr: GqlPullRequest): Latest[] {
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts?.nodes ?? [];
  const byName = new Map<string, Latest & { at: string }>();
  for (const c of contexts) {
    const isStatus = c.__typename ? c.__typename === 'StatusContext' : 'context' in c;
    const name = (isStatus ? c.context : c.name) ?? '?';
    const run = isStatus
      ? { name, status: 'COMPLETED', conclusion: (c.state ?? '').toUpperCase(), at: '' }
      : {
          name,
          status: (c.status ?? '').toUpperCase(),
          conclusion: (c.conclusion ?? '').toUpperCase(),
          at: c.startedAt ?? '',
        };
    const seen = byName.get(name);
    // ISO dates compare as text; a run not started yet is the newest.
    if (!seen || !run.at || (seen.at && run.at >= seen.at)) byName.set(name, run);
  }
  return [...byName.values()].map(({ at: _, ...rest }) => rest);
}

const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED'];
const RUNNING = ['QUEUED', 'IN_PROGRESS', 'WAITING', 'PENDING', 'REQUESTED', 'EXPECTED'];

/** CI as the latest run of each check has it. */
export function ciNow(pr: GqlPullRequest): {
  state: 'None' | 'Ok' | 'Run' | 'Fail';
  label: string;
  failed: string | null;
} {
  const checks = latestChecks(pr);
  const failed = checks.find((c) => FAILED.includes(c.conclusion));
  if (failed) return { state: 'Fail', label: `CI FAIL ${failed.name}`, failed: failed.name };
  // A status context's state is PENDING or EXPECTED while it runs.
  if (checks.some((c) => RUNNING.includes(c.status) || RUNNING.includes(c.conclusion))) {
    return { state: 'Run', label: 'CI RUN', failed: null };
  }
  return checks.length
    ? { state: 'Ok', label: 'CI OK', failed: null }
    : { state: 'None', label: 'NO CI', failed: null };
}

function conventionsFailed(pr: GqlPullRequest): boolean {
  return latestChecks(pr).some((c) => c.name === CONVENTIONS && FAILED.includes(c.conclusion));
}

/** Whose move it is, in the order docs/reviewing.md takes the steps. */
export function nextStep(pr: GqlPullRequest, reviewers: string[]): { next: string; state: PrState; ci: string } {
  const mine = reviewersOnly(pr, reviewers);
  const input = fromGraphQl(mine);
  const state = classify(input);
  const review = lastReviewComment(input.comments);
  const reviewedHead = review ? REVIEWED_AT.exec(review.body ?? '')?.[1]?.toLowerCase() : undefined;
  const current = !!reviewedHead && !!pr.headRefOid && pr.headRefOid.toLowerCase().startsWith(reviewedHead);
  const approvals = awaitingApproval(pr);
  const ci = ciNow(pr);

  const next = (() => {
    if (pr.state && pr.state !== 'OPEN') return pr.state === 'MERGED' ? 'merged' : 'closed';
    if (state.queue.state === 'Blocked') return 'the merge queue refused it: see why on GitHub';
    if (state.queue.state) return 'merging: nothing to do';
    if (pr.isDraft) return 'draft: the author';
    if (conventionsFailed(pr)) return 'title or description: the author (the PR conventions check says what)';
    if (approvals.length) return `approve CI (${approvals.join(', ')}): a maintainer, after reading the STOP files`;
    if (state.changesAsked || pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes asked: the author';
    if (ci.state === 'Fail') return `CI fails (${ci.failed}): ask the author for changes`;
    if (ci.state === 'Run') return 'CI running: wait for it';
    if (pr.mergeable === 'CONFLICTING') return 'conflicts with main: ask the author to update the branch';
    if (!current) return review ? 'review again (the head is not the one the last review names)' : 'review';
    if (state.review.state === 'Ok') return 'reviewed ✅: a maintainer approves and merges';
    if (state.review.state === 'Warn') return 'reviewed ⚠️: a maintainer decides';
    if (state.review.state === 'Fail') return 'reviewed ❌: the author';
    return 'review (the last one has no verdict)';
  })();
  return { next, state, ci: ci.label };
}

/** The open PRs in the dashboard's order, with their next step. */
export function queue(prs: GqlPullRequest[], reviewers: string[]): QueueRow[] {
  const rows = prs.map((pr) => {
    const { next, state, ci } = nextStep(pr, reviewers);
    return {
      input: fromGraphQl(pr),
      state,
      row: {
        number: pr.number,
        title: pr.title,
        author: pr.author?.login ?? 'ghost',
        association: pr.authorAssociation ?? 'NONE',
        next,
        ci,
        state,
      },
    };
  });
  // orderPrs leaves out the PRs on hold (labels): they stay listed, last.
  const held = rows.filter((r) => r.state.hidden).map((r) => ({ ...r.row, next: 'on hold: nothing to do' }));
  return [...orderPrs(rows).map((r) => r.row), ...held];
}

/** The rows as text: a terminal's (control characters shown) or Markdown's. */
export function formatQueue(rows: QueueRow[], markdown = false): string {
  if (!rows.length) return 'No open pull request.\n';
  const lines = rows.map((r) => {
    const facts = `${r.ci} · ${r.state.review.label} · ${r.author} (${r.association})`;
    // The next step can name a workflow or a job: the PR's own text.
    return markdown
      ? `- **#${r.number}** ${code(r.next)}\n  ${code(r.title)}, ${code(facts)}`
      : `#${r.number}  ${visible(r.next)}\n     ${visible(r.title)}\n     ${visible(facts)}`;
  });
  return `${lines.join('\n')}\n`;
}

/**
 * The pull requests of an answer of OpenPrs, or of a query for one PR
 * (`pullRequest`), and whether GitHub has more than this page.
 */
export function pullRequests(answer: unknown): { prs: GqlPullRequest[]; more: boolean } {
  const repo = (answer as { data?: { repository?: Record<string, unknown> } }).data?.repository;
  if (!repo) throw new Error('not an answer of the OpenPrs query');
  const list = repo.pullRequests as { nodes?: GqlPullRequest[]; pageInfo?: { hasNextPage?: boolean } } | undefined;
  if (list?.nodes) return { prs: list.nodes, more: !!list.pageInfo?.hasNextPage };
  return { prs: repo.pullRequest ? [repo.pullRequest as GqlPullRequest] : [], more: false };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const markdown = args.includes('--markdown');
  const named = args.filter((a) => a !== '--markdown').map((a) => a.toLowerCase());
  const reviewers = named.length ? named : codeOwners(readFileSync('.github/CODEOWNERS', 'utf8'));
  // With nobody to count, every review would be ignored and every PR wait for one.
  if (!reviewers.length) throw new Error('no reviewer: .github/CODEOWNERS names no login (name them as arguments)');
  const { prs, more } = pullRequests(JSON.parse(readFileSync(0, 'utf8')));
  process.stdout.write(formatQueue(queue(prs, reviewers), markdown));
  if (more) process.stdout.write('(the 50 most recently updated only: GitHub has more)\n');
}
