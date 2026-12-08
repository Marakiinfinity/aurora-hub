// The Team page's Highlighted card and its list (web/src/Highlight.tsx
// HighlightedCard): whom each highlight is for, as the list's tabs sort
// them, and the days the list groups them by. Pure, for the card and the
// tests.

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
