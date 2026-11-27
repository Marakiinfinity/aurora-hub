// The QA page (/qa): the issues given to a QA and what each QA has done, a
// pure function of the issue rows the route in src/http/pages.ts reads.
//
// An issue is given to a QA when it carries the `qa-assigned` label; the
// board's QA field names who (an option per QA, named as their login). The
// QA writes in the issue that all is well and the project manager closes
// it, so a QA's done issues are those named for them, closed and Done on
// the board. One closed otherwise (not planned, a duplicate) is no QA's.

import { BOARD_STATUSES } from './phase2.js';

export const QA_LABEL = 'qa-assigned';
const DONE = 'Done';
/** The recent window of the counts and of the Done list. */
export const QA_RECENT_DAYS = 30;
/** Done issues listed at most: the counts say how many there are. */
export const QA_DONE_LIMIT = 300;

/** An issue as the database holds it. */
export interface QaIssueRow {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  boardStatus: string | null;
  qa: string | null;
  assignees: string[];
  labels: string[];
  updatedAt: string;
  closedAt: string | null;
}

export interface QaIssue {
  number: number;
  title: string;
  url: string;
  status: string | null;
  /** The QA's login as the board names it; null when none is. */
  qa: string | null;
  /** Without the `qa-assigned` label, though a QA is named. */
  unlabelled: boolean;
  assignees: string[];
  updatedAt: string;
  closedAt: string | null;
}

export interface QaPerson {
  login: string;
  /** Open issues named for them. */
  open: number;
  doneRecent: number;
  doneAll: number;
  lastDoneAt: string | null;
}

export interface QaPageModel {
  days: number;
  /** Every QA the board names on an issue, the busiest lately first. */
  people: QaPerson[];
  /** Open issues given to a QA: those with none named first, then by QA. */
  open: { qa: string | null; items: QaIssue[] }[];
  /** Done in the last `days`, latest first. */
  done: QaIssue[];
  totals: {
    open: number;
    /** Open with the label and no QA named. */
    unnamed: number;
    doneRecent: number;
    doneAll: number;
  };
}

const lower = (s: string) => s.toLowerCase();
export const isQaIssue = (i: Pick<QaIssueRow, 'labels' | 'qa'>) =>
  !!i.qa || i.labels.some((l) => lower(l) === QA_LABEL);
const isDone = (i: QaIssueRow) => i.state === 'closed' && i.boardStatus === DONE;

function view(i: QaIssueRow): QaIssue {
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    status: i.boardStatus,
    qa: i.qa,
    unlabelled: !i.labels.some((l) => lower(l) === QA_LABEL),
    assignees: i.assignees,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt,
  };
}

const rank = (s: string | null) => {
  const k = s ? BOARD_STATUSES.indexOf(s) : -1;
  return k >= 0 ? k : 1000;
};

export function buildQa(rows: QaIssueRow[], now: Date): QaPageModel {
  const qa = rows.filter(isQaIssue);
  const since = now.getTime() - QA_RECENT_DAYS * 86_400_000;
  const recent = (i: QaIssueRow) => !!i.closedAt && Date.parse(i.closedAt) >= since;

  // A login however the board spells it: options are typed by hand.
  const people = new Map<string, QaPerson>();
  const person = (login: string) => {
    const key = lower(login);
    const p = people.get(key) ?? { login, open: 0, doneRecent: 0, doneAll: 0, lastDoneAt: null };
    people.set(key, p);
    return p;
  };

  const open = qa.filter((i) => i.state === 'open');
  const done = qa.filter(isDone);
  for (const i of open) if (i.qa) person(i.qa).open++;
  for (const i of done) {
    if (!i.qa) continue;
    const p = person(i.qa);
    p.doneAll++;
    if (recent(i)) p.doneRecent++;
    if (i.closedAt && (!p.lastDoneAt || i.closedAt > p.lastDoneAt)) p.lastDoneAt = i.closedAt;
  }

  // On the board's order, the furthest along first: what is about to be done.
  const groups = new Map<string, { qa: string | null; items: QaIssue[] }>();
  for (const i of open) {
    const key = i.qa ? lower(i.qa) : '';
    const g = groups.get(key) ?? { qa: i.qa ? person(i.qa).login : null, items: [] };
    g.items.push(view(i));
    groups.set(key, g);
  }
  for (const g of groups.values())
    g.items.sort((a, b) => rank(b.status) - rank(a.status) || a.updatedAt.localeCompare(b.updatedAt));

  const doneRecent = done.filter(recent);
  return {
    days: QA_RECENT_DAYS,
    people: [...people.values()].sort(
      (a, b) =>
        b.doneRecent - a.doneRecent || b.open - a.open || b.doneAll - a.doneAll || a.login.localeCompare(b.login),
    ),
    open: [...groups.entries()]
      .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
      .map(([, g]) => g),
    done: doneRecent
      .map(view)
      .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))
      .slice(0, QA_DONE_LIMIT),
    totals: {
      open: open.length,
      unnamed: open.filter((i) => !i.qa).length,
      doneRecent: doneRecent.length,
      doneAll: done.length,
    },
  };
}
