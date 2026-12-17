// The teams asked to review a PR and whether they approved it (src/domain/team-reviews.ts).

import { describe, expect, it } from 'vitest';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';
import { founderReviewOf, teamReviewsOf } from '../../src/domain/team-reviews.js';

const team = (slug: string, asCodeOwner = true) => ({ asCodeOwner, requestedReviewer: { __typename: 'Team', slug } });
const user = () => ({ asCodeOwner: true, requestedReviewer: { __typename: 'User' } });
const asked = (slug: string) => ({
  __typename: 'ReviewRequestedEvent',
  requestedReviewer: { __typename: 'Team', slug },
});
const removed = (slug: string) => ({
  __typename: 'ReviewRequestRemovedEvent',
  requestedReviewer: { __typename: 'Team', slug },
});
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
  it('lists the teams requested now or in the timeline once each, with how a pending one was asked', () => {
    const p = pr({
      teamRequests: { nodes: [team('founders'), team('QA', false), user()] },
      teamRequestedEvents: { nodes: [asked('founders'), asked('Docs'), {}] },
      teamReviews: { nodes: [] },
    });
    expect(teamReviewsOf(p)).toEqual([
      { team: 'founders', codeOwner: true, approved: false, approvedBy: [] },
      { team: 'qa', codeOwner: false, approved: false, approvedBy: [] },
      { team: 'docs', approved: false, approvedBy: [] },
    ]);
  });

  it('keeps a request GitHub dropped after a comment, how it was asked unknown', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders')] },
      teamReviews: { nodes: [review('COMMENTED', 'bob', ['founders'])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false, approvedBy: [] }]);
  });

  it('drops a request removed since, and keeps one asked again', () => {
    const gone = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders'), removed('founders')] },
      teamReviews: { nodes: [] },
    });
    expect(teamReviewsOf(gone)).toEqual([]);
    const back = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders'), removed('founders'), asked('founders')] },
      teamReviews: { nodes: [] },
    });
    expect(teamReviewsOf(back)).toEqual([{ team: 'founders', approved: false, approvedBy: [] }]);
  });

  it('counts an approval on behalf of the team by someone else, and lists who approved', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders')] },
      teamReviews: { nodes: [review('APPROVED', 'Bob', ['founders']), review('APPROVED', 'dana', [])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: true, approvedBy: ['bob', 'dana'] }]);
  });

  it("does not count the author's own approval", () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders')] },
      teamReviews: { nodes: [review('APPROVED', 'Alice', ['founders'])] },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false, approvedBy: [] }]);
  });

  it('undoes every approval when changes are asked on behalf of the team', () => {
    const p = pr({
      teamRequests: { nodes: [] },
      teamRequestedEvents: { nodes: [asked('founders')] },
      teamReviews: {
        nodes: [review('APPROVED', 'bob', ['founders']), review('CHANGES_REQUESTED', 'carol', ['founders'])],
      },
    });
    expect(teamReviewsOf(p)).toEqual([{ team: 'founders', approved: false, approvedBy: [] }]);
  });

  it('gives undefined for a read without the fields', () => {
    expect(teamReviewsOf(pr({}))).toBeUndefined();
  });
});

describe('founderReviewOf', () => {
  const owner = { team: 'founders', codeOwner: true, approved: false, approvedBy: [] };

  it('is null when never read or the team was not asked', () => {
    expect(founderReviewOf(null, 'founders')).toBeNull();
    expect(founderReviewOf(undefined, 'founders')).toBeNull();
    expect(founderReviewOf([{ ...owner, team: 'docs' }], 'founders')).toBeNull();
  });

  it('is null unless the team was asked as code owners: only then does GitHub hold the merge', () => {
    expect(founderReviewOf([{ ...owner, codeOwner: false }], 'founders')).toBeNull();
    expect(founderReviewOf([{ team: 'founders', approved: false }], 'founders')).toBeNull();
  });

  it('matches the team whatever its case, waiting or approved', () => {
    expect(founderReviewOf([owner], 'Founders')).toBe('waiting');
    expect(founderReviewOf([{ ...owner, approved: true }], 'founders')).toBe('approved');
  });

  it("counts a founder's approval GitHub didn't mark on behalf of the team", () => {
    expect(founderReviewOf([{ ...owner, approvedBy: ['bob'] }], 'founders', ['carol'])).toBe('waiting');
    expect(founderReviewOf([{ ...owner, approvedBy: ['bob'] }], 'founders', ['carol', 'bob'])).toBe('approved');
  });
});
