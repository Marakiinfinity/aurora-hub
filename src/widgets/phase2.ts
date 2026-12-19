// Phase 2 widgets: Build health, Board, Milestones, Tasks and Activity.
// Pure, like ./model.ts: a snapshot in, a view model out.

import type { ReleaseAsset } from '../db/schema.js';
import { isStableRelease } from '../domain/builds.js';
import type { TasksSummary } from '../domain/plan-tasks.js';
import { type CheckContext, ciState, type PrInput, type PrState } from '../domain/pr-state.js';

/** The board's columns, in its own order; a Status not listed here comes after. */
/** Due dates are days: overdue once that whole day has passed. The card and the milestone's page agree. */
export function isOverdue(m: { state: 'open' | 'closed'; dueOn: string | null }, now: Date): boolean {
  return m.state === 'open' && !!m.dueOn && Date.parse(m.dueOn) + 86_400_000 <= now.getTime();
}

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
  /** When it last changed: its end, once completed. */
  updatedAt?: string | null;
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
  /** The organisation's issue type: Bug, Feature, Task, Epic. */
  issueType?: string | null;
  /** The epic it belongs to. */
  parentNumber?: number | null;
  /** An epic's sub-issues: all, and the closed ones. */
  subTotal?: number | null;
  subDone?: number | null;
  /** The board's QA field: who tests it (Today's To test wants the `qa-assigned` label too). */
  qa?: string | null;
  /** When its board Status last changed, and its QA's latest comment (QA issues only). */
  statusSince?: string | null;
  qaCommentedAt?: string | null;
  /** Its reporter's latest comment, read as statusSince is (QA issues, and those waiting for the reporter). */
  reporterCommentedAt?: string | null;
  /** Closed, still waiting for its test: on the Test bench only (src/http/bench-data.ts withClosedToTest). */
  closed?: boolean;
}

export interface SnapshotActivity {
  /** `mergedBy`: who merged it, null when unknown; absent from a snapshot built before it. */
  merged: {
    number: number;
    title: string;
    url: string;
    author: string | null;
    mergedBy?: string | null;
    at: string;
  }[];
  opened: { number: number; title: string; url: string; author: string | null; at: string }[];
}

/** A CI job that asked for a self-hosted runner (table runner_jobs). */
export interface SnapshotRunnerJob {
  id: number;
  name: string;
  workflow: string | null;
  labels: string[];
  runnerName: string | null;
  status: string;
  conclusion: string | null;
  url: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface Phase2Snapshot {
  repo: RepoSnapshot | null;
  releases: SnapshotRelease[];
  milestones: SnapshotMilestone[];
  queueRuns: SnapshotQueueRun[];
  /** The last week's self-hosted jobs, newest first. */
  runnerJobs?: SnapshotRunnerJob[];
  board: SnapshotBoardIssue[];
  /** The Viewer's tasks, as the last read of its It's a Plan project summed them up (src/plan/sync.ts). */
  tasks: (TasksSummary & { fetchedAt?: string; count?: number }) | null;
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
  /** Merged since the last nightly: what the next one will bring, newest first (of the latest merges read). */
  landed: SnapshotActivity['merged'];
  /** Self-hosted runners, worked out from their jobs; null when none was seen this week. */
  runners: RunnersModel | null;
}

export interface RunnerView {
  name: string;
  labels: string[];
  /** Running a job now. */
  busy: boolean;
  /** When it last started or finished a job. */
  seenAt: string;
  lastJob: { name: string; workflow: string | null; url: string | null; status: string; conclusion: string | null };
}

/** Jobs queued for the same runner labels, none picked up yet. */
export interface RunnerWait {
  labels: string[];
  count: number;
  /** The oldest one's queue time: the card warns past 15 minutes. */
  since: string;
  url: string | null;
}

export interface RunnersModel {
  runners: RunnerView[];
  waiting: RunnerWait[];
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
  totals: { todo: number; inProgress: number; gridCheck: number; done: number };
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

/** The labels that tell runners apart: `self-hosted` and the OS and CPU ones say nothing. */
const GENERIC = new Set(['self-hosted', 'linux', 'windows', 'macos', 'x64', 'arm64', 'arm']);
export const runnerLabels = (labels: string[]) => {
  const own = labels.filter((l) => !GENERIC.has(l.toLowerCase()));
  return own.length ? own : ['self-hosted'];
};

/** GitHub cancels a job still queued after 24 hours; one older is a missed webhook. */
const QUEUE_LIMIT_MS = 24 * 3_600_000;

/**
 * Runners from their jobs (no Administration read): each one's last job and
 * whether it runs one now, and the jobs queued with no runner yet, by labels.
 * `waiting` jobs (an environment's approval) are not waiting for a runner.
 */
export function buildRunners(jobs: SnapshotRunnerJob[], now: Date): RunnersModel | null {
  if (!jobs.length) return null;
  const at = (j: SnapshotRunnerJob) => j.completedAt ?? j.startedAt ?? j.createdAt;
  const byRunner = new Map<string, SnapshotRunnerJob[]>();
  for (const j of jobs) {
    if (!j.runnerName || j.status === 'queued') continue;
    byRunner.set(j.runnerName, [...(byRunner.get(j.runnerName) ?? []), j]);
  }
  const runners = [...byRunner.entries()]
    .map(([name, list]): RunnerView => {
      const sorted = [...list].sort((a, b) => (b.startedAt ?? b.createdAt).localeCompare(a.startedAt ?? a.createdAt));
      const last = sorted[0] as SnapshotRunnerJob;
      return {
        name,
        labels: runnerLabels(last.labels),
        busy: list.some((j) => j.status === 'in_progress'),
        seenAt: list.map(at).sort().at(-1) as string,
        lastJob: {
          name: last.name,
          workflow: last.workflow,
          url: last.url,
          status: last.status,
          conclusion: last.conclusion,
        },
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map<string, SnapshotRunnerJob[]>();
  for (const j of jobs) {
    if (j.status !== 'queued' || now.getTime() - Date.parse(j.createdAt) > QUEUE_LIMIT_MS) continue;
    const key = runnerLabels(j.labels).join(', ');
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }
  const waiting = [...groups.values()]
    .map((list): RunnerWait => {
      const oldest = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] as SnapshotRunnerJob;
      return { labels: runnerLabels(oldest.labels), count: list.length, since: oldest.createdAt, url: oldest.url };
    })
    .sort((a, b) => a.since.localeCompare(b.since));
  return { runners, waiting };
}

export function buildBuilds(s: Phase2Snapshot, now = new Date()): BuildsModel {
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
  const nightly = releaseView(published.find((r) => r.prerelease));
  const after = nightly?.publishedAt ?? null;
  return {
    main,
    queueRuns: s.queueRuns.slice(0, 8).map((r) => ({ ...r, pr: queueRunPr(r.headBranch) })),
    nightly,
    stable: releaseView(published.find(isStableRelease)),
    landed: s.activity.merged.filter((m) => !after || m.at > after).sort((a, b) => b.at.localeCompare(a.at)),
    runners: buildRunners(s.runnerJobs ?? [], now),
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
        overdue: isOverdue(m, now),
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
  const totals = { todo: 0, inProgress: 0, gridCheck: 0, done: 0 };
  for (const sec of s.tasks.sections) {
    totals.todo += sec.todo;
    totals.inProgress += sec.inProgress;
    totals.gridCheck += sec.gridCheck;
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
