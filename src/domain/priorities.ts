// The order of your work, as the planners steer it. Three keys, in this
// order:
//   1. the board's Priority field (Urgent, High, Medium, Low; then none);
//   2. the entries: the team's Focus (up to three labels, milestones or
//      epics, in order) then the person's Areas (labels they own, in order,
//      then the epics they own, in order);
//      with "reviews before new work", the PRs ready for their review come
//      first of all. An item takes the place of its best entry (none: after
//      every entry);
//   3. how long it has waited, the longest first.
// With "Focus only", the Focus's entries also limit: only the items matching
// one of them show (and, with reviews first, the PRs to review). My queue
// counts the others, so its list doesn't shrink without a word.
// A Focus is time-boxed: once its end date passes, or the milestone it runs
// until closes, it orders nothing more until a planner renews it (the
// Control room asks). It can follow the oldest open milestone instead.
// A PR is not on the board: it takes the best Priority among the issues it
// closes or refers to, and their labels, milestones and epics with its own.
// Pure, for the tests.

import { linkedIssues } from './issue-refs.js';

/** One of the Focus's items: a label, a milestone or an epic (their numbers). */
export type FocusItem = { label: string } | { milestone: number } | { epic: number };

/**
 * One step of the order: a Focus item or an Area's label, or the PRs ready
 * for a review. `hard`: only items matching a hard entry show. `name`: how
 * a milestone or an epic reads (its title), for the reason shown.
 */
export type ProfileEntry = (FocusItem | { review: true }) & { hard: boolean; name?: string };

export const isReviewEntry = (e: ProfileEntry): e is { review: true; hard: boolean } => 'review' in e;
const isLabel = (e: ProfileEntry): e is { label: string; hard: boolean } => 'label' in e;

/** What the page and the reasons call the review entry. */
export const REVIEW_NAME = 'PR review';

/** The entry as read: its label, its milestone's or epic's name, or "PR review". */
export const entryName = (e: ProfileEntry) =>
  isReviewEntry(e)
    ? REVIEW_NAME
    : isLabel(e)
      ? e.label
      : (e.name ?? ('milestone' in e ? `milestone ${e.milestone}` : `epic #${e.epic}`));

/** Two entries are the same when this is: the review entry, a label without regard to case, a milestone or an epic. */
const entryKey = (e: ProfileEntry) =>
  isReviewEntry(e)
    ? ' review'
    : isLabel(e)
      ? `#${e.label.toLowerCase()}`
      : 'milestone' in e
        ? `m${e.milestone}`
        : `e${e.epic}`;

/** The most items a Focus has. */
export const MAX_FOCUS = 3;

/** What the team pushes for: set by a planner, time-boxed. */
export interface Focus {
  /** In order, at most MAX_FOCUS; with `follow`, none: the oldest open milestone stands in. */
  items: FocusItem[];
  /** Follow the oldest open milestone, in place of the items. */
  follow: boolean;
  /** Focus only: the items limit what shows. Otherwise Focus first: they only order. */
  only: boolean;
  /** When it ends (an ISO time), or null. */
  endsAt: string | null;
  /** The milestone it runs until: it ends once that closes. */
  untilMilestone: number | null;
  setBy: string;
  setAt: string;
}

/**
 * An issue or PR the planners highlight: it goes to the top of its Priority
 * (`compareRanked`), for everyone (`for` empty) or only the people it names
 * (lower-case logins). Nothing is written to GitHub.
 */
export interface Highlight {
  number: number;
  note: string | null;
  for: string[];
  setBy: string;
  setAt: string;
}

/** A highlight's note, at most. */
export const MAX_HIGHLIGHT_NOTE = 200;

/** The highlights `login` gets, by number: those for everyone, and those naming them. */
export function highlightsFor(
  login: string,
  p: Pick<TeamPriorities, 'highlights'> | undefined,
): Map<number, Highlight> {
  const me = login.toLowerCase();
  return new Map((p?.highlights ?? []).filter((h) => !h.for.length || h.for.includes(me)).map((h) => [h.number, h]));
}

/** The highlights for everyone, by number: what orders a list that is nobody's own (a preview). */
export const highlightsForAll = (p: Pick<TeamPriorities, 'highlights'> | undefined) =>
  new Map((p?.highlights ?? []).filter((h) => !h.for.length).map((h) => [h.number, h]));

/** The rank input's highlight, from what the person gets: none when it isn't highlighted for them. */
export const highlightOf = (lit: ReadonlyMap<number, Highlight>, n: number): RankInput['highlight'] => {
  const h = lit.get(n);
  return h ? { note: h.note, personal: h.for.length > 0 } : undefined;
};

/** The planners' steering: the Focus, reviews before new work, each person's Areas. */
export interface TeamPriorities {
  focus: Focus | null;
  /** The PRs ready for someone's review come before their new work. */
  reviewsFirst: boolean;
  /**
   * Devs are offered the open issues of their Areas, in Up next, to claim
   * (src/access/access.ts `areaOpenIn`). Absent or false: their Areas only
   * order their queue.
   */
  devOffers?: boolean;
  /**
   * Who reviews PRs, by lower-case login, each with the contributors (lower
   * case) they are the reviewer of record for (src/domain/priorities.ts
   * `reviewRoute`). Absent or empty: everyone gets PRs to review.
   */
  reviewers?: Record<string, string[]>;
  /**
   * Each reviewer's weekly review duty, by lower-case login (`ReviewDuty`,
   * `reviewWeek`). Absent: the team's order, as before.
   */
  reviewDuty?: Record<string, ReviewDuty>;
  /** The issues and PRs highlighted, in no order. Absent or empty: every order as before. */
  highlights?: Highlight[];
  /** Each person's Areas, by lower-case login: labels they own, in order. */
  areas: Record<string, string[]>;
  /**
   * The epics each person's Areas own too, by lower-case login, in order:
   * an issue under one is in their Areas, as a label of theirs makes it.
   * Absent or empty: their Areas are their labels alone.
   */
  areaEpics?: Record<string, number[]>;
}

export const NO_PRIORITIES: TeamPriorities = {
  focus: null,
  reviewsFirst: false,
  devOffers: false,
  reviewers: {},
  reviewDuty: {},
  highlights: [],
  areas: {},
  areaEpics: {},
};

/** A milestone as the Focus reads it. */
export interface FocusMilestone {
  number: number;
  title: string;
  state: 'open' | 'closed';
}

/** The oldest open milestone (the first created: the lowest number), or null. */
export function currentMilestone(milestones: readonly FocusMilestone[]): FocusMilestone | null {
  return milestones.filter((m) => m.state === 'open').sort((a, b) => a.number - b.number)[0] ?? null;
}

/** Why a Focus orders nothing: its date passed, or its milestone shipped; null while it holds. */
export function focusEnded(
  focus: Focus,
  milestones: readonly FocusMilestone[],
  now: string,
): { why: 'date'; at: string } | { why: 'milestone'; milestone: number } | null {
  if (focus.endsAt && focus.endsAt <= now) return { why: 'date', at: focus.endsAt };
  if (focus.untilMilestone !== null) {
    const m = milestones.find((x) => x.number === focus.untilMilestone);
    // A milestone gone from the list was closed or deleted: shipped, for the Focus.
    if (!m || m.state === 'closed') return { why: 'milestone', milestone: focus.untilMilestone };
  }
  return null;
}

/**
 * The Focus's items in force at `now`: none once it ended; the oldest open
 * milestone when it follows one.
 */
export function focusItems(focus: Focus | null, milestones: readonly FocusMilestone[], now: string): FocusItem[] {
  if (!focus || focusEnded(focus, milestones, now)) return [];
  if (!focus.follow) return focus.items;
  const m = currentMilestone(milestones);
  return m ? [{ milestone: m.number }] : [];
}

/** What placed an item: shown next to it, so the order explains itself. */
export interface RankWhy {
  /** The board Priority it took, or null. */
  priority: string | null;
  /** The Focus item or area it matched, as it reads ("PR review" for reviews first), or null. */
  label: string | null;
  /** The entry it matched is the review entry. */
  review: boolean;
  /** Since when it has waited. */
  since: string;
  /** Highlighted by the planners for this person: its note, and whether it names them (not for everyone). */
  highlight?: { note: string | null; personal: boolean };
}

export interface Ranked {
  priorityRank: number | null;
  /** Highlighted: first of its Priority. */
  highlighted: boolean;
  labelIndex: number | null;
  why: RankWhy;
}

/** Someone's Areas: their labels, in order. */
export const areasOf = (p: TeamPriorities, login: string): string[] =>
  Object.hasOwn(p.areas, login.toLowerCase()) ? (p.areas[login.toLowerCase()] as string[]) : [];

/** The epics someone's Areas own, in order: none when they have none. */
export const areaEpicsOf = (p: TeamPriorities, login: string): number[] =>
  p.areaEpics && Object.hasOwn(p.areaEpics, login.toLowerCase()) ? (p.areaEpics[login.toLowerCase()] as number[]) : [];

/**
 * The entries that order someone's work: the PRs to review first with
 * reviews first, then the Focus in force, then their Areas (their labels,
 * then their epics); each once, where it first comes. With Focus only, the
 * review entry and the Focus's are limits. `names`: a milestone's or an
 * epic's title, for the reasons. `areaEpics`: the epics their Areas own,
 * matched as a Focus epic is.
 */
export function rankingEntries(
  focus: { items: FocusItem[]; only: boolean },
  reviewsFirst: boolean,
  areas: readonly string[],
  names: (item: FocusItem) => string | undefined = () => undefined,
  areaEpics: readonly number[] = [],
): ProfileEntry[] {
  const hard = focus.only && focus.items.length > 0;
  const all: ProfileEntry[] = [
    ...(reviewsFirst ? [{ review: true as const, hard }] : []),
    ...focus.items.map((item) => {
      const name = names(item);
      return { ...item, hard, ...(name ? { name } : {}) };
    }),
    ...areas.map((label) => ({ label, hard: false })),
    ...areaEpics.map((epic) => {
      const name = names({ epic });
      return { epic, hard: false, ...(name ? { name } : {}) };
    }),
  ];
  const out: ProfileEntry[] = [];
  const at = new Map<string, number>();
  for (const e of all) {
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
  /** Its milestone, and a PR the milestones of its issues. */
  milestones?: number[];
  /** Its epic, and a PR the epics of its issues. */
  epics?: number[];
  /** A PR ready for the person's review: it matches the review entry. */
  review?: boolean;
  since: string;
  /** Highlighted for the person (`highlightOf`): it comes first of its Priority. */
  highlight?: { note: string | null; personal: boolean };
}

const matches = (e: ProfileEntry, item: RankInput, has: Set<string>) =>
  isReviewEntry(e)
    ? !!item.review
    : isLabel(e)
      ? has.has(e.label.toLowerCase())
      : 'milestone' in e
        ? !!item.milestones?.includes(e.milestone)
        : !!item.epics?.includes(e.epic);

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
    highlighted: !!item.highlight,
    labelIndex: i < 0 ? null : i,
    why: {
      priority: item.priority ?? null,
      label: e ? entryName(e) : null,
      review: !!e && isReviewEntry(e),
      since: item.since,
      ...(item.highlight ? { highlight: item.highlight } : {}),
    },
  };
}

const UNKNOWN_PRIORITY = 1000;

const nullsLast = (a: number | null, b: number | null) =>
  (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);

/** The order: the Priority, then highlighted first, then the Focus and Areas, then the longest waiting. */
export function compareRanked(a: Ranked, b: Ranked): number {
  return (
    nullsLast(a.priorityRank, b.priorityRank) ||
    Number(b.highlighted) - Number(a.highlighted) ||
    nullsLast(a.labelIndex, b.labelIndex) ||
    a.why.since.localeCompare(b.why.since)
  );
}

export interface LinkedIssue {
  number: number;
  priority: string | null;
  priorityRank: number | null;
  labels: string[];
  milestone?: number | null;
  epic?: number | null;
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
  const of = (k: 'milestone' | 'epic') =>
    its.flatMap((n) => {
      const v = issues.get(n)?.[k];
      return typeof v === 'number' ? [v] : [];
    });
  return {
    priority: best?.priority ?? null,
    priorityRank: best?.priorityRank ?? null,
    labels,
    milestones: of('milestone'),
    // An epic the PR is for directly counts too.
    epics: [...of('epic'), ...its],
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

/** An epic of someone's Areas that another person's Areas already have: a warning, not refused. */
export interface EpicOverlap {
  epic: number;
  /** Their lower-case login. */
  owner: string;
}

/**
 * The epics of `epics` that someone else's Areas have. With `areaEpics`'
 * logins in name order, the first holder is named, as overlapsOf does.
 */
export function epicOverlapsOf(epics: number[], owner: string, areaEpics: Record<string, number[]>): EpicOverlap[] {
  const held = new Map<number, EpicOverlap>();
  for (const [other, theirs] of Object.entries(areaEpics).sort(([a], [b]) => a.localeCompare(b))) {
    if (other === owner.toLowerCase()) continue;
    for (const epic of theirs) if (!held.has(epic)) held.set(epic, { epic, owner: other });
  }
  return epics.flatMap((e) => held.get(e) ?? []);
}

/** A label of someone's Areas that another person's Areas already have: a warning, not refused. */
export interface LabelOverlap {
  /** As the other person's Areas spell it. */
  label: string;
  /** Their lower-case login. */
  owner: string;
}

/**
 * The labels of `labels` that someone else's Areas have, compared without
 * regard to case. With `areas`' logins in name order, the first holder is
 * named (the server and the page agree on it).
 */
export function overlapsOf(labels: string[], owner: string, areas: Record<string, string[]>): LabelOverlap[] {
  const held = new Map<string, LabelOverlap>();
  for (const [other, theirs] of Object.entries(areas).sort(([a], [b]) => a.localeCompare(b))) {
    if (other === owner.toLowerCase()) continue;
    for (const label of theirs) {
      const k = label.toLowerCase();
      if (!held.has(k)) held.set(k, { label, owner: other });
    }
  }
  return labels.flatMap((l) => held.get(l.toLowerCase()) ?? []);
}

/** Days a contributor's PR waits for their reviewer of record alone, from when it was opened, before every reviewer gets it. */
export const RECORD_DAYS = 5;

/** A PR's reviewer of record, and until when it is theirs alone. */
export interface ReviewRecord {
  reviewer: string;
  until: string;
}

/**
 * Who is suggested a PR to review, once planners name reviewers: only a
 * reviewer; a PR whose author has a reviewer of record, only that reviewer
 * for RECORD_DAYS from `since` (when it was opened), then every
 * reviewer; any other PR, every reviewer. No reviewer named: everyone, as
 * before; nor any but the PR's author, who never reviews their own: everyone
 * too, or a lone reviewer's PRs would be suggested to nobody. `record`: the
 * PR's reviewer of record, when its author has one.
 * `capped`: the reviewers at their weekly cap (`reviewWeek`): a record of
 * theirs doesn't hold, the PR goes to every reviewer at once.
 */
export function reviewRoute(
  login: string,
  author: string | null,
  since: string | null,
  reviewers: Record<string, string[]> | undefined,
  now: Date,
  capped?: ReadonlySet<string>,
): { suggest: boolean; record: ReviewRecord | null } {
  const a = author?.toLowerCase();
  const named = Object.entries(reviewers ?? {}).filter(([r]) => r !== a);
  if (!named.length) return { suggest: true, record: null };
  const me = login.toLowerCase();
  const of = a ? named.find(([, cs]) => cs.includes(a))?.[0] : undefined;
  const from = Date.parse(since ?? '');
  const record = of
    ? {
        reviewer: of,
        until: new Date((Number.isNaN(from) ? now.getTime() : from) + RECORD_DAYS * 86_400_000).toISOString(),
      }
    : null;
  if (!named.some(([r]) => r === me)) return { suggest: false, record };
  // A reviewer of record at their weekly cap doesn't hold the PR: every reviewer gets it at once.
  if (!record || record.reviewer === me || capped?.has(record.reviewer)) return { suggest: true, record };
  return { suggest: Date.parse(record.until) <= now.getTime(), record };
}

/**
 * How many PRs a reviewer reviews a week, set by the planners in their side
 * panel: as many as they can (`most`), at least `count`, or up to `count`.
 */
export type ReviewDuty = { kind: 'most' } | { kind: 'atLeast' | 'upTo'; count: number };

/** The most a duty's count may be. */
export const MAX_DUTY = 100;

/** When the review week holding `now` began: the Monday before, 00:00 UTC (the Hub has no team time zone). */
export function weekStart(now: Date): Date {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  // getUTCDay: Sunday 0, Monday 1. Back to Monday.
  return new Date(day - ((now.getUTCDay() + 6) % 7) * 86_400_000);
}

/** A review posted, as the week counts it (src/widgets/work.ts `ReviewPosted`). */
export interface PostedReview {
  pr: number;
  author: string;
  at: string;
  /** On their own PR: not counted. */
  own?: boolean;
}

/**
 * The PRs `login` reviewed in the week holding `now`: each PR once, however
 * many times they reviewed it; a re-review this week of one reviewed before
 * counts; a `## Review` on their own PR doesn't. `posted`: the latest review
 * per PR and author (src/widgets/work.ts `ReviewPosted`).
 */
export function reviewsThisWeek(login: string, posted: readonly PostedReview[], now: Date): number {
  return weekCounts(posted, now)[login.toLowerCase()] ?? 0;
}

/** `reviewsThisWeek` for everyone with a review this week, by lower-case login. */
export function weekCounts(posted: readonly PostedReview[], now: Date): Record<string, number> {
  const from = weekStart(now).getTime();
  const prs = new Map<string, Set<number>>();
  for (const r of posted) {
    if (r.own || Date.parse(r.at) < from) continue;
    const who = r.author.toLowerCase();
    prs.set(who, (prs.get(who) ?? new Set()).add(r.pr));
  }
  return Object.fromEntries([...prs].map(([who, set]) => [who, set.size]));
}

/** Where a reviewer's week stands against their duty. */
export interface ReviewWeek {
  duty: ReviewDuty;
  /** PRs reviewed this week (`reviewsThisWeek`). */
  done: number;
  /**
   * Their PRs to review come before their issues: always for `most`, until
   * the count is reached for `atLeast`; null, the team's "reviews before new
   * work" decides (`upTo`, and `atLeast` once reached).
   */
  first: boolean | null;
  /** `upTo`: how many more PRs may be suggested this week (0 at the cap); null, no cap. */
  left: number | null;
}

/** `duty` against the `done` PRs reviewed this week; null without a duty. */
export function reviewWeek(duty: ReviewDuty | undefined, done: number): ReviewWeek | null {
  if (!duty) return null;
  if (duty.kind === 'most') return { duty, done, first: true, left: null };
  if (duty.kind === 'atLeast') return { duty, done, first: done < duty.count ? true : null, left: null };
  return { duty, done, first: null, left: Math.max(0, duty.count - done) };
}

/** A duty as the history and the Team page say it: "as many as they can", "at least 20 a week". */
export function dutyText(duty: ReviewDuty): string {
  if (duty.kind === 'most') return 'as many as they can';
  return `${duty.kind === 'atLeast' ? 'at least' : 'up to'} ${duty.count} a week`;
}
