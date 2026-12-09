// Review queue cases (#101, PR 11b): pull requests as GitHub's GraphQL gives
// them, as the Aurora Viewer's scripts/test-review-queue.ps1 builds them, and
// the reviewer the rules answer for. The port's tests read them; the parity
// test runs them through review-queue.ps1 too.

import type { QueueNode } from '../../../src/domain/review-queue.js';

export const NOW = '2026-11-27T12:00:00.000Z';
const at = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 3_600_000).toISOString().replace('.000Z', 'Z');

type Said = [login: string, association: string, hoursAgo: number, text: string];

/** A pullRequest node; defaults: an outside contributor's PR, green CI, nothing said. */
export function node(
  number: number,
  o: {
    title?: string;
    author?: string;
    labels?: string[];
    comments?: Said[];
    reviews?: Said[];
    commits?: [number, number][];
    rollup?: string | null;
    suites?: string[];
    body?: string;
    closing?: [number, string, string[]][];
    assignees?: string[];
    assigned?: [string, number][];
    draft?: boolean;
    queued?: boolean;
    bot?: boolean;
    conflict?: boolean;
    createdHoursAgo?: number;
  } = {},
): QueueNode {
  return {
    number,
    title: o.title ?? 'feat(ui): something',
    url: `https://example.invalid/pull/${number}`,
    body: o.body ?? 'No issue',
    state: 'OPEN',
    isDraft: !!o.draft,
    createdAt: at(o.createdHoursAgo ?? 300),
    mergeable: o.conflict ? 'CONFLICTING' : 'MERGEABLE',
    author: { __typename: o.bot ? 'Bot' : 'User', login: o.author ?? 'alice' },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    mergeQueueEntry: o.queued ? { id: 'q' } : null,
    autoMergeRequest: null,
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    timelineItems: { nodes: (o.assigned ?? []).map(([login, h]) => ({ createdAt: at(h), assignee: { login } })) },
    closingIssuesReferences: {
      nodes: (o.closing ?? []).map(([n, title, labels]) => ({
        number: n,
        title,
        labels: { nodes: labels.map((name) => ({ name })) },
      })),
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: o.rollup === null ? null : { state: o.rollup ?? 'SUCCESS' },
            checkSuites: { nodes: (o.suites ?? ['SUCCESS']).map((conclusion) => ({ conclusion })) },
          },
        },
      ],
    },
    authored: {
      nodes: (o.commits ?? [[200, 1]]).map(([h, parents]) => ({
        commit: { committedDate: at(h), parents: { totalCount: parents } },
      })),
    },
    comments: {
      nodes: (o.comments ?? []).map(([login, association, h, body]) => ({
        author: { login },
        authorAssociation: association,
        createdAt: at(h),
        body,
      })),
    },
    reviews: {
      nodes: (o.reviews ?? []).map(([login, association, h, state]) => ({
        author: { login },
        authorAssociation: association,
        submittedAt: at(h),
        state,
      })),
    },
  };
}

export const CHANGES = '## Changes requested\n\nTwo points.';
export const APPROVED = '## Review\n\n**Verdict: ✅ ready to merge**\n\n| Check | Result |\n|---|---|\n| CI | ✅ |';
export const WARN = '## Review\n\n**Verdict: ⚠️ needs the macOS hand test**\n\n| CI | ✅ |';
export const BLOCKED = '## Review\n\n**Verdict: ❌ blocked**';

export interface QueueCase {
  name: string;
  nodes: QueueNode[];
  me: string;
  /** The issues the bodies name, by number. */
  issues?: Record<number, { title: string; labels: string[] }>;
}

const one = (name: string, n: QueueNode, issues?: QueueCase['issues']): QueueCase => ({
  name,
  nodes: [n],
  me: 'maya',
  issues,
});

export const cases: QueueCase[] = [
  one('new', node(1)),
  one('the fix label', node(2, { labels: ['fix'] })),
  one('a fix title', node(2, { title: 'fix(chat): keep the tab' })),
  one('a crash title before fix', node(3, { title: 'fix(render): no crash when the GPU is lost', labels: ['fix'] })),
  one(
    'a crash-triaged issue',
    node(4, { body: 'Closes #900', closing: [[900, 'Viewer stops at login', ['crash-triaged']]] }),
  ),
  one('Refs to an unknown issue', node(5, { body: 'Refs #901\n' })),
  one('Refs to a crash issue', node(5, { body: 'Refs #901\n' }), {
    901: { title: 'Panic in the mesh loader', labels: [] },
  }),
  one('the crash window', node(6, { title: 'feat(ui): a crash window with more details' })),
  one(
    'your re-review',
    node(7, {
      comments: [['maya', 'MEMBER', 100, CHANGES]],
      commits: [
        [200, 1],
        [50, 1],
      ],
    }),
  ),
  one('changes asked, no answer', node(10, { comments: [['maya', 'MEMBER', 100, CHANGES]] })),
  one('a ❌ waits on the author', node(10, { comments: [['maya', 'MEMBER', 100, BLOCKED]] })),
  one(
    'an author comment answers',
    node(11, {
      comments: [
        ['maya', 'MEMBER', 100, CHANGES],
        ['alice', 'CONTRIBUTOR', 20, 'Thanks, done.'],
      ],
    }),
  ),
  one(
    'a merge of main',
    node(12, {
      comments: [['maya', 'MEMBER', 100, CHANGES]],
      commits: [
        [200, 1],
        [50, 2],
      ],
    }),
  ),
  one("the author's own review comment", node(13, { comments: [['alice', 'CONTRIBUTOR', 100, APPROVED]] })),
  one(
    'the description workflow',
    node(14, { comments: [['github-actions', 'NONE', 100, '## Changes requested\n\nThe description misses…']] }),
  ),
  one("an outsider's review", node(15, { comments: [['bob', 'CONTRIBUTOR', 100, CHANGES]] })),
  one('a GitHub review asking for changes', node(16, { reviews: [['maya', 'MEMBER', 100, 'CHANGES_REQUESTED']] })),
  one(
    'after an approval, a comment',
    node(17, {
      comments: [
        ['maya', 'MEMBER', 100, APPROVED],
        ['alice', 'CONTRIBUTOR', 20, 'Thanks!'],
      ],
    }),
  ),
  one(
    'after an approval, a commit',
    node(18, {
      comments: [['maya', 'MEMBER', 100, APPROVED]],
      commits: [
        [200, 1],
        [20, 1],
      ],
    }),
  ),
  one(
    'a maintainer review heading',
    node(19, { comments: [['tom', 'OWNER', 100, '## Maintainer review\n\nSee below.']] }),
  ),
  one('your own PR', node(20, { author: 'maya' })),
  one("a bot's PR", node(21, { author: 'dependabot[bot]', bot: true })),
  one('an app login', node(21, { author: 'app/renovate' })),
  one('a draft', node(22, { draft: true })),
  one('on hold', node(23, { labels: ['on-hold'] })),
  one('waiting for a slot', node(23, { labels: ['Waiting-For-Slot'] })),
  one('needs a description', node(23, { labels: ['needs-description'] })),
  one('in the merge queue', node(24, { queued: true })),
  one('red CI', node(25, { rollup: 'FAILURE' })),
  one('CI errored', node(25, { rollup: 'ERROR' })),
  one('a ⚠️ waits on a decision', node(26, { comments: [['tom', 'MEMBER', 100, WARN]] })),
  one('CI waits for approval', node(27, { rollup: 'PENDING', suites: ['ACTION_REQUIRED'] })),
  one('CI running', node(27, { rollup: 'EXPECTED' })),
  one('no CI yet', node(27, { rollup: null, suites: [] })),
  one('a conflict', node(28, { conflict: true })),
  one("another's claim", node(30, { assignees: ['tom'], assigned: [['tom', 10]] })),
  one('your claim', node(31, { assignees: ['maya'], assigned: [['maya', 10]] })),
  one(
    'a re-review held for tom',
    node(32, {
      comments: [['tom', 'MEMBER', 100, CHANGES]],
      commits: [
        [200, 1],
        [10, 1],
      ],
    }),
  ),
  one(
    'after the hold',
    node(33, {
      comments: [['tom', 'MEMBER', 100, CHANGES]],
      commits: [
        [200, 1],
        [60, 1],
      ],
    }),
  ),
  one(
    'an answer to a ⚠️ is held',
    node(34, {
      comments: [['tom', 'MEMBER', 100, WARN]],
      commits: [
        [200, 1],
        [10, 1],
      ],
    }),
  ),
  one('the author assigned', node(35, { author: 'alice', assignees: ['alice'] })),
  {
    name: 'order: claimed, re-review, crash, fix, longest waiting',
    me: 'maya',
    nodes: [
      node(40, { createdHoursAgo: 500 }),
      node(41, { labels: ['fix'], createdHoursAgo: 100 }),
      node(42, { title: 'fix(net): crash on teleport', createdHoursAgo: 50 }),
      node(43, {
        comments: [['maya', 'MEMBER', 100, CHANGES]],
        commits: [
          [200, 1],
          [5, 1],
        ],
      }),
      node(44, { assignees: ['maya'], assigned: [['maya', 1]], createdHoursAgo: 10 }),
      node(45, { createdHoursAgo: 900 }),
    ],
  },
  {
    name: 'inside a tier, a fix first',
    me: 'maya',
    nodes: [
      node(50, {
        title: 'feat(ui): a',
        comments: [['maya', 'MEMBER', 100, CHANGES]],
        commits: [
          [200, 1],
          [5, 1],
        ],
      }),
      node(51, {
        title: 'fix(ui): b',
        comments: [['maya', 'MEMBER', 100, CHANGES]],
        commits: [
          [200, 1],
          [4, 1],
        ],
      }),
    ],
  },
  {
    name: 'waiting on you',
    me: 'maya',
    nodes: [
      node(60, { comments: [['maya', 'MEMBER', 100, APPROVED]], assignees: ['maya'], assigned: [['maya', 120]] }),
      node(61, {
        comments: [['maya', 'MEMBER', 100, APPROVED]],
        assignees: ['maya'],
        assigned: [['maya', 120]],
        commits: [
          [200, 1],
          [20, 1],
        ],
      }),
      node(62, {
        comments: [['maya', 'MEMBER', 100, APPROVED]],
        assignees: ['maya'],
        assigned: [['maya', 120]],
        queued: true,
      }),
      node(63, { comments: [['maya', 'MEMBER', 100, APPROVED]] }),
      node(64, { comments: [['tom', 'MEMBER', 100, APPROVED]], assignees: ['tom'], assigned: [['tom', 120]] }),
      node(65, { comments: [['maya', 'MEMBER', 100, WARN]] }),
      node(66, {
        comments: [
          ['maya', 'MEMBER', 100, WARN],
          ['alice', 'CONTRIBUTOR', 20, 'Tested, it works.'],
        ],
      }),
      node(67, { comments: [['tom', 'MEMBER', 100, WARN]] }),
      node(68, { comments: [['maya', 'MEMBER', 100, CHANGES]] }),
    ],
  },
  { name: 'case of the reviewer', nodes: [node(70, { comments: [['Maya', 'member', 100, APPROVED]] })], me: 'MAYA' },
  // .NET's \b knows accented letters: no word boundary inside "précrash" nor before "é".
  one('an accented word around crash', node(71, { title: 'Fix précrash state' })),
  one('a crash then an accent', node(71, { title: 'Un crashé au démarrage' })),
  one('a French crash title', node(71, { title: 'Plantage : crash à la connexion' })),
  one('device lost', node(72, { title: 'Recover when the device lost its context' })),
  one('crashpad is no crash', node(72, { title: 'Update crashpad' })),
  one('the crash reporter is no crash', node(72, { title: 'fix: the crash reporter forgets the log' })),
  one('a Relecture heading', node(73, { comments: [['tom', 'COLLABORATOR', 100, '## Relecture\n\nVerdict: ✅']] })),
  one('a GitHub approval', node(74, { reviews: [['tom', 'MEMBER', 100, 'APPROVED']] })),
  one('a GitHub comment review is no review', node(74, { reviews: [['tom', 'MEMBER', 100, 'COMMENTED']] })),
  one('a [bot] login as a User', node(75, { author: 'renovate[bot]' })),
  one('a [BOT] in capitals', node(75, { author: 'Renovate[BOT]' })),
  one(
    'issue lines: Fixes:, a duplicate, one also closing',
    node(76, {
      body: 'Fixes: #902\nrefs #902\nCloses #900',
      closing: [[900, 'Login is slow', []]],
    }),
    { 902: { title: 'Viewer crashes on teleport', labels: [] } },
  ),
  {
    name: 'two waiting as long: the lower number first',
    me: 'maya',
    nodes: [node(78, { createdHoursAgo: 200 }), node(77, { createdHoursAgo: 200 })],
  },
  { name: 'a ghost author', nodes: [{ ...node(79), author: null }], me: 'maya' },
];
