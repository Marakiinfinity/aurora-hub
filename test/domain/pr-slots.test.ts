import { describe, expect, it } from 'vitest';
import { slotPlan } from '../../src/domain/pr-slots.js';
import { cases } from '../fixtures/pr-slots/cases.js';

describe('review slot plan', () => {
  it('names every case once', () => {
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(c.name, () => {
      expect(slotPlan(c.items, c.limit, c.preferred)).toEqual(c.plan);
    });
  }
});
