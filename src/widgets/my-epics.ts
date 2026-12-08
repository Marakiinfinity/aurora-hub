// "Your epics": the epics of someone's Areas (src/domain/priorities.ts), each
// with how far it is and what is left to take, for the panel on Today and on
// Contribute. Only someone with area epics gets one. Pure, from the snapshot
// as the reader's access scopes it (src/access/), so the counts of its open
// issues and the issues it names are those the reader may see; the closed and
// total counts are GitHub's for the epic, as the Epics card shows them.

import { areaEpicsOf, compareRanked, highlightOf, highlightsFor, NO_PRIORITIES, rank } from '../domain/priorities.js';
import { isEpic } from './epics.js';
import { issuePlace, queueEntries, type Snapshot } from './model.js';
import { TO_TEST } from './my-work.js';

/** The board column where an issue waits for its reporter. */
const WAITING_REPORTER = 'Waiting for user response';
/** How many of an epic's issues to take the panel names. */
export const EPIC_NEXT = 3;

export interface MyEpicIssue {
  number: number;
  title: string;
  url: string;
  priority: string | null;
  /** Since when it waits, as the queue counts it: when it was opened. */
  since: string;
}

export interface MyEpic {
  number: number;
  title: string;
  url: string;
  /** Sub-issues, as GitHub counts them: all, and the closed ones. */
  total: number;
  done: number;
  /** Closed out of all, rounded down (100 only when all are closed); 0 with no sub-issue. */
  percent: number;
  /** Open, in Todo, nobody assigned or claiming it, not an epic. */
  toTake: number;
  inProgress: number;
  withQa: number;
  waitingReporter: number;
  /** The first issues to take, in the reader's queue order (Priority, Focus, Areas, then time waiting). */
  next: MyEpicIssue[];
}

/**
 * `login`'s area epics that are open on the board, most to take first (then
 * by title). None without area epics: the panel then doesn't show.
 */
export function buildMyEpics(login: string, snap: Snapshot): MyEpic[] {
  const wanted = areaEpicsOf(snap.priorities ?? NO_PRIORITIES, login);
  if (!wanted.length) return [];
  const claimed = new Set((snap.claims ?? []).map((c) => c.number));
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const entries = queueEntries(login, snap);
  const lit = highlightsFor(login, snap.priorities);
  const out: MyEpic[] = [];
  for (const n of wanted) {
    const e = snap.board.find((b) => b.number === n && isEpic(b));
    if (!e) continue;
    const subs = snap.board.filter((b) => b.parentNumber === n && !isEpic(b));
    const take = subs.filter((b) => b.boardStatus === 'Todo' && !b.assignees.length && !claimed.has(b.number));
    const count = (status: string) => subs.filter((b) => b.boardStatus === status).length;
    const total = e.subTotal ?? 0;
    const done = Math.min(e.subDone ?? 0, total);
    const next = take
      .map((b) => {
        const i = issueOf.get(b.number);
        const since = b.createdAt ?? b.updatedAt ?? '';
        const order = rank(
          {
            priority: i?.priority ?? null,
            priorityRank: i?.priorityRank ?? null,
            labels: b.labels,
            ...issuePlace(i),
            since,
            highlight: highlightOf(lit, b.number),
          },
          entries,
        );
        return { item: { number: b.number, title: b.title, url: b.url, priority: i?.priority ?? null, since }, order };
      })
      .sort((a, b) => compareRanked(a.order, b.order) || a.item.number - b.item.number)
      .slice(0, EPIC_NEXT)
      .map((x) => x.item);
    out.push({
      number: e.number,
      title: e.title,
      url: e.url,
      total,
      done,
      percent: total ? Math.floor((100 * done) / total) : 0,
      toTake: take.length,
      inProgress: count('In progress'),
      withQa: count(TO_TEST),
      waitingReporter: count(WAITING_REPORTER),
      next,
    });
  }
  out.sort(
    (a, b) => b.toTake - a.toTake || a.title.localeCompare(b.title, 'en', { numeric: true }) || a.number - b.number,
  );
  return out;
}
