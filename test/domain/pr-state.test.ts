import { describe, expect, it } from 'vitest';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify, orderPrs } from '../../src/domain/pr-state.js';
import { cases, expectedOrder, orderingNodes } from '../fixtures/prs/cases.js';

describe('pr-state rules', () => {
  it('covers every case number once', () => {
    expect(new Set(cases.map((c) => c.node.number)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(c.name, () => {
      expect(classify(fromGraphQl(c.node))).toMatchObject(c.expect);
    });
  }

  it('orders the panel like Get-PanelRows', () => {
    const rows = orderingNodes.map((n) => {
      const input = fromGraphQl(n);
      return { input, state: classify(input) };
    });
    // Shuffled input must give the same order: the port sorts by updatedAt itself.
    expect(orderPrs([...rows].reverse()).map((r) => r.input.number)).toEqual(expectedOrder);
  });

  it('takes a custom hidden label list', () => {
    const found = cases.find((c) => c.name === 'hidden: other labels');
    if (!found) throw new Error('fixture missing');
    const input = fromGraphQl(found.node);
    expect(classify(input, ['ui']).hidden).toBe(true);
  });
});
