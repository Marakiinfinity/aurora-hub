// The QA page (/qa): the issues given to a QA and what each QA has done, a
// pure function of the issue rows the route in src/http/pages.ts reads.
//
// An issue is given to a QA when it carries the `qa-assigned` label; the
// board's QA field names who (an option per QA, named as their login). The
// QA writes in the issue that all is well and the project manager closes
// it, so a QA's done issues are those labelled, named for them, closed and
// Done on the board. One closed as not planned or a duplicate is no QA's,
// even once the board's automation has moved it to Done. An issue with a QA
// named but not the label is shown, flagged, and counted nowhere.

import { hasQaLabel } from '../domain/qa.js';
import { BOARD_STATUSES } from './phase2.js';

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
  /** GitHub's close reason, lower case; null when unknown. */
  stateReason: string | null;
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
  /** Open issues given to them (labelled, named for them). */
  open: number;
  doneRecent: number;
  doneAll: number;
  lastDoneAt: string | null;
}

/** A planner's QA picker on the page's rows with no QA named (docs/writes.md, "A planner's QA"). */
export interface QaAssign {
  /** The board's QA field's options, one per QA named as their login. */
  options: string[];
  /** By issue number: the QA a pick still on its way to GitHub names (null: none). */
  pending: Record<number, string | null>;
}

export interface QaPageModel {
  days: number;
  /** Every QA the board names on an issue, the busiest lately first. */
  people: QaPerson[];
  /** Open issues given to a QA, or with one named: those with none named first, then by QA. */
  open: { qa: string | null; items: QaIssue[] }[];
  /** Done in the last `days`, latest first. */
  done: QaIssue[];
  totals: {
    /** Open with the label. */
    open: number;
    /** Open with the label and no QA named. */
    unnamed: number;
    doneRecent: number;
    doneAll: number;
  };
}

const lower = (s: string) => s.toLowerCase();
const labelled = (i: Pick<QaIssueRow, 'labels'>) => hasQaLabel(i.labels);
/** Closed otherwise: GitHub's reason says so whatever the board's column. */
const NOT_DONE = ['not_planned', 'duplicate'];
const isDone = (i: QaIssueRow) =>
  labelled(i) && i.state === 'closed' && i.boardStatus === DONE && !NOT_DONE.includes(i.stateReason ?? '');

function view(i: QaIssueRow): QaIssue {
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    status: i.boardStatus,
    qa: i.qa,
    unlabelled: !labelled(i),
    assignees: i.assignees,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt,
  };
}

/** Off the board or in a column it doesn't know: last. */
const rank = (s: string | null) => (s ? BOARD_STATUSES.indexOf(s) : -1);

export function buildQa(rows: QaIssueRow[], now: Date): QaPageModel {
  const since = now.getTime() - QA_RECENT_DAYS * 86_400_000;
  const recent = (i: QaIssueRow) => !!i.closedAt && Date.parse(i.closedAt) >= since;

  // A login however the board spells it (options are typed by hand), as the
  // first row has it: the route reads the latest updated first.
  const people = new Map<string, QaPerson>();
  const person = (login: string) => {
    const key = lower(login);
    const p = people.get(key) ?? { login, open: 0, doneRecent: 0, doneAll: 0, lastDoneAt: null };
    people.set(key, p);
    return p;
  };

  const open = rows.filter((i) => i.state === 'open' && (labelled(i) || i.qa));
  const given = open.filter(labelled);
  const done = rows.filter(isDone);
  for (const i of given) if (i.qa) person(i.qa).open++;
  for (const i of done) {
    if (!i.qa) continue;
    const p = person(i.qa);
    p.doneAll++;
    if (recent(i)) p.doneRecent++;
    if (i.closedAt && (!p.lastDoneAt || i.closedAt > p.lastDoneAt)) p.lastDoneAt = i.closedAt;
  }

  // In the board's order, the furthest along first: what is about to be done.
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
      open: given.length,
      unnamed: given.filter((i) => !i.qa).length,
      doneRecent: doneRecent.length,
      doneAll: done.length,
    },
  };
}
