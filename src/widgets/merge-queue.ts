// The merge queue as the aurora-tools PR panel shows it (Get-PanelRows,
// scripts/tools/prs.ps1): the queued PRs by position, each with its stage
// and the time since it joined, then the auto-merge requests. The Hub adds
// the merge-group CI run of the PR at the head and how long a group
// usually takes, from the last successful ones.

import type { SnapshotPr } from './model.js';
import { queueRunPr, type SnapshotQueueRun } from './phase2.js';

export type QueueStage = 'merging' | 'tests' | 'queued' | 'blocked' | 'auto';

export interface QueueItemRun {
  /** When its first merge-group run started, and the newest run's page. */
  startedAt: string;
  url: string | null;
  /** Runs of its group: still going, failed. */
  running: number;
  failed: number;
}

export interface MergeQueueItem<P> {
  pr: P;
  /** 1 for the head of the queue; 0 for an auto-merge request. */
  place: number;
  stage: QueueStage;
  /** When it joined the queue. */
  since: string | null;
  run: QueueItemRun | null;
}

export interface MergeQueueModel<P> {
  items: MergeQueueItem<P>[];
  /** Median minutes from a group's first run starting to its last finishing, over recent green groups. */
  typicalMinutes: number | null;
}

const stageOf = (p: SnapshotPr): QueueStage => {
  const q = p.state.queue;
  if (q.state === 'Auto') return 'auto';
  if (q.state === 'Blocked') return 'blocked';
  if (q.label.endsWith('MERGING')) return 'merging';
  if (q.label.endsWith('TESTS')) return 'tests';
  return 'queued';
};

/** The runs of each merge group (one head branch per group), newest group first. */
function groups(runs: SnapshotQueueRun[]) {
  const by = new Map<string, SnapshotQueueRun[]>();
  for (const r of runs) {
    if (!r.headBranch || !r.createdAt) continue;
    by.set(r.headBranch, [...(by.get(r.headBranch) ?? []), r]);
  }
  return [...by.entries()]
    .map(([branch, list]) => ({
      branch,
      pr: queueRunPr(branch),
      list,
      start: list.map((r) => r.createdAt as string).sort()[0] as string,
    }))
    .sort((a, b) => b.start.localeCompare(a.start));
}

/** How long a green merge group usually takes, in minutes: null under 3 groups. */
export function typicalQueueMinutes(runs: SnapshotQueueRun[]): number | null {
  const times = groups(runs)
    .filter((g) => g.list.every((r) => r.status === 'completed' && r.conclusion === 'success' && r.updatedAt))
    .slice(0, 10)
    .map((g) => {
      const end = g.list.map((r) => Date.parse(r.updatedAt as string)).reduce((a, b) => Math.max(a, b));
      return (end - Date.parse(g.start)) / 60_000;
    })
    .sort((a, b) => a - b);
  if (times.length < 3) return null;
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? (times[mid] as number) : ((times[mid - 1] as number) + (times[mid] as number)) / 2;
  return Math.max(1, Math.round(median));
}

export function buildMergeQueue<P>(
  prs: SnapshotPr[],
  runs: SnapshotQueueRun[],
  view: (p: SnapshotPr) => P,
): MergeQueueModel<P> {
  const byPr = new Map<number, ReturnType<typeof groups>[number]>();
  for (const g of groups(runs)) if (g.pr && !byPr.has(g.pr)) byPr.set(g.pr, g);
  const queued = prs
    .filter((p) => p.state.queue.state === 'Queued' || p.state.queue.state === 'Blocked')
    .sort((a, b) => a.state.queue.position - b.state.queue.position || a.number - b.number);
  const auto = prs.filter((p) => p.state.queue.state === 'Auto').sort((a, b) => a.number - b.number);
  const item = (p: SnapshotPr, place: number): MergeQueueItem<P> => {
    const g = byPr.get(p.number);
    // A group older than the PR's place in the queue is from an earlier try.
    const since = p.state.queue.since;
    const current = g && (!since || g.start >= since) ? g : null;
    const newest = current?.list.slice().sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0];
    return {
      pr: view(p),
      place,
      stage: stageOf(p),
      since,
      run: current
        ? {
            startedAt: current.start,
            url: newest?.url ?? null,
            running: current.list.filter((r) => r.status !== 'completed').length,
            failed: current.list.filter(
              (r) => r.status === 'completed' && !['success', 'skipped', 'neutral'].includes(r.conclusion ?? ''),
            ).length,
          }
        : null,
    };
  };
  return {
    items: [...queued.map((p, i) => item(p, i + 1)), ...auto.map((p) => item(p, 0))],
    typicalMinutes: typicalQueueMinutes(runs),
  };
}
