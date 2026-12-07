import { describe, expect, it } from 'vitest';
import {
  compareRanked,
  type Highlight,
  highlightOf,
  highlightsFor,
  highlightsForAll,
  type RankInput,
  rank,
  sortRanked,
} from '../../src/domain/priorities.js';

const RANKS: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
const lit = (n: number, people: string[] = [], note: string | null = null): Highlight => ({
  number: n,
  note,
  for: people,
  setBy: 'pm',
  setAt: '2026-12-07T00:00:00Z',
});

describe('highlights in the order', () => {
  /** An item: its number, Priority, labels and since; highlighted when `on`. */
  type Item = { n: number; p: string | null; labels?: string[]; since: string };
  const items: Item[] = [
    { n: 1, p: 'Urgent', since: '2026-11-10' },
    { n: 2, p: 'High', since: '2026-11-01' },
    { n: 3, p: 'High', since: '2026-11-20' },
    { n: 4, p: 'Medium', labels: ['ui'], since: '2026-11-01' },
    { n: 5, p: 'Medium', since: '2026-11-25' },
    { n: 6, p: null, since: '2026-11-02' },
  ];
  const order = (highlights: Highlight[], entries = [{ label: 'ui', hard: false }]) => {
    const on = highlightsFor('alice', { highlights });
    const input = (i: Item): RankInput => ({
      priority: i.p,
      priorityRank: i.p ? (RANKS[i.p] as number) : null,
      labels: i.labels ?? [],
      since: i.since,
      highlight: highlightOf(on, i.n),
    });
    return sortRanked(items, input, entries).items.map(({ item }) => item.n);
  };

  it('changes nothing with none', () => {
    expect(order([])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('puts a highlight first of its own Priority, before the areas and the waiting time, never above it', () => {
    // A highlighted Medium: after every High, before the Medium of her area.
    expect(order([lit(5)])).toEqual([1, 2, 3, 5, 4, 6]);
    // A highlighted High: never above Urgent.
    expect(order([lit(3)])).toEqual([1, 3, 2, 4, 5, 6]);
    // No Priority: first of those with none, still last.
    expect(order([lit(6)])).toEqual([1, 2, 3, 4, 5, 6]);
    // Two in one Priority keep the usual order between them.
    expect(order([lit(2), lit(3)])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('counts only the highlights for everyone and those naming the person', () => {
    expect(order([lit(5, ['bob'])])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(order([lit(5, ['Alice'.toLowerCase()])])).toEqual([1, 2, 3, 5, 4, 6]);
    expect([...highlightsFor('ALICE', { highlights: [lit(5, ['alice']), lit(6, ['bob']), lit(7)] }).keys()]).toEqual([
      5, 7,
    ]);
    expect([...highlightsForAll({ highlights: [lit(5, ['alice']), lit(7)] }).keys()]).toEqual([7]);
    expect(highlightsFor('alice', undefined).size).toBe(0);
  });

  it('says so in the reason, with the note and whether it names them', () => {
    const on = highlightsFor('alice', { highlights: [lit(9, ['alice'], 'You know it')] });
    const r = rank({ priority: null, priorityRank: null, labels: [], since: 'x', highlight: highlightOf(on, 9) }, []);
    expect(r.highlighted).toBe(true);
    expect(r.why.highlight).toEqual({ note: 'You know it', personal: true });
    const plain = rank({ priority: null, priorityRank: null, labels: [], since: 'x' }, []);
    expect(plain.why).not.toHaveProperty('highlight');
    expect(compareRanked(r, plain)).toBeLessThan(0);
  });
});
