import { describe, expect, it } from 'vitest';
import { codeOwners, formatQueue, nextStep, pullRequests, queue } from '../../scripts/review-queue.js';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';

const REVIEWERS = ['maintainer'];
const PUSHED = '2026-11-20T10:00:00Z';

type Check = { name: string; status?: string; conclusion: string | null };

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
    expect(next(pr())).toBe('review');
  });

  it("reads the reviewers' verdicts, and asks again after new commits", () => {
    const reviewed = (body: string, at?: string) => pr({ comments: { nodes: [comment('maintainer', body, at)] } });
    expect(next(reviewed('## Review\n\n**Verdict: ✅ ready to merge**'))).toMatch(/^reviewed ✅/);
    expect(next(reviewed('## Review\n\n**Verdict: ⚠️ needs a decision**'))).toMatch(/^reviewed ⚠️/);
    expect(next(reviewed('## Changes requested\n\nThe route checks no session.'))).toBe('changes asked: the author');
    expect(next(reviewed('## Review\n\n**Verdict: ✅**', '2026-11-19T10:00:00Z'))).toBe(
      'review again (commits since the last review)',
    );
  });

  it('ignores a review posted by anyone but the reviewers', () => {
    const own = pr({ comments: { nodes: [comment('contributor', '## Review\n\n**Verdict: ✅ ready to merge**')] } });
    expect(next(own)).toBe('review');
  });

  it('lists the code owners as reviewers, teams aside', () => {
    expect(codeOwners('# Owners\n* @Maintainer @org/team\n/docs/ @Writer # docs\n')).toEqual(['maintainer', 'writer']);
  });

  it("reads both answers, and shows a title's control characters", () => {
    const one = { data: { repository: { pullRequest: pr() } } };
    const all = { data: { repository: { pullRequests: { nodes: [pr(), pr({ number: 43, isDraft: true })] } } } };
    expect(pullRequests(one).map((p) => p.number)).toEqual([42]);
    expect(pullRequests(all).map((p) => p.number)).toEqual([42, 43]);

    const text = formatQueue(queue([pr({ title: 'fix: x\u001b[8mhidden' })], REVIEWERS));
    expect(text).toContain('fix: x\\u{1b}[8mhidden');
    expect(text).not.toContain('\u001b');
    expect(formatQueue(queue([pr({ title: 'a `b` <!--' })], REVIEWERS), true)).toContain('``a `b` <!--``');
  });
});
