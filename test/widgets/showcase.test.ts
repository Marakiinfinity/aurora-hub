// The Showcase's rules (src/widgets/showcase.ts): entries under the release
// of their newest PR, what waits to be written, what is left out, held
// entries, the changelog.

import { describe, expect, it } from 'vitest';
import { buildReleases, type ReleasePr, type ReleaseRow } from '../../src/widgets/releases.js';
import {
  AUTO_BLURB_MAX,
  areasOf,
  autoBlurb,
  autoTitle,
  buildShowcase,
  type CommunityHighlight,
  canEditShowcase,
  canHighlightShowcase,
  type EntryRow,
  entryDraftOf,
  highlightTargets,
  isInternal,
  type Mark,
  PLAN_AFTER,
  type RoadmapIssue,
  type RoadmapRow,
  roadmapDraftOf,
  roadmapMarkdown,
  type ShowcaseGroup,
  showcaseMarkdown,
  suggestedKind,
  typeOf,
  type WorksPr,
  type WorksRow,
  withoutHtml,
  worksMarkdown,
} from '../../src/widgets/showcase.js';

const rel = (tag: string, publishedAt: string): ReleaseRow => ({
  tag,
  name: `Aurora Viewer ${tag}`,
  url: null,
  prerelease: false,
  publishedAt,
});
const pr = (number: number, title: string, mergedAt: string): ReleasePr => ({
  number,
  title,
  url: `https://github.com/x/pull/${number}`,
  author: 'dana',
  mergedBy: 'pm',
  mergedAt,
});
const entry = (id: number, prs: number[], over: Partial<EntryRow> = {}): EntryRow => ({
  id,
  kind: 'new',
  title: `Entry ${id}`,
  blurb: '',
  held: false,
  prs,
  updatedBy: 'cm',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const RELEASES = [rel('v1.0', '2026-11-10T00:00:00.000Z'), rel('v1.1', '2026-11-20T00:00:00.000Z')];
const MERGED = [
  pr(1, 'feat(ui): a dark theme', '2026-11-05T00:00:00.000Z'),
  pr(2, 'feat(ui): the dark theme for menus', '2026-11-12T00:00:00.000Z'),
  pr(3, 'fix(render): cloud shadows', '2026-11-15T00:00:00.000Z'),
  pr(4, 'ci: cache the build', '2026-11-16T00:00:00.000Z'),
  pr(5, 'fix(net): a crash on teleport', '2026-11-25T00:00:00.000Z'),
  pr(6, 'chore: update the icons', '2026-11-26T00:00:00.000Z'),
  pr(7, 'perf(render): faster water', '2026-11-27T00:00:00.000Z'),
];
const BODIES = new Map<number, string | null>([
  [
    5,
    '## What it is for\n\nTeleporting home no longer **crashes** the viewer. See [the report](https://example.org/r).\n\n## Tests\n\n- [x] ran it',
  ],
]);
const model = (entries: EntryRow[], marks: [number, Mark][] = [], canEdit = true) =>
  buildShowcase({
    releases: buildReleases(RELEASES, MERGED, 5),
    entries,
    marks: new Map(marks),
    bodies: BODIES,
    canEdit,
  });
/** A group's entries: a written one by its id, an auto one by its PR. */
const keys = (g: ShowcaseGroup) => g.entries.map((e) => (e.auto ? `#${e.prs[0]?.number}` : e.id));

describe('the Showcase', () => {
  it('gives every PR no entry tells of an auto entry, from its title and its "What it is for"', () => {
    const m = model([]);
    // Fixes before Performance, as in the release notes.
    expect(keys(m.next)).toEqual(['#5', '#7']);
    expect(m.next.entries[0]).toEqual({
      id: null,
      auto: true,
      kind: 'fixed',
      title: 'A crash on teleport',
      blurb: 'Teleporting home no longer crashes the viewer. See the report.',
      held: false,
      prs: [MERGED[4]],
      roadmap: null,
      works: null,
      idea: null,
      olderPrs: [],
      updatedBy: null,
      updatedAt: null,
      draft: null,
      highlight: false,
      forCommunity: null,
    });
    // No description read: no blurb.
    expect(m.next.entries[1]).toMatchObject({ kind: 'performance', title: 'Faster water', blurb: '' });
  });

  it("gives an auto entry's draft to the editors alone, never to a written entry", () => {
    const drafts = new Map([
      [5, { title: 'Safe teleports', blurb: 'Teleporting home no longer crashes.', hint: null, by: null }],
      [7, { title: 'Faster water', blurb: 'Water draws faster.', hint: 'short', by: 'cm' }],
    ]);
    const of = (canEdit: boolean, entries: EntryRow[] = []) =>
      buildShowcase({
        releases: buildReleases(RELEASES, MERGED, 5),
        entries,
        marks: new Map(),
        bodies: BODIES,
        drafts,
        canEdit,
      });
    const editor = of(true);
    expect(editor.next.entries.map((e) => e.draft?.title ?? null)).toEqual(['Safe teleports', 'Faster water']);
    // The PR's own words stay the entry's: what the readers, and Copy as Markdown, read.
    expect(editor.next.entries[0]).toMatchObject({ title: 'A crash on teleport', auto: true });
    expect(of(false).next.entries.map((e) => e.draft)).toEqual([null, null]);
    // Written: the draft goes.
    expect(of(true, [entry(1, [5])]).next.entries.map((e) => [e.auto, e.draft])).toEqual([
      [false, null],
      [true, { title: 'Faster water', blurb: 'Water draws faster.', hint: 'short', by: 'cm' }],
    ]);
  });

  it('puts a written entry under the release of its newest PR, its PRs no longer auto', () => {
    // The dark theme took two PRs, across v1.0 and v1.1: folded into one line, in v1.1.
    const m = model([entry(1, [1, 2])]);
    expect(m.releases.map((g) => [g.tag, keys(g)])).toEqual([
      ['v1.1', [1, '#3']],
      ['v1.0', []],
    ]);
    expect(m.releases[0].entries[0].prs.map((p) => p.number)).toEqual([2, 1]);
    expect(m.releases[0].entries[0].auto).toBe(false);
  });

  it('leaves out the internal types unless shown, and any PR an editor hid', () => {
    const m = model(
      [],
      [
        [6, 'shown'],
        [7, 'hidden'],
      ],
    );
    // A chore shown is among the Other changes, last.
    expect(keys(m.next)).toEqual(['#5', '#6']);
    expect(m.next.leftOut.map((p) => [p.number, p.why])).toEqual([[7, 'hidden']]);
    expect(m.releases[0].leftOut.map((p) => [p.number, p.why])).toEqual([[4, 'internal']]);
  });

  it("orders the entries as the Viewer's release notes do, then by their newest merge, written and auto alike", () => {
    const m = model([entry(1, [5], { kind: 'performance' }), entry(2, [6], { kind: 'fixed' })]);
    expect(m.next.entries.map((e) => [e.kind, e.auto ? 'auto' : e.id])).toEqual([
      ['fixed', 2],
      ['performance', 'auto'],
      ['performance', 1],
    ]);
  });

  it('keeps a held entry of the next release from the readers, and shows it once released', () => {
    const entries = [entry(1, [5], { held: true, kind: 'fixed' }), entry(2, [3], { held: true, kind: 'fixed' })];
    expect(keys(model(entries).next)).toEqual([1, '#7']);
    const reader = model(entries, [], false);
    // Held: no auto entry of its PR either.
    expect(keys(reader.next)).toEqual(['#7']);
    // Released: everyone reads it.
    expect(keys(reader.releases[0])).toEqual(['#2', 2]);
  });

  it('gives the readers the entries, not what is left out', () => {
    const m = model([entry(1, [7])], [], false);
    expect(m.canEdit).toBe(false);
    expect(keys(m.next)).toEqual([1, '#5']);
    expect(m.next.leftOut).toEqual([]);
  });

  it('drops an entry whose PRs all merged before the releases read', () => {
    const m = buildShowcase({
      releases: buildReleases(RELEASES, MERGED.slice(2), 1),
      entries: [entry(1, [1])],
      marks: new Map(),
      bodies: new Map(),
      canEdit: true,
    });
    expect([m.next, ...m.releases].flatMap((g) => g.entries).filter((e) => !e.auto)).toEqual([]);
  });

  it("keeps an entry's PRs of an older release than was read, for its edit to send back", () => {
    // v1.1 alone read: #1 merged in v1.0.
    const m = buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 1),
      entries: [entry(1, [1, 2])],
      marks: new Map(),
      bodies: new Map(),
      canEdit: true,
    });
    expect(m.releases[0].entries[0]).toMatchObject({ id: 1, olderPrs: [1] });
    expect(m.releases[0].entries[0].prs.map((p) => p.number)).toEqual([2]);
  });
});

describe('the roadmap', () => {
  const road = (issue: number, over: Partial<RoadmapRow> = {}): RoadmapRow => ({
    issue,
    kind: 'new',
    title: `Plan ${issue}`,
    blurb: '',
    addedAt: `2026-11-0${issue % 9}T00:00:00.000Z`,
    updatedBy: 'cm',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  });
  const open = (boardStatus: string | null = null): RoadmapIssue => ({ state: 'open', boardStatus, url: 'u' });
  const withRoadmap = (o: Partial<Parameters<typeof buildShowcase>[0]>, canEdit = false) =>
    buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [],
      marks: new Map(),
      bodies: new Map(),
      canEdit,
      ...o,
    });

  it('lists the picked issues by section, the first picked first, in progress said', () => {
    const m = withRoadmap({
      roadmap: [road(902, { kind: 'fixed' }), road(903), road(901)],
      issues: new Map([
        [901, open('In progress')],
        [902, open()],
        [903, open('Todo')],
      ]),
    });
    expect(m.roadmap.map((r) => [r.issue, r.kind, r.status])).toEqual([
      [901, 'new', 'in-progress'],
      [903, 'new', 'planned'],
      [902, 'fixed', 'planned'],
    ]);
  });

  it('moves an item whose issue a merged PR names into that release, in its words, every PR of it folded', () => {
    const m = withRoadmap({
      roadmap: [road(900, { title: 'Steadier teleports', blurb: 'Home without a crash.', kind: 'fixed' })],
      issues: new Map([[900, open()]]),
      shipped: new Set([900]),
      // #5 closes it, #6 (a chore, internal by its type) refers to it: both in the entry.
      names: new Map([
        [5, [900]],
        [6, [900, 12]],
      ]),
    });
    expect(m.roadmap).toEqual([]);
    expect(m.next.entries.find((e) => e.roadmap === 900)).toMatchObject({
      id: null,
      auto: true,
      kind: 'fixed',
      title: 'Steadier teleports',
      blurb: 'Home without a crash.',
      prs: [expect.objectContaining({ number: 6 }), expect.objectContaining({ number: 5 })],
    });
    // Its PRs have no auto entry of their own.
    expect(m.next.entries.filter((e) => e.prs.some((p) => p.number === 5))).toHaveLength(1);
  });

  it('gives a PR naming two items to the first picked, the other shown to the editors as shared', () => {
    const o = {
      roadmap: [road(900, { title: 'First' }), road(901, { title: 'Second' })],
      issues: new Map([
        [900, open()],
        [901, open()],
      ]),
      shipped: new Set([900, 901]),
      names: new Map([[5, [901, 900]]]),
    };
    const editor = withRoadmap(o, true);
    expect(editor.next.entries.filter((e) => e.roadmap !== null).map((e) => [e.roadmap, e.title])).toEqual([
      [900, 'First'],
    ]);
    expect(editor.roadmap.map((r) => [r.issue, r.status])).toEqual([[901, 'shared']]);
    expect(withRoadmap(o).roadmap).toEqual([]);
  });

  it("keeps an item's PRs in the release each merged in: a published release's notes stay", () => {
    // #3 shipped it in v1.1, #5 merged since: one entry in its words in each.
    const m = withRoadmap({
      roadmap: [road(900, { title: 'Steadier teleports', kind: 'fixed' })],
      issues: new Map([[900, open()]]),
      shipped: new Set([900]),
      names: new Map([
        [3, [900]],
        [5, [900]],
      ]),
    });
    const words = (g: ShowcaseGroup) =>
      g.entries.filter((e) => e.roadmap === 900).map((e) => e.prs.map((p) => p.number));
    expect(words(m.releases[0])).toEqual([[3]]);
    expect(words(m.next)).toEqual([[5]]);
  });

  it("gives a reader the issue's words alone when their access hides it, not its Feature idea", () => {
    const idea = { id: 7, title: 'Darker nights', score: 4 };
    const o = {
      roadmap: [road(900)],
      issues: new Map([[900, { ...open('In progress'), url: null }]]),
      ideas: new Map([[900, idea]]),
    };
    expect(withRoadmap(o).roadmap).toEqual([
      expect.objectContaining({ issue: null, status: 'planned', url: null, idea: null }),
    ]);
    expect(withRoadmap(o, true).roadmap).toEqual([
      expect.objectContaining({ issue: 900, status: 'in-progress', idea }),
    ]);
  });

  it('lets a written entry, and a hide, win over the roadmap', () => {
    const m = withRoadmap(
      {
        entries: [entry(1, [5], { title: 'Written' })],
        marks: new Map([[7, 'hidden']]),
        roadmap: [road(900)],
        issues: new Map([[900, open()]]),
        shipped: new Set([900]),
        names: new Map([
          [5, [900]],
          [7, [900]],
        ]),
      },
      true,
    );
    expect(m.next.entries.map((e) => [e.title, e.roadmap])).toEqual([['Written', null]]);
    expect(m.next.leftOut.map((p) => p.number)).toEqual([7, 6]);
  });

  it('shows an item whose issue closed with no merge to the editors alone, as dropped', () => {
    const o = { roadmap: [road(900), road(901)], issues: new Map([[900, { ...open(), state: 'closed' as const }]]) };
    expect(withRoadmap(o, true).roadmap.map((r) => [r.issue, r.status])).toEqual([
      [900, 'dropped'],
      [901, 'dropped'],
    ]);
    expect(withRoadmap(o).roadmap).toEqual([]);
  });

  it('copies as Markdown, planned, not promised', () => {
    const m = withRoadmap({
      roadmap: [road(901, { title: 'A map of regions', blurb: 'Find\nyour way.' }), road(902, { kind: 'fixed' })],
      issues: new Map([
        [901, open('In progress')],
        [902, open()],
      ]),
    });
    expect(roadmapMarkdown(m.roadmap)).toBe(
      [
        '## On the roadmap',
        '',
        '_Planned, not promised._',
        '',
        '### ✨ New features',
        '',
        '- **A map of regions**: Find your way. (in progress)',
        '',
        '### 🐛 Fixes',
        '',
        '- **Plan 902**',
        '',
      ].join('\n'),
    );
    expect(roadmapMarkdown([])).toBe('## On the roadmap\n\n_Planned, not promised._\n\nNothing on it yet.\n');
    // Titles only, as the releases' copy: no blurb.
    expect(roadmapMarkdown(m.roadmap, { titlesOnly: true })).toContain('- **A map of regions** (in progress)\n');
  });

  it("takes an item's words as an entry's", () => {
    expect(roadmapDraftOf({ kind: 'new', title: ' A map ', blurb: 'x' })).toEqual({
      kind: 'new',
      title: 'A map',
      blurb: 'x',
    });
    expect(roadmapDraftOf({ kind: 'new', title: '' })).toMatch(/title/);
    expect(roadmapDraftOf(null)).toMatch(/kind/);
  });
});

describe('In the works', () => {
  const work = (pr: number, over: Partial<WorksRow> = {}): WorksRow => ({
    pr,
    kind: 'new',
    title: `Work ${pr}`,
    blurb: '',
    addedAt: `2026-11-0${pr % 9}T00:00:00.000Z`,
    updatedBy: 'cm',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  });
  const openPr = (url: string | null = 'u'): WorksPr => ({ state: 'open', url });
  const withWorks = (o: Partial<Parameters<typeof buildShowcase>[0]>, canEdit = false) =>
    buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [],
      marks: new Map(),
      bodies: new Map(),
      canEdit,
      ...o,
    });

  it('lists the open PRs picked by section, the first picked first, in their words', () => {
    const m = withWorks({
      works: [work(52, { kind: 'fixed', blurb: 'No more fog.' }), work(53), work(51)],
      worksPrs: new Map([
        [51, openPr()],
        [52, openPr()],
        [53, openPr()],
      ]),
    });
    expect(m.inTheWorks.map((w) => [w.pr, w.kind, w.status])).toEqual([
      [51, 'new', 'open'],
      [53, 'new', 'open'],
      [52, 'fixed', 'open'],
    ]);
    expect(m.inTheWorks[2]).toEqual({
      pr: 52,
      kind: 'fixed',
      title: 'Work 52',
      blurb: 'No more fog.',
      updatedBy: 'cm',
      updatedAt: '2026-12-01T00:00:00.000Z',
      status: 'open',
      url: 'u',
      idea: null,
    });
  });

  it('gives a reader the words alone when their access hides the PR, not its Feature idea', () => {
    const m = withWorks({
      works: [work(51)],
      worksPrs: new Map([[51, openPr(null)]]),
      names: new Map([[51, [800]]]),
      ideas: new Map([[800, { id: 7, title: 'Darker nights', score: 4 }]]),
    });
    expect(m.inTheWorks).toEqual([expect.objectContaining({ pr: null, url: null, title: 'Work 51', idea: null })]);
    expect(withWorks({ works: [work(51)], worksPrs: new Map([[51, openPr(null)]]) }, true).inTheWorks[0]?.pr).toBe(51);
  });

  it('shows one whose PR closed unmerged, or is gone, to the editors alone, as dropped, in their to-do', () => {
    const o = {
      works: [work(51), work(55)],
      worksPrs: new Map<number, WorksPr>([[51, { state: 'closed', url: 'u' }]]),
    };
    expect(withWorks(o).inTheWorks).toEqual([]);
    const m = withWorks(o, true);
    expect(m.inTheWorks.map((w) => [w.pr, w.status])).toEqual([
      [55, 'dropped'],
      [51, 'dropped'],
    ]);
    expect(m.todo.filter((t) => t.kind === 'works')).toEqual([
      { kind: 'works', pr: 55, title: 'Work 55' },
      { kind: 'works', pr: 51, title: 'Work 51' },
    ]);
  });

  it('becomes its entry once merged, in its words, its type leaving nothing out, never drafted', () => {
    // #6, a chore, internal by its type: picked, so shown.
    const m = withWorks(
      {
        works: [work(6, { kind: 'other', title: 'Sharper icons', blurb: 'Every icon redrawn.' })],
        worksPrs: new Map([[6, { state: 'merged', url: 'u' }]]),
        drafts: new Map([[6, { title: 'A draft', blurb: 'Drafted.', hint: null, by: null }]]),
      },
      true,
    );
    expect(m.inTheWorks).toEqual([]);
    const e = m.next.entries.find((x) => x.prs[0]?.number === 6);
    expect(e).toMatchObject({
      auto: true,
      works: 6,
      kind: 'other',
      title: 'Sharper icons',
      blurb: 'Every icon redrawn.',
      draft: null,
      updatedBy: 'cm',
    });
    expect(m.next.leftOut.map((p) => p.number)).not.toContain(6);
    // Its words, not a draft's: nothing to accept or write in the to-do.
    expect(m.todo.some((t) => (t.kind === 'draft' || t.kind === 'words') && t.pr === 6)).toBe(false);
  });

  it('lets a written entry, a hide and the roadmap win over its words', () => {
    const o = {
      works: [work(5, { title: 'Picked' })],
      worksPrs: new Map([[5, { state: 'merged' as const, url: 'u' }]]),
    };
    expect(withWorks({ ...o, entries: [entry(1, [5])] }, true).next.entries.find((e) => e.id === 1)?.works).toBeNull();
    expect(withWorks({ ...o, marks: new Map([[5, 'hidden']]) }, true).next.leftOut).toContainEqual(
      expect.objectContaining({ number: 5, why: 'hidden' }),
    );
    const roadmap = withWorks(
      {
        ...o,
        roadmap: [
          {
            issue: 900,
            kind: 'fixed',
            title: 'On the roadmap',
            blurb: '',
            addedAt: '2026-11-01T00:00:00.000Z',
            updatedBy: 'cm',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        issues: new Map([[900, { state: 'open', boardStatus: null, url: 'u' }]]),
        shipped: new Set([900]),
        names: new Map([[5, [900]]]),
      },
      true,
    );
    expect(roadmap.next.entries.find((e) => e.prs[0]?.number === 5)).toMatchObject({
      roadmap: 900,
      works: null,
      title: 'On the roadmap',
    });
  });

  it('copies as Markdown, the open ones alone, never a number', () => {
    const m = withWorks(
      {
        works: [work(51, { title: 'Steadier teleports', blurb: 'Home\nwithout a crash.', kind: 'fixed' }), work(52)],
        worksPrs: new Map<number, WorksPr>([
          [51, openPr()],
          [52, { state: 'closed', url: 'u' }],
        ]),
      },
      true,
    );
    expect(worksMarkdown(m.inTheWorks)).toBe(
      '## In the works\n\n_Being built now: coming once it is done._\n\n### 🐛 Fixes\n\n- **Steadier teleports**: Home without a crash.\n',
    );
    expect(worksMarkdown([])).toContain('Nothing in the works yet.');
    expect(worksMarkdown(m.inTheWorks, { titlesOnly: true })).toContain('- **Steadier teleports**\n');
  });
});

describe('a Feature idea', () => {
  const IDEA = { id: 7, title: 'Darker nights', score: 4 };
  it('links the entries, the roadmap items and In the works items whose issue came from it', () => {
    const m = buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [entry(1, [3])],
      marks: new Map(),
      bodies: new Map(),
      canEdit: false,
      roadmap: [
        {
          issue: 800,
          kind: 'new',
          title: 'Night skies',
          blurb: '',
          addedAt: '2026-11-01T00:00:00.000Z',
          updatedBy: 'cm',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      issues: new Map([[800, { state: 'open', boardStatus: null, url: 'u' }]]),
      works: [
        {
          pr: 60,
          kind: 'new',
          title: 'Night skies, the stars',
          blurb: '',
          addedAt: '2026-11-01T00:00:00.000Z',
          updatedBy: 'cm',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      worksPrs: new Map([[60, { state: 'open', url: 'u' }]]),
      // #5 (auto) and #3 (written) name the idea's issue; #60 refers to it.
      names: new Map([
        [5, [800]],
        [3, [801, 800]],
        [60, [800]],
      ]),
      ideas: new Map([[800, IDEA]]),
    });
    expect(m.roadmap[0]?.idea).toEqual(IDEA);
    expect(m.inTheWorks[0]?.idea).toEqual(IDEA);
    expect(m.next.entries.find((e) => e.prs[0]?.number === 5)?.idea).toEqual(IDEA);
    expect(m.releases.flatMap((r) => r.entries).find((e) => e.id === 1)?.idea).toEqual(IDEA);
    expect(m.next.entries.find((e) => e.prs[0]?.number === 7)?.idea).toBeNull();
  });
});

describe("the editors' to-do", () => {
  const LATE = [
    pr(8, 'feat(ui): a new menu', '2026-11-28T00:00:00.000Z'),
    pr(9, 'feat(ui): a quick bar', '2026-11-29T00:00:00.000Z'),
    pr(10, 'fix(chat): tabs keep order', '2026-11-30T00:00:00.000Z'),
  ];
  const draft = { title: 'Water renders faster', blurb: 'Lakes are smoother.', hint: null, by: null };
  const build = (o: Partial<Parameters<typeof buildShowcase>[0]> = {}, merged = MERGED) =>
    buildShowcase({
      releases: buildReleases(RELEASES, merged, 5),
      entries: [],
      marks: new Map(),
      bodies: BODIES,
      canEdit: true,
      drafting: true,
      ...o,
    });

  it("lists the next release's auto entries with a draft to accept, or with no words at all", () => {
    // #5 reads its What it is for; #6 is internal, left out; #7 has nothing; #8's draft waits.
    const m = build({ drafts: new Map([[8, draft]]) }, [...MERGED, LATE[0]]);
    expect(m.todo).toEqual([
      { kind: 'draft', pr: 8, title: 'Water renders faster' },
      { kind: 'words', pr: 7, title: 'Faster water' },
    ]);
  });

  it('leaves out written entries, roadmap entries, and the releases out already', () => {
    const m = build(
      {
        entries: [entry(1, [7])],
        roadmap: [
          {
            issue: 50,
            kind: 'new',
            title: 'A menu',
            blurb: '',
            addedAt: '2026-11-01T00:00:00.000Z',
            updatedBy: 'cm',
            updatedAt: '2026-11-01T00:00:00.000Z',
          },
        ],
        issues: new Map([[50, { state: 'open', boardStatus: null, url: 'u' }]]),
        shipped: new Set([50]),
        names: new Map([[8, [50]]]),
      },
      [...MERGED, LATE[0]],
    );
    // #3, out in v1.1, has no words either: its release is done.
    expect(m.todo).toEqual([]);
  });

  it('lists the roadmap items dropped or shared, to take off or keep', () => {
    const row = (issue: number) => ({
      issue,
      kind: 'new' as const,
      title: `Plan ${issue}`,
      blurb: '',
      addedAt: `2026-11-0${issue % 9}T00:00:00.000Z`,
      updatedBy: 'cm',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
    const m = build({
      entries: [entry(1, [7])],
      roadmap: [row(900), row(901)],
      issues: new Map([
        [900, { state: 'closed', boardStatus: null, url: 'u' }],
        [901, { state: 'open', boardStatus: null, url: 'u' }],
      ]),
    });
    expect(m.todo).toEqual([{ kind: 'roadmap', issue: 900, title: 'Plan 900', status: 'dropped' }]);
  });

  it(`asks for a plan once the next release has ${PLAN_AFTER} entries and none in use, while the Hub drafts`, () => {
    const merged = [...MERGED, ...LATE];
    const written = [entry(1, [7]), entry(2, [8]), entry(3, [9]), entry(4, [10])];
    // #5 and four written: five entries.
    expect(build({ entries: written }, merged).todo).toEqual([{ kind: 'plan', entries: 5 }]);
    expect(build({ entries: written, drafting: false }, merged).todo).toEqual([]);
    // #10 hidden: four entries.
    expect(build({ entries: written.slice(0, 3), marks: new Map([[10, 'hidden']]) }, merged).todo).toEqual([]);
    const accepted = { headline: 'h', highlights: [], order: [5] };
    const plans = new Map([
      [
        'next@v1.1',
        {
          suggestion: null,
          suggestedBy: null,
          suggestedAt: null,
          accepted,
          acceptedBy: 'cm',
          acceptedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    ]);
    expect(build({ entries: written, plans }, merged).todo).toEqual([]);
  });

  it('is nobody else’s', () => {
    expect(build({ canEdit: false, drafts: new Map([[7, draft]]) }).todo).toEqual([]);
  });
});

describe('an auto entry', () => {
  it('takes its title from the PR, without its type', () => {
    expect(autoTitle('fix(render): cloud shadows')).toBe('Cloud shadows');
    expect(autoTitle('feat!: a breaking change')).toBe('A breaking change');
    expect(autoTitle('Update the clouds')).toBe('Update the clouds');
    expect(autoTitle('fix: ')).toBe('Fix:');
  });

  it("takes its blurb from the description's What it is for, plain, a few sentences", () => {
    expect(autoBlurb(null)).toBe('');
    expect(autoBlurb('## What changes\n\n- a thing')).toBe('');
    expect(
      autoBlurb(
        '<!-- guidance -->\n## What it is for\n\n> Chat tabs keep `their` order.\n- And ![img](x.png)<br>more.\n\n## Tests\nx',
      ),
    ).toBe('Chat tabs keep their order. And more.');
    // A tag split to slip through one pass leaves no tag either.
    expect(autoBlurb('## What it is for\n\nA <<script>script>alert(1)<</script>/script> fix.')).toBe('A alert(1) fix.');
    const long = `## What it is for\n\n${'A sentence that goes on. '.repeat(30)}`;
    const cut = autoBlurb(long);
    expect(cut.length).toBeLessThanOrEqual(AUTO_BLURB_MAX);
    expect(cut.endsWith('on.')).toBe(true);
  });
});

describe('a PR title', () => {
  it('gives its type, internal or not', () => {
    expect(typeOf('fix(render): cloud shadows')).toBe('fix');
    expect(typeOf('feat!: a breaking change')).toBe('feat');
    expect(typeOf('Fix the clouds')).toBeNull();
    expect(isInternal('ci: cache the build')).toBe(true);
    expect(isInternal('docs(readme): typo')).toBe(true);
    expect(isInternal('perf(render): faster water')).toBe(false);
    // The tooling area is the developers', whatever the type.
    expect(isInternal('feat(tooling): a new check')).toBe(true);
    expect(isInternal('fix(ui, tooling): a script')).toBe(true);
    // GitHub's own revert button names it so.
    expect(isInternal('Revert "feat(ui): a dark theme"')).toBe(true);
    expect(areasOf('feat(ui, chat): emoji')).toEqual(['ui', 'chat']);
    // No type: a user may notice it.
    expect(isInternal('Update the clouds')).toBe(false);
  });

  it("suggests an entry's kind: the first section, in the release notes' order, one of its PRs is in", () => {
    expect(suggestedKind(['fix(ui): a', 'feat(ui): b'])).toBe('new');
    expect(suggestedKind(['perf(render): a', 'fix(net): b'])).toBe('fixed');
    expect(suggestedKind(['perf(render): a'])).toBe('performance');
    expect(suggestedKind(['feat(ui)!: a', 'feat(ui): b'])).toBe('breaking');
    expect(suggestedKind(['Update the clouds'])).toBe('other');
    expect(suggestedKind([])).toBe('other');
  });
});

describe('text without HTML', () => {
  it('removes tags until none is left, then any angle bracket', () => {
    expect(withoutHtml('a <b>bold</b> word')).toBe('a bold word');
    expect(withoutHtml('<<b>script>x<</b>/script>')).toBe('x');
    expect(withoutHtml('1 < 2 and 3 > 2')).toBe('1  2 and 3  2');
  });
});

describe('the changelog', () => {
  it("lists the entries by the release notes' sections, a blurb on one line, its authors credited", () => {
    const m = model([
      entry(1, [1, 2], { title: 'A dark theme', blurb: 'Easier on the eyes\nat night.' }),
      entry(2, [3], { kind: 'fixed', title: 'Cloud shadows' }),
    ]);
    expect(showcaseMarkdown(m.releases[0])).toBe(
      [
        '## Aurora Viewer v1.1',
        '',
        '### ✨ New features',
        '',
        '- **A dark theme**: Easier on the eyes at night. by @dana',
        '',
        '### 🐛 Fixes',
        '',
        '- **Cloud shadows** by @dana',
        '',
      ].join('\n'),
    );
  });

  it('follows a release’s accepted plan: its order in each section, its highlights and headline, for everyone', () => {
    const plans = new Map([
      [
        'next@v1.1',
        {
          suggestion: { headline: 'Not used yet', highlights: [5], order: [5, 7], folds: [] },
          suggestedBy: 'cm',
          suggestedAt: '2026-12-01T00:00:00.000Z',
          // #7 first, then #5; a newer #8 the plan doesn't name, after them.
          accepted: { headline: 'Faster and steadier', highlights: [7], order: [7, 5] },
          acceptedBy: 'cm',
          acceptedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    ]);
    const merged = [
      ...MERGED,
      pr(8, 'fix(net): another fix', '2026-11-28T00:00:00.000Z'),
      pr(9, 'perf(render): faster sky', '2026-11-29T00:00:00.000Z'),
    ];
    const of = (canEdit: boolean) =>
      buildShowcase({
        releases: buildReleases(RELEASES, merged, 5),
        entries: [entry(1, [5], { kind: 'performance', title: 'Teleports' })],
        marks: new Map(),
        bodies: BODIES,
        plans,
        canEdit,
      });
    const reader = of(false);
    // Performance: #5 (written, moved there) and #7 in the plan's order, then #9 it doesn't name.
    expect(keys(reader.next)).toEqual(['#8', '#7', 1, '#9']);
    expect(reader.next.headline).toBe('Faster and steadier');
    expect(reader.next.entries.filter((e) => e.highlight).map((e) => e.title)).toEqual(['Faster water']);
    expect(reader.next.plan).toBeNull();
    expect(of(true).next.plan?.suggestion?.headline).toBe('Not used yet');
    // A release with no plan: as before.
    expect(reader.releases[0]).toMatchObject({ headline: null });
    expect(showcaseMarkdown(reader.next)).toMatch(
      /^## Coming in the next release\n\nFaster and steadier\n\n### ⭐ Highlights\n\n- \*\*Faster water\*\*\n\n### 🐛 Fixes/,
    );
  });

  it('gives a release published the plan made while it was the next one, and the new next release none', () => {
    const plan = {
      suggestion: null,
      suggestedBy: null,
      suggestedAt: null,
      accepted: { headline: 'Dark menus', highlights: [2], order: [2] },
      acceptedBy: 'cm',
      acceptedAt: '2026-11-11T00:00:00.000Z',
    };
    // Made after v1.0, as the next release: v1.1 now.
    const m = buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [],
      marks: new Map(),
      bodies: BODIES,
      plans: new Map([['next@v1.0', plan]]),
      canEdit: true,
    });
    expect([m.next.planKey, m.next.headline]).toEqual(['next@v1.1', null]);
    expect(m.releases[0]).toMatchObject({ tag: 'v1.1', planKey: 'next@v1.0', headline: 'Dark menus' });
    // A plan naming none of a release's entries doesn't apply to it.
    const stray = buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [],
      marks: new Map(),
      bodies: BODIES,
      plans: new Map([['next@v1.1', { ...plan, accepted: { ...plan.accepted, order: [99] } }]]),
      canEdit: false,
    });
    expect(stray.next.headline).toBeNull();
  });

  it('keeps a plan’s headline from the readers once an entry it names is held, and lists highlights the most first', () => {
    const plan = {
      suggestion: null,
      suggestedBy: null,
      suggestedAt: null,
      accepted: { headline: 'A login fix', highlights: [7, 5], order: [5, 7] },
      acceptedBy: 'cm',
      acceptedAt: '2026-12-01T00:00:00.000Z',
    };
    const of = (held: boolean, canEdit: boolean) =>
      buildShowcase({
        releases: buildReleases(RELEASES, MERGED, 5),
        entries: [entry(1, [5], { kind: 'fixed', title: 'Teleports', held })],
        marks: new Map(),
        bodies: BODIES,
        plans: new Map([['next@v1.1', plan]]),
        canEdit,
      });
    expect(of(false, false).next.headline).toBe('A login fix');
    expect(of(true, false).next.headline).toBeNull();
    expect(of(true, true).next).toMatchObject({ headline: null, plan: { headlineHeld: true } });
    expect(showcaseMarkdown(of(false, false).next)).toContain(
      '### ⭐ Highlights\n\n- **Faster water**\n- **Teleports**',
    );
  });

  it('copies titles only, as the Viewer’s release notes read, when asked', () => {
    const m = model([
      entry(1, [1, 2], { title: 'A dark theme', blurb: 'Easier on the eyes at night.' }),
      entry(2, [3], { kind: 'fixed', title: 'Cloud shadows', blurb: 'Back again.' }),
    ]);
    expect(showcaseMarkdown(m.releases[0], { titlesOnly: true })).toBe(
      [
        '## Aurora Viewer v1.1',
        '',
        '### ✨ New features',
        '',
        '- **A dark theme** by @dana',
        '',
        '### 🐛 Fixes',
        '',
        '- **Cloud shadows** by @dana',
        '',
      ].join('\n'),
    );
  });

  it('leaves out a held entry of the next release, and says when nothing is written', () => {
    const m = model([entry(1, [5], { held: true, kind: 'fixed' })], [[7, 'hidden']]);
    expect(showcaseMarkdown(m.next)).toBe('## Coming in the next release\n\nNothing written yet.\n');
    // An auto entry is in it, as the readers see it.
    expect(showcaseMarkdown(model([]).next)).toContain('- **A crash on teleport**: Teleporting home no longer crashes');
  });

  it('credits every author of the PRs folded into an entry, once each', () => {
    const releases = buildReleases(
      RELEASES,
      [
        { ...MERGED[4], author: 'ana' },
        { ...MERGED[6], author: 'bo' },
        { ...MERGED[5], author: 'ana' },
        { ...MERGED[0], number: 8, mergedAt: '2026-11-28T00:00:00.000Z', author: null },
      ],
      5,
    );
    const m = buildShowcase({
      releases,
      entries: [entry(1, [5, 6, 7, 8], { kind: 'fixed', title: 'Teleports' })],
      marks: new Map(),
      bodies: new Map(),
      canEdit: true,
    });
    expect(showcaseMarkdown(m.next)).toContain('- **Teleports** by @bo, @ana\n');
  });
});

describe('an entry from a request', () => {
  it('is checked and trimmed', () => {
    expect(entryDraftOf({ kind: 'new', title: ' Dark theme ', blurb: ' At night. ', prs: [2, 1, 2] })).toEqual({
      kind: 'new',
      title: 'Dark theme',
      blurb: 'At night.',
      held: false,
      prs: [2, 1],
      replaces: [],
    });
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1, 2], replaces: [4, 4] })).toMatchObject({ replaces: [4] });
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1], replaces: ['a'] })).toMatch(/entry ids/);
    expect(entryDraftOf({ kind: 'better', title: 'x', prs: [1] })).toMatch(/kind/);
    expect(entryDraftOf({ kind: 'new', title: ' ', prs: [1] })).toMatch(/title/);
    // One line, whatever was sent: it breaks no Markdown it is copied into.
    expect(entryDraftOf({ kind: 'new', title: 'A\n## B', prs: [1] })).toMatchObject({ title: 'A ## B' });
    expect(entryDraftOf({ kind: 'new', title: 'x'.repeat(121), prs: [1] })).toMatch(/longer/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [] })).toMatch(/at least one/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1.5] })).toMatch(/PR numbers/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1], held: 'yes' })).toMatch(/held/);
    expect(entryDraftOf(null)).toMatch(/kind/);
  });
});

describe("a planner's highlight for the community managers", () => {
  const lit = (number: number, setAt = '2026-12-01T00:00:00.000Z', note = ''): CommunityHighlight => ({
    number,
    note,
    setBy: 'pam',
    setAt,
    writtenBy: null,
    writtenAt: null,
  });
  const build = (o: Partial<Parameters<typeof buildShowcase>[0]> = {}) =>
    buildShowcase({
      releases: buildReleases(RELEASES, MERGED, 5),
      entries: [],
      marks: new Map(),
      bodies: BODIES,
      canEdit: true,
      canHighlight: true,
      ...o,
    });
  const of = (g: ShowcaseGroup, n: number) => g.entries.find((e) => e.prs.some((p) => p.number === n));

  it('shows on an entry of the next release to the editors and the highlighters', () => {
    const h = lit(5, '2026-12-01T00:00:00.000Z', 'Worth a post');
    const editor = build({ forCommunity: [h], canHighlight: false });
    expect(of(editor.next, 5)?.forCommunity).toEqual(h);
    expect(of(editor.next, 7)?.forCommunity).toBeNull();
    // A community manager reads it, without the say.
    expect(editor.canHighlight).toBe(false);
    // A dev or a maintainer reads the Showcase as a reader does, with the highlights and the star.
    const dev = build({ forCommunity: [h], canEdit: false, canHighlight: true });
    expect(of(dev.next, 5)?.forCommunity).toEqual(h);
    expect([dev.canEdit, dev.canHighlight, dev.todo]).toEqual([false, true, []]);
    expect(highlightTargets(dev, 5)).toEqual([5]);
    // Any other reader never gets it.
    const reader = build({ forCommunity: [h], canEdit: false, canHighlight: false });
    expect(of(reader.next, 5)?.forCommunity).toBeNull();
    expect(reader.canHighlight).toBe(false);
  });

  it('leaves the to-do once an editor marks it written, still shown on its entry', () => {
    const h = {
      ...lit(5, '2026-12-01T00:00:00.000Z', 'Worth a post'),
      writtenBy: 'cm',
      writtenAt: '2026-12-02T00:00:00.000Z',
    };
    const m = build({ forCommunity: [h, lit(7)] });
    expect(of(m.next, 5)?.forCommunity).toEqual(h);
    expect(m.todo.filter((t) => t.kind === 'highlight').map((t) => t.kind === 'highlight' && t.number)).toEqual([7]);
  });

  it('lasts until its release is out: none on a published release, nor in the to-do', () => {
    const m = build({ forCommunity: [lit(3)] });
    expect(of(m.releases[0] as ShowcaseGroup, 3)?.forCommunity).toBeNull();
    expect(m.todo.filter((t) => t.kind === 'highlight')).toEqual([]);
    expect(highlightTargets(m, 3)).toBeNull();
  });

  it('stays with an entry folded or written, by any of its PRs, the newest highlight if two', () => {
    const m = build({
      entries: [entry(1, [5, 7])],
      forCommunity: [lit(5, '2026-12-01T00:00:00.000Z', 'older'), lit(7, '2026-12-03T00:00:00.000Z', 'newer')],
    });
    expect(of(m.next, 5)?.forCommunity?.note).toBe('newer');
    expect(highlightTargets(m, 5)).toEqual([7, 5]);
  });

  it('goes with a roadmap item to the entry it ships as, and lists them first in the to-do, the newest first', () => {
    const road = (issue: number): RoadmapRow => ({
      issue,
      kind: 'new',
      title: `Plan ${issue}`,
      blurb: '',
      addedAt: '2026-11-01T00:00:00.000Z',
      updatedBy: 'cm',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    const open: RoadmapIssue = { state: 'open', boardStatus: null, url: 'u' };
    const m = build({
      entries: [entry(1, [7], { title: 'Faster water' })],
      roadmap: [road(900), road(901)],
      issues: new Map([
        [900, open],
        [901, open],
      ]),
      shipped: new Set([900]),
      names: new Map([[5, [900]]]),
      forCommunity: [
        lit(900, '2026-12-02T00:00:00.000Z', 'Teleports'),
        lit(901, '2026-12-03T00:00:00.000Z'),
        lit(7, '2026-12-01T00:00:00.000Z'),
      ],
    });
    expect(m.next.entries.find((e) => e.roadmap === 900)?.forCommunity?.note).toBe('Teleports');
    expect(m.roadmap.map((r) => [r.issue, r.forCommunity?.number])).toEqual([[901, 901]]);
    expect(highlightTargets(m, 900)).toEqual([900, 5]);
    expect(highlightTargets(m, 901)).toEqual([901]);
    expect(highlightTargets(m, 42)).toBeNull();
    expect(m.todo.slice(0, 3)).toEqual([
      { kind: 'highlight', anchor: 'roadmap-901', number: 901, title: 'Plan 901', note: '', setBy: 'pam' },
      { kind: 'highlight', anchor: 'pr-5', number: 900, title: 'Plan 900', note: 'Teleports', setBy: 'pam' },
      { kind: 'highlight', anchor: 'entry-1', number: 7, title: 'Faster water', note: '', setBy: 'pam' },
    ]);
  });
});

describe('who writes it', () => {
  it('is a planner or a community manager', () => {
    expect(canEditShowcase(['planner'])).toBe(true);
    expect(canEditShowcase(['community'])).toBe(true);
    expect(canEditShowcase(['dev', 'maintainer', 'qa', 'contributor'])).toBe(false);
    expect(canEditShowcase(undefined)).toBe(false);
  });

  it('highlights for the community managers: a planner, a dev or a maintainer', () => {
    expect(canHighlightShowcase(['planner'])).toBe(true);
    expect(canHighlightShowcase(['dev'])).toBe(true);
    expect(canHighlightShowcase(['maintainer'])).toBe(true);
    expect(canHighlightShowcase(['community', 'qa', 'contributor'])).toBe(false);
    expect(canHighlightShowcase(undefined)).toBe(false);
  });
});
