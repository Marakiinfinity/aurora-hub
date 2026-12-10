// The Showcase's rules (src/widgets/showcase.ts): entries under the release
// of their newest PR, what waits to be written, what is left out, held
// entries, the changelog.

import { describe, expect, it } from 'vitest';
import { buildReleases, type ReleasePr, type ReleaseRow } from '../../src/widgets/releases.js';
import {
  buildShowcase,
  canEditShowcase,
  type EntryRow,
  entryDraftOf,
  isInternal,
  type Mark,
  showcaseMarkdown,
  suggestedKind,
  typeOf,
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
const model = (entries: EntryRow[], marks: [number, Mark][] = [], canEdit = true) =>
  buildShowcase({ releases: buildReleases(RELEASES, MERGED, 5), entries, marks: new Map(marks), canEdit });

describe('the Showcase', () => {
  it('puts an entry under the release of its newest PR, and its PRs out of To write', () => {
    // The dark theme took two PRs, across v1.0 and v1.1: it reads as one line, in v1.1.
    const m = model([entry(1, [1, 2])]);
    expect(m.releases.map((g) => [g.tag, g.entries.map((e) => e.id)])).toEqual([
      ['v1.1', [1]],
      ['v1.0', []],
    ]);
    expect(m.releases[0].entries[0].prs.map((p) => p.number)).toEqual([2, 1]);
    expect(m.releases[1].toWrite).toEqual([]);
    expect(m.releases[0].toWrite.map((p) => p.number)).toEqual([3]);
  });

  it('leaves out the internal types unless shown, and any PR an editor hid', () => {
    const m = model(
      [],
      [
        [6, 'shown'],
        [7, 'hidden'],
      ],
    );
    expect(m.next.toWrite.map((p) => p.number)).toEqual([6, 5]);
    expect(m.next.leftOut.map((p) => [p.number, p.why])).toEqual([[7, 'hidden']]);
    expect(m.releases[0].leftOut.map((p) => [p.number, p.why])).toEqual([[4, 'internal']]);
  });

  it('orders the entries New, Improved, Fixed, then by their newest merge', () => {
    const m = model([
      entry(1, [5], { kind: 'fixed' }),
      entry(2, [6], { kind: 'improved' }),
      entry(3, [7], { kind: 'improved' }),
    ]);
    expect(m.next.entries.map((e) => [e.kind, e.id])).toEqual([
      ['improved', 3],
      ['improved', 2],
      ['fixed', 1],
    ]);
  });

  it('keeps a held entry of the next release from the readers, and shows it once released', () => {
    const entries = [entry(1, [5], { held: true, kind: 'fixed' }), entry(2, [3], { held: true, kind: 'fixed' })];
    const editor = model(entries);
    expect(editor.next.entries.map((e) => e.id)).toEqual([1]);
    const reader = model(entries, [], false);
    expect(reader.next.entries).toEqual([]);
    // Released: everyone reads it.
    expect(reader.releases[0].entries.map((e) => e.id)).toEqual([2]);
    // Held, it isn't counted as untold either.
    expect(reader.next.untold).toBe(1);
  });

  it('gives the readers the entries and a count, not the lists to write', () => {
    const m = model([entry(1, [7])], [], false);
    expect(m.canEdit).toBe(false);
    expect(m.next.toWrite).toEqual([]);
    expect(m.next.leftOut).toEqual([]);
    // #5 waits to be written; #6 is internal.
    expect(m.next.untold).toBe(1);
  });

  it('drops an entry whose PRs all merged before the releases read', () => {
    const m = buildShowcase({
      releases: buildReleases(RELEASES, MERGED.slice(2), 1),
      entries: [entry(1, [1])],
      marks: new Map(),
      canEdit: true,
    });
    expect([m.next, ...m.releases].flatMap((g) => g.entries)).toEqual([]);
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
    // No type: a user may notice it.
    expect(isInternal('Update the clouds')).toBe(false);
  });

  it("suggests an entry's kind", () => {
    expect(suggestedKind(['feat(ui): a', 'fix(ui): b'])).toBe('new');
    expect(suggestedKind(['fix(ui): a', 'fix(net): b'])).toBe('fixed');
    expect(suggestedKind(['perf(render): a'])).toBe('improved');
    expect(suggestedKind([])).toBe('improved');
  });
});

describe('the changelog', () => {
  it('lists the entries by kind under the release, a blurb on one line', () => {
    const m = model([
      entry(1, [1, 2], { title: 'A dark theme', blurb: 'Easier on the eyes\nat night.' }),
      entry(2, [3], { kind: 'fixed', title: 'Cloud shadows' }),
    ]);
    expect(showcaseMarkdown(m.releases[0])).toBe(
      [
        '## Aurora Viewer v1.1',
        '',
        '### New',
        '',
        '- **A dark theme**: Easier on the eyes at night.',
        '',
        '### Fixed',
        '',
        '- **Cloud shadows**',
        '',
      ].join('\n'),
    );
  });

  it('leaves out a held entry of the next release, and says when nothing is written', () => {
    const m = model([entry(1, [5], { held: true, kind: 'fixed' })]);
    expect(showcaseMarkdown(m.next)).toBe('## Coming in the next release\n\nNothing written yet.\n');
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
    });
    expect(entryDraftOf({ kind: 'better', title: 'x', prs: [1] })).toMatch(/kind/);
    expect(entryDraftOf({ kind: 'new', title: ' ', prs: [1] })).toMatch(/title/);
    expect(entryDraftOf({ kind: 'new', title: 'x'.repeat(121), prs: [1] })).toMatch(/longer/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [] })).toMatch(/at least one/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1.5] })).toMatch(/PR numbers/);
    expect(entryDraftOf({ kind: 'new', title: 'x', prs: [1], held: 'yes' })).toMatch(/held/);
    expect(entryDraftOf(null)).toMatch(/kind/);
  });
});

describe('who writes it', () => {
  it('is a planner or a community manager', () => {
    expect(canEditShowcase(['planner'])).toBe(true);
    expect(canEditShowcase(['community'])).toBe(true);
    expect(canEditShowcase(['dev', 'maintainer', 'qa', 'contributor'])).toBe(false);
    expect(canEditShowcase(undefined)).toBe(false);
  });
});
