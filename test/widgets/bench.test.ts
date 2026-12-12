// A QA's Test bench (src/widgets/bench.ts): their issues by where the fix
// is, the builds that carry it, the latest builds and the crashes since.

import { describe, expect, it } from 'vitest';
import type { DraftedSteps } from '../../src/domain/steps-draft.js';
import { type BenchFix, buildBench, stepsOf } from '../../src/widgets/bench.js';
import type { Snapshot } from '../../src/widgets/model.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue, type SnapshotRelease } from '../../src/widgets/phase2.js';

const NOW = new Date('2026-11-28T12:00:00Z');
const given = (n: number, status: string, o: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `https://github.com/o/r/issues/${n}`,
  assignees: [],
  labels: ['qa-assigned'],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
  boardStatus: status,
  issueType: null,
  qa: 'Ann',
  statusSince: '2026-11-27T08:00:00Z',
  qaCommentedAt: null,
  ...o,
});
const release = (tag: string, at: string, prerelease: boolean): SnapshotRelease => ({
  id: tag.length,
  tag,
  name: tag,
  prerelease,
  url: `https://github.com/o/r/releases/${tag}`,
  publishedAt: at,
  updatedAt: at,
  assets: [{ name: `${tag}-win.zip`, size: 1, downloads: 0, url: `https://dl/${tag}-win.zip` }],
});
const fix = (
  n: number,
  mergedAt: string | null,
  closes: number[],
  createdAt = '2026-11-20T00:00:00Z',
  refs: number[] = [],
): BenchFix => ({
  number: n,
  title: `Fix ${n}`,
  url: `https://github.com/o/r/pull/${n}`,
  mergedAt,
  createdAt,
  closesIssues: closes,
  refsIssues: refs,
  steps: [],
  notApplicable: null,
});
const RELEASES = [
  release('nightly-26', '2026-11-26T02:00:00Z', true),
  release('nightly-28', '2026-11-28T02:00:00Z', true),
  release('v1.0', '2026-11-01T12:00:00Z', false),
];

const snap = (o: Partial<Snapshot> = {}): Snapshot =>
  ({
    ...EMPTY_PHASE2,
    agents: [],
    staleDays: 7,
    issues: [],
    prs: [],
    computedAt: NOW.toISOString(),
    releases: RELEASES,
    board: [
      given(2, 'Waiting Review'), // fixed before nightly-26: ready
      given(3, 'Waiting Review'), // fixed after the latest nightly: not in a build yet
      given(4, 'In progress'), // its fix still open: coming
      given(5, 'Waiting Review'), // no PR: ready on the latest build
      given(6, 'Waiting Review', { qaCommentedAt: '2026-11-27T10:00:00Z' }), // she answered: not to test
      given(7, 'Waiting Review', { qa: 'ben' }), // someone else's
    ],
    ...o,
  }) as Snapshot;
const fixes = [fix(20, '2026-11-25T10:00:00Z', [2]), fix(30, '2026-11-28T09:00:00Z', [3]), fix(40, null, [4])];
const bench = (o: Partial<Snapshot> = {}, f = fixes, rels = RELEASES) => buildBench('ann', snap(o), f, rels, NOW);
const numbers = (items: { number: number }[]) => items.map((i) => i.number);

describe('the Test bench', () => {
  it('places each issue given to them by where its fix is', () => {
    const b = bench();
    expect(numbers(b.ready)).toEqual([2, 5]);
    expect(numbers(b.notInBuild)).toEqual([3]);
    expect(numbers(b.coming)).toEqual([4]);
  });

  it('names the builds that carry a fix, by time, and the PR that fixes it', () => {
    const b = bench();
    const two = b.ready.find((i) => i.number === 2);
    expect([two?.fix?.number, two?.nightly?.tag, two?.stable]).toEqual([20, 'nightly-26', null]);
    expect(b.coming[0]?.fix).toMatchObject({ number: 40, mergedAt: null });
    expect(b.ready.find((i) => i.number === 5)?.fix).toBeNull();
  });

  it("gives each fix's How to test steps with it, and none for an issue with no PR", () => {
    const steps = [{ number: 1, step: 'Open the map.', expect: 'it shows.' }];
    const b = bench({}, [{ ...fix(20, '2026-11-25T10:00:00Z', [2]), steps }, fix(40, null, [4])]);
    expect(b.ready.find((i) => i.number === 2)?.fix?.steps).toEqual(steps);
    const na = bench({}, [{ ...fix(20, '2026-11-25T10:00:00Z', [2]), notApplicable: 'Not applicable: docs.' }]);
    expect(na.ready.find((i) => i.number === 2)?.fix).toMatchObject({
      steps: [],
      notApplicable: 'Not applicable: docs.',
      createdAt: '2026-11-20T00:00:00Z',
    });
    expect(b.coming.find((i) => i.number === 4)?.fix?.steps).toEqual([]);
    expect(b.ready.find((i) => i.number === 5)?.fix).toBeNull();
  });

  it('gives the latest builds with their downloads, and how many of their fixes the nightly carries', () => {
    const b = bench();
    expect(b.latest.nightly?.tag).toBe('nightly-28');
    expect(b.latest.nightly?.assets).toEqual([{ name: 'nightly-28-win.zip', url: 'https://dl/nightly-28-win.zip' }]);
    expect(b.latest.stable?.tag).toBe('v1.0');
    expect(b.latest.inNightly).toBe(1);
  });

  it('lists the crashes reported since the latest nightly, new signatures said so', () => {
    const crash = (n: number, signature: string, at: string) => ({
      number: n,
      title: `Crash ${n}`,
      url: `c${n}`,
      state: 'open' as const,
      triaged: true,
      signature,
      version: '1.0',
      kind: null,
      os: 'windows',
      createdAt: at,
    });
    const b = bench({
      crashes: [
        crash(90, 'old', '2026-11-20T00:00:00Z'),
        crash(91, 'old', '2026-11-28T05:00:00Z'),
        crash(92, 'fresh', '2026-11-28T06:00:00Z'),
        crash(93, 'gone', '2026-11-10T00:00:00Z'),
      ],
    });
    // The most reported first.
    expect(b.crashes.map((c) => [c.signature, c.isNew])).toEqual([
      ['old', false],
      ['fresh', true],
    ]);
    expect(b.crashes.map((c) => c.signature)).not.toContain('gone');
  });

  it('waits for a fix opened after the last one merged: the issue came back', () => {
    const again = [fix(20, '2026-11-25T10:00:00Z', [2]), fix(21, null, [2], '2026-11-27T09:00:00Z')];
    const b = bench({}, again);
    expect(b.coming.find((i) => i.number === 2)?.fix).toMatchObject({ number: 21, mergedAt: null });
    expect(numbers(b.ready)).not.toContain(2);
    // An older open PR doesn't hide the merged fix.
    const stale = [fix(20, '2026-11-25T10:00:00Z', [2]), fix(19, null, [2], '2026-11-01T00:00:00Z')];
    expect(bench({}, stale).ready.find((i) => i.number === 2)?.fix?.number).toBe(20);
  });

  it('takes a PR closing the issue as its fix before one only referring to it (Refs #n), which stands in alone', () => {
    // A part merged (Refs), the PR closing it still open: the fix is coming.
    const part = [fix(22, '2026-11-25T10:00:00Z', [], undefined, [2]), fix(19, null, [2], '2026-11-01T00:00:00Z')];
    expect(bench({}, part).coming.find((i) => i.number === 2)?.fix?.number).toBe(19);
    // Only a PR referring to it: that one.
    const only = [fix(22, '2026-11-25T10:00:00Z', [], undefined, [2])];
    expect(bench({}, only).ready.find((i) => i.number === 2)?.fix?.number).toBe(22);
  });

  it('leaves out what they answered, and what is done; the rest given to them is coming', () => {
    const b = bench({
      board: [
        given(3, 'Waiting Review', { qaCommentedAt: '2026-11-28T10:00:00Z' }), // answered, fix not in a build
        given(8, 'Done'),
        given(9, 'Todo'), // no PR yet
        given(2, 'In progress', { statusSince: '2026-11-26T00:00:00Z' }), // fix in a build, not to test yet
      ],
    });
    expect([numbers(b.ready), numbers(b.notInBuild), numbers(b.coming)]).toEqual([[], [], [2, 9]]);
  });

  it('places a fix in the stable release when no nightly came after it', () => {
    const rels = [...RELEASES, release('v1.1', '2026-11-28T10:00:00Z', false)];
    const b = bench({}, fixes, rels);
    const three = b.ready.find((i) => i.number === 3);
    expect([three?.nightly, three?.stable?.tag]).toEqual([null, 'v1.1']);
    expect(b.notInBuild).toEqual([]);
  });

  it('says how far their test under way is, on the issue it tests; null elsewhere', () => {
    const b = buildBench('ann', snap(), fixes, RELEASES, NOW, new Map([[3, { done: 1, total: 2 }]]));
    const all = [...b.ready, ...b.notInBuild, ...b.coming];
    expect(all.find((i) => i.number === 3)?.run).toEqual({ done: 1, total: 2 });
    expect(all.filter((i) => i.number !== 3).every((i) => i.run === null)).toBe(true);
  });
});

describe('the Hub’s drafted steps on the bench', () => {
  const drafted = (prNumber: number | null): DraftedSteps => ({
    steps: [{ number: 1, step: 'Open the map.', expect: 'it shows.' }],
    prNumber,
    by: 'ann',
    at: '2026-11-27T00:00:00Z',
    hint: null,
    model: 'claude-sonnet-5-5',
  });
  const withDrafts = (d: [number, DraftedSteps][], f = fixes) =>
    buildBench('ann', snap(), f, RELEASES, NOW, new Map(), new Map(), new Map(d), true);
  const item = (b: ReturnType<typeof withDrafts>, n: number) =>
    [...b.ready, ...b.notInBuild, ...b.coming].find((i) => i.number === n);

  it('stand in for a fix with no steps when drafted from it, or from the issue alone', () => {
    const b = withDrafts([
      [2, drafted(20)],
      [3, drafted(null)],
      [5, drafted(null)],
    ]);
    expect(b.drafting).toBe(true);
    expect(item(b, 2)?.drafted?.prNumber).toBe(20);
    // Drafted from the issue before a PR fixed it: still the steps to follow.
    expect(item(b, 3)?.drafted?.prNumber).toBeNull();
    expect(item(b, 5)?.drafted).not.toBeNull();
    expect(stepsOf(item(b, 3) as never)).toMatchObject({ pr: 30, drafted: true, steps: [{ step: 'Open the map.' }] });
    expect(stepsOf(item(b, 5) as never)).toMatchObject({ pr: null, drafted: true });
  });

  it('stand in no more once drafted from another PR, or once the PR gives its own', () => {
    const steps = [{ number: 1, step: 'Fly.', expect: '' }];
    const b = withDrafts(
      [
        [2, drafted(19)],
        [3, drafted(30)],
      ],
      [fix(20, '2026-11-25T10:00:00Z', [2]), { ...fix(30, '2026-11-28T09:00:00Z', [3]), steps }],
    );
    expect(item(b, 2)?.drafted).toBeNull();
    expect(stepsOf(item(b, 2) as never)).toEqual({ pr: 20, steps: [], drafted: false });
    expect(item(b, 3)?.drafted).toBeNull();
    expect(stepsOf(item(b, 3) as never)).toEqual({ pr: 30, steps, drafted: false });
    // No fix and no draft: nothing to follow.
    expect(stepsOf(item(withDrafts([]), 5) as never)).toBeNull();
  });
});
