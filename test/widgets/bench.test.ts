// A QA's Test bench (src/widgets/bench.ts): their issues by where the fix
// is, the builds that carry it, the latest builds and the crashes since.

import { describe, expect, it } from 'vitest';
import { buildBench, type MergedFix } from '../../src/widgets/bench.js';
import type { Snapshot, SnapshotPr } from '../../src/widgets/model.js';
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
const fix = (n: number, mergedAt: string, closes: number[]): MergedFix => ({
  number: n,
  title: `Fix ${n}`,
  url: `https://github.com/o/r/pull/${n}`,
  mergedAt,
  closesIssues: closes,
});
const openPr = (n: number, closes: number[]) =>
  ({ number: n, title: `PR ${n}`, url: `u${n}`, isBot: false, closesIssues: closes }) as unknown as SnapshotPr;

const snap = (o: Partial<Snapshot> = {}): Snapshot =>
  ({
    ...EMPTY_PHASE2,
    agents: [],
    staleDays: 7,
    issues: [],
    prs: [openPr(40, [4])],
    computedAt: NOW.toISOString(),
    releases: [
      release('nightly-26', '2026-11-26T02:00:00Z', true),
      release('nightly-28', '2026-11-28T02:00:00Z', true),
      release('v1.0', '2026-11-01T12:00:00Z', false),
    ],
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
const merged = [fix(20, '2026-11-25T10:00:00Z', [2]), fix(30, '2026-11-28T09:00:00Z', [3])];
const numbers = (items: { number: number }[]) => items.map((i) => i.number);

describe('the Test bench', () => {
  it('places each issue given to them by where its fix is', () => {
    const b = buildBench('ann', snap(), merged, NOW);
    expect(numbers(b.ready)).toEqual([2, 5]);
    expect(numbers(b.notInBuild)).toEqual([3]);
    expect(numbers(b.coming)).toEqual([4]);
  });

  it('names the builds that carry a fix, by time, and the PR that fixes it', () => {
    const b = buildBench('ann', snap(), merged, NOW);
    const two = b.ready.find((i) => i.number === 2);
    expect([two?.fix?.number, two?.nightly?.tag, two?.stable]).toEqual([20, 'nightly-26', null]);
    expect(b.coming[0]?.fix).toMatchObject({ number: 40, mergedAt: null });
    expect(b.ready.find((i) => i.number === 5)?.fix).toBeNull();
  });

  it('gives the latest builds with their downloads, and how many of their fixes the nightly carries', () => {
    const b = buildBench('ann', snap(), merged, NOW);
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
    const b = buildBench(
      'ann',
      snap({
        crashes: [
          crash(90, 'old', '2026-11-20T00:00:00Z'),
          crash(91, 'old', '2026-11-28T05:00:00Z'),
          crash(92, 'fresh', '2026-11-28T06:00:00Z'),
          crash(93, 'gone', '2026-11-10T00:00:00Z'),
        ],
      }),
      merged,
      NOW,
    );
    expect(b.crashes.map((c) => [c.signature, c.isNew])).toEqual(
      expect.arrayContaining([
        ['old', false],
        ['fresh', true],
      ]),
    );
    expect(b.crashes.map((c) => c.signature)).not.toContain('gone');
  });
});
