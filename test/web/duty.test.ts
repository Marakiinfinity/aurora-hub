// How a reviewer's weekly review duty reads (web/src/duty.ts).

import { describe, expect, it } from 'vitest';
import { dutyHint, dutyShort, ISSUES_FIRST, issueFold, weekCount, weekWords } from '../../web/src/duty.js';

describe('the review duty in words', () => {
  it('says the duty in a few words', () => {
    expect(dutyShort({ kind: 'most' })).toBe('as many as they can');
    expect(dutyShort({ kind: 'atLeast', count: 20 })).toBe('at least 20');
    expect(dutyShort({ kind: 'upTo', count: 5 })).toBe('up to 5');
  });

  it("says where the week stands, a reached goal said so, no count to reach for 'as many as they can'", () => {
    expect(weekWords({ kind: 'atLeast', count: 20 }, 12)).toBe('12 of 20 this week');
    expect(weekWords({ kind: 'atLeast', count: 20 }, 21)).toBe('21 this week · 20 reached');
    expect(weekWords({ kind: 'upTo', count: 5 }, 5)).toBe('5 of 5 this week');
    expect(weekWords({ kind: 'upTo', count: 5 }, 7)).toBe('7 this week · 5 reached');
    expect(weekWords({ kind: 'most' }, 34)).toBe('34 this week');
    expect(weekWords(null, 3)).toBe('3 this week');
    expect(weekCount({ kind: 'atLeast', count: 20 }, 12)).toBe('12 of 20');
    expect(weekCount({ kind: 'most' }, 34)).toBe('34');
  });

  it('says what each duty does with the number given', () => {
    expect(dutyHint('atLeast', 20)).toMatch(/until 20 are reviewed this week, then in the team's order/);
    expect(dutyHint('upTo', 5)).toMatch(/^Once 5 are reviewed this week/);
    expect(dutyHint('none', 5)).toMatch(/team's order/);
  });
});

describe("a duty's Issues list on Today: the first 10, then 10 more a click", () => {
  it('shows every issue up to 10, with no button', () => {
    expect(issueFold(0, ISSUES_FIRST)).toEqual({ visible: 0, hidden: 0, more: null });
    expect(issueFold(10, ISSUES_FIRST)).toEqual({ visible: 10, hidden: 0, more: null });
  });

  it('folds the rest under a button that adds 10 at a time', () => {
    expect(issueFold(24, ISSUES_FIRST)).toEqual({
      visible: 10,
      hidden: 14,
      more: 'Show 10 more issues (14 not shown)',
    });
    expect(issueFold(24, 20)).toEqual({ visible: 20, hidden: 4, more: 'Show 4 more issues' });
    expect(issueFold(11, ISSUES_FIRST).more).toBe('Show 1 more issue');
    expect(issueFold(24, 30)).toEqual({ visible: 24, hidden: 0, more: null });
  });

  it('never shows fewer than 10 while there are that many', () => {
    expect(issueFold(15, 0).visible).toBe(10);
  });
});
