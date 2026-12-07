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

/** A title and description as proposed: trimmed, or what is wrong with them. */
export function draftOf(v: unknown): { title: string; body: string } | string {
  const o = (v ?? {}) as { title?: unknown; body?: unknown };
  if (typeof o.title !== 'string' || !o.title.trim()) return 'an idea needs a title';
  if (o.body !== undefined && typeof o.body !== 'string') return 'the description must be text';
  const title = o.title.trim().replace(/\s+/g, ' ');
  const body = (o.body ?? '').trim();
  if (title.length > TITLE_MAX) return `the title is longer than ${TITLE_MAX} characters`;
  if (body.length > BODY_MAX) return `the description is longer than ${BODY_MAX} characters`;
  return { title, body };
}

/**
 * The feature request issue of an approved idea: its title as proposed, its
 * description, then who proposed it and the team's votes, with the way back
 * to the idea in the Hub. No label, assignee or milestone: the board's
 * Triage is where a planner sorts it.
 */
export function issueOf(
  idea: { id: number; title: string; body: string; author: string },
  score: Score,
  threshold: number,
  ideaUrl: string | null,
): { title: string; body: string } {
  const votes = `${score.up} up, ${score.down} down (net ${score.net}, threshold ${threshold})`;
  const lines = [
    idea.body || '_No description was given._',
    '',
    '---',
    `Feature idea proposed by @${idea.author} and approved by the team's votes on the Aurora Hub: ${votes}.`,
  ];
  if (ideaUrl) lines.push(`Idea: ${ideaUrl}`);
  return { title: idea.title, body: lines.join('\n') };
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
