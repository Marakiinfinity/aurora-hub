import { describe, expect, it } from 'vitest';
import { codeOwners, formatQueue, nextStep, pullRequests, queue } from '../../scripts/review-queue.js';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';

const REVIEWERS = ['maintainer'];
const PUSHED = '2026-11-20T10:00:00Z';
const HEAD = '0123456789abcdef0123456789abcdef01234567';

type Check = { name: string; status?: string; conclusion: string | null; startedAt?: string };

/** An open PR as the OpenPrs query returns it: CI green, no comment. */
function pr(over: Partial<GqlPullRequest> & { checks?: Check[]; suites?: string[] } = {}): GqlPullRequest {
  const { checks, suites, ...rest } = over;
  const contexts = (
    checks ?? [
      { name: 'check', conclusion: 'SUCCESS' },
      { name: 'title-and-description', conclusion: 'SUCCESS' },
    ]
  ).map((c) => ({ __typename: 'CheckRun' as const, status: c.status ?? 'COMPLETED', startedAt: PUSHED, ...c }));
  const failing = contexts.some((c) => c.conclusion === 'FAILURE');
  const running = contexts.some((c) => c.status !== 'COMPLETED');
  return {
    number: 42,
    title: 'feat(web): a timer',
    url: 'https://github.com/o/r/pull/42',
    isDraft: false,
    updatedAt: PUSHED,
    mergeable: 'MERGEABLE',
    headRefOid: HEAD,
    author: { login: 'contributor' },
    authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
    labels: { nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            committedDate: PUSHED,
            statusCheckRollup: {
              state: failing ? 'FAILURE' : running ? 'PENDING' : 'SUCCESS',
              contexts: { nodes: contexts },
            },
            checkSuites: {
              nodes: (suites ?? []).map((name, i) => ({
                conclusion: 'ACTION_REQUIRED',
                workflowRun: {
                  databaseId: i,
                  url: `https://github.com/o/r/actions/runs/${i}`,
                  createdAt: PUSHED,
                  workflow: { name },
                },
              })),
            },
          },
        },
      ],
    },
    authored: { nodes: [{ commit: { committedDate: PUSHED, parents: { totalCount: 1 } } }] },
    comments: { nodes: [] },
    ...rest,
  };
}

const comment = (login: string, body: string, createdAt = '2026-11-21T10:00:00Z') => ({
  body,
  createdAt,
  author: { login },
  // The PR's author is an outside contributor; everyone else here is the team.
  authorAssociation: login === 'contributor' ? 'FIRST_TIME_CONTRIBUTOR' : 'MEMBER',
});
const next = (p: GqlPullRequest) => nextStep(p, REVIEWERS).next;

describe('the review queue', () => {
  it('takes the steps in order: description, CI approval, CI, then the review', () => {
    expect(next(pr({ state: 'MERGED' }))).toBe('merged');
    expect(next(pr({ isDraft: true }))).toBe('draft: the author');
    expect(next(pr({ checks: [{ name: 'title-and-description', conclusion: 'FAILURE' }], suites: ['CI'] }))).toMatch(
      /^title or description: the author/,
    );
    expect(next(pr({ suites: ['CI'] }))).toBe('approve CI (CI): a maintainer, after reading the STOP files');
    expect(next(pr({ checks: [{ name: 'e2e', status: 'IN_PROGRESS', conclusion: null }] }))).toBe(
      'CI running: wait for it',
    );
    expect(next(pr({ checks: [{ name: 'e2e', conclusion: 'FAILURE' }] }))).toBe(
      'CI fails (e2e): ask the author for changes',
    );
    expect(next(pr({ mergeable: 'CONFLICTING' }))).toMatch(/^conflicts with main/);
    expect(next(pr({ mergeQueueEntry: { position: 1, state: 'UNMERGEABLE', enqueuedAt: PUSHED } }))).toMatch(
      /^the merge queue refused it/,
    );
    expect(next(pr())).toBe('review');
  });

  it("reads the reviewers' verdicts, for the head they name only", () => {
    const reviewed = (body: string, over: Partial<GqlPullRequest> = {}) =>
      pr({ comments: { nodes: [comment('maintainer', body)] }, ...over });
    const at = `Reviewed at \`${HEAD.slice(0, 7)}\`.`;
    expect(next(reviewed(`## Review\n\n**Verdict: ✅ ready to merge**\n\n${at}`))).toMatch(/^reviewed ✅/);
    expect(next(reviewed(`## Review\n\n**Verdict: ⚠️ needs a decision**\n\n${at}`))).toMatch(/^reviewed ⚠️/);
    expect(next(reviewed(`## Review\n\n**Verdict: ❌ blocked**\n\n${at}`))).toBe('reviewed ❌: the author');
    expect(next(reviewed(`## Review\n\nLooks fine.\n\n${at}`))).toBe('review (the last one has no verdict)');
    expect(next(reviewed('## Changes requested\n\nThe route checks no session.'))).toBe('changes asked: the author');
    expect(next(reviewed(`## Review\n\n**Verdict: ✅**\n\n${at}`, { reviewDecision: 'CHANGES_REQUESTED' }))).toBe(
      'changes asked: the author',
    );
    // A commit after the review, even one dated before it or a merge: the head moved.
    const again = 'review again (the head is not the one the last review names)';
    expect(next(reviewed(`## Review\n\n**Verdict: ✅**\n\n${at}`, { headRefOid: 'f'.repeat(40) }))).toBe(again);
    expect(next(reviewed('## Review\n\n**Verdict: ✅ ready to merge**'))).toBe(again);
  });

  it('reads each check from its latest run, as a description edited after a push leaves them', () => {
    const run = (conclusion: string, startedAt: string) => ({ name: 'title-and-description', conclusion, startedAt });
    const superseded = pr({
      checks: [run('CANCELLED', '2026-11-20T10:00:00Z'), run('SUCCESS', '2026-11-20T10:00:03Z')],
    });
    expect(next(superseded)).toBe('review');
    expect(queue([superseded], REVIEWERS)[0].ci).toBe('CI OK');
    const broken = pr({ checks: [run('SUCCESS', '2026-11-20T10:00:00Z'), run('FAILURE', '2026-11-20T10:05:00Z')] });
    expect(next(broken)).toMatch(/^title or description: the author/);
    const rerun = pr({
      checks: [
        { name: 'e2e', conclusion: 'FAILURE', startedAt: '2026-11-20T10:00:00Z' },
        { name: 'e2e', status: 'IN_PROGRESS', conclusion: null, startedAt: '2026-11-20T11:00:00Z' },
      ],
    });
    expect(next(rerun)).toBe('CI running: wait for it');
  });

  it('ignores a review posted by anyone but the reviewers', () => {
    const at = `Reviewed at \`${HEAD}\`.`;
    const own = pr({ comments: { nodes: [comment('contributor', `## Review\n\n**Verdict: ✅ ready**\n\n${at}`)] } });
    expect(next(own)).toBe('review');
  });

  it('lists the code owners as reviewers, teams and addresses aside', () => {
    const owners = '# Owners\n* @Maintainer @org/team\n/docs/ @Writer # docs\n/a\\#b @Third ops@hub.example.org\n';
    expect(codeOwners(owners)).toEqual(['maintainer', 'writer', 'third']);
  });

  it('keeps PRs on hold listed, and shows what a workflow name holds', () => {
    const rows = queue([pr({ number: 7, labels: { nodes: [{ name: 'on-hold' }] } }), pr()], REVIEWERS);
    expect(rows.map((r) => [r.number, r.next])).toEqual([
      [42, 'review'],
      [7, 'on hold: nothing to do'],
    ]);
    const named = queue([pr({ suites: ['CI\u001b[2J <!-- [x](https://e.test)'] })], REVIEWERS);
    expect(formatQueue(named)).not.toContain('\u001b');
    expect(formatQueue(named, true)).toContain('`approve CI (CI\\u{1b}[2J <!-- [x](https://e.test)): a maintainer');
  });

  it("reads both answers, and shows a title's control characters", () => {
    const one = { data: { repository: { pullRequest: pr() } } };
    const all = {
      data: { repository: { pullRequests: { nodes: [pr(), pr({ number: 43 })], pageInfo: { hasNextPage: true } } } },
    };
    expect(pullRequests(one)).toMatchObject({ more: false });
    expect(pullRequests(one).prs.map((p) => p.number)).toEqual([42]);
    expect(pullRequests(all)).toMatchObject({ more: true });
    expect(pullRequests(all).prs.map((p) => p.number)).toEqual([42, 43]);

    const text = formatQueue(queue([pr({ title: 'fix: x\u001b[8mhidden' })], REVIEWERS));
    expect(text).toContain('fix: x\\u{1b}[8mhidden');
    expect(text).not.toContain('\u001b');
    expect(formatQueue(queue([pr({ title: 'a `b` <!--' })], REVIEWERS), true)).toContain('``a `b` <!--``');
  });
});
