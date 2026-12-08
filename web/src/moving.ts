// Which rows of a page move (docs/priorities.md, "Highlights"): the
// highlights and Urgent issues of the highest Priority among them. Urgent
// comes first, so with an Urgent issue on the page only the Urgent rows move
// (their pulse); a highlight of a lower Priority shows only its star. Pure,
// for Today (web/src/Today.tsx) and the tests.

import type { RankWhy } from './types.js';

const PRIORITIES = ['Urgent', 'High', 'Medium', 'Low'];
/** A Priority's place: the known ones in order, an unknown one after, none last. */
const placeOf = (p: string | null | undefined) =>
  p ? (PRIORITIES.includes(p) ? PRIORITIES.indexOf(p) : PRIORITIES.length) : PRIORITIES.length + 1;

export type Moves = { kind?: string; rank?: Pick<RankWhy, 'priority' | 'highlight'> | null };

/** An Urgent issue: a red tint and a filled alert icon on its row, and a pulse when it moves. */
export const isUrgent = (i: Moves) => i.kind === 'issue' && i.rank?.priority === 'Urgent';

/** Rows that move when theirs is the page's highest Priority: highlights and Urgent issues. */
const moves = (i: Moves) => !!i.rank?.highlight || isUrgent(i);

/**
 * Which rows move: the highlights and Urgent issues of the highest Priority
 * among those given (a page's Act now and Up next together). Urgent comes
 * first, so with an Urgent issue on the page only the Urgent rows move; the
 * other highlights show only their star.
 */
export function movingOf(items: Moves[]) {
  const lit = items.filter(moves);
  if (!lit.length) return () => false;
  const top = Math.min(...lit.map((i) => placeOf(i.rank?.priority)));
  return (i: Moves) => moves(i) && placeOf(i.rank?.priority) === top;
}
