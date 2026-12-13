// PR classification: a port of Get-PrRows, Get-LastAuthoredCommit and
// Get-PanelRows from scripts/tools/prs.ps1 in Aurora-Viewer/Aurora-Viewer.
// The team trusts those rules, so this module follows them exactly, including
// PowerShell's habits: `-match`, `-in` and `-contains` ignore case, and
// `^` anchors at the start of the whole body (no multiline flag).
//
// Pure: no I/O, no clock. Inputs come from webhooks, the backfill or the
// GraphQL reconcile, through adapters (see fromGraphQl in ./pr-input.ts).

export type CheckContext =
  | {
      kind: 'CheckRun';
      name: string | null;
      status: string | null;
      conclusion: string | null;
      startedAt: string | null;
    }
  | { kind: 'StatusContext'; context: string | null; state: string | null };

export interface PrInput {
  number: number;
  title: string;
  url: string;
  author: string | null;
  isDraft: boolean;
  labels: string[];
  /** Head commit's combined rollup, or null when it has none. */
  rollup: { state: string; contexts: CheckContext[] } | null;
  mergeQueueEntry: { position: number; state: string; enqueuedAt: string } | null;
  autoMergeRequested: boolean;
  /** Head commit's date: the fallback when the last 20 commits are all merges. */
  headCommittedAt: string | null;
  /** The last 20 commits, oldest first. */
  commits: { committedAt: string; parentCount: number }[];
  /** The last 10 issue comments, oldest first. */
  comments: { body: string | null; createdAt: string }[];
  reviewDecision: string | null;
  updatedAt: string;
}

export type CiState = 'None' | 'Ok' | 'Fail' | 'Run';
export type QueueState = '' | 'Queued' | 'Blocked' | 'Auto';
export type ReviewState = 'Pending' | 'Ok' | 'Warn' | 'Fail' | 'Done';
export type Waiting = '' | 'DRAFT' | 'CI FAIL' | 'CHANGES ASKED';
export type StatusColour = 'muted' | 'danger' | 'teal' | 'amber' | 'warn' | 'success' | 'neutral';

export interface PrState {
  number: number;
  ci: { state: CiState; label: string; failedContext: string | null; since: string | null };
  queue: { state: QueueState; label: string; position: number; since: string | null };
  review: { state: ReviewState; label: string };
  lastAuthoredCommitAt: string | null;
  changesAsked: boolean;
  waiting: Waiting;
  status: StatusColour;
  hidden: boolean;
}

export const DEFAULT_HIDDEN_LABELS = ['on-hold', 'waiting-for-slot'];

// .NET's \s, not JavaScript's: JavaScript also counts U+FEFF (a byte-order
// mark) as whitespace, .NET does not, and counts U+0085 where JavaScript does
// not. A review body written by Windows PowerShell 5.1 can start with a BOM:
// prs.ps1 then does not see the heading, and neither must the port.
const WS = '(?:[^\\S\\uFEFF]|\\u0085)';
const heading = (names: string) => new RegExp(`^${WS}*## (${names})`, 'i');
const REVIEW_HEADING = heading('Review|Relecture');
const LAST_WORD_HEADING = heading('Review|Relecture|Maintainer review|Changes requested');
const ASK_HEADING = heading('Maintainer review|Changes requested');
const VERDICT_OK = /Verdict ?: ✅/i;
const VERDICT_WARN = /Verdict ?: ⚠/i;
const VERDICT_FAIL = /Verdict ?: ❌/i;

/** PowerShell `-in` on strings: case-insensitive. */
function isIn(value: string | null | undefined, set: string[]): boolean {
  if (value == null) return false;
  const v = value.toLowerCase();
  return set.some((s) => s.toLowerCase() === v);
}

/** The team's associations: OWNER, MEMBER and COLLABORATOR (pr-slots.ps1 Test-PrSlotTeam). */
const TEAM_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
/** The PR description workflow's account: GraphQL names it `github-actions`, REST and webhooks `github-actions[bot]`. */
const WORKFLOW_LOGINS = ['github-actions', 'github-actions[bot]'];

/**
 * Test-PrTeamComment: a comment whose heading the rules read, the team's or
 * the PR description workflow's. Anyone can comment on a public repository:
 * an outsider's `## Review` ✅ must not mark a PR reviewed, nor their
 * `## Changes requested` send it back to its author. Applied where comments
 * come in (`fromGraphQl`, the sync and the webhooks keep no other's body), so
 * every reader of a comment's body sees the team's only.
 */
export function isTeamComment(c: { authorAssociation?: string | null; author?: string | null }): boolean {
  return isIn(c.authorAssociation, TEAM_ASSOCIATIONS) || isIn(c.author, WORKFLOW_LOGINS);
}

function matches(body: string | null, re: RegExp): boolean {
  return body != null && re.test(body);
}

function lastMatching<T extends { body: string | null }>(items: T[], re: RegExp): T | undefined {
  for (let i = items.length - 1; i >= 0; i--) if (matches(items[i].body, re)) return items[i];
  return undefined;
}

function time(iso: string): number {
  return Date.parse(iso);
}

export function ciState(pr: PrInput): PrState['ci'] {
  const rollup = pr.rollup;
  if (!rollup) return { state: 'None', label: 'NO CI', failedContext: null, since: null };
  if (isIn(rollup.state, ['SUCCESS'])) return { state: 'Ok', label: 'CI OK', failedContext: null, since: null };
  if (isIn(rollup.state, ['FAILURE', 'ERROR'])) {
    const failed = rollup.contexts
      .filter((c) =>
        c.kind === 'CheckRun'
          ? isIn(c.conclusion, ['FAILURE', 'TIMED_OUT', 'CANCELLED'])
          : isIn(c.state, ['FAILURE', 'ERROR']),
      )
      .map((c) => (c.kind === 'CheckRun' && c.name ? c.name : c.kind === 'StatusContext' ? c.context : null));
    const first = failed[0] || null;
    return { state: 'Fail', label: first ? `CI FAIL ${first}` : 'CI FAIL', failedContext: first, since: null };
  }
  const starts = rollup.contexts
    .filter((c): c is Extract<CheckContext, { kind: 'CheckRun' }> => c.kind === 'CheckRun')
    .filter((c) => isIn(c.status, ['IN_PROGRESS', 'QUEUED']) && c.startedAt)
    .map((c) => c.startedAt as string)
    .sort((a, b) => time(a) - time(b));
  return { state: 'Run', label: 'CI RUN', failedContext: null, since: starts[0] ?? null };
}

export function queueState(pr: PrInput): PrState['queue'] {
  const e = pr.mergeQueueEntry;
  if (e) {
    const n = e.position;
    const state = e.state.toUpperCase();
    const label =
      state === 'AWAITING_CHECKS'
        ? `QUEUE #${n} TESTS`
        : state === 'MERGEABLE'
          ? `QUEUE #${n} MERGING`
          : state === 'UNMERGEABLE'
            ? 'QUEUE BLOCKED'
            : `QUEUE #${n}`;
    return { state: state === 'UNMERGEABLE' ? 'Blocked' : 'Queued', label, position: n, since: e.enqueuedAt };
  }
  if (pr.autoMergeRequested) return { state: 'Auto', label: 'AUTO-MERGE', position: 0, since: null };
  return { state: '', label: '', position: 0, since: null };
}

const REVIEW_LABELS: Record<ReviewState, string> = {
  Ok: 'REVIEW OK',
  Warn: 'REVIEW WARN',
  Fail: 'REVIEW FAIL',
  Done: 'REVIEWED',
  Pending: 'REVIEW PENDING',
};

/** The review comment the verdict is read from: the last `## Review` (or `## Relecture`). */
export function lastReviewComment<T extends { body: string | null }>(comments: T[]): T | undefined {
  return lastMatching(comments, REVIEW_HEADING);
}

export function reviewState(pr: PrInput): PrState['review'] {
  const review = lastReviewComment(pr.comments);
  let state: ReviewState = 'Pending';
  if (review) {
    state = matches(review.body, VERDICT_OK)
      ? 'Ok'
      : matches(review.body, VERDICT_WARN)
        ? 'Warn'
        : matches(review.body, VERDICT_FAIL)
          ? 'Fail'
          : 'Done';
  }
  return { state, label: REVIEW_LABELS[state] };
}

/**
 * The last comment that asked for changes (`## Maintainer review` or
 * `## Changes requested`), if it is the last word: when the pipeline's
 * Waiting lane starts counting (src/domain/pipeline.ts). Not a rule of prs.ps1, only its headings.
 */
export function lastAskComment<T extends { body: string | null }>(comments: T[]): T | undefined {
  const lastWord = lastMatching(comments, LAST_WORD_HEADING);
  return lastWord && matches(lastWord.body, ASK_HEADING) ? lastWord : undefined;
}

/** Merges of main into the branch (two parents) don't count as the author's work. */
export function lastAuthoredCommit(pr: PrInput): string | null {
  for (let i = pr.commits.length - 1; i >= 0; i--) if (pr.commits[i].parentCount < 2) return pr.commits[i].committedAt;
  return pr.headCommittedAt;
}

export function changesAsked(pr: PrInput, lastCommit: string | null): boolean {
  const lastWord = lastMatching(pr.comments, LAST_WORD_HEADING);
  if (!lastWord) return false;
  return (
    matches(lastWord.body, ASK_HEADING) &&
    !matches(lastWord.body, VERDICT_OK) &&
    (!lastCommit || time(lastWord.createdAt) > time(lastCommit))
  );
}

export function classify(pr: PrInput, hiddenLabels: string[] = DEFAULT_HIDDEN_LABELS): PrState {
  const ci = ciState(pr);
  const queue = queueState(pr);
  const review = reviewState(pr);
  const lastCommit = lastAuthoredCommit(pr);
  const asked = changesAsked(pr, lastCommit);

  const waiting: Waiting =
    pr.mergeQueueEntry || pr.autoMergeRequested
      ? ''
      : pr.isDraft
        ? 'DRAFT'
        : ci.state === 'Fail'
          ? 'CI FAIL'
          : asked || isIn(pr.reviewDecision, ['CHANGES_REQUESTED'])
            ? 'CHANGES ASKED'
            : '';

  const status: StatusColour = pr.isDraft
    ? 'muted'
    : ci.state === 'Fail' || queue.state === 'Blocked' || review.state === 'Fail'
      ? 'danger'
      : queue.state
        ? 'teal'
        : ci.state === 'Run'
          ? 'amber'
          : review.state === 'Warn'
            ? 'warn'
            : ci.state === 'Ok' && review.state === 'Ok'
              ? 'success'
              : 'neutral';

  const hidden = !queue.state && pr.labels.some((l) => isIn(l, hiddenLabels));

  return {
    number: pr.number,
    ci,
    queue,
    review,
    lastAuthoredCommitAt: lastCommit,
    changesAsked: asked,
    waiting,
    status,
    hidden,
  };
}

/**
 * Panel order (Get-PanelRows): hidden PRs left out; the merge queue by
 * position with auto-merge requests after (as position 1000); then PRs not
 * waiting, then waiting ones, each by last updated, newest first.
 */
export function orderPrs<T extends { input: Pick<PrInput, 'updatedAt'>; state: PrState }>(rows: T[]): T[] {
  const visible = rows.filter((r) => !r.state.hidden);
  const byUpdated = (a: T, b: T) => time(b.input.updatedAt) - time(a.input.updatedAt);
  const pos = (r: T) => (r.state.queue.state === 'Auto' ? 1000 : r.state.queue.position);
  const inQueue = visible.filter((r) => r.state.queue.state).sort((a, b) => pos(a) - pos(b) || byUpdated(a, b));
  const open = visible.filter((r) => !r.state.queue.state && !r.state.waiting).sort(byUpdated);
  const waiting = visible.filter((r) => !r.state.queue.state && r.state.waiting).sort(byUpdated);
  return [...inQueue, ...open, ...waiting];
}
