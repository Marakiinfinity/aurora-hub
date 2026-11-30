// The order of My queue's "Next up", as the project manager steers it. Three
// keys, in this order:
//   1. the board's Priority field (Urgent, High, Medium, Low; then none);
//   2. the entries of the profiles: the person's own profile first, then the
//      team focus, each in the order its planner put them. An entry is a
//      label, or "PR review" (a PR ready for the person's review); an item
//      takes the place of its best entry (none: after every listed entry);
//   3. how long it has waited, the longest first.
// An entry is hard or soft. Soft entries only order; hard ones also limit:
// when the profiles have any, only the items matching one of them show. My
// queue counts the others, so its list doesn't shrink without a word; Today
// and a person's page suggest the PRs to review within the same limits.
// A limit in the team focus holds for everyone: one without "PR review"
// leaves the PRs to review out of everyone's suggestions.
// A PR is not on the board: it takes the best Priority among the issues it
// closes or refers to, and their labels with its own. Pure, for the tests.

import { linkedIssues } from './issue-refs.js';

/** One step of a profile's order: a label, or the PRs ready for a review. `hard`: only items matching a hard entry show. */
export type ProfileEntry = { label: string; hard: boolean } | { review: true; hard: boolean };

export const isReviewEntry = (e: ProfileEntry): e is { review: true; hard: boolean } => 'review' in e;

/** What the page and the history call the review entry. */
export const REVIEW_NAME = 'PR review';

/** The entry as read: its label, or "PR review". */
export const entryName = (e: ProfileEntry) => (isReviewEntry(e) ? REVIEW_NAME : e.label);

/** Two entries are the same when this is: the review entry, or the label without regard to case. */
const entryKey = (e: ProfileEntry) => (isReviewEntry(e) ? ' review' : `#${e.label.toLowerCase()}`);

/** The labels of `entries`, in order. */
export const labelsOf = (entries: ProfileEntry[]) => entries.flatMap((e) => (isReviewEntry(e) ? [] : [e.label]));

export interface QueueProfile {
  id: number;
  name: string;
  description: string;
  /** Most important first; labels compared without regard to case. */
  entries: ProfileEntry[];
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

export const NO_CHOICE: QueueChoice = { profiles: [], teamProfileId: null, picks: {} };

/** What placed an item: shown next to it, so the order explains itself. */
export interface RankWhy {
  /** The board Priority it took, or null. */
  priority: string | null;
  /** The profile entry it matched, as the profile spells it ("PR review" for that entry), or null. */
  label: string | null;
  /** The entry it matched is the review entry. */
  review: boolean;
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

/**
 * The entries that order the queue: the person's own profile first, then the
 * team's, each once, where it first comes. An entry hard in either is hard:
 * the team focus's limits hold for everyone, a person's for them.
 */
export function rankingEntries(team: QueueProfile | null, mine: QueueProfile | null): ProfileEntry[] {
  const out: ProfileEntry[] = [];
  const at = new Map<string, number>();
  for (const e of [...(mine?.entries ?? []), ...(team?.entries ?? [])]) {
    const k = entryKey(e);
    const i = at.get(k);
    if (i === undefined) {
      at.set(k, out.length);
      out.push({ ...e });
    } else if (e.hard) (out[i] as ProfileEntry).hard = true;
  }
  return out;
}

export interface RankInput {
  priority: string | null;
  priorityRank: number | null;
  labels: string[];
  /** A PR ready for the person's review: it matches the review entry. */
  review?: boolean;
  since: string;
}

const matches = (e: ProfileEntry, item: RankInput, has: Set<string>) =>
  isReviewEntry(e) ? !!item.review : has.has(e.label.toLowerCase());

/** Whether the hard entries let `item` show: all show when there are none. */
export function withinLimits(item: RankInput, entries: ProfileEntry[]): boolean {
  const hard = entries.filter((e) => e.hard);
  if (!hard.length) return true;
  const has = new Set(item.labels.map((l) => l.toLowerCase()));
  return hard.some((e) => matches(e, item, has));
}

export function rank(item: RankInput, entries: ProfileEntry[]): Ranked {
  const has = new Set(item.labels.map((l) => l.toLowerCase()));
  const i = entries.findIndex((e) => matches(e, item, has));
  const e = i < 0 ? null : (entries[i] as ProfileEntry);
  return {
    // A Priority the option list doesn't know (renamed, removed) comes after the known ones.
    priorityRank: item.priority ? (item.priorityRank ?? UNKNOWN_PRIORITY) : null,
    labelIndex: i < 0 ? null : i,
    why: {
      priority: item.priority ?? null,
      label: e ? entryName(e) : null,
      review: !!e && isReviewEntry(e),
      since: item.since,
    },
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

/**
 * A PR's rank input: the best Priority of the issues it is for, their labels
 * with its own. `review`: it is ready for the person's review.
 */
export function prRankInput(
  pr: { labels: string[]; closesIssues: number[]; refsIssues?: number[]; createdAt: string | null; updatedAt: string },
  issues: Map<number, LinkedIssue>,
  review = false,
): RankInput {
  const its = linkedIssues(pr);
  const linked = its.map((n) => issues.get(n)).filter((i): i is LinkedIssue => !!i?.priority);
  const best = linked.sort((a, b) => nullsLast(a.priorityRank, b.priorityRank))[0];
  const labels = [...pr.labels, ...its.flatMap((n) => issues.get(n)?.labels ?? [])];
  return {
    priority: best?.priority ?? null,
    priorityRank: best?.priorityRank ?? null,
    labels,
    review,
    since: pr.createdAt ?? pr.updatedAt,
  };
}

export interface Sorted<T> {
  /** In queue order, each with what placed it. */
  items: { item: T; why: RankWhy }[];
  /** How many the hard entries left out. */
  limited: number;
}

/**
 * Sorts items by their rank, keeping each one's reason; the ones the hard
 * entries leave out are only counted. `chosen`: items the limits never
 * leave out (an issue someone claimed: they chose it).
 */
export function sortRanked<T>(
  items: T[],
  input: (t: T) => RankInput,
  entries: ProfileEntry[],
  chosen: (t: T) => boolean = () => false,
): Sorted<T> {
  const all = items.map((item) => ({ item, input: input(item) }));
  const kept = all.filter((x) => chosen(x.item) || withinLimits(x.input, entries));
  return {
    items: kept
      .map(({ item, input }) => ({ item, ranked: rank(input, entries) }))
      .sort((a, b) => compareRanked(a.ranked, b.ranked))
      .map(({ item, ranked }) => ({ item, why: ranked.why })),
    limited: all.length - kept.length,
  };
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
 * without regard to case: two people's own labels never share a label (the
 * review entry is not a label: anyone may have it). With `others` in name
 * order, the first holder is named (the server and the page agree on it,
 * even for overlaps from before the rule).
 */
export function overlapsOf(
  labels: string[],
  owner: string,
  others: { owner?: string | null; entries: ProfileEntry[] }[],
): LabelOverlap[] {
  const held = new Map<string, LabelOverlap>();
  for (const p of others) {
    if (!p.owner || p.owner === owner) continue;
    for (const label of labelsOf(p.entries)) {
      const k = label.toLowerCase();
      if (!held.has(k)) held.set(k, { label, owner: p.owner });
    }
  }
  return labels.flatMap((l) => held.get(l.toLowerCase()) ?? []);
}
