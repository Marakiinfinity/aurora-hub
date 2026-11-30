// A QA's Test bench (the QA page's Mine tab, GET /api/qa): the issues given
// to them (the board's QA field naming them, the `qa-assigned` label), each
// with the PR that fixes it and the builds that carry the fix
// (src/domain/builds.ts, by time). Ready to test: To test, as Today has it,
// with the fix in a published build. Not in a build yet: the fix merged
// after the latest nightly. Coming their way: the fix still open. Beside
// them, the latest builds to download and the crashes since the nightly.
// Pure, for the tests: built from the snapshot their access scopes, with the
// merged PRs the route reads.

import { buildsOf, latestBuilds } from '../domain/builds.js';
import { hasQaLabel } from '../domain/qa.js';
import { buildCrashes } from './crashes.js';
import { isEpic } from './epics.js';
import type { Snapshot } from './model.js';
import { TO_TEST } from './my-work.js';
import type { SnapshotRelease } from './phase2.js';

/** A merged PR the route read: what a fix needs to be placed in a build. */
export interface MergedFix {
  number: number;
  title: string;
  url: string;
  mergedAt: string;
  closesIssues: number[];
}

export interface BenchBuild {
  tag: string;
  name: string | null;
  url: string | null;
  publishedAt: string | null;
}

export interface BenchItem {
  number: number;
  title: string;
  url: string;
  status: string | null;
  /** Since when it has waited: its column's change, else its last update. */
  since: string | null;
  /** The PR that fixes it: the latest merged one, else an open one; null when none closes it. */
  fix: { number: number; title: string; url: string; mergedAt: string | null } | null;
  nightly: BenchBuild | null;
  stable: BenchBuild | null;
  epic: string | null;
}

export interface BenchModel {
  login: string;
  /** To test, the fix in a published build (or no PR to wait for), the longest waiting first. */
  ready: BenchItem[];
  /** The fix merged after the latest nightly, the latest merged first. */
  notInBuild: BenchItem[];
  /** Given to them, the fix still open or none yet. */
  coming: BenchItem[];
  latest: {
    nightly: (BenchBuild & { assets: { name: string; url: string | null }[] }) | null;
    stable: (BenchBuild & { assets: { name: string; url: string | null }[] }) | null;
    /** How many of their ready fixes the latest nightly carries. */
    inNightly: number;
  };
  /** Crashes reported since the latest nightly (the last week with none), the most reported first. */
  crashes: { signature: string; title: string; url: string; reports: number; isNew: boolean }[];
}

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const build = (r: SnapshotRelease | null): BenchBuild | null =>
  r ? { tag: r.tag, name: r.name, url: r.url, publishedAt: r.publishedAt } : null;
const withAssets = (r: SnapshotRelease | null) =>
  r ? { ...(build(r) as BenchBuild), assets: r.assets.map((a) => ({ name: a.name, url: a.url })) } : null;

export function buildBench(login: string, snap: Snapshot, merged: readonly MergedFix[], now: Date): BenchModel {
  const latest = latestBuilds(snap.releases);
  const epics = new Map(snap.board.filter(isEpic).map((b) => [b.number, b.title]));
  const ready: BenchItem[] = [];
  const notInBuild: BenchItem[] = [];
  const coming: BenchItem[] = [];
  for (const b of snap.board) {
    if (!same(b.qa, login) || !hasQaLabel(b.labels) || isEpic(b)) continue;
    // To test, as Today has it: in Waiting Review, not commented on by them since it got there.
    const answered = !!b.qaCommentedAt && !!b.statusSince && Date.parse(b.qaCommentedAt) > Date.parse(b.statusSince);
    const toTest = b.boardStatus === TO_TEST && !answered;
    const fixed = merged
      .filter((m) => m.closesIssues.includes(b.number))
      .sort((x, y) => y.mergedAt.localeCompare(x.mergedAt))[0];
    const open = snap.prs.find((p) => !p.isBot && p.closesIssues.includes(b.number));
    const item = (builds: { nightly: SnapshotRelease | null; stable: SnapshotRelease | null }): BenchItem => ({
      number: b.number,
      title: b.title,
      url: b.url,
      status: b.boardStatus,
      since: b.statusSince ?? b.updatedAt ?? null,
      fix: fixed
        ? { number: fixed.number, title: fixed.title, url: fixed.url, mergedAt: fixed.mergedAt }
        : open
          ? { number: open.number, title: open.title, url: open.url, mergedAt: null }
          : null,
      nightly: build(builds.nightly),
      stable: build(builds.stable),
      epic: b.parentNumber != null ? (epics.get(b.parentNumber) ?? null) : null,
    });
    if (fixed) {
      const builds = buildsOf(fixed.mergedAt, snap.releases);
      // Merged after the latest nightly: the next one brings it, by itself.
      if (!builds.nightly && !builds.stable) notInBuild.push(item(builds));
      else if (toTest) ready.push(item(builds));
      // In a build but not in Waiting Review: not theirs to test yet, or done.
    } else if (open) coming.push(item({ nightly: null, stable: null }));
    // No PR closes it: To test on the latest build, or still to come (in Waiting Review and
    // answered by them: their part done, nothing to show).
    else if (toTest) ready.push(item({ nightly: null, stable: null }));
    else if (b.boardStatus !== TO_TEST) coming.push(item({ nightly: null, stable: null }));
  }
  const bySince = (a: BenchItem, b: BenchItem) => (a.since ?? '').localeCompare(b.since ?? '') || a.number - b.number;
  ready.sort(bySince);
  coming.sort(bySince);
  notInBuild.sort((a, b) => (b.fix?.mergedAt ?? '').localeCompare(a.fix?.mergedAt ?? ''));

  // Crashes since the nightly: what to look out for on it.
  const after = latest.nightly?.publishedAt ?? new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const crashes = buildCrashes(snap.crashes ?? [], now)
    .groups.filter((g) => g.last && g.last >= after)
    .map((g) => ({
      signature: g.signature,
      title: g.reference.title,
      url: g.reference.url,
      reports: g.reports,
      isNew: !!g.first && g.first >= after,
    }))
    .slice(0, 5);

  return {
    login,
    ready,
    notInBuild,
    coming,
    latest: {
      nightly: withAssets(latest.nightly),
      stable: withAssets(latest.stable),
      // Every fix merged before it: a nightly carries what came before it too.
      inNightly: ready.filter(
        (i) => !!i.fix?.mergedAt && !!latest.nightly?.publishedAt && i.fix.mergedAt < latest.nightly.publishedAt,
      ).length,
    },
    crashes,
  };
}
