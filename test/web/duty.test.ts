// How a reviewer's weekly review duty reads (web/src/duty.ts).

import { describe, expect, it } from 'vitest';
import { dutyHint, dutyShort, weekCount, weekWords } from '../../web/src/duty.js';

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
