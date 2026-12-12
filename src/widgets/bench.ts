// A QA's Test bench (the QA page's Mine tab, GET /api/qa): the issues given
// to them (the board's QA field naming them, the `qa-assigned` label), each
// with the PR that fixes it and the builds that carry the fix
// (src/domain/builds.ts, by time). Ready to test: To test, as Today has it,
// with the fix in a published build (or no PR to wait for). Not in a build
// yet: the fix merged after the latest builds. Coming their way: the fix
// still open, or none yet. Beside them, the latest builds to download and
// the crashes since the nightly. Pure, for the tests: built from the
// snapshot their access scopes, with the fixes and releases the route reads
// (the fixes only as what is shown here: src/access/access.ts fixesGiven).

import { buildsOf, latestBuilds } from '../domain/builds.js';
import type { TestStep } from '../domain/pr-description.js';
import { hasQaLabel } from '../domain/qa.js';
import type { DraftedSteps } from '../domain/steps-draft.js';
import { buildCrashes } from './crashes.js';
import { isEpic } from './epics.js';
import type { Snapshot } from './model.js';
import { TO_TEST } from './my-work.js';
import type { SnapshotRelease } from './phase2.js';

/** A PR that closes or refers to an issue given to them, as the route read it: what a fix needs to be placed. */
export interface BenchFix {
  number: number;
  title: string;
  url: string;
  /** Null while it is open. */
  mergedAt: string | null;
  createdAt: string | null;
  closesIssues: number[];
  /** Those its description refers to (`Refs #n`): a fix only when no PR closes the issue. */
  refsIssues: number[];
  /** Its How to test steps (src/domain/pr-description.ts), written by its author. */
  steps: TestStep[];
  /** With no step, the author's word that there is nothing to test ("Not applicable."); null otherwise. */
  notApplicable: string | null;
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
  /** Closed at release, still waiting for its test (the Viewer's procedure): a Fail reopens it. */
  closed: boolean;
  /** Since when it has waited: its column's change, else its last update. */
  since: string | null;
  /** The PR that fixes it: the latest merged one, else an open one; null when none closes it or refers to it. */
  fix: {
    number: number;
    title: string;
    url: string;
    mergedAt: string | null;
    /** When it was opened: a PR opened before the How to test rule was never asked for steps. */
    createdAt: string | null;
    steps: TestStep[];
    notApplicable: string | null;
  } | null;
  nightly: BenchBuild | null;
  stable: BenchBuild | null;
  epic: string | null;
  /** Their test run under way (src/qa/runs.ts): the steps given a result, of all of them; null with none. */
  run: { done: number; total: number } | null;
  /**
   * Test steps the Hub drafted at their ask (src/qa/steps-drafter.ts), when
   * the fix PR gives none: from this fix, or from the issue alone. Null otherwise.
   */
  drafted: DraftedSteps | null;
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
  /**
   * Their tests under way on issues the bench no longer shows (closed, given
   * to someone else, their part answered and done): theirs to finish or drop.
   */
  elsewhere: { number: number; done: number; total: number }[];
  /** Crash signatures reported since the latest nightly (the last week with none), the most reported first. */
  crashes: { signature: string; title: string; url: string; reports: number; isNew: boolean }[];
  /** Whether this Hub drafts test steps (a Claude API key): the steps a fix PR lacks can be asked for. */
  drafting: boolean;
}

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const build = (r: SnapshotRelease | null): BenchBuild | null =>
  r ? { tag: r.tag, name: r.name, url: r.url, publishedAt: r.publishedAt } : null;
const withAssets = (r: SnapshotRelease | null) =>
  r ? { ...(build(r) as BenchBuild), assets: r.assets.map((a) => ({ name: a.name, url: a.url })) } : null;

export function buildBench(
  login: string,
  snap: Snapshot,
  fixes: readonly BenchFix[],
  releases: readonly SnapshotRelease[],
  now: Date,
  runs: ReadonlyMap<number, { done: number; total: number }> = new Map(),
  /** When they last reported on each issue from the Hub (src/qa/runs.ts reportedBy). */
  reported: ReadonlyMap<number, string> = new Map(),
  /** The steps the Hub drafted, by issue (src/qa/steps-drafter.ts draftedStepsOf). */
  drafted: ReadonlyMap<number, DraftedSteps> = new Map(),
  drafting = false,
): BenchModel {
  const latest = latestBuilds(releases);
  const epics = new Map(snap.board.filter(isEpic).map((b) => [b.number, b.title]));
  const ready: BenchItem[] = [];
  const notInBuild: BenchItem[] = [];
  const coming: BenchItem[] = [];
  const placed = new Set<number>();
  for (const b of snap.board) {
    if (!same(b.qa, login) || !hasQaLabel(b.labels) || isEpic(b)) continue;
    const { item, place } = placeOf(b, fixes, releases, epics, runs, reported, drafted);
    if (place) placed.add(b.number);
    if (place === 'ready') ready.push(item);
    else if (place === 'notInBuild') notInBuild.push(item);
    else if (place === 'coming') coming.push(item);
  }
  const bySince = (a: BenchItem, b: BenchItem) => (a.since ?? '').localeCompare(b.since ?? '') || a.number - b.number;
  ready.sort(bySince);
  coming.sort(bySince);
  notInBuild.sort((a, b) => (b.fix?.mergedAt ?? '').localeCompare(a.fix?.mergedAt ?? ''));

  // Crashes since the nightly: what to look out for on it.
  const after = latest.nightly?.publishedAt ?? new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const crashes = buildCrashes(snap.crashes ?? [], now)
    .groups.filter((g) => g.last && g.last >= after)
    .sort((a, b) => b.reports - a.reports)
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
    elsewhere: [...runs]
      .filter(([n]) => !placed.has(n))
      .map(([number, p]) => ({ number, ...p }))
      .sort((x, y) => x.number - y.number),
    crashes,
    drafting,
  };
}

type BoardRow = Snapshot['board'][number];
const newest = (list: BenchFix[], at: (f: BenchFix) => string) => list.sort((x, y) => at(y).localeCompare(at(x)))[0];

/**
 * An issue given to them as the bench has it, and where it goes: `null`
 * when it shows nowhere (answered by them in Waiting Review, or done). An
 * answered one with their test under way still shows, under Coming: the
 * test is theirs to finish or drop.
 */
function placeOf(
  b: BoardRow,
  fixes: readonly BenchFix[],
  releases: readonly SnapshotRelease[],
  epics: ReadonlyMap<number, string>,
  runs: ReadonlyMap<number, { done: number; total: number }>,
  reported: ReadonlyMap<number, string> = new Map(),
  drafted: ReadonlyMap<number, DraftedSteps> = new Map(),
): { item: BenchItem; place: 'ready' | 'notInBuild' | 'coming' | null } {
  // To test, as Today has it: in Waiting Review, not commented on by them since it got there. A
  // report they posted from the Hub counts at once, before GitHub's webhook brings their comment back.
  const after = (at: string | null | undefined) =>
    !!at && !!b.statusSince && Date.parse(at) > Date.parse(b.statusSince);
  const answered = after(b.qaCommentedAt) || after(reported.get(b.number));
  const toTest = b.boardStatus === TO_TEST && !answered;
  // A PR closing it is the fix; one only referring to it (a part) stands in when none closes it.
  const closers = fixes.filter((f) => f.closesIssues.includes(b.number));
  const closing = closers.length ? closers : fixes.filter((f) => f.refsIssues.includes(b.number));
  const merged = newest(
    closing.filter((f) => f.mergedAt),
    (f) => f.mergedAt ?? '',
  );
  const open = newest(
    closing.filter((f) => !f.mergedAt),
    (f) => f.createdAt ?? '',
  );
  // A fix opened after the last one merged (the issue came back): that is the one to wait for.
  const fix = open && (!merged || (open.createdAt ?? '') > (merged.mergedAt ?? '')) ? open : (merged ?? null);
  const builds = fix?.mergedAt ? buildsOf(fix.mergedAt, releases) : { nightly: null, stable: null };
  const run = runs.get(b.number) ?? null;
  // The Hub's steps stand in for a How to test the fix lacks: drafted from this fix, or from the issue alone.
  const draft = drafted.get(b.number);
  const stands = !!draft && !fix?.steps.length && (draft.prNumber == null || draft.prNumber === fix?.number);
  const item: BenchItem = {
    number: b.number,
    title: b.title,
    url: b.url,
    status: b.boardStatus,
    closed: b.closed === true,
    since: b.statusSince ?? b.updatedAt ?? b.createdAt ?? null,
    fix: fix
      ? {
          number: fix.number,
          title: fix.title,
          url: fix.url,
          mergedAt: fix.mergedAt,
          createdAt: fix.createdAt,
          steps: fix.steps,
          notApplicable: fix.notApplicable,
        }
      : null,
    nightly: build(builds.nightly),
    stable: build(builds.stable),
    epic: b.parentNumber != null ? (epics.get(b.parentNumber) ?? null) : null,
    run,
    drafted: stands ? (draft ?? null) : null,
  };
  // Answered by them in Waiting Review: their part done, nothing to show, unless their test is under way.
  if (answered) return { item, place: run ? 'coming' : null };
  if (fix && !fix.mergedAt) return { item, place: 'coming' };
  // Merged after the latest builds: the next one brings it, by itself.
  if (fix && !builds.nightly && !builds.stable) return { item, place: 'notInBuild' };
  if (toTest) return { item, place: 'ready' };
  // In a build, or no PR, and not in Waiting Review yet: still to come, unless done.
  return { item, place: b.boardStatus !== 'Done' ? 'coming' : null };
}

/**
 * The issue `number` given to them, as the bench has it, wherever it would
 * show (or not): the test page's fix, steps and builds (src/http/qa-runs.ts).
 * Null when the board doesn't give it to them.
 */
export function benchItemOf(
  login: string,
  number: number,
  snap: Snapshot,
  fixes: readonly BenchFix[],
  releases: readonly SnapshotRelease[],
  drafted: ReadonlyMap<number, DraftedSteps> = new Map(),
): BenchItem | null {
  const b = snap.board.find((x) => x.number === number);
  if (!b || !same(b.qa, login) || !hasQaLabel(b.labels) || isEpic(b)) return null;
  const epics = new Map(snap.board.filter(isEpic).map((e) => [e.number, e.title]));
  return placeOf(b, fixes, releases, epics, new Map(), new Map(), drafted).item;
}

/**
 * The steps a test of it follows: the fix PR's How to test, else the
 * Hub's draft; a fix with neither gives none. Null with no fix and no draft.
 */
export function stepsOf(
  i: Pick<BenchItem, 'fix' | 'drafted'>,
): { pr: number | null; steps: TestStep[]; drafted: boolean } | null {
  if (i.fix?.steps.length) return { pr: i.fix.number, steps: i.fix.steps, drafted: false };
  if (i.drafted) return { pr: i.fix?.number ?? null, steps: i.drafted.steps, drafted: true };
  return i.fix ? { pr: i.fix.number, steps: [], drafted: false } : null;
}
