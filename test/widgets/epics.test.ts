import { describe, expect, it } from 'vitest';
import { buildEpics, isEpic } from '../../src/widgets/epics.js';
import type { SnapshotBoardIssue } from '../../src/widgets/phase2.js';

const issue = (n: number, extra: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `https://github.com/x/issues/${n}`,
  assignees: [],
  labels: [],
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  boardStatus: 'Todo',
  ...extra,
});
const epic = (n: number, title: string, total: number | null, done: number | null, extra = {}) =>
  issue(n, { title, issueType: 'Epic', subTotal: total, subDone: done, boardStatus: 'In progress', ...extra });

describe('epics', () => {
  it('is an issue of type Epic', () => {
    expect([isEpic({ issueType: 'Epic' }), isEpic({ issueType: 'Task' }), isEpic({})]).toEqual([true, false, false]);
  });

  it('lists each open epic by title, with its sub-issues closed, open and in progress', () => {
    const m = buildEpics([
      epic(10, '1.10 Voice', 4, 1),
      epic(11, '1.0 Voice', 10, 4, { assignees: ['bob'] }),
      epic(12, '1.2 Avatar', null, null),
      issue(1, { parentNumber: 11, boardStatus: 'In progress' }),
      issue(2, { parentNumber: 11, boardStatus: 'In progress' }),
      issue(3, { parentNumber: 11, boardStatus: 'Todo' }),
      issue(4, { parentNumber: 10, boardStatus: 'In progress' }),
      issue(5, { boardStatus: 'In progress' }),
    ]);
    expect(m.items.map((e) => [e.number, e.total, e.done, e.open, e.inProgress, e.percent])).toEqual([
      [11, 10, 4, 6, 2, 40],
      [12, 0, 0, 0, 0, 0],
      [10, 4, 1, 3, 1, 25],
    ]);
    expect(m.items[0]).toMatchObject({ title: '1.0 Voice', status: 'In progress', assignees: ['bob'] });
  });

  it('never reads more closed than all, nor 100% with one open; an unknown total keeps its In progress count', () => {
    const m = buildEpics([
      epic(1, 'A', 20, 21),
      epic(2, 'B', 200, 199),
      epic(3, 'C', null, null, { boardStatus: null }),
      issue(4, { parentNumber: 3, boardStatus: 'In progress' }),
    ]);
    expect(m.items.map((e) => [e.done, e.open, e.percent, e.inProgress, e.status])).toEqual([
      [20, 0, 100, 0, 'In progress'],
      [199, 1, 99, 0, 'In progress'],
      [0, 0, 0, 1, null],
    ]);
  });
});
