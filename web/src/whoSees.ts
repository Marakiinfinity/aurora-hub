// Who sees it, in lines (docs/priorities.md, "Highlights"): the planners'
// card on the issue and PR pages and side panels, from the people answer of
// `GET /api/highlights/:number/people` (src/widgets/reach.ts). Names only.

import type { HighlightPeopleAnswer } from '../../src/http/priorities.js';

type Person = HighlightPeopleAnswer['people'][number];
type Place = NonNullable<Person['queue']>;

export interface InQueue {
  login: string;
  place: number;
  highlighted: boolean;
  reason: Place['reason'];
}

/** The card's four lines; each may be empty. */
export interface WhoSees {
  /** On their My queue card: the first five of Act now and Up next. */
  top: InQueue[];
  /** In their queue, further down: only on Today. */
  further: InQueue[];
  /** A PR's author, and where it waits. */
  author: HighlightPeopleAnswer['author'];
  /** Not in their queue, but in their Areas or the Team Focus: what matched. */
  canSee: { login: string; area: string }[];
  /** The planner reading it, where it is in their own queue: said apart, as theirs. */
  mine: Place | null;
}

const byLogin = (a: { login: string }, b: { login: string }) =>
  a.login.localeCompare(b.login, 'en', { sensitivity: 'base' });

/**
 * The lines of Who sees it. The author has a line of their own, and shows in
 * no other; the planner reading it (`reader`) shows in none but that one:
 * their own queue is theirs to read on Today.
 */
export function whoSees(answer: HighlightPeopleAnswer, reader: string | null): WhoSees {
  const left = new Set([answer.author?.login.toLowerCase(), reader?.toLowerCase()]);
  const others = answer.people.filter((p) => !left.has(p.login.toLowerCase()));
  const queued = others
    .flatMap((p) => (p.queue ? [{ login: p.login, q: p.queue }] : []))
    .sort((a, b) => a.q.place - b.q.place || byLogin(a, b));
  const line = (top: boolean) =>
    queued
      .filter(({ q }) => q.top === top)
      .map(({ login, q }) => ({ login, place: q.place, highlighted: q.highlighted, reason: q.reason }));
  return {
    top: line(true),
    further: line(false),
    author: answer.author,
    canSee: others.flatMap((p) => (!p.queue && p.area ? [{ login: p.login, area: p.area }] : [])).sort(byLogin),
    mine: answer.people.find((p) => reader && p.login.toLowerCase() === reader.toLowerCase())?.queue ?? null,
  };
}

/** Where it is in the reader's own queue: "8th in your Up next". */
export const yourPlace = (q: Place) => `${ordinal(q.place)} in your ${STAGE_NAMES[q.stage]}`;

/** 1st, 2nd, 3rd, 4th… 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** A person's Today stages, as their pages name them (Pages.tsx). */
const STAGE_NAMES: Record<Place['stage'], string> = {
  act: 'Act now',
  next: 'Up next',
  flight: 'In flight',
  others: 'Waiting on others',
  parked: 'Parked',
};

/** What a suggestion of the highlight editor says of someone: where it stands in their queue. */
export function queueWords(q: Place | null): string {
  return q
    ? `In their queue · ${STAGE_NAMES[q.stage]}, ${ordinal(q.place)} of ${q.of}`
    : 'Can see it · not in their queue';
}
