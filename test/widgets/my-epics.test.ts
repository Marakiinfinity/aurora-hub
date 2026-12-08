import { describe, expect, it } from 'vitest';
import { visibilityFor } from '../../src/access/access.js';
import type { TeamPriorities } from '../../src/domain/priorities.js';
import { buildContribute } from '../../src/widgets/contribute.js';
import type { Snapshot, SnapshotIssue } from '../../src/widgets/model.js';
import { buildMyEpics } from '../../src/widgets/my-epics.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import { buildToday } from '../../src/widgets/today.js';

const NOW = '2026-12-07T12:00:00.000Z';
const RANKS: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };

const board = (n: number, status: string, o: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: [],
  labels: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
  boardStatus: status,
  ...o,
});
const epic = (n: number, title: string, total: number, done: number): SnapshotBoardIssue =>
  board(n, 'In progress', { title, issueType: 'Epic', subTotal: total, subDone: done });
const issue = (b: SnapshotBoardIssue, priority: string | null = null): SnapshotIssue => ({
  number: b.number,
  title: b.title,
  url: b.url,
  assignees: b.assignees,
  labels: b.labels,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt ?? NOW,
  priority,
  priorityRank: priority ? (RANKS[priority] ?? null) : null,
  epic: b.parentNumber ?? null,
  issueType: b.issueType ?? null,
});

const areas = (epics: Record<string, number[]>, labels: Record<string, string[]> = {}): TeamPriorities => ({
  focus: null,
  reviewsFirst: false,
  areas: labels,
  areaEpics: epics,
});

// Epic #40 (crashes, 20 issues, 1 closed) and #50 (avatars), as the board holds them.
const BOARD: SnapshotBoardIssue[] = [
  epic(40, '1.0 Crashes: Viewer bugs with a known stack', 20, 1),
  epic(50, '1.0 Avatar', 6, 2),
  board(41, 'Todo', { parentNumber: 40, createdAt: '2026-11-20T00:00:00Z' }), // to take, newest
  board(42, 'Todo', { parentNumber: 40, createdAt: '2026-11-05T00:00:00Z' }), // to take, oldest
  board(43, 'Todo', { parentNumber: 40, createdAt: '2026-11-10T00:00:00Z' }), // to take, High
  board(44, 'Todo', { parentNumber: 40, createdAt: '2026-11-01T00:00:00Z' }), // claimed: not to take
  board(45, 'Todo', { parentNumber: 40, assignees: ['dan'] }), // assigned: not to take
  board(46, 'In progress', { parentNumber: 40, assignees: ['dan'] }),
  board(47, 'Waiting Review', { parentNumber: 40, assignees: ['dan'] }),
  board(48, 'Waiting for user response', { parentNumber: 40 }),
  board(49, 'Todo', { parentNumber: 40, createdAt: '2026-11-02T00:00:00Z' }), // to take, oldest of the plain ones
  board(51, 'Todo', { parentNumber: 50 }),
  board(60, 'Todo'), // under no epic
];
const PRIORITY: Record<number, string> = { 43: 'High' };

const snap = (priorities: TeamPriorities, o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  prs: [],
  board: BOARD,
  issues: BOARD.map((b) => issue(b, PRIORITY[b.number] ?? null)),
  claims: [{ number: 44, login: 'erin', at: '2026-12-01T00:00:00Z' }],
  priorities,
  computedAt: NOW,
  ...o,
});

describe('Your epics', () => {
  it('counts each epic of their Areas and names the first issues to take, in the queue order', () => {
    const [crashes, avatar] = buildMyEpics('Ann', snap(areas({ ann: [50, 40] })));
    expect(crashes).toEqual({
      number: 40,
      title: '1.0 Crashes: Viewer bugs with a known stack',
      url: 'u40',
      total: 20,
      done: 1,
      percent: 5,
      // #41, #42, #43, #49: not #44 (claimed) nor #45 (assigned).
      toTake: 4,
      inProgress: 1,
      withQa: 1,
      waitingReporter: 1,
      // High #43 first, then the longest waiting: #49, #42 (#41, the newest, left out).
      next: [
        { number: 43, title: 'Issue 43', url: 'u43', priority: 'High', since: '2026-11-10T00:00:00Z' },
        { number: 49, title: 'Issue 49', url: 'u49', priority: null, since: '2026-11-02T00:00:00Z' },
        { number: 42, title: 'Issue 42', url: 'u42', priority: null, since: '2026-11-05T00:00:00Z' },
      ],
    });
    // Most to take first, whatever the Areas' order.
    expect(avatar).toMatchObject({ number: 50, toTake: 1, done: 2, total: 6, percent: 33 });
  });

  it('is empty without area epics, and leaves out an epic no longer open on the board', () => {
    expect(buildMyEpics('ann', snap(areas({}, { ann: ['crash'] })))).toEqual([]);
    expect(buildMyEpics('bob', snap(areas({ ann: [40] })))).toEqual([]);
    expect(buildMyEpics('ann', snap(areas({ ann: [40, 99] }))).map((e) => e.number)).toEqual([40]);
  });

  it('rides on Today and on a contributor’s Contribute; a planner’s Offers page has none', () => {
    const s = snap(areas({ ann: [40] }));
    expect(buildToday('ann', s).epics?.map((e) => e.number)).toEqual([40]);
    expect(buildToday('bob', s).epics).toEqual([]);
    const reader = { login: 'ann', roles: ['contributor'], planner: false };
    expect(buildContribute(s, reader).epics.map((e) => e.number)).toEqual([40]);
    expect(buildContribute(s, { login: 'pm', roles: ['planner'], planner: true }).epics).toEqual([]);
  });

  it('shows the epic itself to whoever has it in their Areas, at any level; what is under it follows their level', () => {
    const s = snap(areas({ ann: [40] }));
    const at = (level: 'none' | 'mine' | 'areas') =>
      visibilityFor(
        {
          login: 'ann',
          roles: ['dev'],
          from: 'roles',
          prs: { level: 'none', labels: [] },
          issues: { level, labels: [] },
          qa: 'none',
        },
        s,
      );
    for (const level of ['none', 'mine', 'areas'] as const)
      expect(at(level).issue(issue(BOARD[0] as SnapshotBoardIssue))).toBe(true);
    // Epic #50 isn't theirs.
    expect(at('areas').issue(issue(BOARD[1] as SnapshotBoardIssue))).toBe(false);
    const under = issue(BOARD[2] as SnapshotBoardIssue);
    expect(at('none').issue(under)).toBe(false);
    expect(at('mine').issue(under)).toBe(false);
    expect(at('areas').issue(under)).toBe(true);
  });
});
