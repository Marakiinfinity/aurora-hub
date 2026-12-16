// The Showcase (#146, docs/showcase.md): what is coming in the next release
// and what each release brought, in words a user reads. Pure, like
// ./releases.ts, which it builds on: the releases and their merged PRs, the
// entries the community managers wrote and the PRs they hid or showed in,
// the page's model out (src/http/pages.ts reads them).
//
// Every merged PR has an entry: an auto one, made from its title and its
// description's "What it is for", until an editor writes it. A written entry
// tells of one or more PRs and shows under the release of its newest: a
// feature that took three PRs is folded into one line, in the release that
// finished it. A PR whose title's type is internal (CI, tests, docs…) is
// left out unless an editor shows it, and an editor can hide any other. A
// held entry (a security fix) shows to the readers only once its release is
// out.

import { COMMUNITY_ROLE, isPlanner, type Role } from '../access/access.js';
import { findSection, ownLines, prSections } from '../domain/pr-description.js';
import type { ReleasePr, ReleasesModel } from './releases.js';

/**
 * The sections of the Viewer's own release notes (its .github/release.yml,
 * by type label), in their order, with their titles: the Showcase reads as
 * they do (the owner's choice). Maintenance and docs are left out (below).
 */
export const KINDS = ['breaking', 'new', 'fixed', 'performance', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_TITLES: Record<Kind, string> = {
  breaking: '⚠️ Breaking changes',
  new: '✨ New features',
  fixed: '🐛 Fixes',
  performance: '⚡ Performance',
  other: 'Other changes',
};

export const TITLE_MAX = 120;
/** An editor's hint to redraft an auto entry with, at most (src/showcase/drafter.ts). */
export const HINT_MAX = 200;
/** A release plan's headline, at most: a line. */
export const HEADLINE_MAX = 120;
/** A release plan's highlights, at most. */
export const HIGHLIGHTS_MAX = 3;
export const BLURB_MAX = 1000;
/** The PRs one entry tells of, at most. */
export const PRS_MAX = 30;

/**
 * The PR title types a user doesn't notice (scripts/pr-conventions.mjs's
 * maintenance and docs types): left out unless shown by hand.
 */
export const INTERNAL_TYPES: readonly string[] = [
  'refactor',
  'test',
  'ci',
  'build',
  'chore',
  'docs',
  'revert',
  'style',
];

/**
 * The areas whose PRs only the developers notice, whatever their type
 * (`feat(tooling): …`: the scripts, the checks): left out unless shown (the
 * owner's choice).
 */
export const INTERNAL_AREAS: readonly string[] = ['tooling'];

const TITLE = /^\s*([a-z]+)(?:\(([^)]*)\))?(!)?:/i;

/** A PR title's type: `fix(render): …` → `fix`; none when it doesn't follow `type(area): summary`. */
export function typeOf(title: string): string | null {
  const m = TITLE.exec(title);
  return m ? m[1].toLowerCase() : null;
}

/** A PR title's areas: `feat(ui, chat): …` → `ui`, `chat`. */
export function areasOf(title: string): string[] {
  const m = TITLE.exec(title);
  return (m?.[2] ?? '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
}

/** GitHub's own revert title, `Revert "feat: …"`: a revert, as `revert:` is. */
const GITHUB_REVERT = /^\s*Revert\s+"/i;

/** Whether a PR's title says it is internal, by its type or its area: no user notices it. */
export const isInternal = (title: string) =>
  GITHUB_REVERT.test(title) ||
  INTERNAL_TYPES.includes(typeOf(title) ?? '') ||
  areasOf(title).some((a) => INTERNAL_AREAS.includes(a));

/** The kind a PR's title gives, as the Viewer's type labels sort it into its release notes. */
function kindOfTitle(title: string): Kind {
  if (TITLE.exec(title)?.[3]) return 'breaking';
  const t = typeOf(title);
  return t === 'feat' ? 'new' : t === 'fix' ? 'fixed' : t === 'perf' ? 'performance' : 'other';
}

/** The kind an entry of these PRs starts with: the first section, in the release notes' order, one of them is in. */
export function suggestedKind(titles: readonly string[]): Kind {
  const kinds = new Set(titles.map(kindOfTitle));
  return KINDS.find((k) => kinds.has(k)) ?? 'other';
}

/** An auto entry's title: the PR's, without its `type(area):`, its first letter a capital. */
export function autoTitle(prTitle: string): string {
  const t = prTitle.replace(/^\s*[a-z]+(?:\([^)]*\))?!?:\s*/i, '').trim() || prTitle.trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, TITLE_MAX);
}

/** The most an auto entry's blurb takes from its PR: a few sentences. */
export const AUTO_BLURB_MAX = 400;

/**
 * An auto entry's blurb: its PR description's "What it is for", which the
 * Viewer's template asks to be written from the user's point of view
 * (src/domain/pr-description.ts). Plain text: links keep their words,
 * images, HTML (every angle bracket) and the Markdown marks go; cut at a sentence past
 * AUTO_BLURB_MAX. Empty when the PR has no such section.
 */
export function autoBlurb(body: string | null | undefined): string {
  const sections = prSections(body);
  const key = findSection(sections, 'What it is for');
  if (key === null) return '';
  const text = withoutHtml(
    ownLines(sections.get(key) ?? '')
      .map((l) =>
        l
          .trim()
          .replace(/^(?:>\s*)+/, '')
          .replace(/^(?:[-*+]|\d+\.)\s+/, ''),
      )
      .join(' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|`)/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
  return cutAtSentence(text, AUTO_BLURB_MAX);
}

/** Text cut at the last sentence that ends within `max` characters, else at a word, with `…`. */
export function cutAtSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 0 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
}

/**
 * Text without HTML: tags removed until none is left (one pass leaves
 * `<<b>script>` a tag), then any angle bracket. No tag survives into a
 * changelog posted elsewhere.
 */
export function withoutHtml(text: string): string {
  let out = text;
  let before: string;
  do {
    before = out;
    // A tag starts with a letter, `/` or `!`: "1 < 2 and 3 > 2" is prose.
    out = out.replace(/<[a-z/!][^<>]*>/gi, '');
  } while (out !== before);
  return out.replace(/[<>]/g, '');
}

/** An entry as kept (src/showcase/store.ts). */
export interface EntryRow {
  id: number;
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  prs: number[];
  updatedBy: string;
  updatedAt: string;
}

export type Mark = 'hidden' | 'shown';

export interface ShowcaseEntry {
  /** Null for an auto entry: made from its PR, kept nowhere until an editor saves it. */
  id: number | null;
  /** Made from its PR (its title and "What it is for"), not written. */
  auto: boolean;
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  /** Its PRs merged in what the page read, the newest first. */
  prs: ReleasePr[];
  /** The roadmap issue it shipped, whose words it takes until an editor writes it; else null. */
  roadmap: number | null;
  /** Its PR, In the works while open, whose words it takes until an editor writes it; else null. */
  works: number | null;
  /** The Feature idea one of its PRs' issues came from; else null. */
  idea: IdeaLink | null;
  /**
   * Its PRs merged before what the page read (an older release's): kept
   * when it is edited or folded, as the page can't show them.
   */
  olderPrs: number[];
  /** Who last wrote it, and when; null for an auto entry. */
  updatedBy: string | null;
  updatedAt: string | null;
  /**
   * The editors': a shorter title and blurb drafted for an auto entry
   * (src/showcase/drafter.ts), to accept or edit. Null for the readers, a
   * written entry, or none drafted yet.
   */
  draft: AutoDraft | null;
  /** One of its release's highlights, as its accepted plan says (src/showcase/plan.ts). */
  highlight: boolean;
  /**
   * A highlight for the community managers (a planner's, a dev's or a
   * maintainer's), on an entry of the next release: theirs and the
   * highlighters' (null on a published one's, and for the other readers).
   */
  forCommunity: CommunityHighlight | null;
}

/**
 * A highlight on the Showcase, a planner's, a dev's or a maintainer's
 * (docs/showcase.md, "Manually highlighted"): what the community managers
 * are asked to write about.
 * Set by hand, unlike a plan's highlights, which Claude suggests.
 */
export interface CommunityHighlight {
  /** The number it is kept by: one of its entry's PRs, or its roadmap issue. */
  number: number;
  note: string;
  setBy: string;
  setAt: string;
  /** Who marked it written (an editor), and when: out of the To do, still shown; null while it waits. */
  writtenBy: string | null;
  writtenAt: string | null;
}

export interface AutoDraft {
  title: string;
  blurb: string;
  /** The hint an editor redrafted it with, and who; null for the timer's draft. */
  hint: string | null;
  by: string | null;
}

/** A PR an editor left out, or that its type leaves out. */
export interface LeftOutPr extends ReleasePr {
  why: 'hidden' | 'internal';
}

export interface ShowcaseGroup {
  /** Null for the next release: what merged since the latest. */
  tag: string | null;
  name: string | null;
  url: string | null;
  publishedAt: string | null;
  /**
   * By section; in each, the accepted plan's order, then the newest merge
   * first. Written and auto alike.
   */
  entries: ShowcaseEntry[];
  /** The editors': the PRs left out. */
  leftOut: LeftOutPr[];
  /**
   * Its plan's key in showcase_release_plans: its tag, or for the next
   * release `next@<the latest release's tag>`. A release published keeps
   * the plan made while it was the next one (`next@<the release before>`).
   */
  planKey: string;
  /** Its plan in use's headline: everyone's; none while it names an entry held since. */
  headline: string | null;
  /** Its plan in use's highlights, by one of their PRs, the most first. */
  highlights: number[];
  /** The editors': its plan, suggested and in use; null for the readers, or none. */
  plan: GroupPlan | null;
}

/** A release's plan as its editors read it. */
export interface GroupPlan extends StoredPlan {
  /** Its headline is kept from the readers: it names an entry held until released since it was used. */
  headlineHeld: boolean;
}

/**
 * A release plan (src/showcase/plan.ts): a headline, the entries a reader
 * should see first, an order by what users notice, and entries that are
 * one feature. An entry is named by one of its PRs: folded or written
 * meanwhile, it is still found.
 */
export interface ReleasePlan {
  headline: string;
  /** Entries by one of their PRs, HIGHLIGHTS_MAX at most. */
  highlights: number[];
  /** Entries by one of their PRs, the one users notice most first. */
  order: number[];
  /** Entries that are one feature, by one of their PRs, with the words of the entry they'd make. */
  folds: { entries: number[]; title: string; blurb: string }[];
}

/** What is kept of a release's plan (showcase_release_plans). */
export interface StoredPlan {
  suggestion: ReleasePlan | null;
  suggestedBy: string | null;
  suggestedAt: string | null;
  accepted: Pick<ReleasePlan, 'headline' | 'highlights' | 'order'> | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
}

/** The next release's plan key, after this release (none yet: ''). */
export const nextPlanKey = (after: string | null) => `next@${after ?? ''}`;

/** A roadmap item as kept (src/showcase/store.ts). */
export interface RoadmapRow {
  issue: number;
  kind: Kind;
  title: string;
  blurb: string;
  addedAt: string;
  updatedBy: string;
  updatedAt: string;
}

/** What the roadmap needs of an issue. */
export interface RoadmapIssue {
  state: 'open' | 'closed';
  /** Its board column: `In progress` says so on the roadmap. */
  boardStatus: string | null;
  /** Its address, when the reader's access shows the issue; else null (its words still show). */
  url: string | null;
}

export type RoadmapStatus = 'planned' | 'in-progress' | 'dropped' | 'shared';

export interface RoadmapItem extends Omit<RoadmapRow, 'addedAt' | 'issue'> {
  /** Its issue; null for a reader whose access doesn't show the issue: its words, not its number. */
  issue: number | null;
  /**
   * `dropped`: its issue closed (or is gone) with no PR merged for it;
   * `shared`: shipped by PRs another item's entry took (a PR naming both):
   * both the editors' alone, to take off or keep. A reader the issue is
   * hidden from reads `planned`: the board's Status is the issue's.
   */
  status: RoadmapStatus;
  url: string | null;
  /** A highlight for the community managers: theirs and the highlighters'; null for the other readers. */
  forCommunity: CommunityHighlight | null;
  /** The Feature idea its issue came from; else null. */
  idea: IdeaLink | null;
}

/** A Feature idea an issue came from (src/ideas): its page's anchor, its title and its score. */
export interface IdeaLink {
  id: number;
  title: string;
  /** Its votes, up less down. */
  score: number;
}

/** An In the works item as kept (src/showcase/store.ts). */
export interface WorksRow {
  pr: number;
  kind: Kind;
  title: string;
  blurb: string;
  addedAt: string;
  updatedBy: string;
  updatedAt: string;
}

/** What In the works needs of a PR. */
export interface WorksPr {
  state: 'open' | 'closed' | 'merged';
  /** Its address, when the reader's access shows the PR; else null (its words still show). */
  url: string | null;
}

export interface WorksItem extends Omit<WorksRow, 'addedAt' | 'pr'> {
  /** Its PR; null for a reader whose access doesn't show the PR: its words, not its number. */
  pr: number | null;
  /** `dropped`: its PR closed (or is gone) unmerged, the editors' alone, to take off or keep. */
  status: 'open' | 'dropped';
  url: string | null;
  idea: IdeaLink | null;
}

export interface ShowcaseModel {
  /** Whether the reader writes entries: a planner or a community manager. */
  canEdit: boolean;
  /** Whether the reader highlights entries for the community managers: a planner, a dev or a maintainer. */
  canHighlight: boolean;
  /** The editors': whether the Hub drafts entries, and so redrafts one with a hint. */
  drafting: boolean;
  /** What is planned, not promised: by section, then the first picked first. */
  roadmap: RoadmapItem[];
  /** Open PRs an editor picked, coming once they merge: by section, then the first picked first. */
  inTheWorks: WorksItem[];
  /** The editors' to-do (showcaseTodo); none for the readers. */
  todo: TodoItem[];
  next: ShowcaseGroup;
  releases: ShowcaseGroup[];
  /** The older stable releases not read. */
  older: number;
}

interface Input {
  releases: ReleasesModel;
  entries: readonly EntryRow[];
  marks: ReadonlyMap<number, Mark>;
  /** The PRs' descriptions, for the auto entries' blurbs; one not read gives none. */
  bodies: ReadonlyMap<number, string | null>;
  /** The drafts of the auto entries, by PR: shown to the editors alone. */
  drafts?: ReadonlyMap<number, AutoDraft>;
  canEdit: boolean;
  /** Whether the Hub drafts entries (a Claude API key). */
  drafting?: boolean;
  /** The releases' plans, by their key (ShowcaseGroup.planKey). */
  plans?: ReadonlyMap<string, StoredPlan>;
  /** The roadmap as kept; none by default. */
  roadmap?: readonly RoadmapRow[];
  /** Its issues, by number; one missing is gone. */
  issues?: ReadonlyMap<number, RoadmapIssue>;
  /** The roadmap issues a merged PR names (`Closes` or `Refs`), whenever it merged: shipped, off the roadmap. */
  shipped?: ReadonlySet<number>;
  /** The issues each PR read names (`Closes` or `Refs`). */
  names?: ReadonlyMap<number, readonly number[]>;
  /** The highlights for the community managers, as kept; none by default. */
  forCommunity?: readonly CommunityHighlight[];
  /** Whether the reader sets them: a planner, a dev or a maintainer. */
  canHighlight?: boolean;
  /** In the works as kept; none by default. */
  works?: readonly WorksRow[];
  /** Its PRs, by number; one missing is gone. */
  worksPrs?: ReadonlyMap<number, WorksPr>;
  /** The Feature ideas the issues came from, by issue. */
  ideas?: ReadonlyMap<number, IdeaLink>;
}

// An entry's PRs come the newest first.
const newest = (e: ShowcaseEntry) => e.prs[0]?.mergedAt ?? '';

export function buildShowcase({
  releases,
  entries,
  marks,
  bodies,
  drafts,
  canEdit,
  drafting = false,
  plans,
  roadmap = [],
  issues = new Map(),
  shipped = new Set(),
  names = new Map(),
  forCommunity = [],
  canHighlight = false,
  works = [],
  worksPrs = new Map(),
  ideas = new Map(),
}: Input): ShowcaseModel {
  // The Feature idea any of these issues came from, the first named first.
  const ideaOf = (issueNumbers: readonly number[]) =>
    issueNumbers.map((n) => ideas.get(n)).find((i): i is IdeaLink => !!i) ?? null;
  const ideaOfPrs = (prs: readonly number[]) => ideaOf(prs.flatMap((n) => names.get(n) ?? []));
  // The highlights, the editors' and the highlighters' alone: an entry's, by any of its PRs or its roadmap issue.
  const lit = new Map(canEdit || canHighlight ? forCommunity.map((h) => [h.number, h] as const) : []);
  const litOf = (numbers: readonly (number | null)[]) =>
    numbers
      .map((n) => (n === null ? undefined : lit.get(n)))
      .filter((h): h is CommunityHighlight => !!h)
      .sort((a, b) => b.setAt.localeCompare(a.setAt))[0] ?? null;
  const order = (k: Kind) => KINDS.indexOf(k);
  const picked = [...roadmap].sort((a, b) => order(a.kind) - order(b.kind) || a.addedAt.localeCompare(b.addedAt));
  const working = new Map(works.map((w) => [w.pr, w] as const));
  const groups = [
    { tag: null, name: null, url: null, publishedAt: null, prs: releases.unreleased.prs },
    ...releases.releases.map((r) => ({ tag: r.tag, name: r.name, url: r.url, publishedAt: r.publishedAt, prs: r.prs })),
  ];
  const byNumber = new Map(groups.flatMap((g) => g.prs.map((p) => [p.number, p] as const)));
  const groupOf = new Map(groups.flatMap((g, i) => g.prs.map((p) => [p.number, i] as const)));
  const told = new Set<number>();
  const entriesIn = groups.map((): ShowcaseEntry[] => []);
  // The PRs of each group's held entries, the readers' too, though they don't see them.
  const heldIn = groups.map(() => new Set<number>());
  for (const e of entries) {
    const prs = e.prs
      .map((n) => byNumber.get(n))
      .filter((p): p is ReleasePr => !!p)
      .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
    for (const n of e.prs) told.add(n);
    // Its PRs all merged before what was read: an older release's, not shown.
    if (!prs.length) continue;
    const at = groupOf.get(prs[0].number) as number;
    // Held until its release is out: the next one's is the editors' alone.
    if (e.held) for (const n of e.prs) heldIn[at]?.add(n);
    if (e.held && at === 0 && !canEdit) continue;
    const read = new Set(prs.map((p) => p.number));
    entriesIn[at].push({
      ...e,
      auto: false,
      prs,
      roadmap: null,
      works: null,
      idea: ideaOfPrs(e.prs),
      olderPrs: e.prs.filter((n) => !read.has(n)),
      draft: null,
      highlight: false,
      forCommunity: null,
    });
  }
  // A roadmap item shipped: the PRs naming its issue, no entry telling of them, read as one entry in its
  // words in each release they merged in (a release's notes stay as they were). Its type doesn't leave a
  // PR out (it was picked); a hide does. A PR naming two items goes to the first picked.
  const fromRoadmap = new Map<string, { item: RoadmapRow; at: number; prs: ReleasePr[] }>();
  const sharedOut = new Set<number>();
  for (const p of byNumber.values()) {
    if (told.has(p.number) || marks.get(p.number) === 'hidden') continue;
    const named = names.get(p.number) ?? [];
    const items = picked.filter((r) => named.includes(r.issue));
    if (!items.length) continue;
    const [item, ...others] = items;
    for (const o of others) sharedOut.add(o.issue);
    const at = groupOf.get(p.number) as number;
    const key = `${item.issue}@${at}`;
    const got = fromRoadmap.get(key) ?? { item, at, prs: [] };
    got.prs.push(p);
    fromRoadmap.set(key, got);
  }
  const gotEntry = new Set<number>();
  for (const { item: r, at, prs: all } of fromRoadmap.values()) {
    const prs = all.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
    gotEntry.add(r.issue);
    for (const p of prs) told.add(p.number);
    entriesIn[at].push({
      id: null,
      auto: true,
      kind: r.kind,
      title: r.title,
      blurb: r.blurb,
      held: false,
      prs,
      roadmap: r.issue,
      works: null,
      idea: ideaOf([r.issue]) ?? ideaOfPrs(prs.map((p) => p.number)),
      olderPrs: [],
      updatedBy: r.updatedBy,
      updatedAt: r.updatedAt,
      draft: null,
      highlight: false,
      forCommunity: null,
    });
  }
  const shown = groups.map((g, i): ShowcaseGroup => {
    const leftOut: LeftOutPr[] = [];
    for (const p of g.prs) {
      if (told.has(p.number)) continue;
      const mark = marks.get(p.number);
      // In the works until it merged: its words, whatever its type (it was picked); a hide still wins.
      const w = working.get(p.number);
      if (mark === 'hidden') leftOut.push({ ...p, why: 'hidden' });
      else if (w)
        entriesIn[i].push({
          id: null,
          auto: true,
          kind: w.kind,
          title: w.title,
          blurb: w.blurb,
          held: false,
          prs: [p],
          roadmap: null,
          works: p.number,
          idea: ideaOfPrs([p.number]),
          olderPrs: [],
          updatedBy: w.updatedBy,
          updatedAt: w.updatedAt,
          draft: null,
          highlight: false,
          forCommunity: null,
        });
      else if (mark !== 'shown' && isInternal(p.title)) leftOut.push({ ...p, why: 'internal' });
      else
        entriesIn[i].push({
          id: null,
          auto: true,
          kind: suggestedKind([p.title]),
          title: autoTitle(p.title),
          blurb: autoBlurb(bodies.get(p.number)),
          held: false,
          prs: [p],
          roadmap: null,
          works: null,
          idea: ideaOfPrs([p.number]),
          olderPrs: [],
          updatedBy: null,
          updatedAt: null,
          draft: (canEdit && drafts?.get(p.number)) || null,
          highlight: false,
          forCommunity: null,
        });
    }
    // The next release's plan is kept by the release it follows: published, the release takes it.
    const own = g.tag ?? nextPlanKey(groups[1]?.tag ?? null);
    const before = i > 0 ? (groups[i + 1]?.tag ?? (releases.older === 0 ? null : undefined)) : undefined;
    const taken = before !== undefined ? nextPlanKey(before) : null;
    const key = plans?.has(own) || !taken || !plans?.has(taken) ? own : taken;
    const stored = plans?.get(key) ?? null;
    // Where a plan names an entry, by any of its PRs: -1 when it doesn't.
    const named = (e: ShowcaseEntry, list: readonly number[]) => {
      const at = e.prs.map((p) => list.indexOf(p.number)).filter((x) => x >= 0);
      return at.length ? Math.min(...at) : -1;
    };
    // A plan in use applies only to the release it names entries of.
    const accepted =
      stored?.accepted && entriesIn[i].some((e) => named(e, stored.accepted?.order ?? []) >= 0)
        ? stored.accepted
        : null;
    // An entry held since the plan was used: its headline may tell of it, so it waits for the release too.
    const headlineHeld = !!accepted && g.tag === null && accepted.order.some((n) => heldIn[i]?.has(n));
    // The accepted order first, then what it doesn't name (merged since), the newest first.
    const rank = (e: ShowcaseEntry) => {
      const at = accepted ? named(e, accepted.order) : -1;
      return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    const section = (e: ShowcaseEntry) => KINDS.indexOf(e.kind);
    const shownEntries = entriesIn[i]
      .map((e) => ({
        ...e,
        highlight: !!accepted && named(e, accepted.highlights) >= 0,
        // A highlight lasts until its release is out: the next release's entries alone.
        forCommunity: g.tag === null ? litOf(highlightNumbers(e)) : null,
      }))
      .sort((a, b) => section(a) - section(b) || rank(a) - rank(b) || newest(b).localeCompare(newest(a)));
    return {
      tag: g.tag,
      name: g.name,
      url: g.url,
      publishedAt: g.publishedAt,
      entries: shownEntries,
      leftOut: canEdit ? leftOut : [],
      planKey: key,
      headline: headlineHeld ? null : accepted?.headline || null,
      highlights: accepted?.highlights ?? [],
      plan: canEdit && stored ? { ...stored, headlineHeld } : null,
    };
  });
  const onRoadmap = picked.flatMap((r): RoadmapItem[] => {
    const issue = issues.get(r.issue);
    // Shipped: off the roadmap, unless its PRs went to another item's entry, which the editors see.
    if (shipped.has(r.issue) && (gotEntry.has(r.issue) || !sharedOut.has(r.issue))) return [];
    const status: RoadmapStatus = shipped.has(r.issue)
      ? 'shared'
      : !issue || issue.state === 'closed'
        ? 'dropped'
        : issue.boardStatus?.toLowerCase() === 'in progress'
          ? 'in-progress'
          : 'planned';
    if ((status === 'dropped' || status === 'shared') && !canEdit) return [];
    const { addedAt: _, ...item } = r;
    // An issue the reader's access hides: its words, not its number nor its board column.
    const hidden = !canEdit && !issue?.url;
    return [
      {
        ...item,
        issue: hidden ? null : r.issue,
        status: hidden && status === 'in-progress' ? 'planned' : status,
        url: issue?.url ?? null,
        forCommunity: litOf([r.issue]),
        // The Ideas page names an idea's issue: none for an issue the reader's access hides.
        idea: hidden ? null : ideaOf([r.issue]),
      },
    ];
  });
  const inTheWorks = [...works]
    .sort((a, b) => order(a.kind) - order(b.kind) || a.addedAt.localeCompare(b.addedAt))
    .flatMap((w): WorksItem[] => {
      const pr = worksPrs.get(w.pr);
      // Merged: off the list, its entry in its release has these words.
      if (pr?.state === 'merged') return [];
      const status = pr?.state === 'open' ? 'open' : 'dropped';
      if (status === 'dropped' && !canEdit) return [];
      const { addedAt: _, ...item } = w;
      // A PR the reader's access hides: its words, not its number.
      const hidden = !canEdit && !pr?.url;
      // The Ideas page names an idea's issue: none for a PR the reader's access hides.
      return [
        { ...item, pr: hidden ? null : w.pr, status, url: pr?.url ?? null, idea: hidden ? null : ideaOfPrs([w.pr]) },
      ];
    });
  const draftsOn = canEdit && drafting;
  return {
    canEdit,
    canHighlight,
    drafting: draftsOn,
    roadmap: onRoadmap,
    inTheWorks,
    todo: canEdit ? showcaseTodo(shown[0], onRoadmap, draftsOn, inTheWorks) : [],
    next: shown[0],
    releases: shown.slice(1),
    older: releases.older,
  };
}

/** A next release this long with no plan in use asks for one. */
export const PLAN_AFTER = 5;

/**
 * What waits on the editors, on top of their Showcase (their home, #146):
 * `highlight`: an entry or a roadmap item a planner highlighted for the
 * community managers, to write about, until one marks it written or its
 * release is out; `draft`: an auto entry of the next release the Hub drafted words for, to
 * accept or edit; `words`: one with nothing a user reads (no draft, no
 * "What it is for"); `roadmap`: an item dropped or shared, to take off or
 * keep; `works`: an In the works item whose PR closed unmerged; `plan`: the next release, PLAN_AFTER entries or more, with no plan
 * in use (only while the Hub drafts: planning asks Claude).
 */
export type TodoItem =
  /**
   * An entry of the next release or a roadmap item a planner highlighted for
   * the community managers, to write about: `anchor` is its place on the page
   * (`entry-<id>`, `pr-<number>` or `roadmap-<issue>`), `number` its PR or issue.
   */
  | { kind: 'highlight'; anchor: string; number: number; title: string; note: string; setBy: string }
  | { kind: 'draft' | 'words'; pr: number; title: string }
  | { kind: 'roadmap'; issue: number; title: string; status: 'dropped' | 'shared' }
  | { kind: 'works'; pr: number; title: string }
  | { kind: 'plan'; entries: number };

/** The editors' to-do from what their Showcase shows: the next release and the roadmap. */
export function showcaseTodo(
  next: ShowcaseGroup,
  roadmap: readonly RoadmapItem[],
  drafting: boolean,
  inTheWorks: readonly WorksItem[] = [],
): TodoItem[] {
  const out: TodoItem[] = [];
  // The highlights first, the newest first: what they asked to be written about.
  const lit: { at: string; item: TodoItem }[] = [];
  // One marked written waits on no one.
  const ask = (h: CommunityHighlight, anchor: string, number: number, title: string) =>
    h.writtenBy === null &&
    lit.push({ at: h.setAt, item: { kind: 'highlight', anchor, number, title, note: h.note, setBy: h.setBy } });
  for (const r of roadmap)
    if (r.forCommunity && r.issue !== null) ask(r.forCommunity, `roadmap-${r.issue}`, r.issue, r.title);
  for (const e of next.entries) {
    const first = e.prs[0]?.number;
    if (!e.forCommunity || first === undefined) continue;
    ask(e.forCommunity, e.id !== null ? `entry-${e.id}` : `pr-${first}`, e.roadmap ?? first, e.draft?.title ?? e.title);
  }
  out.push(...lit.sort((a, b) => b.at.localeCompare(a.at)).map((l) => l.item));
  for (const e of next.entries) {
    // A roadmap or In the works entry has its item's words; a written one, the editors'.
    if (!e.auto || e.roadmap !== null || e.works !== null || !e.prs[0]) continue;
    if (e.draft) out.push({ kind: 'draft', pr: e.prs[0].number, title: e.draft.title });
    else if (!e.blurb.trim()) out.push({ kind: 'words', pr: e.prs[0].number, title: e.title });
  }
  for (const r of roadmap)
    if ((r.status === 'dropped' || r.status === 'shared') && r.issue !== null)
      out.push({ kind: 'roadmap', issue: r.issue, title: r.title, status: r.status });
  for (const w of inTheWorks)
    if (w.status === 'dropped' && w.pr !== null) out.push({ kind: 'works', pr: w.pr, title: w.title });
  if (drafting && next.entries.length >= PLAN_AFTER && !next.plan?.accepted)
    out.push({ kind: 'plan', entries: next.entries.length });
  return out;
}

/**
 * A release's changelog, ready to post: its entries by kind, a held one of
 * the next release left out (it isn't out yet). Plain Markdown, the text as
 * written. `titlesOnly`: a line per entry without its blurb, as the Viewer's
 * release notes on GitHub read.
 */
export function showcaseMarkdown(g: ShowcaseGroup, { titlesOnly = false }: { titlesOnly?: boolean } = {}): string {
  const heading = g.tag ? `## ${g.name?.trim() || g.tag}` : '## Coming in the next release';
  const entries = g.entries.filter((e) => g.tag || !e.held);
  const parts = [heading];
  // The accepted plan's headline, and its highlights first, as the page shows them.
  if (g.headline) parts.push(g.headline);
  // The most first, as the plan says.
  const rankOf = (e: ShowcaseEntry) =>
    Math.min(...e.prs.map((p) => g.highlights.indexOf(p.number)).filter((x) => x >= 0));
  const highlights = entries.filter((e) => e.highlight).sort((a, b) => rankOf(a) - rankOf(b));
  if (g.headline && highlights.length)
    parts.push('### ⭐ Highlights', highlights.map((e) => `- **${e.title.trim()}**`).join('\n'));
  for (const kind of KINDS) {
    const of = entries.filter((e) => e.kind === kind);
    if (!of.length) continue;
    parts.push(
      `### ${KIND_TITLES[kind]}`,
      of
        .map((e) => {
          const blurb = titlesOnly ? '' : e.blurb.trim().replace(/\s*\n\s*/g, ' ');
          // Its authors credited, as the Viewer's release notes do: every one of the PRs folded into it.
          const authors = [...new Set(e.prs.map((p) => p.author).filter((a): a is string => !!a))];
          const by = authors.length ? ` by ${authors.map((a) => `@${a}`).join(', ')}` : '';
          return `- **${e.title.trim()}**${blurb ? `: ${blurb}` : ''}${by}`;
        })
        .join('\n'),
    );
  }
  if (parts.length === 1) parts.push('Nothing written yet.');
  return `${parts.join('\n\n')}\n`;
}

/**
 * The roadmap as Markdown, ready to post: by section, planned, not promised; a dropped item left out.
 * `titlesOnly`: its titles alone, as the releases' copy.
 */
export function roadmapMarkdown(
  items: readonly RoadmapItem[],
  { titlesOnly = false }: { titlesOnly?: boolean } = {},
): string {
  const live = items.filter((r) => r.status !== 'dropped');
  const parts = ['## On the roadmap', '_Planned, not promised._'];
  for (const kind of KINDS) {
    const of = live.filter((r) => r.kind === kind);
    if (!of.length) continue;
    parts.push(
      `### ${KIND_TITLES[kind]}`,
      of
        .map((r) => {
          const blurb = titlesOnly ? '' : r.blurb.trim().replace(/\s*\n\s*/g, ' ');
          return `- **${r.title.trim()}**${blurb ? `: ${blurb}` : ''}${r.status === 'in-progress' ? ' (in progress)' : ''}`;
        })
        .join('\n'),
    );
  }
  if (!live.length) parts.push('Nothing on it yet.');
  return `${parts.join('\n\n')}\n`;
}

/**
 * In the works, ready to post: its open PRs' items by section, in their words, never a number.
 * `titlesOnly`: its titles alone, as the releases' copy.
 */
export function worksMarkdown(
  items: readonly WorksItem[],
  { titlesOnly = false }: { titlesOnly?: boolean } = {},
): string {
  const live = items.filter((w) => w.status === 'open');
  const parts = ['## In the works', '_Being built now: coming once it is done._'];
  for (const kind of KINDS) {
    const of = live.filter((w) => w.kind === kind);
    if (!of.length) continue;
    parts.push(
      `### ${KIND_TITLES[kind]}`,
      of
        .map((w) => {
          const blurb = titlesOnly ? '' : w.blurb.trim().replace(/\s*\n\s*/g, ' ');
          return `- **${w.title.trim()}**${blurb ? `: ${blurb}` : ''}`;
        })
        .join('\n'),
    );
  }
  if (!live.length) parts.push('Nothing in the works yet.');
  return `${parts.join('\n\n')}\n`;
}

export interface EntryDraft {
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  prs: number[];
  /** Written entries it folds together: deleted as it is saved, their PRs in it. */
  replaces: number[];
}

/** An entry from a request's body, checked; a string says what is wrong. */
export function entryDraftOf(body: unknown): EntryDraft | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!KINDS.includes(b.kind as Kind)) return `kind is one of ${KINDS.join(', ')}`;
  // One line: a title breaks no Markdown heading or list it is copied into.
  const title = typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : '';
  if (!title) return 'an entry has a title';
  if (title.length > TITLE_MAX) return `the title is longer than ${TITLE_MAX} characters`;
  const blurb = b.blurb ?? '';
  if (typeof blurb !== 'string') return 'the blurb is text';
  if (blurb.trim().length > BLURB_MAX) return `the blurb is longer than ${BLURB_MAX} characters`;
  if (b.held !== undefined && typeof b.held !== 'boolean') return 'held is true or false';
  if (!Array.isArray(b.prs) || !b.prs.length) return 'an entry tells of at least one PR';
  if (b.prs.length > PRS_MAX) return `an entry tells of ${PRS_MAX} PRs at most`;
  if (!b.prs.every((n) => Number.isSafeInteger(n) && (n as number) > 0)) return 'prs are PR numbers';
  const replaces = b.replaces ?? [];
  if (!Array.isArray(replaces) || replaces.length > PRS_MAX || !replaces.every((n) => Number.isSafeInteger(n) && n > 0))
    return 'replaces are entry ids';
  return {
    kind: b.kind as Kind,
    title,
    blurb: blurb.trim(),
    held: b.held === true,
    prs: [...new Set(b.prs as number[])],
    replaces: [...new Set(replaces as number[])],
  };
}

/** Drafts one batch accepts at most: more than a release's auto entries. */
export const ACCEPT_MAX = 200;

/**
 * The entries of a batch accept from a request's body, checked: each as an
 * entry, folding nothing, no PR in two of them; a string says what is wrong.
 */
export function acceptedDraftsOf(body: unknown): EntryDraft[] | string {
  const list = (body as { entries?: unknown } | null | undefined)?.entries;
  if (!Array.isArray(list) || !list.length) return 'entries is a list of drafts to accept';
  if (list.length > ACCEPT_MAX) return `a batch accepts ${ACCEPT_MAX} drafts at most`;
  const out: EntryDraft[] = [];
  const seen = new Set<number>();
  for (const [i, raw] of list.entries()) {
    const d = entryDraftOf({ ...((raw ?? {}) as object), replaces: [] });
    if (typeof d === 'string') return `entry ${i + 1}: ${d}`;
    const twice = d.prs.find((n) => seen.has(n));
    if (twice) return `#${twice} is in two entries`;
    for (const n of d.prs) seen.add(n);
    out.push(d);
  }
  return out;
}

export type RoadmapDraft = Pick<EntryDraft, 'kind' | 'title' | 'blurb'>;

/** A roadmap item from a request's body, checked: its words, as an entry's; a string says what is wrong. */
export function roadmapDraftOf(body: unknown): RoadmapDraft | string {
  const d = entryDraftOf({ ...((body ?? {}) as object), prs: [1], held: false, replaces: [] });
  return typeof d === 'string' ? d : { kind: d.kind, title: d.title, blurb: d.blurb };
}

/**
 * Whether these roles write the Showcase: a planner or a community manager.
 * Every other role reads it (the owner's choice); a dev and a maintainer
 * highlight too.
 */
export const canEditShowcase = (roles: readonly string[] | undefined) =>
  isPlanner(roles) || !!roles?.includes(COMMUNITY_ROLE);

/** The roles that highlight Showcase entries for the community managers (the owner's choice). */
export const HIGHLIGHT_ROLES: readonly Role[] = ['planner', 'dev', 'maintainer'];

/** Whether a person highlights Showcase entries for the community managers: a planner, a dev or a maintainer. */
export const canHighlightShowcase = (roles: readonly string[] | undefined) =>
  !!roles?.some((r) => (HIGHLIGHT_ROLES as readonly string[]).includes(r));

/** The numbers a highlight of this entry may be kept by: its roadmap issue, then its PRs read. */
export const highlightNumbers = (e: Pick<ShowcaseEntry, 'roadmap' | 'prs'>): number[] => [
  ...(e.roadmap !== null ? [e.roadmap] : []),
  ...e.prs.map((p) => p.number),
];

/**
 * What a highlighter may highlight by `number` (src/http/showcase.ts): an entry
 * of the next release (by one of its PRs, or its roadmap issue) or an item
 * on the roadmap, as the highlighter's Showcase shows them. Every number its
 * highlight may be kept by, so one replaces another and a removal takes them
 * all; null when `number` is neither.
 */
export function highlightTargets(model: Pick<ShowcaseModel, 'next' | 'roadmap'>, number: number): number[] | null {
  for (const e of model.next.entries) {
    const numbers = highlightNumbers(e);
    if (numbers.includes(number)) return numbers;
  }
  return model.roadmap.some((r) => r.issue === number) ? [number] : null;
}
