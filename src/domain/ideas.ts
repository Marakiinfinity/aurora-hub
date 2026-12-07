// The rules of the team's feature ideas (docs/ideas.md), pure: who may
// propose and vote, an idea's score, when it is approved, and the feature
// request issue the Hub opens for it.

/** The score an idea needs when the planners set none. */
export const DEFAULT_THRESHOLD = 3;
export const MAX_THRESHOLD = 50;
export const TITLE_MAX = 120;
export const BODY_MAX = 4000;

const TEAM_ROLES = ['planner', 'maintainer', 'dev', 'qa'];

/**
 * The team proposes and votes: a planner, maintainer, dev or QA, named so.
 * A contributor alone doesn't, nor anyone with no role (whom the work
 * engine takes for a dev): the votes open issues on GitHub.
 */
export function canVote(roles: readonly string[] | undefined): boolean {
  return !!roles?.some((r) => TEAM_ROLES.includes(r));
}

export interface Score {
  up: number;
  down: number;
  /** Up minus down: what the threshold is measured against. */
  net: number;
}

export function scoreOf(values: readonly number[]): Score {
  const up = values.filter((v) => v > 0).length;
  const down = values.filter((v) => v < 0).length;
  return { up, down, net: up - down };
}

/** Approved once its net score reaches the threshold. */
export const reaches = (s: Score, threshold: number) => s.net >= threshold;

/** A vote as the API takes it: up, down, or 0 to take it back. */
export function voteOf(v: unknown): 1 | -1 | 0 | null {
  return v === 1 || v === -1 || v === 0 ? v : null;
}

export function thresholdOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_THRESHOLD ? v : null;
}

export interface Draft {
  title: string;
  body: string;
  /** The repository's area labels it belongs to: at least one. */
  areas: string[];
}

/**
 * A title, description and areas as proposed: trimmed, the areas among
 * `allowed` (as the repository spells them), or what is wrong with them.
 */
export function draftOf(v: unknown, allowed: readonly string[]): Draft | string {
  const o = (v ?? {}) as { title?: unknown; body?: unknown; areas?: unknown };
  if (typeof o.title !== 'string' || !o.title.trim()) return 'an idea needs a title';
  if (o.body !== undefined && typeof o.body !== 'string') return 'the description must be text';
  const title = o.title.trim().replace(/\s+/g, ' ');
  const body = (o.body ?? '').trim();
  if (title.length > TITLE_MAX) return `the title is longer than ${TITLE_MAX} characters`;
  if (body.length > BODY_MAX) return `the description is longer than ${BODY_MAX} characters`;
  if (!Array.isArray(o.areas) || !o.areas.length || o.areas.some((a) => typeof a !== 'string'))
    return `pick at least one area: ${allowed.join(', ')}`;
  const areas: string[] = [];
  for (const a of o.areas as string[]) {
    const known = allowed.find((x) => x.toLowerCase() === a.trim().toLowerCase());
    if (!known) return `${a} is not an area: pick from ${allowed.join(', ')}`;
    if (!areas.includes(known)) areas.push(known);
  }
  return { title, body, areas };
}

/** Words too common to tell two ideas apart. */
const STOP = new Set(
  'a an and are as at be by for from in into is it its of on or the to with add allow better more new option support when'.split(
    ' ',
  ),
);

/** The words of a title that tell it apart: lower case, three letters or more, no common words. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u))
    if (w.length >= 3 && !STOP.has(w) && !out.includes(w)) out.push(w);
  return out;
}

/** The telling words two titles share, and how many the shorter has. */
function shared(a: string, b: string): { common: number; of: number } {
  const x = wordsOf(a);
  const y = wordsOf(b);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  const common = short.filter((w) =>
    long.some(
      (l) =>
        l === w || (w.length >= 5 && l.startsWith(w.slice(0, -1))) || (l.length >= 5 && w.startsWith(l.slice(0, -1))),
    ),
  ).length;
  return { common, of: short.length };
}

/** How alike two titles are: the share of the shorter one's telling words the other has (0 to 1). */
export function likeness(a: string, b: string): number {
  const { common, of } = shared(a, b);
  return of ? common / of : 0;
}

/**
 * Alike enough to show as a possible duplicate: half the shorter title's
 * telling words at least, and two of them (one for a one-word title), so
 * a single common word ("regions") isn't enough.
 */
export function isSimilar(a: string, b: string): boolean {
  const { common, of } = shared(a, b);
  return of > 0 && common / of >= 0.5 && common >= Math.min(2, of);
}

/**
 * The feature request issue of an approved idea: its title as proposed, its
 * description, then who proposed it and the team's votes, with the way back
 * to the idea in the Hub; its areas as labels. As the repository's issue
 * rules want (the Aurora Viewer's AGENTS.md, section 15): area labels, the
 * Feature type (set by the writer), never a type label, an assignee, a
 * milestone or a Priority; the board's Triage is where the QA sorts it.
 */
export function issueOf(
  idea: { id: number; title: string; body: string; author: string; areas: string[] },
  score: Score,
  threshold: number,
  ideaUrl: string | null,
): { title: string; body: string; labels: string[] } {
  const votes = `${score.up} up, ${score.down} down (net ${score.net}, threshold ${threshold})`;
  const lines = [
    idea.body || '_No description was given._',
    '',
    '---',
    `Feature idea proposed by @${idea.author} and approved by the team's votes on the Aurora Hub: ${votes}.`,
  ];
  if (ideaUrl) lines.push(`Idea: ${ideaUrl}`);
  return { title: idea.title, body: lines.join('\n'), labels: idea.areas };
}

/** Where an idea stands, from proposal to merge, as the Ideas page shows it. */
export type IdeaStage = 'voting' | 'approved' | 'declined' | 'issue-open' | 'in-pr' | 'merged' | 'done' | 'closed';

export function stageOf(
  state: 'voting' | 'approved' | 'issued' | 'declined',
  issue: { state: 'open' | 'closed'; stateReason: string | null } | null,
  prs: readonly { state: 'open' | 'closed' | 'merged' }[],
): IdeaStage {
  if (state !== 'issued') return state;
  if (prs.some((p) => p.state === 'merged')) return 'merged';
  // Closed as done with no linked PR merged (fixed elsewhere), or not planned.
  if (issue?.state === 'closed') return issue.stateReason === 'completed' ? 'done' : 'closed';
  if (prs.some((p) => p.state === 'open')) return 'in-pr';
  return 'issue-open';
}
