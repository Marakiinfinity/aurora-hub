// The Team page's Highlighted card and its list (web/src/Highlight.tsx
// HighlightedCard): whom each highlight is for, as the list's tabs sort
// them, and the days the list groups them by; and whom the star's popup
// starts on under View as; and the rules of the highlight bar on the issue
// and PR pages (web/src/HighlightBar.tsx). Pure, for them and the tests.

/** What the list needs of a highlight. */
export interface Highlighted {
  /** The people it is for; empty for everyone. */
  for: string[];
  setAt: string;
}

/** The list's tabs: every highlight, those for the reader, for everyone, for other people. */
export type HighlightTab = 'all' | 'you' | 'everyone' | 'others';

export const HIGHLIGHT_TABS: { tab: HighlightTab; name: string }[] = [
  { tab: 'all', name: 'All' },
  { tab: 'you', name: 'For You' },
  { tab: 'everyone', name: 'For Everyone' },
  { tab: 'others', name: 'For Others' },
];

/** Whom a highlight is for, from the reader's side: them (named among others too), everyone, or other people. */
export function forWhom(h: Highlighted, me: string): Exclude<HighlightTab, 'all'> {
  if (!h.for.length) return 'everyone';
  return h.for.some((l) => l.toLowerCase() === me.toLowerCase()) ? 'you' : 'others';
}

/** The highlights a tab shows. */
export function inTab<T extends Highlighted>(list: T[], tab: HighlightTab, me: string): T[] {
  return tab === 'all' ? list : list.filter((h) => forWhom(h, me) === tab);
}

/** The groups of days the list shows, newest first, as the reader's own calendar has them. */
export const DAY_GROUPS = ['Today', 'Yesterday', 'Earlier This Week', 'Older'] as const;

/** The day group a time falls in, seen from `now` in local time; "this week" is the last seven days. */
export function dayGroup(at: string, now: Date): (typeof DAY_GROUPS)[number] {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const t = Date.parse(at);
  if (t >= start.getTime()) return 'Today';
  if (t >= start.getTime() - 86_400_000) return 'Yesterday';
  if (t >= start.getTime() - 6 * 86_400_000) return 'Earlier This Week';
  return 'Older';
}

/** The list grouped by day, newest first in each group; empty groups left out. */
export function byDay<T extends Highlighted>(list: T[], now: Date): { name: string; items: T[] }[] {
  const sorted = [...list].sort((a, b) => b.setAt.localeCompare(a.setAt));
  return DAY_GROUPS.map((name) => ({ name, items: sorted.filter((h) => dayGroup(h.setAt, now) === name) })).filter(
    (g) => g.items.length,
  );
}

/**
 * Whom the star's popup starts on: an existing highlight, its own people;
 * a new one starred from someone's View as, that person, since a planner
 * starring in someone's queue means it for them; otherwise everyone (empty).
 */
export function startingAudience(current: { for: string[] } | undefined, viewing: string | null): string[] {
  if (current) return current.for;
  return viewing ? [viewing.toLowerCase()] : [];
}

/** The people the popup's picker offers, the one viewed as first, the others in their own order. */
export function viewedFirst<T extends { login: string }>(people: T[], viewing: string | null): T[] {
  if (!viewing) return people;
  const v = viewing.toLowerCase();
  const i = people.findIndex((p) => p.login.toLowerCase() === v);
  return i <= 0 ? people : [people[i] as T, ...people.slice(0, i), ...people.slice(i + 1)];
}

/** How long the highlight bar offers Undo once a highlight is removed. */
export const UNDO_SECONDS = 8;

/**
 * The highlight bar's × on one person: the people left. Taking off the last
 * one would turn it into a highlight for everyone, which is a wider audience
 * than the planner chose: 'edit' instead, so they say so themselves (Save
 * for everyone, or pick someone).
 */
export function withoutPerson(people: string[], login: string): string[] | 'edit' {
  const rest = people.filter((l) => l.toLowerCase() !== login.toLowerCase());
  return rest.length ? rest : 'edit';
}

/**
 * The people the bar's editor suggests: only those who can see the item (the
 * server refuses anyone else), not picked yet, whose login or Hub name holds
 * what was typed; the person viewed as first.
 */
export function suggested<T extends { login: string; sees: boolean }>(
  people: T[],
  picked: string[],
  query: string,
  nameOf: (login: string) => string,
  viewing: string | null,
): T[] {
  const q = query.trim().toLowerCase();
  const taken = new Set(picked.map((l) => l.toLowerCase()));
  return viewedFirst(
    people.filter(
      (p) =>
        p.sees &&
        !taken.has(p.login.toLowerCase()) &&
        (!q || p.login.toLowerCase().includes(q) || nameOf(p.login).toLowerCase().includes(q)),
    ),
    viewing,
  );
}
