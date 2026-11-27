// The review queue of this repository: for each open pull request, where it
// stands and whose move it is (docs/reviewing.md). It reads the answer of
// the Hub's own OpenPrs query (scripts/review-pr.sh --list sends it with
// gh) and classifies each PR with the dashboard's rules (src/domain/pr-state.ts,
// the port of prs.ps1), so `## Review`, `## Changes requested` and the
// `Verdict:` line mean here what they mean on the dashboard.
//
// One difference: only comments by the reviewers count. On the dashboard
// every commenter is on the team; here anyone can comment, and a
// contributor's own "## Review / Verdict: ✅" must not move their PR along.
//
// Usage: gh api graphql … | npx tsx scripts/review-queue.ts [--markdown] [reviewer…]

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromGraphQl, type GqlPullRequest } from '../src/domain/pr-input.js';
import { classify, lastReviewComment, orderPrs, type PrState } from '../src/domain/pr-state.js';
import { code, visible } from './review-flags.mjs';

/** The checks of this repository's workflows, by job name. */
const CONVENTIONS = 'title-and-description';

export interface QueueRow {
  number: number;
  title: string;
  author: string;
  association: string;
  /** Whose move it is, and what. */
  next: string;
  /** The dashboard's view: CI, review. */
  state: PrState;
}

/** The logins of `.github/CODEOWNERS` (teams aside): the reviewers by default. */
export function codeOwners(text: string): string[] {
  const owners = new Set<string>();
  for (const line of text.split('\n')) {
    const rule = line.replace(/#.*/, '').trim();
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

function conventionsFailed(pr: GqlPullRequest): boolean {
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts?.nodes ?? [];
  return contexts.some((c) => c.name === CONVENTIONS && ['FAILURE', 'ERROR'].includes(c.conclusion ?? ''));
}

/** Whose move it is, in the order docs/reviewing.md takes the steps. */
export function nextStep(pr: GqlPullRequest, reviewers: string[]): { next: string; state: PrState } {
  const mine = reviewersOnly(pr, reviewers);
  const input = fromGraphQl(mine);
  const state = classify(input);
  const review = lastReviewComment(input.comments);
  const reviewedSince =
    !!review && (!state.lastAuthoredCommitAt || Date.parse(review.createdAt) > Date.parse(state.lastAuthoredCommitAt));
  const approvals = awaitingApproval(pr);

  const next = (() => {
    if (pr.state && pr.state !== 'OPEN') return pr.state === 'MERGED' ? 'merged' : 'closed';
    if (state.queue.state) return 'merging: nothing to do';
    if (pr.isDraft) return 'draft: the author';
    if (conventionsFailed(pr)) return 'title or description: the author (the PR conventions check says what)';
    if (approvals.length) return `approve CI (${approvals.join(', ')}): a maintainer, after reading the STOP files`;
    if (state.changesAsked) return 'changes asked: the author';
    if (state.ci.state === 'Fail')
      return `CI fails (${state.ci.failedContext ?? 'a check'}): ask the author for changes`;
    if (state.ci.state === 'Run') return 'CI running: wait for it';
    if (pr.mergeable === 'CONFLICTING') return 'conflicts with main: ask the author to update the branch';
    if (!reviewedSince) return review ? 'review again (commits since the last review)' : 'review';
    if (state.review.state === 'Ok') return 'reviewed ✅: a maintainer approves and merges';
    if (state.review.state === 'Warn') return 'reviewed ⚠️: a maintainer decides';
    if (state.review.state === 'Fail') return 'reviewed ❌: the author';
    return 'review (the last one has no verdict)';
  })();
  return { next, state };
}

/** The open PRs in the dashboard's order, with their next step. */
export function queue(prs: GqlPullRequest[], reviewers: string[]): QueueRow[] {
  const rows = prs.map((pr) => {
    const { next, state } = nextStep(pr, reviewers);
    return {
      input: fromGraphQl(pr),
      state,
      row: {
        number: pr.number,
        title: pr.title,
        author: pr.author?.login ?? 'ghost',
        association: pr.authorAssociation ?? 'NONE',
        next,
        state,
      },
    };
  });
  return orderPrs(rows).map((r) => r.row);
}

/** The rows as text: a terminal's (control characters shown) or Markdown's. */
export function formatQueue(rows: QueueRow[], markdown = false): string {
  if (!rows.length) return 'No open pull request.\n';
  const lines = rows.map((r) => {
    const facts = `${r.state.ci.label} · ${r.state.review.label} · ${r.author} (${r.association})`;
    return markdown
      ? `- **#${r.number}** ${r.next}\n  ${code(r.title)}, ${code(facts)}`
      : `#${r.number}  ${r.next}\n     ${visible(r.title)}\n     ${visible(facts)}`;
  });
  return `${lines.join('\n')}\n`;
}

/** The pull requests of an answer of OpenPrs, or of a query for one PR (`pullRequest`). */
export function pullRequests(answer: unknown): GqlPullRequest[] {
  const repo = (answer as { data?: { repository?: Record<string, unknown> } }).data?.repository;
  if (!repo) throw new Error('not an answer of the OpenPrs query');
  const list = repo.pullRequests as { nodes?: GqlPullRequest[] } | undefined;
  if (list?.nodes) return list.nodes;
  return repo.pullRequest ? [repo.pullRequest as GqlPullRequest] : [];
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const markdown = args.includes('--markdown');
  const named = args.filter((a) => a !== '--markdown').map((a) => a.toLowerCase());
  const reviewers = named.length ? named : codeOwners(readFileSync('.github/CODEOWNERS', 'utf8'));
  const answer = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(formatQueue(queue(pullRequests(answer), reviewers), markdown));
}
