// Review claims (#101, PR 11a): the port of review-claim.ps1, on the
// Viewer's own cases (scripts/test-review-claim.ps1); the parity test runs
// them through the script too.

import { describe, expect, it } from 'vitest';
import {
  claimedBy,
  claimItemOf,
  claimRefusal,
  claimStatus,
  earlierClaim,
  reReviewHold,
  reviewCommentKind,
} from '../../src/domain/review-claims.js';
import { APPROVED, CHANGES, cases, NOW, node, WARN } from '../fixtures/review-claims/cases.js';

const now = new Date(NOW);
const item = (name: string) => {
  const c = cases.find((x) => x.name === name);
  if (!c) throw new Error(name);
  return claimItemOf(c.node);
};

describe('a review claim', () => {
  it('is an assignee other than the author', () => {
    expect(item('no assignee').claims).toEqual([]);
    expect(claimRefusal(item('no assignee'), 'maya', now)).toBeNull();
    expect(item('the author assigned').claims).toEqual([]);
    expect(claimRefusal(item("another's claim"), 'maya', now)).toBe('claimed by tom; ask them before taking it');
    expect(claimedBy(item("another's claim"), 'maya')).toBe(false);
    expect(claimedBy(item('your own claim'), 'maya')).toBe(true);
    expect(claimRefusal(item('your own claim'), 'maya', now)).toBeNull();
    expect(claimRefusal(item('your own PR'), 'maya', now)).toBe('it is your own PR');
    // Logins as GitHub writes them, compared without regard to case.
    expect(claimedBy(item('case of logins'), 'TOM')).toBe(true);
  });

  it('two a few seconds apart: the later backs off', () => {
    expect(earlierClaim(item('two claims seconds apart, the later'), 'maya')).toBe('tom');
    expect(earlierClaim(item('two claims seconds apart, the later'), 'tom')).toBeNull();
    const undated = item('an undated claim after a dated one');
    expect(undated.claims[0]?.login).toBe('maya');
    expect(earlierClaim(undated, 'maya')).toBeNull();
    expect(item('two undated claims, by login').claims.map((c) => c.login)).toEqual(['Bea', 'zoe']);
    expect(item('the last assignment gives the time').claims[0]?.since).toBe('2026-11-27T10:00:00.000Z');
  });

  it('is stale after 3 days without a word from its reviewer, and still respected', () => {
    expect(claimStatus(item('stale after 4 days'), now)[0]).toMatchObject({ stale: true, days: 4 });
    expect(claimStatus(item("the claimer's comment keeps it fresh"), now)[0]?.stale).toBe(false);
    expect(claimStatus(item("the claimer's review keeps it fresh"), now)[0]?.stale).toBe(false);
    expect(claimStatus(item("someone else's comment doesn't"), now)[0]?.stale).toBe(true);
    expect(claimStatus(item('a day old'), now)[0]?.stale).toBe(false);
    expect(claimStatus(item('just under 3 days'), now)[0]).toMatchObject({ stale: false, days: 2 });
    expect(claimStatus(item('no time known'), now)[0]).toMatchObject({ stale: false, days: null });
    expect(claimRefusal(item('stale after 4 days'), 'maya', now)).toMatch(/claimed by tom/);
  });
});

describe('a re-review hold', () => {
  it('starts with the author’s answer, for the last reviewer, for 2 days', () => {
    expect(reReviewHold(item('changes asked, no answer'), now)).toBeNull();
    expect(reReviewHold(item('a commit after changes asked'), now)?.reviewer).toBe('tom');
    expect(claimRefusal(item('a commit after changes asked'), 'maya', now)).toBe(
      're-review for tom, open to anyone in 38 h',
    );
    expect(claimRefusal(item('the reviewer may claim their re-review'), 'tom', now)).toBeNull();
    expect(reReviewHold(item('an author comment answers'), now)?.reviewer).toBe('tom');
    expect(reReviewHold(item('an author review reply answers'), now)?.reviewer).toBe('tom');
    expect(reReviewHold(item('the hold ends after 2 days'), now)).toBeNull();
    expect(reReviewHold(item('a merge of main is no answer'), now)).toBeNull();
    expect(reReviewHold(item('a commit before the review'), now)).toBeNull();
    expect(reReviewHold(item('after an approval, a comment is no answer'), now)).toBeNull();
    expect(reReviewHold(item('after an approval, a commit is'), now)?.reviewer).toBe('tom');
    expect(reReviewHold(item('an answer to a ⚠️'), now)?.reviewer).toBe('tom');
    expect(reReviewHold(item('a GitHub review asking for changes'), now)?.reviewer).toBe('tom');
    expect(reReviewHold(item('the hold goes to the last reviewer'), now)?.reviewer).toBe('sam');
    expect(reReviewHold(item("an outsider's review holds nothing"), now)).toBeNull();
    expect(reReviewHold(item("the description workflow's comment"), now)).toBeNull();
    expect(reReviewHold(item('no review heading'), now)).toBeNull();
    expect(claimRefusal(item('a claim named before a hold'), 'maya', now)).toMatch(/claimed by sam/);
  });

  it('reads the review comments the Viewer writes', () => {
    expect(reviewCommentKind(APPROVED)).toBe('Approved');
    expect(reviewCommentKind(CHANGES)).toBe('Other');
    expect(reviewCommentKind(WARN)).toBe('Other');
    expect(reviewCommentKind('## Changes requested\n\nVerdict: ✅')).toBe('Other');
    expect(reviewCommentKind('Nice work.')).toBeNull();
    expect(claimItemOf(node()).events).toEqual([]);
  });
});
