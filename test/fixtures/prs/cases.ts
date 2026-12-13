// PR fixtures in the GraphQL shape prs.ps1 reads. Each case names the rule
// branch it covers and what the classification must give. The unit tests
// check `expect`; the parity test runs every node through prs.ps1 as well.

import type { GqlContext, GqlPullRequest } from '../../../src/domain/pr-input.js';
import type { PrState } from '../../../src/domain/pr-state.js';

const T0 = '2026-11-20T10:00:00Z';

interface Opts {
  draft?: boolean;
  labels?: string[];
  rollup?: string | null;
  contexts?: GqlContext[];
  queue?: { position: number; state: string; enqueuedAt?: string } | null;
  auto?: boolean;
  head?: string;
  commits?: [string, number][];
  /** [createdAt, body], a team member's (MEMBER), or [createdAt, body, login, association]. */
  comments?: ([string, string] | [string, string, string, string])[];
  reviewDecision?: string | null;
  updatedAt?: string;
}

export function pr(number: number, o: Opts = {}): GqlPullRequest {
  const head = o.head ?? T0;
  return {
    databaseId: 900000 + number,
    number,
    state: 'OPEN',
    title: `PR ${number}`,
    url: `https://github.com/Aurora-Viewer/Aurora-Viewer/pull/${number}`,
    isDraft: o.draft ?? false,
    updatedAt: o.updatedAt ?? T0,
    reviewDecision: o.reviewDecision ?? null,
    author: { login: 'someone' },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    mergeQueueEntry: o.queue ? { enqueuedAt: T0, ...o.queue } : null,
    autoMergeRequest: o.auto ? { enabledAt: T0 } : null,
    commits: {
      nodes: [
        {
          commit: {
            oid: `head-${number}`,
            committedDate: head,
            statusCheckRollup:
              o.rollup === undefined || o.rollup === null
                ? null
                : { state: o.rollup, contexts: { nodes: o.contexts ?? [] } },
          },
        },
      ],
    },
    authored: {
      nodes: (o.commits ?? [[head, 1]]).map(([committedDate, totalCount], i) => ({
        commit: { oid: `c-${number}-${i}`, committedDate, parents: { totalCount } },
      })),
    },
    comments: {
      nodes: (o.comments ?? []).map(([createdAt, body, login = 'maya', authorAssociation = 'MEMBER'], i) => ({
        databaseId: number * 100 + i,
        createdAt,
        body,
        authorAssociation,
        author: { login },
      })),
    },
  };
}

const run = (name: string, status: string, conclusion: string | null, startedAt: string | null = T0): GqlContext => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
  startedAt,
});
const ctx = (context: string, state: string): GqlContext => ({ __typename: 'StatusContext', context, state });

const REVIEW_OK = '## Review\n\n**Verdict: ✅ ready to merge**\n';
const REVIEW_WARN = '## Review\n\n**Verdict: ⚠️ needs a decision**\n';
const REVIEW_FAIL = '## Review\n\n**Verdict: ❌ blocked**\n';

type Expect = {
  ci?: Partial<PrState['ci']>;
  queue?: Partial<PrState['queue']>;
  review?: Partial<PrState['review']>;
  lastAuthoredCommitAt?: string | null;
  changesAsked?: boolean;
  waiting?: PrState['waiting'];
  status?: PrState['status'];
  hidden?: boolean;
};

export interface Case {
  name: string;
  node: GqlPullRequest;
  expect: Expect;
}

let n = 100;
const c = (name: string, o: Opts, expect: Expect): Case => ({ name, node: pr(++n, o), expect });

export const cases: Case[] = [
  // CI state
  c('ci: no rollup', {}, { ci: { state: 'None', label: 'NO CI' } }),
  c('ci: success', { rollup: 'SUCCESS' }, { ci: { state: 'Ok', label: 'CI OK' }, status: 'neutral' }),
  c(
    'ci: failure names the first failing check run',
    {
      rollup: 'FAILURE',
      contexts: [
        run('fmt', 'COMPLETED', 'SUCCESS'),
        run('clippy', 'COMPLETED', 'TIMED_OUT'),
        run('tests', 'COMPLETED', 'FAILURE'),
      ],
    },
    { ci: { state: 'Fail', label: 'CI FAIL clippy', failedContext: 'clippy' }, status: 'danger', waiting: 'CI FAIL' },
  ),
  c(
    'ci: cancelled check run counts as failing',
    { rollup: 'FAILURE', contexts: [run('build', 'COMPLETED', 'CANCELLED')] },
    { ci: { state: 'Fail', label: 'CI FAIL build' } },
  ),
  c(
    'ci: error names a failing status context',
    { rollup: 'ERROR', contexts: [ctx('ci/ok', 'SUCCESS'), ctx('ci/legacy', 'ERROR')] },
    { ci: { state: 'Fail', label: 'CI FAIL ci/legacy' } },
  ),
  c(
    'ci: failure with no failing context read',
    { rollup: 'FAILURE', contexts: [run('fmt', 'COMPLETED', 'SUCCESS')] },
    { ci: { state: 'Fail', label: 'CI FAIL', failedContext: null } },
  ),
  c(
    'ci: pending runs since the earliest start',
    {
      rollup: 'PENDING',
      contexts: [
        run('tests', 'IN_PROGRESS', null, '2026-11-20T10:05:00Z'),
        run('clippy', 'QUEUED', null, '2026-11-20T10:02:00Z'),
        run('fmt', 'COMPLETED', 'SUCCESS', '2026-11-20T09:00:00Z'),
      ],
    },
    { ci: { state: 'Run', label: 'CI RUN', since: '2026-11-20T10:02:00Z' }, status: 'amber' },
  ),
  c(
    'ci: expected with no start time',
    { rollup: 'EXPECTED', contexts: [run('tests', 'QUEUED', null, null)] },
    { ci: { state: 'Run', since: null } },
  ),

  // Merge queue
  c(
    'queue: awaiting checks',
    { rollup: 'PENDING', queue: { position: 2, state: 'AWAITING_CHECKS' } },
    { queue: { state: 'Queued', label: 'QUEUE #2 TESTS', position: 2 }, status: 'teal' },
  ),
  c(
    'queue: mergeable',
    { rollup: 'SUCCESS', queue: { position: 1, state: 'MERGEABLE' } },
    { queue: { state: 'Queued', label: 'QUEUE #1 MERGING' } },
  ),
  c(
    'queue: unmergeable',
    { rollup: 'SUCCESS', queue: { position: 3, state: 'UNMERGEABLE' } },
    { queue: { state: 'Blocked', label: 'QUEUE BLOCKED' }, status: 'danger' },
  ),
  c(
    'queue: other state',
    { queue: { position: 4, state: 'QUEUED' } },
    { queue: { state: 'Queued', label: 'QUEUE #4' } },
  ),
  c(
    'queue: auto-merge requested',
    { rollup: 'SUCCESS', auto: true },
    { queue: { state: 'Auto', label: 'AUTO-MERGE' }, status: 'teal' },
  ),
  c(
    'queue: entry wins over auto-merge',
    { queue: { position: 1, state: 'AWAITING_CHECKS' }, auto: true },
    { queue: { state: 'Queued' } },
  ),
  c('queue: none', {}, { queue: { state: '', label: '' } }),

  // Agent review verdict
  c(
    'review: none is pending',
    { comments: [[T0, 'Thanks!']] },
    { review: { state: 'Pending', label: 'REVIEW PENDING' } },
  ),
  c('review: ok', { rollup: 'SUCCESS', comments: [[T0, REVIEW_OK]] }, { review: { state: 'Ok' }, status: 'success' }),
  c(
    'review: warn',
    { comments: [[T0, REVIEW_WARN]] },
    { review: { state: 'Warn', label: 'REVIEW WARN' }, status: 'warn' },
  ),
  c('review: fail', { comments: [[T0, REVIEW_FAIL]] }, { review: { state: 'Fail' }, status: 'danger' }),
  c(
    'review: no verdict read',
    { comments: [[T0, '## Review\n\nLooked at it.']] },
    { review: { state: 'Done', label: 'REVIEWED' } },
  ),
  c(
    'review: older French format',
    { comments: [[T0, '## Relecture\n\n**Verdict : ✅ prêt**']] },
    { review: { state: 'Ok' } },
  ),
  c(
    'review: the last review wins',
    {
      comments: [
        ['2026-11-20T09:00:00Z', REVIEW_FAIL],
        [T0, REVIEW_OK],
      ],
    },
    { review: { state: 'Ok' } },
  ),
  c('review: leading whitespace', { comments: [[T0, '\n  ## Review\n**Verdict: ⚠️**']] }, { review: { state: 'Warn' } }),
  c(
    'review: heading not at the start',
    { comments: [[T0, 'See below.\n## Review\n**Verdict: ✅**']] },
    { review: { state: 'Pending' } },
  ),
  c(
    'review: a byte-order mark is not whitespace',
    { comments: [[T0, '\uFEFF## Review\n**Verdict: ✅**']] },
    { review: { state: 'Pending' } },
  ),
  c(
    'review: U+0085 is whitespace',
    { comments: [[T0, '\u0085## Review\n**Verdict: ✅**']] },
    { review: { state: 'Ok' } },
  ),
  c('review: heading case ignored', { comments: [[T0, '## review\n**verdict: ❌**']] }, { review: { state: 'Fail' } }),

  // Whose comments count: the team's and the PR description workflow's (Test-PrTeamComment)
  c('team: an owner', { comments: [[T0, REVIEW_OK, 'olga', 'OWNER']] }, { review: { state: 'Ok' } }),
  c('team: a collaborator', { comments: [[T0, REVIEW_OK, 'cole', 'COLLABORATOR']] }, { review: { state: 'Ok' } }),
  c(
    'team: an outsider’s review is a plain comment',
    { rollup: 'SUCCESS', comments: [[T0, REVIEW_OK, 'mallory', 'NONE']] },
    { review: { state: 'Pending' }, status: 'neutral' },
  ),
  c(
    'team: a past contributor’s review is a plain comment',
    { comments: [[T0, REVIEW_OK, 'someone', 'CONTRIBUTOR']] },
    { review: { state: 'Pending' } },
  ),
  c(
    'team: a first-time contributor’s review is a plain comment',
    { comments: [[T0, REVIEW_FAIL, 'newcomer', 'FIRST_TIME_CONTRIBUTOR']] },
    { review: { state: 'Pending' } },
  ),
  c(
    'team: an outsider’s later ✅ leaves the team’s verdict',
    {
      comments: [
        ['2026-11-20T09:00:00Z', REVIEW_WARN],
        [T0, REVIEW_OK, 'mallory', 'NONE'],
      ],
    },
    { review: { state: 'Warn' } },
  ),
  c(
    'team: an outsider’s changes requested don’t make it wait',
    { commits: [['2026-11-20T09:00:00Z', 1]], comments: [[T0, '## Changes requested\n\nNo.', 'mallory', 'NONE']] },
    { changesAsked: false, waiting: '' },
  ),
  c(
    'team: an outsider’s ✅ doesn’t answer the team’s changes requested',
    {
      commits: [['2026-11-20T08:00:00Z', 1]],
      comments: [
        ['2026-11-20T09:00:00Z', '## Changes requested'],
        [T0, '## Maintainer review\n\n**Verdict: ✅**', 'mallory', 'NONE'],
      ],
    },
    { changesAsked: true, waiting: 'CHANGES ASKED' },
  ),
  c(
    'team: the PR description workflow asks for changes',
    {
      commits: [['2026-11-20T09:00:00Z', 1]],
      comments: [[T0, '## Changes requested\n\nThe description misses…', 'github-actions', 'NONE']],
    },
    { changesAsked: true, waiting: 'CHANGES ASKED' },
  ),

  // Last authored commit
  c(
    'commit: merges of main do not count',
    {
      commits: [
        ['2026-11-20T08:00:00Z', 1],
        ['2026-11-20T09:00:00Z', 1],
        ['2026-11-20T11:00:00Z', 2],
      ],
    },
    { lastAuthoredCommitAt: '2026-11-20T09:00:00Z' },
  ),
  c(
    'commit: all merges fall back to the head',
    {
      head: '2026-11-20T12:00:00Z',
      commits: [
        ['2026-11-20T11:00:00Z', 2],
        ['2026-11-20T12:00:00Z', 2],
      ],
    },
    { lastAuthoredCommitAt: '2026-11-20T12:00:00Z' },
  ),

  // Changes asked
  c(
    'asked: changes requested after the last commit',
    {
      rollup: 'SUCCESS',
      commits: [['2026-11-20T09:00:00Z', 1]],
      comments: [[T0, '## Changes requested\n\nPlease fix.']],
    },
    { changesAsked: true, waiting: 'CHANGES ASKED' },
  ),
  c(
    'asked: maintainer review after the last commit',
    { commits: [['2026-11-20T09:00:00Z', 1]], comments: [[T0, '## Maintainer review\n\nOne thing.']] },
    { changesAsked: true, waiting: 'CHANGES ASKED' },
  ),
  c(
    'asked: a new commit answers it',
    { commits: [['2026-11-20T11:00:00Z', 1]], comments: [[T0, '## Changes requested\n\nPlease fix.']] },
    { changesAsked: false, waiting: '' },
  ),
  c(
    'asked: a merge of main does not answer it',
    {
      commits: [
        ['2026-11-20T09:00:00Z', 1],
        ['2026-11-20T11:00:00Z', 2],
      ],
      comments: [[T0, '## Changes requested']],
    },
    { changesAsked: true, waiting: 'CHANGES ASKED' },
  ),
  c(
    'asked: maintainer review with a ✅ verdict',
    { commits: [['2026-11-20T09:00:00Z', 1]], comments: [[T0, '## Maintainer review\n\n**Verdict: ✅**']] },
    { changesAsked: false },
  ),
  c(
    'asked: a later agent review closes it',
    {
      commits: [['2026-11-20T08:00:00Z', 1]],
      comments: [
        ['2026-11-20T09:00:00Z', '## Changes requested'],
        [T0, '## Review\n**Verdict: ⚠️**'],
      ],
    },
    { changesAsked: false, review: { state: 'Warn' } },
  ),
  c(
    'asked: GitHub review requesting changes',
    { reviewDecision: 'CHANGES_REQUESTED' },
    { changesAsked: false, waiting: 'CHANGES ASKED' },
  ),

  // Waiting on author, in order
  c(
    'waiting: queue wins over draft',
    { draft: true, queue: { position: 1, state: 'AWAITING_CHECKS' } },
    { waiting: '', status: 'muted' },
  ),
  c('waiting: auto-merge wins over CI fail', { rollup: 'FAILURE', auto: true }, { waiting: '', status: 'danger' }),
  c('waiting: draft before CI fail', { draft: true, rollup: 'FAILURE' }, { waiting: 'DRAFT', status: 'muted' }),
  c(
    'waiting: CI fail before changes asked',
    { rollup: 'FAILURE', reviewDecision: 'CHANGES_REQUESTED' },
    { waiting: 'CI FAIL' },
  ),
  c('waiting: nothing', { rollup: 'SUCCESS' }, { waiting: '' }),

  // Status colour, worst first
  c(
    'status: draft beats a red CI',
    { draft: true, rollup: 'FAILURE', comments: [[T0, REVIEW_FAIL]] },
    { status: 'muted' },
  ),
  c(
    'status: review fail beats the queue',
    { queue: { position: 1, state: 'MERGEABLE' }, comments: [[T0, REVIEW_FAIL]] },
    { status: 'danger' },
  ),
  c('status: queue beats a running CI', { rollup: 'PENDING', auto: true }, { status: 'teal' }),
  c('status: running CI beats a warning', { rollup: 'PENDING', comments: [[T0, REVIEW_WARN]] }, { status: 'amber' }),
  c('status: CI ok but review pending', { rollup: 'SUCCESS' }, { status: 'neutral' }),
  c('status: review ok but no CI', { comments: [[T0, REVIEW_OK]] }, { status: 'neutral' }),

  // Hidden
  c('hidden: on hold', { labels: ['ui', 'on-hold'] }, { hidden: true }),
  c('hidden: waiting for a slot', { labels: ['waiting-for-slot'] }, { hidden: true }),
  c('hidden: label case ignored', { labels: ['On-Hold'] }, { hidden: true }),
  c(
    'hidden: not when queued',
    { labels: ['on-hold'], queue: { position: 1, state: 'AWAITING_CHECKS' } },
    { hidden: false },
  ),
  c('hidden: not when auto-merge', { labels: ['waiting-for-slot'], auto: true }, { hidden: false }),
  c('hidden: other labels', { labels: ['ui'] }, { hidden: false }),
];

/** A panel to order: nodes newest first, as GitHub returns them. */
export const orderingNodes: GqlPullRequest[] = [
  pr(1, { updatedAt: '2026-11-20T12:00:00Z', rollup: 'FAILURE' }), // waiting
  pr(2, { updatedAt: '2026-11-20T11:00:00Z', auto: true }), // auto-merge, after the queue
  pr(3, { updatedAt: '2026-11-20T10:00:00Z' }), // to review
  pr(4, { updatedAt: '2026-11-20T09:00:00Z', queue: { position: 2, state: 'AWAITING_CHECKS' } }),
  pr(5, { updatedAt: '2026-11-20T08:00:00Z', labels: ['on-hold'] }), // hidden
  pr(6, { updatedAt: '2026-11-20T07:00:00Z', draft: true }), // waiting
  pr(7, { updatedAt: '2026-11-20T06:00:00Z', queue: { position: 1, state: 'MERGEABLE' } }),
  pr(8, { updatedAt: '2026-11-20T05:00:00Z', rollup: 'SUCCESS' }), // to review
];
export const expectedOrder = [7, 4, 2, 3, 8, 1, 6];
