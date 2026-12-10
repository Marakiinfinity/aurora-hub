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

import { COMMUNITY_ROLE, isPlanner } from '../access/access.js';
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
  if (text.length <= AUTO_BLURB_MAX) return text;
  const cut = text.slice(0, AUTO_BLURB_MAX);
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
  /**
   * Its PRs merged before what the page read (an older release's): kept
   * when it is edited or folded, as the page can't show them.
   */
  olderPrs: number[];
  /** Who last wrote it, and when; null for an auto entry. */
  updatedBy: string | null;
  updatedAt: string | null;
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
  /** New, then Improved, then Fixed; in each, the newest merge first. Written and auto alike. */
  entries: ShowcaseEntry[];
  /** The editors': the PRs left out. */
  leftOut: LeftOutPr[];
}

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

export type RoadmapStatus = 'planned' | 'in-progress' | 'dropped';

export interface RoadmapItem extends Omit<RoadmapRow, 'addedAt'> {
  /** `dropped`: its issue closed (or is gone) with no PR merged for it: the editors' alone, to take off or keep. */
  status: RoadmapStatus;
  url: string | null;
}

export interface ShowcaseModel {
  /** Whether the reader writes entries: a planner or a community manager. */
  canEdit: boolean;
  /** What is planned, not promised: by section, then the first picked first. */
  roadmap: RoadmapItem[];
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
  canEdit: boolean;
  /** The roadmap as kept; none by default. */
  roadmap?: readonly RoadmapRow[];
  /** Its issues, by number; one missing is gone. */
  issues?: ReadonlyMap<number, RoadmapIssue>;
  /** The roadmap issues a merged PR names (`Closes` or `Refs`), whenever it merged: shipped, off the roadmap. */
  shipped?: ReadonlySet<number>;
  /** The issues each PR read names (`Closes` or `Refs`). */
  names?: ReadonlyMap<number, readonly number[]>;
}

// An entry's PRs come the newest first.
const newest = (e: ShowcaseEntry) => e.prs[0]?.mergedAt ?? '';

export function buildShowcase({
  releases,
  entries,
  marks,
  bodies,
  canEdit,
  roadmap = [],
  issues = new Map(),
  shipped = new Set(),
  names = new Map(),
}: Input): ShowcaseModel {
  const order = (k: Kind) => KINDS.indexOf(k);
  const picked = [...roadmap].sort((a, b) => order(a.kind) - order(b.kind) || a.addedAt.localeCompare(b.addedAt));
  const groups = [
    { tag: null, name: null, url: null, publishedAt: null, prs: releases.unreleased.prs },
    ...releases.releases.map((r) => ({ tag: r.tag, name: r.name, url: r.url, publishedAt: r.publishedAt, prs: r.prs })),
  ];
  const byNumber = new Map(groups.flatMap((g) => g.prs.map((p) => [p.number, p] as const)));
  const groupOf = new Map(groups.flatMap((g, i) => g.prs.map((p) => [p.number, i] as const)));
  const told = new Set<number>();
  const entriesIn = groups.map((): ShowcaseEntry[] => []);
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
    if (e.held && at === 0 && !canEdit) continue;
    const read = new Set(prs.map((p) => p.number));
    entriesIn[at].push({ ...e, auto: false, prs, roadmap: null, olderPrs: e.prs.filter((n) => !read.has(n)) });
  }
  // A roadmap item shipped: the PRs naming its issue, no entry telling of them, read as one entry in its
  // words, under the release of the newest. Its type doesn't leave a PR out (it was picked); a hide does.
  const fromRoadmap = new Map<number, ReleasePr[]>();
  for (const p of byNumber.values()) {
    if (told.has(p.number) || marks.get(p.number) === 'hidden') continue;
    const named = names.get(p.number) ?? [];
    const item = picked.find((r) => named.includes(r.issue));
    if (item) fromRoadmap.set(item.issue, [...(fromRoadmap.get(item.issue) ?? []), p]);
  }
  for (const r of picked) {
    const prs = (fromRoadmap.get(r.issue) ?? []).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
    if (!prs.length) continue;
    for (const p of prs) told.add(p.number);
    entriesIn[groupOf.get(prs[0].number) as number].push({
      id: null,
      auto: true,
      kind: r.kind,
      title: r.title,
      blurb: r.blurb,
      held: false,
      prs,
      roadmap: r.issue,
      olderPrs: [],
      updatedBy: r.updatedBy,
      updatedAt: r.updatedAt,
    });
  }
  const shown = groups.map((g, i): ShowcaseGroup => {
    const leftOut: LeftOutPr[] = [];
    for (const p of g.prs) {
      if (told.has(p.number)) continue;
      const mark = marks.get(p.number);
      if (mark === 'hidden') leftOut.push({ ...p, why: 'hidden' });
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
          olderPrs: [],
          updatedBy: null,
          updatedAt: null,
        });
    }
    return {
      tag: g.tag,
      name: g.name,
      url: g.url,
      publishedAt: g.publishedAt,
      entries: entriesIn[i].sort((a, b) => order(a.kind) - order(b.kind) || newest(b).localeCompare(newest(a))),
      leftOut: canEdit ? leftOut : [],
    };
  });
  const onRoadmap = picked.flatMap((r): RoadmapItem[] => {
    if (shipped.has(r.issue)) return [];
    const issue = issues.get(r.issue);
    const status: RoadmapStatus =
      !issue || issue.state === 'closed'
        ? 'dropped'
        : issue.boardStatus?.toLowerCase() === 'in progress'
          ? 'in-progress'
          : 'planned';
    if (status === 'dropped' && !canEdit) return [];
    const { addedAt: _, ...item } = r;
    return [{ ...item, status, url: issue?.url ?? null }];
  });
  return { canEdit, roadmap: onRoadmap, next: shown[0], releases: shown.slice(1), older: releases.older };
}

/**
 * A release's changelog, ready to post: its entries by kind, a held one of
 * the next release left out (it isn't out yet). Plain Markdown, the text as
 * written.
 */
export function showcaseMarkdown(g: ShowcaseGroup): string {
  const heading = g.tag ? `## ${g.name?.trim() || g.tag}` : '## Coming in the next release';
  const entries = g.entries.filter((e) => g.tag || !e.held);
  const parts = [heading];
  for (const kind of KINDS) {
    const of = entries.filter((e) => e.kind === kind);
    if (!of.length) continue;
    parts.push(
      `### ${KIND_TITLES[kind]}`,
      of
        .map((e) => {
          const blurb = e.blurb.trim().replace(/\s*\n\s*/g, ' ');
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

/** The roadmap as Markdown, ready to post: by section, planned, not promised; a dropped item left out. */
export function roadmapMarkdown(items: readonly RoadmapItem[]): string {
  const live = items.filter((r) => r.status !== 'dropped');
  const parts = ['## On the roadmap', '_Planned, not promised._'];
  for (const kind of KINDS) {
    const of = live.filter((r) => r.kind === kind);
    if (!of.length) continue;
    parts.push(
      `### ${KIND_TITLES[kind]}`,
      of
        .map((r) => {
          const blurb = r.blurb.trim().replace(/\s*\n\s*/g, ' ');
          return `- **${r.title.trim()}**${blurb ? `: ${blurb}` : ''}${r.status === 'in-progress' ? ' (in progress)' : ''}`;
        })
        .join('\n'),
    );
  }
  if (!live.length) parts.push('Nothing on it yet.');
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

export type RoadmapDraft = Pick<EntryDraft, 'kind' | 'title' | 'blurb'>;

/** A roadmap item from a request's body, checked: its words, as an entry's; a string says what is wrong. */
export function roadmapDraftOf(body: unknown): RoadmapDraft | string {
  const d = entryDraftOf({ ...((body ?? {}) as object), prs: [1], held: false, replaces: [] });
  return typeof d === 'string' ? d : { kind: d.kind, title: d.title, blurb: d.blurb };
}

/** Whether these roles write the Showcase: a planner or a community manager. */
export const canEditShowcase = (roles: readonly string[] | undefined) =>
  isPlanner(roles) || !!roles?.includes(COMMUNITY_ROLE);
