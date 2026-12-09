// Review claim cases (#101, PR 11a): pull requests as GitHub's GraphQL gives
// them, a reviewer and a time, as the Aurora Viewer's
// scripts/test-review-claim.ps1 builds them. The port's tests read them, and
// the parity test runs them through review-claim.ps1 too.

import type { ClaimNode } from '../../../src/domain/review-claims.js';

export const NOW = '2026-11-27T12:00:00.000Z';
const at = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString().replace('.000Z', 'Z');

type Said = [login: string, hoursAgo: number, association?: string, text?: string];

/** A pullRequest node: who is assigned, when each was, comments, reviews, commits (hours ago, parents). */
export function node(
  o: {
    number?: number;
    author?: string;
    assignees?: string[];
    assigned?: [string, number][];
    comments?: Said[];
    reviews?: Said[];
    commits?: [number, number][];
  } = {},
): ClaimNode {
  const n = o.number ?? 1;
  return {
    number: n,
    title: 'feat(ui): something',
    url: `https://example.invalid/pull/${n}`,
    state: 'OPEN',
    author: { login: o.author ?? 'alice' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    timelineItems: { nodes: (o.assigned ?? []).map(([login, h]) => ({ createdAt: at(h), assignee: { login } })) },
    comments: {
      nodes: (o.comments ?? []).map(([login, h, association, text]) => ({
        author: { login },
        createdAt: at(h),
        authorAssociation: association ?? 'CONTRIBUTOR',
        body: text ?? 'A comment.',
      })),
    },
    reviews: {
      nodes: (o.reviews ?? []).map(([login, h, association, state]) => ({
        author: { login },
        submittedAt: at(h),
        authorAssociation: association ?? 'CONTRIBUTOR',
        state: state ?? 'COMMENTED',
      })),
    },
    authored: {
      nodes: (o.commits ?? []).map(([h, parents]) => ({
        commit: { committedDate: at(h), parents: { totalCount: parents } },
      })),
    },
  };
}

export const CHANGES = '## Changes requested\n\nTwo points.';
export const APPROVED = '## Review\n\n**Verdict: ✅ ready to merge**';
export const WARN = '## Review\n\n**Verdict: ⚠️ needs the macOS hand test**';
const REVIEW: Said = ['tom', 100, 'MEMBER', CHANGES];

/** Each case: a PR, the reviewer the rules answer for, and what it shows. */
export const cases: { name: string; node: ClaimNode; me: string }[] = [
  { name: 'no assignee', node: node(), me: 'maya' },
  { name: 'the author assigned', node: node({ assignees: ['alice'], assigned: [['alice', 10]] }), me: 'maya' },
  { name: "another's claim", node: node({ assignees: ['tom'], assigned: [['tom', 10]] }), me: 'maya' },
  { name: 'your own claim', node: node({ assignees: ['maya'], assigned: [['maya', 10]] }), me: 'maya' },
  { name: 'your own PR', node: node({ author: 'maya' }), me: 'maya' },
  { name: 'case of logins', node: node({ assignees: ['Tom'], assigned: [['tom', 10]] }), me: 'TOM' },
  {
    name: 'two claims seconds apart, the later',
    node: node({
      assignees: ['maya', 'tom'],
      assigned: [
        ['tom', 0.01],
        ['maya', 0.005],
      ],
    }),
    me: 'maya',
  },
  {
    name: 'two claims seconds apart, the earlier',
    node: node({
      assignees: ['maya', 'tom'],
      assigned: [
        ['tom', 0.01],
        ['maya', 0.005],
      ],
    }),
    me: 'tom',
  },
  {
    name: 'an undated claim after a dated one',
    node: node({ assignees: ['tom', 'maya'], assigned: [['maya', 1]] }),
    me: 'maya',
  },
  {
    name: 'two undated claims, by login',
    node: node({ assignees: ['zoe', 'Bea'] }),
    me: 'maya',
  },
  {
    name: 'the last assignment gives the time',
    node: node({
      assignees: ['maya'],
      assigned: [
        ['maya', 50],
        ['maya', 2],
      ],
    }),
    me: 'maya',
  },
  { name: 'stale after 4 days', node: node({ assignees: ['tom'], assigned: [['tom', 100]] }), me: 'maya' },
  {
    name: "the claimer's comment keeps it fresh",
    node: node({ assignees: ['tom'], assigned: [['tom', 100]], comments: [['tom', 20]] }),
    me: 'maya',
  },
  {
    name: "the claimer's review keeps it fresh",
    node: node({ assignees: ['tom'], assigned: [['tom', 100]], reviews: [['tom', 20]] }),
    me: 'maya',
  },
  {
    name: "someone else's comment doesn't",
    node: node({ assignees: ['tom'], assigned: [['tom', 100]], comments: [['alice', 1]] }),
    me: 'maya',
  },
  { name: 'a day old', node: node({ assignees: ['tom'], assigned: [['tom', 30]] }), me: 'maya' },
  { name: 'just under 3 days', node: node({ assignees: ['tom'], assigned: [['tom', 71.9]] }), me: 'maya' },
  { name: 'no time known', node: node({ assignees: ['tom'] }), me: 'maya' },
  { name: 'changes asked, no answer', node: node({ comments: [REVIEW] }), me: 'maya' },
  { name: 'a commit after changes asked', node: node({ comments: [REVIEW], commits: [[10, 1]] }), me: 'maya' },
  { name: 'the reviewer may claim their re-review', node: node({ comments: [REVIEW], commits: [[10, 1]] }), me: 'tom' },
  { name: 'an author comment answers', node: node({ comments: [REVIEW, ['alice', 10]] }), me: 'maya' },
  {
    name: 'an author review reply answers',
    node: node({ comments: [REVIEW], reviews: [['alice', 10, 'CONTRIBUTOR', 'COMMENTED']] }),
    me: 'maya',
  },
  { name: 'the hold ends after 2 days', node: node({ comments: [REVIEW], commits: [[60, 1]] }), me: 'maya' },
  { name: 'a merge of main is no answer', node: node({ comments: [REVIEW], commits: [[10, 2]] }), me: 'maya' },
  { name: 'a commit before the review', node: node({ comments: [REVIEW], commits: [[150, 1]] }), me: 'maya' },
  {
    name: 'after an approval, a comment is no answer',
    node: node({
      comments: [
        ['tom', 100, 'MEMBER', APPROVED],
        ['alice', 10],
      ],
    }),
    me: 'maya',
  },
  {
    name: 'after an approval, a commit is',
    node: node({ comments: [['tom', 100, 'MEMBER', APPROVED]], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'an answer to a ⚠️',
    node: node({
      comments: [
        ['tom', 100, 'MEMBER', WARN],
        ['alice', 10],
      ],
    }),
    me: 'maya',
  },
  {
    name: 'a GitHub review asking for changes',
    node: node({ reviews: [['tom', 100, 'MEMBER', 'CHANGES_REQUESTED']], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'a GitHub approval, then a commit',
    node: node({ reviews: [['tom', 100, 'OWNER', 'APPROVED']], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'the hold goes to the last reviewer',
    node: node({
      comments: [
        ['tom', 100, 'MEMBER', CHANGES],
        ['sam', 50, 'MEMBER', CHANGES],
      ],
      commits: [[10, 1]],
    }),
    me: 'maya',
  },
  {
    name: "an outsider's review holds nothing",
    node: node({ comments: [['bob', 100, 'CONTRIBUTOR', CHANGES]], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: "the description workflow's comment",
    node: node({ comments: [['github-actions', 100, 'MEMBER', CHANGES]], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'no review heading',
    node: node({ comments: [['tom', 100, 'MEMBER', 'Looks fine to me.']], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'a French heading',
    node: node({ comments: [['tom', 100, 'COLLABORATOR', '## Relecture\n\nVerdict: ❌']], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'a claim named before a hold',
    node: node({ assignees: ['sam'], assigned: [['sam', 5]], comments: [REVIEW], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'a comment with no author or no time, a review with no time',
    node: {
      ...node({ comments: [REVIEW], commits: [[10, 1]] }),
      comments: {
        nodes: [
          { author: null, createdAt: at(5), authorAssociation: 'MEMBER', body: CHANGES },
          { author: { login: 'tom' }, createdAt: null, authorAssociation: 'MEMBER', body: CHANGES },
          { author: { login: 'tom' }, createdAt: at(100), authorAssociation: 'MEMBER', body: CHANGES },
        ],
      },
      reviews: {
        nodes: [{ author: { login: 'sam' }, submittedAt: null, authorAssociation: 'MEMBER', state: 'APPROVED' }],
      },
    },
    me: 'maya',
  },
  {
    name: 'the author answers under another case of their login',
    node: node({ comments: [REVIEW, ['ALICE', 10]] }),
    me: 'maya',
  },
  {
    name: 'github-actions in capitals is no review',
    node: node({ comments: [['GitHub-Actions', 100, 'MEMBER', CHANGES]], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'changes requested with a ✅ is no approval',
    node: node({
      comments: [
        ['tom', 100, 'MEMBER', '## Changes requested\n\nVerdict: ✅'],
        ['alice', 10],
      ],
    }),
    me: 'maya',
  },
  {
    name: 'a ghost author',
    node: { ...node({ assignees: ['tom'], assigned: [['tom', 4]] }), author: null },
    me: 'maya',
  },
  {
    // .NET's \b knows accented letters: "## Reviewé" opens no review.
    name: 'an accent after the heading',
    node: node({ comments: [['tom', 100, 'MEMBER', '## Reviewé\n\nVerdict: ❌']], commits: [[10, 1]] }),
    me: 'maya',
  },
  {
    name: 'a lower-case heading',
    node: node({ comments: [['tom', 100, 'member', '## review\n\nverdict: ✅']], commits: [[10, 1]] }),
    me: 'maya',
  },
];
