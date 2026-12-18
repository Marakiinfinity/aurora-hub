import { describe, expect, it } from 'vitest';
import {
  buildActivity,
  buildBoard,
  buildBuilds,
  buildMilestones,
  buildTasks,
  EMPTY_PHASE2,
  type Phase2Snapshot,
  queueRunPr,
} from '../../src/widgets/phase2.js';

const s: Phase2Snapshot = {
  ...EMPTY_PHASE2,
  repo: {
    owner: 'Aurora-Viewer',
    name: 'Aurora-Viewer',
    defaultBranch: 'main',
    head: { sha: 'abc123', committedAt: '2026-11-23T10:00:00Z', message: 'feat: x' },
    headRollup: {
      state: 'FAILURE',
      source: 'webhook',
      contexts: [
        { kind: 'CheckRun', name: 'clippy', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: null },
        { kind: 'CheckRun', name: 'tests', status: 'IN_PROGRESS', conclusion: null, startedAt: null },
        { kind: 'StatusContext', context: 'deploy', state: 'ERROR' },
      ],
    },
  },
  releases: [
    {
      id: 3,
      tag: 'v0.9.14-beta.1',
      name: null,
      prerelease: true,
      url: 'r3',
      publishedAt: '2026-11-23T12:00:00Z',
      updatedAt: '2026-11-23T12:00:00Z',
      assets: [
        { name: 'a.zip', size: 1, downloads: 4, url: 'd' },
        { name: 'b.zip', size: 1, downloads: 6, url: 'd' },
      ],
    },
    {
      id: 2,
      tag: 'v0.9.13',
      name: 'Aurora Viewer 0.9.13',
      prerelease: false,
      url: 'r2',
      publishedAt: '2026-11-23T09:00:00Z',
      updatedAt: '2026-11-23T09:00:00Z',
      assets: [],
    },
  ],
  milestones: [
    {
      number: 1,
      title: '1.0',
      state: 'open',
      url: 'm1',
      dueOn: '2026-11-20T08:00:00Z',
      openIssues: 3,
      closedIssues: 1,
      closedAt: null,
      updatedAt: 'x',
    },
    {
      number: 2,
      title: '1.1',
      state: 'open',
      url: 'm2',
      dueOn: null,
      openIssues: 0,
      closedIssues: 0,
      closedAt: null,
      updatedAt: 'x',
    },
    {
      number: 3,
      title: '0.9',
      state: 'closed',
      url: 'm3',
      dueOn: '2026-11-01T08:00:00Z',
      openIssues: 0,
      closedIssues: 9,
      closedAt: '2026-11-15T00:00:00Z',
      updatedAt: 'x',
    },
    {
      number: 4,
      title: '0.8',
      state: 'closed',
      url: 'm4',
      dueOn: null,
      openIssues: 0,
      closedIssues: 9,
      closedAt: '2026-09-01T00:00:00Z',
      updatedAt: 'x',
    },
  ],
  queueRuns: [
    {
      id: 9,
      name: 'CI',
      status: 'completed',
      conclusion: 'success',
      headBranch: 'gh-readonly-queue/main/pr-4603-abcdef',
      url: 'q9',
      createdAt: '2026-11-23T11:00:00Z',
    },
  ],
  board: [
    {
      number: 10,
      title: 'old triage',
      url: 'i10',
      assignees: [],
      labels: [],
      createdAt: '2026-11-01T00:00:00Z',
      boardStatus: 'Triage',
    },
    {
      number: 11,
      title: 'new triage',
      url: 'i11',
      assignees: [],
      labels: [],
      createdAt: '2026-11-20T00:00:00Z',
      boardStatus: 'Triage',
    },
    {
      number: 12,
      title: 'to check',
      url: 'i12',
      assignees: ['Alice'],
      labels: [],
      createdAt: null,
      boardStatus: 'Waiting Review',
    },
    {
      number: 13,
      title: 'not mine',
      url: 'i13',
      assignees: ['bob'],
      labels: [],
      createdAt: null,
      boardStatus: 'Waiting Review',
    },
    { number: 14, title: 'custom', url: 'i14', assignees: [], labels: [], createdAt: null, boardStatus: 'Icebox' },
    { number: 15, title: 'off the board', url: 'i15', assignees: [], labels: [], createdAt: null, boardStatus: null },
  ],
  tasks: {
    fetchedAt: '2026-11-23T00:00:00Z',
    sections: [
      { name: 'A', todo: 1, inProgress: 2, gridCheck: 3, done: 4 },
      { name: 'B', todo: 1, inProgress: 0, gridCheck: 0, done: 1 },
    ],
    priority: [{ identifier: 'AV-1', state: 'todo', title: 'p' }],
  },
  activity: {
    merged: [{ number: 5, title: 'merged', url: 'p5', author: 'a', at: '2026-11-23T10:30:00Z' }],
    opened: [{ number: 6, title: 'opened', url: 'i6', author: 'b', at: '2026-11-23T08:00:00Z' }],
  },
};

describe('phase 2 widgets', () => {
  it('builds: main CI with its failed checks, queue runs with their PR, latest nightly and stable', () => {
    const b = buildBuilds(s);
    expect(b.main).toMatchObject({
      sha: 'abc123',
      url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/commit/abc123',
      ci: { state: 'Fail', label: 'CI FAIL', failed: ['clippy', 'deploy'], running: 1, confirmed: false },
    });
    expect(b.queueRuns[0].pr).toBe(4603);
    expect(b.nightly).toMatchObject({ tag: 'v0.9.14-beta.1', downloads: 10 });
    expect(b.stable).toMatchObject({ tag: 'v0.9.13' });
    expect(b.runners).toBeNull(); // no self-hosted job in this snapshot
    expect(queueRunPr('main')).toBeNull();
  });

  it('board: counts in column order, Triage oldest first, Waiting Review assigned to me', () => {
    const b = buildBoard('alice', s);
    expect(b.counts).toEqual([
      { status: 'Triage', count: 2 },
      { status: 'Waiting Review', count: 2 },
      { status: 'Icebox', count: 1 },
    ]);
    expect(b.triage.map((i) => i.number)).toEqual([10, 11]);
    expect(b.triageTotal).toBe(2);
    expect(b.waitingReview.map((i) => i.number)).toEqual([12]);
  });

  it('milestones: open by due date (overdue flagged), then recently closed', () => {
    const m = buildMilestones(s, new Date('2026-11-23T00:00:00Z'));
    expect(m.items.map((i) => [i.number, i.percent, i.overdue])).toEqual([
      [1, 25, true],
      [2, 0, false],
      [3, 100, false],
    ]);
  });

  it('tasks: the sections and their totals', () => {
    expect(buildTasks(s)?.totals).toEqual({ todo: 2, inProgress: 2, gridCheck: 3, done: 5 });
    expect(buildTasks({ ...s, tasks: null })).toBeNull();
  });

  it('activity: merges, new issues and releases, newest first', () => {
    expect(buildActivity(s).items.map((i) => i.kind)).toEqual(['release', 'merge', 'release', 'issue']);
  });
});
