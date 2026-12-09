// One PR in full, for the side panel and the PR page: GET /api/prs/:number.
// The PR as the cards show it, plus its checks (failed first, each linking to
// its log), the last review's verdict and findings, and the issues it closes
// or refers to.
// What its description still misses, by the description check's rules.
// A merged or closed PR has no card view (`pr` is null): its summary, checks
// and review are still there (for 30 days after it closed: the daily purge,
// src/sync/store.ts), so a link to it never ends on an error.

import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Visibility } from '../access/access.js';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { checkRollups, issues, prComments, pullRequests, type StoredContext } from '../db/schema.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { askedForSteps, type DescriptionProblem, descriptionProblems } from '../domain/pr-description.js';
import { lastReviewComment } from '../domain/pr-state.js';
import { iso } from '../state/pr-state-store.js';
import { humanDecisions, verdictNote } from '../widgets/findings.js';
import type { PrView } from '../widgets/model.js';
import type { PrClaimView } from './review-claims.js';

export type CheckState = 'failure' | 'pending' | 'success' | 'neutral';

export interface PrCheck {
  name: string;
  state: CheckState;
  url: string | null;
  startedAt: string | null;
}

export interface PrDetail {
  /** As the cards show it; null once the PR is merged or closed. */
  pr: PrView | null;
  /** Its review claims for the signed-in reader (src/http/review-claims.ts); absent for a token's read. */
  claim?: PrClaimView | null;
  state: 'open' | 'closed' | 'merged';
  summary: {
    title: string;
    url: string;
    author: string | null;
    labels: string[];
    additions: number | null;
    deletions: number | null;
  };
  mergedAt: string | null;
  closedAt: string | null;
  headRef: string | null;
  baseRef: string | null;
  headRepo: string | null;
  createdAt: string | null;
  autoMerge: boolean;
  checks: PrCheck[];
  /** The last review comment: its verdict's reason and the points for a human. */
  review: { author: string | null; at: string; url: string; note: string | null; decisions: string[] } | null;
  closes: { number: number; title: string; url: string; state: string }[];
  /** The issues its description refers to (`Refs #n`) and it doesn't close. */
  refs: { number: number; title: string; url: string; state: string }[];
  /**
   * What the description misses, the check's sentences with the template's
   * link filled in (`templateUrl`, the only link a page should make of them:
   * the rest quotes the author's headings): open PRs ready for review only,
   * as the check skips drafts; `problems` empty when complete; null when the
   * description is not read yet.
   */
  description: { templateUrl: string; problems: DescriptionProblem[] } | null;
}

/** The repository's PR template, from a PR's address. */
export const templateUrl = (prUrl: string) =>
  prUrl.replace(/\/pull\/\d+$/, '/blob/HEAD/.github/pull_request_template.md');

/** The description check's findings for a stored PR, or null when it does not apply. */
export function descriptionOf(pr: {
  state: string;
  isDraft: boolean;
  body: string | null;
  url: string;
  createdAt?: string | null;
}) {
  if (pr.state !== 'open' || pr.isDraft || pr.body == null) return null;
  const url = templateUrl(pr.url);
  return {
    templateUrl: url,
    problems: descriptionProblems(pr.body, askedForSteps(pr.createdAt)).map((p) => ({
      ...p,
      text: p.text.replaceAll('TEMPLATE_URL', url),
    })),
  };
}

const FAILED = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'];

/** A check's state as one word: failure, pending, success or neutral (skipped). */
export function checkState(c: StoredContext): CheckState {
  if (c.kind === 'StatusContext') {
    const s = c.state.toUpperCase();
    return s === 'SUCCESS' ? 'success' : FAILED.includes(s) ? 'failure' : 'pending';
  }
  if ((c.status ?? '').toUpperCase() !== 'COMPLETED') return 'pending';
  const conclusion = (c.conclusion ?? '').toUpperCase();
  if (conclusion === 'SUCCESS') return 'success';
  return FAILED.includes(conclusion) ? 'failure' : 'neutral';
}

const ORDER: Record<CheckState, number> = { failure: 0, pending: 1, success: 2, neutral: 3 };

export function checksOf(contexts: StoredContext[]): PrCheck[] {
  return contexts
    .map((c) => ({
      name: c.kind === 'CheckRun' ? c.name : c.context,
      state: checkState(c),
      url: c.url ?? null,
      startedAt: c.kind === 'CheckRun' ? c.startedAt : null,
    }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));
}

/**
 * The panel's data, or null for a PR the Hub doesn't have or doesn't show (a
 * bot's). `view` is the PR as the cards show it, null when they don't.
 * `v`: the reader's access (src/access/): null for a PR it doesn't show, and
 * only the issues it shows among those the PR closes or refers to.
 */
export async function prDetail(
  db: Db,
  repoId: number,
  number: number,
  view: PrView | null,
  bots: string[] = [],
  v?: Pick<Visibility, 'pr' | 'issue'>,
): Promise<PrDetail | null> {
  const [pr] = await db
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number)));
  if (!pr) return null;
  // An open PR is in the cards unless it is a bot's; a closed one is checked here.
  if (!view && (pr.state === 'open' || isBot({ bots }, pr.authorLogin, pr.authorType))) return null;
  // By every issue it closes or refers to, seen or not: a label on one shows the PR.
  if (v && !v.pr({ ...pr, author: pr.authorLogin, reviewing: view?.reviewing })) return null;
  const [rollup] = pr.headSha
    ? await db
        .select()
        .from(checkRollups)
        .where(and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, pr.headSha)))
    : [];
  const last10 = (
    await db
      .select()
      .from(prComments)
      .where(and(eq(prComments.repoId, repoId), eq(prComments.prNumber, number)))
      .orderBy(desc(prComments.createdAt), desc(prComments.id))
      .limit(10)
  ).reverse();
  const review = lastReviewComment(last10);
  const linked = linkedIssues(pr);
  const shown = (
    linked.length
      ? await db
          .select({
            number: issues.number,
            title: issues.title,
            url: issues.url,
            state: issues.state,
            assignees: issues.assignees,
            labels: issues.labels,
            qa: issues.qa,
            // Closed ones aren't in the snapshot: their author, milestone and epic for the areas and Focus levels.
            authorLogin: issues.authorLogin,
            milestoneNumber: issues.milestoneNumber,
            parentNumber: issues.parentNumber,
          })
          .from(issues)
          .where(and(eq(issues.repoId, repoId), inArray(issues.number, linked)))
      : []
  )
    .filter((i) => !v || v.issue(i))
    .map(({ number, title, url, state }) => ({ number, title, url, state }))
    .sort((a, b) => linked.indexOf(a.number) - linked.indexOf(b.number));
  const closes = shown.filter((i) => pr.closesIssues.includes(i.number));
  const refs = shown.filter((i) => !pr.closesIssues.includes(i.number));
  return {
    pr: view,
    state: pr.state,
    summary: {
      title: pr.title,
      url: pr.url,
      author: pr.authorLogin,
      labels: pr.labels,
      additions: pr.additions,
      deletions: pr.deletions,
    },
    mergedAt: pr.mergedAt ? iso(pr.mergedAt) : null,
    closedAt: pr.closedAt ? iso(pr.closedAt) : null,
    headRef: pr.headRef,
    baseRef: pr.baseRef,
    headRepo: pr.headRepoFullName,
    createdAt: pr.createdAt ? iso(pr.createdAt) : null,
    autoMerge: pr.autoMerge,
    checks: checksOf(rollup?.contexts ?? []),
    review: review
      ? {
          author: review.authorLogin,
          at: iso(review.createdAt),
          url: `${pr.url}#issuecomment-${review.id}`,
          note: verdictNote(review.body),
          decisions: humanDecisions(review.body),
        }
      : null,
    closes,
    refs,
    description: descriptionOf({ ...pr, createdAt: pr.createdAt ? iso(pr.createdAt) : null }),
  };
}
