// The teams asked to review a PR and whether they approved it (src/domain/team-reviews.ts).

import { describe, expect, it } from 'vitest';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';
import { founderReviewOf, teamReviewsOf } from '../../src/domain/team-reviews.js';

const team = (slug: string) => ({ requestedReviewer: { __typename: 'Team', slug } });
const user = () => ({ requestedReviewer: { __typename: 'User' } });
const review = (state: string, login: string, teams: string[]) => ({
  state,
  author: { login },
  onBehalfOf: { nodes: teams.map((slug) => ({ slug })) },
});

function pr(o: Partial<GqlPullRequest>): GqlPullRequest {
  return {
    number: 7,
    title: 't',
    url: 'https://github.com/o/r/pull/7',
    isDraft: false,
    updatedAt: '2026-12-16T00:00:00Z',
    author: { login: 'alice' },
    commits: { nodes: [] },
    ...o,
  };
}

describe('teamReviewsOf', () => {
  it('lists the teams requested now or in the timeline once each', () => {
    const p = pr({
      teamRequests: { nodes: [team('founders'), user()] },
      teamRequestedEvents: { nodes: [team('founders'), team('Docs'), {}] },
      teamReviews: { nodes: [] },
    });
    expect(teamReviewsOf(p)).toEqual([
      { team: 'founders', approved: false },
      { team: 'docs', approved: false },
    ]);
  });

  it('keeps a request GitHub dropped after a comment', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [team('founders')] },
      teamReviews: { nodes: [review('COMMENTED', 'bob', ['founders'])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false }]);
  });

  it('counts an approval on behalf of the team by someone else', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [team('founders')] },
      teamReviews: { nodes: [review('APPROVED', 'bob', ['founders'])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: true }]);
  });

  it("does not count the author's own approval", () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [team('founders')] },
      teamReviews: { nodes: [review('APPROVED', 'Alice', ['founders'])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false }]);
  });

  it('undoes an approval when changes are asked on behalf of the team', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [team('founders')] },
      teamReviews: {
        nodes: [review('APPROVED', 'bob', ['founders']), review('CHANGES_REQUESTED', 'carol', ['founders'])],
      },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false }]);
  });

  it('gives undefined for a read without the fields', () => {
    expect(teamReviewsOf(pr({}))).toBeUndefined();
  });
});

describe('founderReviewOf', () => {
  it('is null when never read or the team was not asked', () => {
    expect(founderReviewOf(null, 'founders')).toBeNull();
    expect(founderReviewOf(undefined, 'founders')).toBeNull();
    expect(founderReviewOf([{ team: 'docs', approved: false }], 'founders')).toBeNull();
  });

  it('matches the team whatever its case, waiting or approved', () => {
    expect(founderReviewOf([{ team: 'founders', approved: false }], 'Founders')).toBe('waiting');
    expect(founderReviewOf([{ team: 'founders', approved: true }], 'founders')).toBe('approved');
  });
});
