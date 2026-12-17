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
  approved: boolean;
}

/** The founders' review of a PR: asked and not approved yet, approved, or never asked (null). */
export type FounderReview = 'waiting' | 'approved' | null;

const slugOf = (r: GqlTeamRequest) =>
  r.requestedReviewer?.__typename === 'Team' && r.requestedReviewer.slug ? r.requestedReviewer.slug.toLowerCase() : null;

/**
 * The teams asked, pending now or in the timeline (GitHub drops a pending
 * request once any member reviews, approving or not). A team approved when
 * someone other than the author approved on its behalf and nobody asked for
 * changes on its behalf. Undefined for a read without these fields: an
 * older recording, or a PR read without its claim fields.
 */
export function teamReviewsOf(p: GqlPullRequest): TeamReview[] | undefined {
  if (p.teamRequests === undefined && p.teamRequestedEvents === undefined && p.teamReviews === undefined)
    return undefined;
  const teams: string[] = [];
  for (const r of [...(p.teamRequests?.nodes ?? []), ...(p.teamRequestedEvents?.nodes ?? [])]) {
    const slug = slugOf(r);
    if (slug && !teams.includes(slug)) teams.push(slug);
  }
  const author = p.author?.login.toLowerCase();
  const reviews = p.teamReviews?.nodes ?? [];
  const onBehalf = (team: string, state: string) =>
    reviews.filter(
      (r) => r.state === state && (r.onBehalfOf?.nodes ?? []).some((t) => t.slug.toLowerCase() === team),
    );
  return teams.map((team) => ({
    team,
    approved:
      onBehalf(team, 'APPROVED').some((r) => r.author && r.author.login.toLowerCase() !== author) &&
      onBehalf(team, 'CHANGES_REQUESTED').length === 0,
  }));
}

/** What the founders' review of a PR is, `team` being their team's slug (hub.config.yaml `founders.team`). */
export function founderReviewOf(reviews: readonly TeamReview[] | null | undefined, team: string): FounderReview {
  const r = reviews?.find((x) => x.team === team.toLowerCase());
  return r ? (r.approved ? 'approved' : 'waiting') : null;
}
