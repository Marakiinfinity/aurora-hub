// The Team page's roster (web/src/Team.tsx): people grouped by their highest
// role, as a guild roster groups by rank, the filter chips' groups, the
// search (logins and nicknames), and who carries the Aurora wolf. Pure, for the page and the tests.

/** The roster's groups, highest role first; someone sits in the group of their highest role. */
export const ROSTER_GROUPS = [
  { key: 'planner', name: 'Planners' },
  { key: 'maintainer', name: 'Maintainers' },
  { key: 'dev', name: 'Devs' },
  { key: 'qa', name: 'QA' },
  { key: 'community', name: 'Community' },
  { key: 'contributor', name: 'Contributors' },
  { key: 'none', name: 'No Role' },
] as const;

export type RosterGroup = (typeof ROSTER_GROUPS)[number]['key'];

/** The group of someone's highest role: a planner who also codes sits with the planners. */
export function groupOf(roles: readonly string[]): RosterGroup {
  return ROSTER_GROUPS.find((g) => roles.includes(g.key))?.key ?? 'none';
}

/** Someone's roles, highest first, as their tags read: Planner before Dev. */
export function byRank(roles: readonly string[]): string[] {
  const rank = (r: string) => {
    const i = ROSTER_GROUPS.findIndex((g) => g.key === r);
    return i < 0 ? ROSTER_GROUPS.length : i;
  };
  return [...roles].sort((a, b) => rank(a) - rank(b));
}

/** Devs and above (dev, maintainer, planner) carry the Aurora wolf next to their name. */
export function wolf(roles: readonly string[]): boolean {
  return roles.some((r) => r === 'dev' || r === 'maintainer' || r === 'planner');
}

/** Whether someone matches the search: any part of their login or of their nickname, case ignored. */
export function matches(login: string, query: string, nickname: string | null = null): boolean {
  const q = query.trim().toLowerCase().replace(/^@/, '');
  return !q || login.toLowerCase().includes(q) || !!nickname?.toLowerCase().includes(q);
}

/** The roster grouped, each group in the order given; empty groups left out. */
export function grouped<T extends { roles: readonly string[] }>(
  people: T[],
): { key: RosterGroup; name: string; people: T[] }[] {
  return ROSTER_GROUPS.map((g) => ({ ...g, people: people.filter((p) => groupOf(p.roles) === g.key) })).filter(
    (g) => g.people.length,
  );
}
