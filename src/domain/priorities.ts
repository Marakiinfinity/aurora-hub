// The order of My queue's "Next to review" and issues, as the project
// manager steers it. Three keys, in this order:
//   1. the board's Priority field (Urgent, High, Medium, Low; then none);
//   2. the labels of the profiles: the person's own profile first, then the
//      team focus, each in the order its planner put them; an item takes the
//      place of its best label (none: after every listed label);
//   3. how long it has waited, the longest first.
// A PR is not on the board: it takes the best Priority among the issues it
// closes, and their labels with its own. Pure, for the tests.

export interface QueueProfile {
  id: number;
  name: string;
  description: string;
  /** Most important first; compared without regard to case. */
  labels: string[];
  /** A person's own labels (their lower-case login); null or absent for a shared profile. */
  owner?: string | null;
}

export interface QueueChoice {
  profiles: QueueProfile[];
  /** The team focus a planner set; null for none. */
  teamProfileId: number | null;
  /** Each person's own profile, by lower-case login. */
  picks: Record<string, number>;
}

/** A preview combines two profiles' labels at most. */
export const MAX_PREVIEW_LABELS = 60;

export const NO_CHOICE: QueueChoice = { profiles: [], teamProfileId: null, picks: {} };

/** What placed an item: shown next to it, so the order explains itself. */
export interface RankWhy {
  /** The board Priority it took, or null. */
  priority: string | null;
  /** The profile label it matched, as the profile spells it, or null. */
  label: string | null;
  /** Since when it has waited. */
  since: string;
}

export interface Ranked {
  priorityRank: number | null;
  labelIndex: number | null;
  why: RankWhy;
}

/** The person's own profile and the team focus, named for the card's header. */
export function focusOf(choice: QueueChoice, login: string) {
  const byId = (id: number | null | undefined) => choice.profiles.find((p) => p.id === id) ?? null;
  return { team: byId(choice.teamProfileId), mine: byId(choice.picks[login.toLowerCase()]) };
}

/** The labels that order the queue: the person's own profile first, then the team's, each once. */
export function rankingLabels(team: QueueProfile | null, mine: QueueProfile | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of [...(mine?.labels ?? []), ...(team?.labels ?? [])]) {
    const k = l.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

export interface RankInput {
  priority: string | null;
  priorityRank: number | null;
  labels: string[];
  since: string;
}

export function rank(item: RankInput, labels: string[]): Ranked {
  const has = new Set(item.labels.map((l) => l.toLowerCase()));
  const i = labels.findIndex((l) => has.has(l.toLowerCase()));
  return {
    // A Priority the option list doesn't know (renamed, removed) comes after the known ones.
    priorityRank: item.priority ? (item.priorityRank ?? UNKNOWN_PRIORITY) : null,
    labelIndex: i < 0 ? null : i,
    why: { priority: item.priority ?? null, label: i < 0 ? null : (labels[i] as string), since: item.since },
  };
}

const UNKNOWN_PRIORITY = 1000;

const nullsLast = (a: number | null, b: number | null) =>
  (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);

export function compareRanked(a: Ranked, b: Ranked): number {
  return (
    nullsLast(a.priorityRank, b.priorityRank) ||
    nullsLast(a.labelIndex, b.labelIndex) ||
    a.why.since.localeCompare(b.why.since)
  );
}

export interface LinkedIssue {
  number: number;
  priority: string | null;
  priorityRank: number | null;
  labels: string[];
}

/** A PR's rank input: the best Priority of the issues it closes, their labels with its own. */
export function prRankInput(
  pr: { labels: string[]; closesIssues: number[]; createdAt: string | null; updatedAt: string },
  issues: Map<number, LinkedIssue>,
): RankInput {
  const linked = pr.closesIssues.map((n) => issues.get(n)).filter((i): i is LinkedIssue => !!i?.priority);
  const best = linked.sort((a, b) => nullsLast(a.priorityRank, b.priorityRank))[0];
  const labels = [...pr.labels, ...pr.closesIssues.flatMap((n) => issues.get(n)?.labels ?? [])];
  return {
    priority: best?.priority ?? null,
    priorityRank: best?.priorityRank ?? null,
    labels,
    since: pr.createdAt ?? pr.updatedAt,
  };
}

/** Sorts items by their rank, keeping each one's reason. */
export function sortRanked<T>(items: T[], input: (t: T) => RankInput, labels: string[]): { item: T; why: RankWhy }[] {
  return items
    .map((item) => ({ item, ranked: rank(input(item), labels) }))
    .sort((a, b) => compareRanked(a.ranked, b.ranked))
    .map(({ item, ranked }) => ({ item, why: ranked.why }));
}

/** A label of someone's own labels that another person's own labels already have. */
export interface LabelOverlap {
  /** As the other person's labels spell it. */
  label: string;
  /** Their lower-case login. */
  owner: string;
}

/**
 * The labels of `labels` that someone else's own labels have, compared
 * without regard to case: two people's own labels never share a label. With
 * `others` in name order, the first holder is named (the server and the page
 * agree on it, even for overlaps from before the rule).
 */
export function overlapsOf(
  labels: string[],
  owner: string,
  others: { owner?: string | null; labels: string[] }[],
): LabelOverlap[] {
  const held = new Map<string, LabelOverlap>();
  for (const p of others) {
    if (!p.owner || p.owner === owner) continue;
    for (const label of p.labels) {
      const k = label.toLowerCase();
      if (!held.has(k)) held.set(k, { label, owner: p.owner });
    }
  }
  return labels.flatMap((l) => held.get(l.toLowerCase()) ?? []);
}
