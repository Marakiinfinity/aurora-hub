import { describe, expect, it } from 'vitest';
import {
  buildReleases,
  isStableRelease,
  type ReleasePr,
  type ReleaseRow,
  ROWS_LIMIT,
  readBackTo,
} from '../../src/widgets/releases.js';

const rel = (tag: string, publishedAt: string | null, prerelease = false): ReleaseRow => ({
  tag,
  name: `Aurora Viewer ${tag}`,
  url: `https://github.com/x/releases/tag/${tag}`,
  prerelease,
  publishedAt,
});
const merged = (number: number, mergedAt: string, mergedBy: string | null = 'pm'): ReleasePr => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/x/pull/${number}`,
  author: 'dana',
  mergedBy,
  mergedAt,
});

// The viewer's own pattern: stable versions, nightlies in between, and file packs.
const RELEASES = [
  rel('v0.9.12', '2026-11-21T00:00:00.000Z'),
  rel('v0.9.14', '2026-11-29T00:00:00.000Z'),
  rel('v0.9.14-beta.20261127.1', '2026-11-27T00:00:00.000Z', true),
  rel('v0.9.13', '2026-11-23T00:00:00.000Z'),
  rel('ffmpeg-1', '2026-11-22T00:00:00.000Z'),
  // A draft is never read; one not published yet has no place in time.
  rel('v0.9.15', null),
];
const MERGED = [
  merged(1, '2026-11-20T00:00:00.000Z'),
  merged(2, '2026-11-22T00:00:00.000Z'),
  merged(3, '2026-11-22T12:00:00.000Z', null),
  merged(4, '2026-11-24T00:00:00.000Z'),
  merged(5, '2026-11-28T00:00:00.000Z'),
  merged(6, '2026-11-30T00:00:00.000Z'),
];

describe('a stable release', () => {
  it('is a plain version GitHub does not mark as a prerelease', () => {
    expect(isStableRelease({ tag: 'v0.9.14', prerelease: false })).toBe(true);
    expect(isStableRelease({ tag: '1.2', prerelease: false })).toBe(true);
    // A nightly, a beta tag not marked as one, and the packs that only carry files.
    expect(isStableRelease({ tag: 'v0.9.14', prerelease: true })).toBe(false);
    expect(isStableRelease({ tag: 'v0.9.15-beta.20261130.1', prerelease: false })).toBe(false);
    for (const tag of ['ffmpeg-1', 'media-plugins-3', 'assets-1'])
      expect(isStableRelease({ tag, prerelease: false })).toBe(false);
  });
});

describe('the releases', () => {
  it('give each stable release the PRs merged since the one before, the newest first', () => {
    const m = buildReleases(RELEASES, MERGED, 3);
    expect(m.releases.map((r) => [r.tag, r.prs.map((p) => p.number), r.total])).toEqual([
      // The nightly and the pack in between split nothing.
      ['v0.9.14', [5, 4], 2],
      ['v0.9.13', [3, 2], 2],
      // The first one read holds everything before it.
      ['v0.9.12', [1], 1],
    ]);
    expect(m.unreleased).toEqual({ prs: [MERGED[5]], total: 1 });
    expect(m.releases[1]?.prs[0]).toMatchObject({ number: 3, mergedBy: null });
    expect(m.older).toBe(0);
  });

  it('put a PR merged as a release is published in the next one, as the Test bench does', () => {
    const m = buildReleases([rel('v1.0', '2026-11-21T00:00:00.000Z')], [merged(7, '2026-11-21T00:00:00.000Z')], 5);
    expect(m.releases[0]?.total).toBe(0);
    expect(m.unreleased.total).toBe(1);
  });

  it('show as many as asked, and say how many older ones there are', () => {
    const m = buildReleases(RELEASES, MERGED, 1);
    expect(m.releases.map((r) => r.tag)).toEqual(['v0.9.14']);
    expect(m.older).toBe(2);
    // The merges to read for it: back to the release before it, none for the first.
    expect(readBackTo(RELEASES, 1)).toBe('2026-11-23T00:00:00.000Z');
    expect(readBackTo(RELEASES, 3)).toBeNull();
  });

  it('with no stable release, hold every merge as not released yet', () => {
    const m = buildReleases([rel('nightly', '2026-11-25T00:00:00.000Z', true)], MERGED, 5);
    expect(m).toMatchObject({ releases: [], older: 0, unreleased: { total: 6 } });
  });

  it('list a long release up to the limit, and count it all', () => {
    const many = Array.from({ length: ROWS_LIMIT + 2 }, (_, i) =>
      merged(100 + i, new Date(Date.parse('2026-11-01T00:00:00Z') + i * 60_000).toISOString()),
    );
    const g = buildReleases([rel('v1.0', '2026-11-21T00:00:00.000Z')], many, 1).releases[0];
    expect(g?.prs).toHaveLength(ROWS_LIMIT);
    expect(g?.total).toBe(ROWS_LIMIT + 2);
    expect(g?.prs[0]?.number).toBe(100 + ROWS_LIMIT + 1);
  });
});
