// The Showcase (#146, docs/showcase.md): what is coming in the next release
// and what each release brought, in words a user reads. Pure, like
// ./releases.ts, which it builds on: the releases and their merged PRs, the
// entries the community managers wrote and the PRs they hid or showed in,
// the page's model out (src/http/pages.ts reads them).
//
// An entry tells of one or more merged PRs and shows under the release of
// its newest: a feature that took three PRs reads as one line, in the
// release that finished it. A PR in no entry waits under To write, for the
// editors; one whose title's type is internal (CI, tests, docs…) is left
// out unless an editor shows it, and an editor can hide any other. A held
// entry (a security fix) shows to the readers only once its release is out.

import { COMMUNITY_ROLE, isPlanner } from '../access/access.js';
import type { ReleasePr, ReleasesModel } from './releases.js';

export const KINDS = ['new', 'improved', 'fixed'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_TITLES: Record<Kind, string> = { new: 'New', improved: 'Improved', fixed: 'Fixed' };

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

/** A PR title's type: `fix(render): …` → `fix`; none when it doesn't follow `type(area): summary`. */
export function typeOf(title: string): string | null {
  const m = /^\s*([a-z]+)(?:\([^)]*\))?!?:/i.exec(title);
  return m ? m[1].toLowerCase() : null;
}

/** Whether a PR's title says it is internal: no user notices it. */
export const isInternal = (title: string) => INTERNAL_TYPES.includes(typeOf(title) ?? '');

/** The kind an entry of these PRs starts with: a feature is New, a fix Fixed, the rest Improved. */
export function suggestedKind(titles: readonly string[]): Kind {
  const types = titles.map(typeOf);
  if (types.includes('feat')) return 'new';
  if (types.length && types.every((t) => t === 'fix')) return 'fixed';
  return 'improved';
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

export interface ShowcaseEntry extends Omit<EntryRow, 'prs'> {
  /** Its PRs merged in what the page read, the newest first. */
  prs: ReleasePr[];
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
  /** New, then Improved, then Fixed; in each, the newest merge first. */
  entries: ShowcaseEntry[];
  /** The editors': the PRs no entry tells of yet, the newest first. */
  toWrite: ReleasePr[];
  /** The editors': the PRs left out. */
  leftOut: LeftOutPr[];
  /** For a reader: how many PRs of it no entry tells of yet (none left out or held). */
  untold: number;
}

export interface ShowcaseModel {
  /** Whether the reader writes entries: a planner or a community manager. */
  canEdit: boolean;
  next: ShowcaseGroup;
  releases: ShowcaseGroup[];
  /** The older stable releases not read. */
  older: number;
}

interface Input {
  releases: ReleasesModel;
  entries: readonly EntryRow[];
  marks: ReadonlyMap<number, Mark>;
  canEdit: boolean;
}

// An entry's PRs come the newest first.
const newest = (e: ShowcaseEntry) => e.prs[0]?.mergedAt ?? '';

export function buildShowcase({ releases, entries, marks, canEdit }: Input): ShowcaseModel {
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
    entriesIn[at].push({ ...e, prs });
  }
  const shown = groups.map((g, i): ShowcaseGroup => {
    const toWrite: ReleasePr[] = [];
    const leftOut: LeftOutPr[] = [];
    for (const p of g.prs) {
      if (told.has(p.number)) continue;
      const mark = marks.get(p.number);
      if (mark === 'hidden') leftOut.push({ ...p, why: 'hidden' });
      else if (mark !== 'shown' && isInternal(p.title)) leftOut.push({ ...p, why: 'internal' });
      else toWrite.push(p);
    }
    const order = (e: ShowcaseEntry) => KINDS.indexOf(e.kind);
    return {
      tag: g.tag,
      name: g.name,
      url: g.url,
      publishedAt: g.publishedAt,
      entries: entriesIn[i].sort((a, b) => order(a) - order(b) || newest(b).localeCompare(newest(a))),
      toWrite: canEdit ? toWrite : [],
      leftOut: canEdit ? leftOut : [],
      untold: toWrite.length,
    };
  });
  return { canEdit, next: shown[0], releases: shown.slice(1), older: releases.older };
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
          return `- **${e.title.trim()}**${blurb ? `: ${blurb}` : ''}`;
        })
        .join('\n'),
    );
  }
  if (parts.length === 1) parts.push('Nothing written yet.');
  return `${parts.join('\n\n')}\n`;
}

export interface EntryDraft {
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  prs: number[];
}

/** An entry from a request's body, checked; a string says what is wrong. */
export function entryDraftOf(body: unknown): EntryDraft | string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!KINDS.includes(b.kind as Kind)) return `kind is one of ${KINDS.join(', ')}`;
  if (typeof b.title !== 'string' || !b.title.trim()) return 'an entry has a title';
  if (b.title.trim().length > TITLE_MAX) return `the title is longer than ${TITLE_MAX} characters`;
  const blurb = b.blurb ?? '';
  if (typeof blurb !== 'string') return 'the blurb is text';
  if (blurb.trim().length > BLURB_MAX) return `the blurb is longer than ${BLURB_MAX} characters`;
  if (b.held !== undefined && typeof b.held !== 'boolean') return 'held is true or false';
  if (!Array.isArray(b.prs) || !b.prs.length) return 'an entry tells of at least one PR';
  if (b.prs.length > PRS_MAX) return `an entry tells of ${PRS_MAX} PRs at most`;
  if (!b.prs.every((n) => Number.isSafeInteger(n) && (n as number) > 0)) return 'prs are PR numbers';
  return {
    kind: b.kind as Kind,
    title: b.title.trim(),
    blurb: blurb.trim(),
    held: b.held === true,
    prs: [...new Set(b.prs as number[])],
  };
}

/** Whether these roles write the Showcase: a planner or a community manager. */
export const canEditShowcase = (roles: readonly string[] | undefined) =>
  isPlanner(roles) || !!roles?.includes(COMMUNITY_ROLE);
