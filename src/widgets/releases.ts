// What each stable release brought: the PRs merged between it and the one
// before, and those merged since the latest, not released yet. Pure, like
// ./model.ts: releases and merged PRs in, the Releases page's model out
// (src/http/pages.ts reads them: every merged PR, whatever the reader's access).
//
// A PR is in the first stable release published after it merged, the rule
// the Test bench's builds follow (src/domain/builds.ts). Nightlies are left
// out (the owner's choice: stable releases only), and so are the releases
// that only carry files, such as the FFmpeg and media plugin packs
// (isStableRelease, which Builds and the Test bench follow too).

import { isStableRelease } from '../domain/builds.js';

export interface ReleaseRow {
  tag: string;
  name: string | null;
  url: string | null;
  prerelease: boolean;
  publishedAt: string | null;
}

export interface ReleasePr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  /** Null when GitHub didn't say, or for a PR read before the Hub kept it. */
  mergedBy: string | null;
  mergedAt: string;
  /** The reader's access doesn't show it: the Hub's PR panel would not, so its row opens it on GitHub. */
  githubOnly?: true;
}

export interface ReleaseGroup {
  tag: string;
  name: string | null;
  url: string | null;
  publishedAt: string;
  /** The newest merge first, `ROWS_LIMIT` at most. */
  prs: ReleasePr[];
  /** How many merged in it, the rows left out included. */
  total: number;
}

export interface ReleasesModel {
  /** Merged since the latest stable release; every merge read when there is none. */
  unreleased: { prs: ReleasePr[]; total: number };
  /** The newest first, as many as asked. */
  releases: ReleaseGroup[];
  /** The older stable releases not in `releases`. */
  older: number;
}

/** The PRs a group lists at most; its total counts them all. */
export const ROWS_LIMIT = 300;
/** The releases `/api/releases` gives when it isn't told how many (the page asks for its own count). */
export const RELEASES_SHOWN = 5;

/** The stable releases published, the newest first. */
export function stableReleases<R extends ReleaseRow>(rels: readonly R[]): (R & { publishedAt: string })[] {
  return rels
    .filter((r): r is R & { publishedAt: string } => isStableRelease(r) && !!r.publishedAt)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/**
 * How far back the merges must be read for the `count` newest releases: the
 * release before the oldest of them; null (all of them) when it is the first.
 */
export function readBackTo(rels: readonly ReleaseRow[], count: number): string | null {
  return stableReleases(rels)[count]?.publishedAt ?? null;
}

const group = (prs: ReleasePr[]) => ({
  prs: [...prs].sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)).slice(0, ROWS_LIMIT),
  total: prs.length,
});

/** The `count` newest stable releases with their merges, and what merged since the latest. */
export function buildReleases(rels: readonly ReleaseRow[], merged: readonly ReleasePr[], count: number): ReleasesModel {
  const stable = stableReleases(rels);
  const shown = stable.slice(0, Math.max(0, count));
  const latest = stable[0]?.publishedAt;
  return {
    unreleased: group(merged.filter((p) => !latest || p.mergedAt >= latest)),
    releases: shown.map((r, i) => {
      const before = stable[i + 1]?.publishedAt;
      return {
        tag: r.tag,
        name: r.name,
        url: r.url,
        publishedAt: r.publishedAt,
        ...group(merged.filter((p) => p.mergedAt < r.publishedAt && (!before || p.mergedAt >= before))),
      };
    }),
    older: stable.length - shown.length,
  };
}
