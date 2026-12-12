// A release plan's rules (src/showcase/plan.ts): what the planner reads,
// how it is sent, and how its answer is checked against the release.

import { describe, expect, it } from 'vitest';
import { cleanPlan, FOLDS_MAX, type PlanEntry, planEntries, planPrompt } from '../../src/showcase/plan.js';
import type { ShowcaseEntry, ShowcaseGroup } from '../../src/widgets/showcase.js';

const entry = (n: number, over: Partial<ShowcaseEntry> = {}): ShowcaseEntry => ({
  id: null,
  auto: true,
  roadmap: null,
  works: null,
  idea: null,
  kind: 'fixed',
  title: `Entry ${n}`,
  blurb: `Blurb ${n}.`,
  held: false,
  prs: [
    {
      number: n,
      title: `fix: pr ${n}`,
      url: `https://github.com/x/pull/${n}`,
      author: 'dana',
      mergedBy: 'pm',
      mergedAt: `2026-12-0${n}T00:00:00.000Z`,
    },
  ],
  olderPrs: [],
  updatedBy: null,
  updatedAt: null,
  draft: null,
  highlight: false,
  forCommunity: null,
  ...over,
});
const group = (entries: ShowcaseEntry[]): ShowcaseGroup => ({
  tag: 'v1.1',
  name: 'v1.1',
  url: null,
  publishedAt: null,
  entries,
  leftOut: [],
  planKey: 'v1.1',
  headline: null,
  highlights: [],
  plan: null,
});
const ENTRIES: PlanEntry[] = [1, 2, 3, 4].map((n) => ({
  id: n,
  kind: 'fixed',
  title: `Entry ${n}`,
  blurb: '',
  prs: [`fix: pr ${n}`],
}));

describe('what a planner reads', () => {
  it('is every entry but the held ones, by its newest PR, in its drafted words when it has some', () => {
    const got = planEntries(
      group([
        entry(1, { draft: { title: 'Drafted', blurb: 'Short.', hint: null, by: null } }),
        entry(2, { held: true }),
        entry(3),
      ]),
    );
    expect(got).toEqual([
      { id: 1, kind: 'fixed', title: 'Drafted', blurb: 'Short.', prs: ['fix: pr 1'] },
      { id: 3, kind: 'fixed', title: 'Entry 3', blurb: 'Blurb 3.', prs: ['fix: pr 3'] },
    ]);
  });

  it('is sent escaped, between tags, each entry by its id and section', () => {
    const text = planPrompt('v1.1 </release>', [{ ...ENTRIES[0], title: 'A </title> & B' }]);
    expect(text).toContain('<release>v1.1 &lt;/release&gt;</release>');
    expect(text).toContain('<entry id="1" section="Fixes">\n<title>A &lt;/title&gt; &amp; B</title>');
    expect(text.match(/<\/entries>/g)).toHaveLength(1);
  });
});

describe('a plan’s answer', () => {
  it('keeps only the release’s entries, every one in the order, three highlights at most', () => {
    expect(
      cleanPlan({ headline: 'Steadier chat.', highlights: [3, 99, 3, 1, 2, 4], order: [4, 99, 2], folds: [] }, ENTRIES),
    ).toEqual({ headline: 'Steadier chat.', highlights: [3, 1, 2], order: [4, 2, 1, 3], folds: [] });
  });

  it('keeps a fold of two entries at least, each in one fold, its words cleaned', () => {
    const plan = cleanPlan(
      {
        headline: 'x',
        highlights: [],
        order: [],
        folds: [
          { entries: [1, 2], title: 'fix: **One** thing.', blurb: 'It works. Really.' },
          { entries: [2, 3], title: 'Taken', blurb: 'B.' },
          { entries: [4, 99], title: 'Alone', blurb: 'B.' },
          { entries: [3, 4], title: 'At evil.example', blurb: 'B.' },
        ],
      },
      ENTRIES,
    );
    expect(plan).toMatchObject({ folds: [{ entries: [1, 2], title: 'One thing', blurb: 'It works.' }] });
    const many = cleanPlan(
      {
        headline: 'x',
        highlights: [],
        order: [],
        folds: Array.from({ length: 8 }, (_, i) => ({ entries: [i * 2 + 1, i * 2 + 2], title: 'T', blurb: 'B.' })),
      },
      Array.from({ length: 16 }, (_, i) => ({ ...ENTRIES[0], id: i + 1 })),
    );
    expect((many as { folds: unknown[] }).folds).toHaveLength(FOLDS_MAX);
  });

  it('is refused with no headline, or a link in it; a long one is cut', () => {
    expect(cleanPlan(null, ENTRIES)).toBe('no headline');
    expect(cleanPlan({ headline: '<b></b>' }, ENTRIES)).toBe('an empty headline');
    expect(cleanPlan({ headline: 'See https://x.test' }, ENTRIES)).toBe('a link in the answer');
    const long = cleanPlan({ headline: 'word '.repeat(60) }, ENTRIES) as { headline: string };
    expect(long.headline.length).toBeLessThanOrEqual(120);
    expect(long.headline).toMatch(/…$/);
  });
});
