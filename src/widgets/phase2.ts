// Phase 2 widgets: Build health, Board, Milestones, Tasks and Activity.
// Pure, like ./model.ts: a snapshot in, a view model out.

import type { ReleaseAsset } from '../db/schema.js';
import { type CheckContext, ciState, type PrInput, type PrState } from '../domain/pr-state.js';
import type { TasksSummary } from '../domain/tasks.js';

/** The board's columns, in its own order; a Status not listed here comes after. */
export const BOARD_STATUSES = [
  'Triage',
  'Todo',
  'On hold',
  'In progress',
  'Waiting for user response',
  'Waiting Review',
  'Done',
];

export interface RepoSnapshot {
  owner: string;
  name: string;
  defaultBranch: string;
  head: { sha: string; committedAt: string | null; message: string | null } | null;
  /** GitHub's rollup of the head (`graphql`) or the one webhooks built (`webhook`). */
  headRollup: { state: string | null; source: string; contexts: CheckContext[] } | null;
}

export interface SnapshotRelease {
  id: number;
  tag: string;
  name: string | null;
  prerelease: boolean;
  url: string | null;
  publishedAt: string | null;
  updatedAt: string;
  assets: ReleaseAsset[];
}

export interface SnapshotMilestone {
  number: number;
  title: string;
  state: 'open' | 'closed';
  url: string | null;
  dueOn: string | null;
  openIssues: number;
  closedIssues: number;
  closedAt: string | null;
  updatedAt: string;
}

export interface SnapshotQueueRun {
  id: number;
  name: string | null;
  status: string | null;
  conclusion: string | null;
  headBranch: string | null;
  url: string | null;
  createdAt: string | null;
}

export interface SnapshotBoardIssue {
  number: number;
  title: string;
  url: string;
  assignees: string[];
  labels: string[];
  createdAt: string | null;
  updatedAt?: string | null;
  boardStatus: string | null;
}

export interface SnapshotActivity {
  merged: { number: number; title: string; url: string; author: string | null; at: string }[];
  opened: { number: number; title: string; url: string; author: string | null; at: string }[];
}

export interface Phase2Snapshot {
  repo: RepoSnapshot | null;
  releases: SnapshotRelease[];
  milestones: SnapshotMilestone[];
  queueRuns: SnapshotQueueRun[];
  board: SnapshotBoardIssue[];
  tasks: (TasksSummary & { fetchedAt?: string; oid?: string | null }) | null;
  activity: SnapshotActivity;
}

/** Nothing stored yet. */
export const EMPTY_PHASE2: Phase2Snapshot = {
  repo: null,
  releases: [],
  milestones: [],
  queueRuns: [],
  board: [],
  tasks: null,
  activity: { merged: [], opened: [] },
};

export interface ReleaseView {
  tag: string;
  name: string | null;
  url: string | null;
  publishedAt: string | null;
  assets: { name: string; size: number | null; downloads: number | null; url: string | null }[];
  downloads: number;
}

export interface BuildsModel {
  main: {
    branch: string;
    sha: string;
    url: string;
    message: string | null;
    committedAt: string | null;
    ci: { state: PrState['ci']['state']; label: string; failed: string[]; running: number; confirmed: boolean };
  } | null;
  queueRuns: (SnapshotQueueRun & { pr: number | null })[];
  nightly: ReleaseView | null;
  stable: ReleaseView | null;
  /** Self-hosted runners need the App's Administration read, which it doesn't have. */
  runners: null;
}

export interface BoardModel {
  counts: { status: string; count: number }[];
  /** Waiting for the QA's sorting, oldest first (at most 20 listed). */
  triage: SnapshotBoardIssue[];
  triageTotal: number;
  /** "Waiting Review" issues assigned to the signed-in user. */
  waitingReview: SnapshotBoardIssue[];
}

export interface MilestonesModel {
  items: (SnapshotMilestone & { percent: number; overdue: boolean })[];
}

export interface TasksModel {
  fetchedAt: string | null;
  sections: TasksSummary['sections'];
  priority: TasksSummary['priority'];
  totals: { open: number; inProgress: number; toVerify: number; done: number };
}

export type ActivityItem =
  | { kind: 'merge'; at: string; number: number; title: string; url: string; author: string | null }
  | { kind: 'issue'; at: string; number: number; title: string; url: string; author: string | null }
  | { kind: 'release'; at: string; tag: string; title: string; url: string | null; prerelease: boolean };

export interface ActivityModel {
  items: ActivityItem[];
}

function releaseView(r: SnapshotRelease | undefined): ReleaseView | null {
  if (!r) return null;
  return {
    tag: r.tag,
    name: r.name,
    url: r.url,
    publishedAt: r.publishedAt,
    assets: r.assets,
    downloads: r.assets.reduce((n, a) => n + (a.downloads ?? 0), 0),
  };
}

/** A merge-queue branch names its PR: gh-readonly-queue/main/pr-4603-<sha>. */
export function queueRunPr(headBranch: string | null): number | null {
  const m = headBranch ? /\/pr-(\d+)-/.exec(headBranch) : null;
  return m ? Number(m[1]) : null;
}

export function buildBuilds(s: Phase2Snapshot): BuildsModel {
  const repo = s.repo;
  let main: BuildsModel['main'] = null;
  if (repo?.head) {
    const rollup = repo.headRollup?.state ? { state: repo.headRollup.state, contexts: repo.headRollup.contexts } : null;
    const ci = ciState({ rollup } as PrInput);
    const contexts = rollup?.contexts ?? [];
    main = {
      branch: repo.defaultBranch,
      sha: repo.head.sha,
      url: `https://github.com/${repo.owner}/${repo.name}/commit/${repo.head.sha}`,
      message: repo.head.message,
      committedAt: repo.head.committedAt,
      ci: {
        state: ci.state,
        label: ci.state === 'Fail' ? 'CI FAIL' : ci.label,
        failed: contexts
          .filter((c) =>
            c.kind === 'CheckRun'
              ? ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE'].includes(c.conclusion ?? '')
              : ['FAILURE', 'ERROR'].includes(c.state ?? ''),
          )
          .map((c) => (c.kind === 'CheckRun' ? (c.name ?? '') : (c.context ?? ''))),
        running: contexts.filter((c) => c.kind === 'CheckRun' && c.status !== 'COMPLETED').length,
        confirmed: repo.headRollup?.source === 'graphql',
      },
    };
  }
  const published = s.releases.filter((r) => r.publishedAt);
  return {
    main,
    queueRuns: s.queueRuns.slice(0, 8).map((r) => ({ ...r, pr: queueRunPr(r.headBranch) })),
    nightly: releaseView(published.find((r) => r.prerelease)),
    stable: releaseView(published.find((r) => !r.prerelease)),
    runners: null,
  };
}

export function buildBoard(login: string, s: Phase2Snapshot): BoardModel {
  const on = s.board.filter((i) => i.boardStatus);
  const counts = new Map<string, number>();
  for (const i of on) counts.set(i.boardStatus as string, (counts.get(i.boardStatus as string) ?? 0) + 1);
  const order = [...BOARD_STATUSES, ...[...counts.keys()].filter((k) => !BOARD_STATUSES.includes(k)).sort()];
  const triage = on
    .filter((i) => i.boardStatus === 'Triage')
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  const l = login.toLowerCase();
  return {
    counts: order.filter((st) => counts.has(st)).map((status) => ({ status, count: counts.get(status) ?? 0 })),
    triage: triage.slice(0, 20),
    triageTotal: triage.length,
    waitingReview: on.filter(
      (i) => i.boardStatus === 'Waiting Review' && i.assignees.some((a) => a.toLowerCase() === l),
    ),
  };
}

export function buildMilestones(s: Phase2Snapshot, now: Date): MilestonesModel {
  const recent = now.getTime() - 30 * 86_400_000;
  const items = s.milestones
    .filter((m) => m.state === 'open' || (m.closedAt && Date.parse(m.closedAt) > recent))
    .map((m) => {
      const total = m.openIssues + m.closedIssues;
      return {
        ...m,
        percent: total ? Math.round((m.closedIssues / total) * 100) : 0,
        // Due dates are days: overdue once that whole day has passed.
        overdue: m.state === 'open' && !!m.dueOn && Date.parse(m.dueOn) + 86_400_000 <= now.getTime(),
      };
    })
    .sort(
      (a, b) =>
        (a.state === b.state ? 0 : a.state === 'open' ? -1 : 1) ||
        (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') ||
        a.number - b.number,
    );
  return { items };
}

export function buildTasks(s: Phase2Snapshot): TasksModel | null {
  if (!s.tasks) return null;
  const totals = { open: 0, inProgress: 0, toVerify: 0, done: 0 };
  for (const sec of s.tasks.sections) {
    totals.open += sec.open;
    totals.inProgress += sec.inProgress;
    totals.toVerify += sec.toVerify;
    totals.done += sec.done;
  }
  return { fetchedAt: s.tasks.fetchedAt ?? null, sections: s.tasks.sections, priority: s.tasks.priority, totals };
}

export function buildActivity(s: Phase2Snapshot): ActivityModel {
  const items: ActivityItem[] = [
    ...s.activity.merged.map((m) => ({ kind: 'merge' as const, ...m })),
    ...s.activity.opened.map((i) => ({ kind: 'issue' as const, ...i })),
    ...s.releases
      .filter((r) => r.publishedAt)
      .map((r) => ({
        kind: 'release' as const,
        at: r.publishedAt as string,
        tag: r.tag,
        title: r.name ?? r.tag,
        url: r.url,
        prerelease: r.prerelease,
      })),
  ];
  return { items: items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50) };
}
