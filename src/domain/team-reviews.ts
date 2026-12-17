// The teams asked to review a PR and whether they approved it: in the
// Viewer, the code owners (`.github/CODEOWNERS`, the founders), whose
// approval the ruleset of main requires. GitHub's reviewDecision doesn't
// say it (the ruleset doesn't feed it), so the Hub reads the requests and
// the reviews made on behalf of a team. Not a rule of prs.ps1: the pipeline
// reads it (./pipeline.ts). Pure, for the tests.

import type { GqlPullRequest, GqlTeamRequest } from './pr-input.js';

/** A team asked to review a PR, lower-cased, and whether one of its members other than the author approved it. */
export interface TeamReview {
  team: string;
  /**
   * Asked as code owners (`.github/CODEOWNERS`): GitHub then holds the merge
   * until one of them approves. Known only while the request is pending; the
   * sync keeps the last known once GitHub drops it (src/sync/store.ts).
   */
  codeOwner?: boolean;
  /** Approved on the team's behalf by someone other than the author, and no changes asked on its behalf. */
  approved: boolean;
  /**
   * Who else approved, lower-cased, on the team's behalf or not: GitHub may
   * not mark a member's approval as the team's once its request was dropped.
   * Empty once changes are asked on the team's behalf.
   */
  approvedBy?: string[];
}

/** The founders' review of a PR: asked as code owners and not approved yet, approved, or neither (null). */
export type FounderReview = 'waiting' | 'approved' | null;

const slugOf = (r: GqlTeamRequest) =>
  r.requestedReviewer?.__typename === 'Team' && r.requestedReviewer.slug
    ? r.requestedReviewer.slug.toLowerCase()
    : null;

/**
 * The teams asked: pending now, or asked in the timeline and not removed
 * since (GitHub drops a pending request once any member reviews, even
 * without approving). Undefined for a read without these fields: an older
 * recording, or a PR read without its claim fields.
 */
export function teamReviewsOf(p: GqlPullRequest): TeamReview[] | undefined {
  if (p.teamRequests === undefined && p.teamRequestedEvents === undefined && p.teamReviews === undefined)
    return undefined;
  const asked = new Map<string, boolean | undefined>();
  for (const r of p.teamRequests?.nodes ?? []) {
    const slug = slugOf(r);
    if (slug && !asked.has(slug)) asked.set(slug, r.asCodeOwner ?? undefined);
  }
  // The events in order: the last one of a team says whether it is still asked.
  const lastEvent = new Map<string, boolean>();
  for (const e of p.teamRequestedEvents?.nodes ?? []) {
    const slug = slugOf(e);
    if (slug) lastEvent.set(slug, e.__typename !== 'ReviewRequestRemovedEvent');
  }
  for (const [slug, still] of lastEvent) if (still && !asked.has(slug)) asked.set(slug, undefined);
  const author = p.author?.login.toLowerCase();
  const others = (p.teamReviews?.nodes ?? []).filter((r) => r.author && r.author.login.toLowerCase() !== author);
  const onBehalf = (team: string, state: string) =>
    others.filter((r) => r.state === state && (r.onBehalfOf?.nodes ?? []).some((t) => t.slug.toLowerCase() === team));
  return [...asked].map(([team, codeOwner]) => {
    const changesAsked = onBehalf(team, 'CHANGES_REQUESTED').length > 0;
    return {
      team,
      ...(codeOwner !== undefined ? { codeOwner } : {}),
      approved: !changesAsked && onBehalf(team, 'APPROVED').length > 0,
      approvedBy: changesAsked
        ? []
        : others.filter((r) => r.state === 'APPROVED').map((r) => (r.author?.login ?? '').toLowerCase()),
    };
  });
}

/**
 * What the founders' review of a PR is, `team` being their team's slug
 * (hub.config.yaml `founders.team`) and `founders` its members' logins: an
 * approval by one of them counts even when GitHub didn't mark it the team's.
 */
export function founderReviewOf(
  reviews: readonly TeamReview[] | null | undefined,
  team: string,
  founders: readonly string[] = [],
): FounderReview {
  const r = reviews?.find((x) => x.team === team.toLowerCase());
  if (!r?.codeOwner) return null;
  const byFounder = (r.approvedBy ?? []).some((l) => founders.some((f) => f.toLowerCase() === l));
  return r.approved || byFounder ? 'approved' : 'waiting';
}
