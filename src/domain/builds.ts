// Which builds carry a fix, by time: the first nightly (a prerelease) and
// the first stable release published after the fixing PR merged. A QA tests
// on either. By time for now, not by commit: a build cut from a branch that
// didn't have the fix, or published before its CI picked the merge up,
// would still be named. Pure, for the tests.

export interface BuildRelease {
  tag: string;
  name: string | null;
  prerelease: boolean;
  url: string | null;
  publishedAt: string | null;
}

/** The first nightly and the first stable release published after `mergedAt`; null until there is one. */
export function buildsOf<R extends BuildRelease>(
  mergedAt: string,
  releases: readonly R[],
): { nightly: R | null; stable: R | null } {
  const after = releases
    .filter((r) => r.publishedAt && r.publishedAt > mergedAt)
    .sort((a, b) => (a.publishedAt ?? '').localeCompare(b.publishedAt ?? ''));
  return {
    nightly: after.find((r) => r.prerelease) ?? null,
    stable: after.find((r) => !r.prerelease) ?? null,
  };
}

/** The latest published nightly and stable release. */
export function latestBuilds<R extends BuildRelease>(releases: readonly R[]): { nightly: R | null; stable: R | null } {
  const published = releases
    .filter((r) => r.publishedAt)
    .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  return {
    nightly: published.find((r) => r.prerelease) ?? null,
    stable: published.find((r) => !r.prerelease) ?? null,
  };
}
