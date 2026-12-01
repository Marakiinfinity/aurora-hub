// The builds that carry a fix, by time (src/domain/builds.ts).

import { describe, expect, it } from 'vitest';
import { buildsOf, isStableRelease, latestBuilds } from '../../src/domain/builds.js';

const release = (tag: string, publishedAt: string | null, prerelease: boolean) => ({
  tag,
  name: tag,
  prerelease,
  url: null,
  publishedAt,
});
const releases = [
  release('nightly-25', '2026-11-25T02:00:00.000Z', true),
  release('nightly-26', '2026-11-26T02:00:00.000Z', true),
  release('v1.1', '2026-11-27T12:00:00.000Z', false),
  release('nightly-28', '2026-11-28T02:00:00.000Z', true),
  release('v1.0', '2026-11-01T12:00:00.000Z', false),
  // A draft: never published.
  release('nightly-draft', null, true),
];

describe('the builds that carry a fix', () => {
  it('names the first nightly and the first stable release published after the merge', () => {
    const b = buildsOf('2026-11-25T10:00:00.000Z', releases);
    expect([b.nightly?.tag, b.stable?.tag]).toEqual(['nightly-26', 'v1.1']);
  });

  it('has none yet when the fix merged after the latest of each', () => {
    const b = buildsOf('2026-11-28T09:00:00.000Z', releases);
    expect([b.nightly, b.stable]).toEqual([null, null]);
    // A stable release only: the nightly still to come.
    expect(buildsOf('2026-11-26T10:00:00.000Z', releases).nightly?.tag).toBe('nightly-28');
  });

  it('counts a build published at the very time of the merge as before it', () => {
    expect(buildsOf('2026-11-26T02:00:00.000Z', releases).nightly?.tag).toBe('nightly-28');
  });

  it('gives the latest published of each', () => {
    const l = latestBuilds(releases);
    expect([l.nightly?.tag, l.stable?.tag]).toEqual(['nightly-28', 'v1.1']);
    expect(latestBuilds([])).toEqual({ nightly: null, stable: null });
  });

  it('takes a pack of files for no stable release, though GitHub marks it as none of its prereleases', () => {
    const withPack = [...releases, release('ffmpeg-2', '2026-11-29T12:00:00.000Z', false)];
    expect(latestBuilds(withPack).stable?.tag).toBe('v1.1');
    expect(buildsOf('2026-11-28T09:00:00.000Z', withPack).stable).toBeNull();
  });
});

describe('a stable release', () => {
  it('is a plain version GitHub does not mark as a prerelease', () => {
    expect(isStableRelease({ tag: 'v0.9.14', prerelease: false })).toBe(true);
    expect(isStableRelease({ tag: '1.2', prerelease: false })).toBe(true);
    expect(isStableRelease({ tag: 'v1', prerelease: false })).toBe(true);
    // A nightly, a beta tag not marked as one, and the packs that only carry files.
    expect(isStableRelease({ tag: 'v0.9.14', prerelease: true })).toBe(false);
    expect(isStableRelease({ tag: 'v0.9.15-beta.20261130.1', prerelease: false })).toBe(false);
    for (const tag of ['ffmpeg-1', 'media-plugins-3', 'assets-1'])
      expect(isStableRelease({ tag, prerelease: false })).toBe(false);
  });
});
