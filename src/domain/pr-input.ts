// Adapter from a GraphQL pullRequest node (the shape prs.ps1 queries, plus
// updatedAt and __typename) to the domain's PrInput. The reconcile job and
// the parity fixtures both use this shape.

import { type CheckContext, isTeamComment, type PrInput } from './pr-state.js';
import type { ClaimNode } from './review-claims.js';

export interface GqlContext {
  __typename?: 'CheckRun' | 'StatusContext';
  name?: string | null;
  status?: string | null;
  conclusion?: string | null;
  startedAt?: string | null;
  context?: string | null;
  state?: string | null;
  detailsUrl?: string | null;
  targetUrl?: string | null;
}

/** A review request, or a timeline event's: a team has a slug, a person or a bot none. */
export interface GqlTeamRequest {
  /** A timeline event's kind: ReviewRequestedEvent or ReviewRequestRemovedEvent. */
  __typename?: string;
  /** A pending request's: asked as code owners. */
  asCodeOwner?: boolean | null;
  requestedReviewer?: { __typename?: string; slug?: string } | null;
}

export interface GqlPullRequest {
  /** The review claims' fields (claim-fields.graphql): open PRs only, absent from older recordings. */
  assignees?: ClaimNode['assignees'];
  assignedEvents?: ClaimNode['timelineItems'];
  claimComments?: ClaimNode['comments'];
  claimReviews?: ClaimNode['reviews'];
  claimCommits?: ClaimNode['authored'];
  /** The teams asked to review an open PR and their reviews (claim-fields.graphql; ./team-reviews.ts). */
  teamRequests?: { nodes: GqlTeamRequest[] } | null;
  teamRequestedEvents?: { nodes: GqlTeamRequest[] } | null;
  teamReviews?: {
    nodes: { state: string; author?: { login: string } | null; onBehalfOf?: { nodes: { slug: string }[] } | null }[];
  } | null;
  /** An open PR's changed files (claim-fields.graphql): collisions read them. */
  files?: { nodes: { path: string; changeType: string }[] } | null;
  databaseId?: number;
  number: number;
  state?: 'OPEN' | 'CLOSED' | 'MERGED';
  createdAt?: string;
  closedAt?: string | null;
  mergedAt?: string | null;
  mergedBy?: { login: string } | null;
  additions?: number;
  deletions?: number;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  headRepository?: { nameWithOwner: string } | null;
  title: string;
  url: string;
  /** GitHub gives an empty description as ''. Absent from older recordings. */
  body?: string | null;
  isDraft: boolean;
  updatedAt: string;
  reviewDecision?: string | null;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
  author?: { login: string; __typename?: string } | null;
  authorAssociation?: string | null;
  closingIssuesReferences?: { nodes: { number: number }[] } | null;
  labels?: { nodes: { name: string }[] } | null;
  mergeQueueEntry?: { position: number; state: string; enqueuedAt: string } | null;
  autoMergeRequest?: { enabledAt: string | null } | null;
  commits: {
    nodes: {
      commit: {
        oid?: string;
        committedDate: string;
        statusCheckRollup?: { state: string; contexts?: { nodes: GqlContext[] } | null } | null;
        checkSuites?: {
          nodes: {
            conclusion: string | null;
            workflowRun?: {
              databaseId: number;
              url: string;
              createdAt: string;
              workflow?: { name: string } | null;
            } | null;
          }[];
        } | null;
      };
    }[];
  };
  authored?: {
    nodes: { commit: { oid?: string; committedDate: string; parents: { totalCount: number } } }[];
  } | null;
  comments?: {
    nodes: {
      databaseId?: number;
      body: string | null;
      createdAt: string;
      updatedAt?: string;
      /** OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE…: whose words the rules read (isTeamComment). */
      authorAssociation?: string | null;
      author?: { login: string } | null;
    }[];
  } | null;
}

function toContext(c: GqlContext): CheckContext {
  const isStatus = c.__typename ? c.__typename === 'StatusContext' : 'context' in c;
  return isStatus
    ? { kind: 'StatusContext', context: c.context ?? null, state: c.state ?? null }
    : {
        kind: 'CheckRun',
        name: c.name ?? null,
        status: c.status ?? null,
        conclusion: c.conclusion ?? null,
        startedAt: c.startedAt ?? null,
      };
}

type GqlComment = NonNullable<GqlPullRequest['comments']>['nodes'][number];

/** A comment's body when its author's words count (isTeamComment), null otherwise. */
export function teamBody(c: GqlComment): string | null {
  return isTeamComment({ authorAssociation: c.authorAssociation, author: c.author?.login }) ? c.body : null;
}

export function fromGraphQl(p: GqlPullRequest): PrInput {
  const head = p.commits.nodes[0]?.commit;
  const rollup = head?.statusCheckRollup ?? null;
  return {
    number: p.number,
    title: p.title,
    url: p.url,
    author: p.author?.login ?? null,
    isDraft: p.isDraft,
    labels: (p.labels?.nodes ?? []).map((l) => l.name),
    rollup: rollup ? { state: rollup.state, contexts: (rollup.contexts?.nodes ?? []).map(toContext) } : null,
    mergeQueueEntry: p.mergeQueueEntry ?? null,
    autoMergeRequested: !!p.autoMergeRequest,
    headCommittedAt: head?.committedDate ?? null,
    commits: (p.authored?.nodes ?? []).map((n) => ({
      committedAt: n.commit.committedDate,
      parentCount: n.commit.parents.totalCount,
    })),
    // Anyone else's comment is read as one with no heading, as prs.ps1 skips it.
    comments: (p.comments?.nodes ?? []).map((c) => ({ body: teamBody(c), createdAt: c.createdAt })),
    reviewDecision: p.reviewDecision ?? null,
    updatedAt: p.updatedAt,
  };
}
