// Epics: the landmarks the team organises its work by, not work items
// themselves. They never count as stale, in progress or queued work (Work in
// progress, My queue); this card shows each open one with how far its
// sub-issues are. Pure, like ./model.ts.

import type { SnapshotBoardIssue } from './phase2.js';

/** The organisation's issue type for an epic. */
export const EPIC_TYPE = 'Epic';

export const isEpic = (i: { issueType?: string | null }) => i.issueType === EPIC_TYPE;

export interface EpicView {
  number: number;
  title: string;
  url: string;
  /** Its board Status, when it is on the board. */
  status: string | null;
  assignees: string[];
  /** Sub-issues, as GitHub counts them: all, and the closed ones. */
  total: number;
  done: number;
  open: number;
  /** Open sub-issues with Status "In progress". */
  inProgress: number;
  /** Closed out of all, rounded down (100 only when all are closed); 0 with no sub-issue. */
  percent: number;
}

export interface EpicsModel {
  items: EpicView[];
}

export function buildEpics(board: SnapshotBoardIssue[]): EpicsModel {
  const inProgress = new Map<number, number>();
  for (const i of board)
    if (i.parentNumber != null && i.boardStatus === 'In progress')
      inProgress.set(i.parentNumber, (inProgress.get(i.parentNumber) ?? 0) + 1);
  const items = board.filter(isEpic).map((e): EpicView => {
    const total = e.subTotal ?? 0;
    const done = Math.min(e.subDone ?? 0, total);
    return {
      number: e.number,
      title: e.title,
      url: e.url,
      status: e.boardStatus,
      assignees: e.assignees,
      total,
      done,
      open: total - done,
      inProgress: inProgress.get(e.number) ?? 0,
      percent: total ? Math.floor((100 * done) / total) : 0,
    };
  });
  // By title, numbers in order ("1.0 Voice" before "1.10 Voice"): a landmark keeps its place.
  items.sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }) || a.number - b.number);
  return { items };
}
