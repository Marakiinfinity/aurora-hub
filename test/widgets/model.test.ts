import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { buildMe, buildShared, ME_TOP, previewQueue, type Snapshot, type SnapshotPr } from '../../src/widgets/model.js';
import { buildMyWork } from '../../src/widgets/my-work.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { pr } from '../fixtures/prs/cases.js';

const OK = '## Review\n**Verdict: ✅ ready to merge**';
const WARN = '## Review\n**Verdict: ⚠️**\n### Findings\n- For the human to decide: A or B';

function snap(
  node: GqlPullRequest,
  o: {
    author?: string;
    association?: string;
    bot?: boolean;
    review?: boolean;
    awaiting?: string[];
    body?: string | null;
  } = {},
): SnapshotPr {
  const state = classify(fromGraphQl(node));
  const last = node.comments?.nodes.at(-1);
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    body: o.body,
    author: o.author ?? 'alice',
    authorAssociation: o.association ?? 'MEMBER',
    isBot: o.bot ?? false,
    isDraft: node.isDraft,
    additions: 10,
    deletions: 2,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: o.association === 'CONTRIBUTOR' ? 'fork/Aurora-Viewer' : 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    state,
    awaitingApproval: (o.awaiting ?? []).map((at, i) => ({
      id: i,
      name: i ? 'macOS' : 'CI',
      url: `run-${i}`,
      createdAt: at,
    })),
    closesIssues: [],
    review: o.review && last ? { id: last.databaseId ?? 0, body: last.body } : null,
  };
}

const T = (h: number) => `2026-11-20T${String(h).padStart(2, '0')}:00:00Z`;

const prs: SnapshotPr[] = [
  snap(pr(1, { rollup: 'SUCCESS', updatedAt: T(1) }), { awaiting: [T(22)] }), // review: pending, a run to approve
  snap(pr(2, { rollup: 'SUCCESS', comments: [[T(11), OK]], updatedAt: T(2) })), // queue: ✅ not queued
  snap(pr(3, { rollup: 'SUCCESS', queue: { position: 2, state: 'AWAITING_CHECKS' }, updatedAt: T(3) })), // queue #2
  snap(pr(4, { rollup: 'SUCCESS', queue: { position: 1, state: 'MERGEABLE' }, updatedAt: T(4) })), // queue #1
  snap(pr(5, { rollup: 'FAILURE', updatedAt: T(5) })), // waiting: CI FAIL
  snap(pr(6, { rollup: 'SUCCESS', comments: [[T(11), WARN]], updatedAt: T(6) }), { review: true }), // decisions
  snap(pr(7, { rollup: 'FAILURE', comments: [[T(11), WARN]], updatedAt: T(7) }), { review: true }), // decisions + waiting
  snap(pr(8, { labels: ['on-hold'], comments: [[T(11), WARN]], updatedAt: T(8) }), { review: true }), // hidden
  snap(pr(9, { rollup: 'SUCCESS', updatedAt: T(9) }), { author: 'dependabot[bot]', bot: true }), // a bot
  snap(pr(10, { draft: true, updatedAt: T(10) }), { author: 'bob' }), // waiting: DRAFT
  snap(pr(11, { labels: ['needs-description'], updatedAt: T(11) }), {
    author: 'zed',
    association: 'CONTRIBUTOR',
    awaiting: [T(21), T(20)],
    body: 'No issue\n\n## What it is for\n\nA.\n\n## Legacy Viewer origin\n\nNo.\n\n## What changes\n\n- B.\n',
  }),
  snap(pr(12, { labels: ['waiting-for-slot'], updatedAt: T(12) }), {
    author: 'zed',
    association: 'FIRST_TIME_CONTRIBUTOR',
    awaiting: [T(19)],
  }),
];

const s: Snapshot = {
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  prs,
  computedAt: T(23),
  issues: [
    { number: 500, title: 'Mine', url: 'u500', assignees: ['Alice'], labels: [], updatedAt: T(5) },
    { number: 501, title: 'Not mine', url: 'u501', assignees: ['bob'], labels: [], updatedAt: T(6) },
    // An epic: a landmark, never in My queue.
    {
      number: 502,
      title: '1.0 Mine',
      url: 'u502',
      assignees: ['alice'],
      labels: [],
      updatedAt: T(7),
      issueType: 'Epic',
    },
  ],
};

const numbers = (m: { items: { number: number }[] } | { items: { pr: { number: number } }[] }) =>
  m.items.map((i) => ('pr' in i ? i.pr.number : i.number));

describe('widgets', () => {
  it('decisions: Warn or Fail verdicts, not hidden, with the review lines to decide', () => {
    const m = buildShared('decisions', s);
    if (m.id !== 'decisions') throw new Error();
    expect(numbers(m)).toEqual([6, 7]);
    expect(m.items[0].decisions).toEqual(['For the human to decide: A or B']);
    expect(m.items[0].reviewUrl).toBe(`${prs[5].url}#issuecomment-600`);
  });

  it('queue: ✅ PRs not waiting and not queued (the merge queue has its own card)', () => {
    const m = buildShared('queue', s);
    if (m.id !== 'queue') throw new Error();
    expect(numbers(m)).toEqual([2]);
    // Reviewed, but GitHub won't merge it before a founder approves: not ready.
    const held = buildShared('queue', {
      ...s,
      prs: s.prs.map((p) => (p.number === 2 ? { ...p, founderReview: 'waiting' as const } : p)),
    });
    if (held.id !== 'queue') throw new Error();
    expect(numbers(held)).toEqual([]);
  });

  it('mergequeue: the queued PRs by position with their stage, then auto-merge requests', () => {
    const withAuto: Snapshot = {
      ...s,
      prs: [...prs, snap(pr(13, { rollup: 'PENDING', auto: true, updatedAt: T(13) }))],
    };
    const m = buildShared('mergequeue', withAuto);
    if (m.id !== 'mergequeue') throw new Error();
    expect(m.items.map((i) => [i.pr.number, i.place, i.stage])).toEqual([
      [4, 1, 'merging'],
      [3, 2, 'tests'],
      [13, 0, 'auto'],
    ]);
    expect(m.items[0]?.since).toBeTruthy();
    expect(m.typicalMinutes).toBeNull();
  });

  it('mergequeue: each PR gets the CI of its current merge group, not one from before it rejoined', () => {
    // #3 joined the queue at T0 (10:00); its group started at 10:05. #4's only group is from 09:00, an earlier try.
    const branch = (n: number, sha: string) => `gh-readonly-queue/main/pr-${n}-${sha}`;
    const queueRuns = [
      {
        id: 1,
        name: 'CI',
        status: 'in_progress',
        conclusion: null,
        headBranch: branch(3, 'b'),
        url: 'ci',
        createdAt: '2026-11-20T10:05:00Z',
      },
      {
        id: 2,
        name: 'macOS',
        status: 'completed',
        conclusion: 'failure',
        headBranch: branch(3, 'b'),
        url: 'mac',
        createdAt: '2026-11-20T10:06:00Z',
      },
      {
        id: 3,
        name: 'CI',
        status: 'completed',
        conclusion: 'success',
        headBranch: branch(4, 'a'),
        url: 'old',
        createdAt: '2026-11-20T09:00:00Z',
      },
    ];
    const m = buildShared('mergequeue', { ...s, queueRuns });
    if (m.id !== 'mergequeue') throw new Error();
    const by = new Map(m.items.map((i) => [i.pr.number, i.run]));
    expect(by.get(3)).toEqual({ startedAt: '2026-11-20T10:05:00Z', url: 'mac', running: 1, failed: 1 });
    expect(by.get(4)).toBeNull();
  });

  it('waiting: every PR waiting on its author, with the reason', () => {
    const m = buildShared('waiting', s);
    if (m.id !== 'waiting') throw new Error();
    expect(numbers(m)).toEqual([10, 7, 5]);
    expect(m.items.map((i) => i.waiting)).toEqual(['DRAFT', 'CI FAIL', 'CI FAIL']);
  });

  it('review: not waiting, not queued, verdict pending or done; bots left out', () => {
    const m = buildShared('review', s);
    if (m.id !== 'review') throw new Error();
    expect(numbers(m)).toEqual([11, 1]);
  });

  it('outside: PRs with runs awaiting approval, longest waiting first; labels and slots', () => {
    const m = buildShared('outside', s);
    if (m.id !== 'outside') throw new Error();
    // #12 waits for a slot (hidden): its run waits too.
    expect(m.awaitingApproval.map((r) => [r.pr.number, r.runs.length, r.since])).toEqual([
      [11, 2, T(20)],
      [1, 1, T(22)],
    ]);
    // Its description has no Tests section: the part the check still asks for.
    expect(m.needsDescription.map((p) => p.number)).toEqual([11]);
    expect(m.descriptionMissing).toEqual({ 11: ['Tests'] });
    // How to test is asked of a PR opened from the rule's day on, as the workflow judges it.
    const complete =
      'Closes #1\n\n## What it is for\n\nA fix.\n\n## Legacy Viewer origin\n\nNo.\n\n## What changes\n\n- **UI:** a fix.\n\n## Tests\n\n- [x] check.ps1 green\n';
    for (const [createdAt, parts] of [
      ['2026-12-09T00:00:00Z', ['How to test']],
      ['2026-12-01T00:00:00Z', []],
      [null, []],
    ] as const) {
      const withBody = { ...s, prs: s.prs.map((p) => (p.number === 11 ? { ...p, body: complete, createdAt } : p)) };
      const again = buildShared('outside', withBody as typeof s);
      if (again.id !== 'outside') throw new Error();
      expect(again.descriptionMissing, String(createdAt)).toEqual({ 11: parts });
    }
    expect(m.waitingForSlot).toBe(1);
    // zed has a slot free and #12 still waits: the workflow owes it a slot.
    expect(m.slots.map((x) => [x.author, x.inReview, x.waiting.map((p) => p.number), x.pending])).toEqual([
      ['zed', 1, [12], { wait: [], back: [12], unlabel: [] }],
    ]);
    expect(m.inReview).toBe(1);
  });

  it('outside: review slots only for those at the limit, waiting, or owed something', () => {
    const mine = (n: number, o: Parameters<typeof pr>[1] = {}, by = 'ann') =>
      snap(pr(n, { updatedAt: T(1), ...o }), { author: by, association: 'CONTRIBUTOR' });
    const prs = [
      // ann: ten in review, the eleventh waits, a draft keeps the label.
      ...Array.from({ length: 10 }, (_, i) => mine(100 + i)),
      mine(110, { labels: ['waiting-for-slot'] }),
      mine(111, { labels: ['waiting-for-slot'], draft: true }),
      // ben: two in review, nothing to say.
      mine(200, {}, 'ben'),
      mine(201, {}, 'ben'),
      // cy: eleven in review, one too many, the one queued keeps its slot.
      ...Array.from({ length: 10 }, (_, i) => mine(300 + i, {}, 'cy')),
      mine(310, { queue: { position: 1, state: 'QUEUED' } }, 'cy'),
    ];
    const m = buildShared('outside', { ...s, prs });
    if (m.id !== 'outside') throw new Error();
    expect(m.slots.map((x) => [x.author, x.inReview, x.waiting.map((p) => p.number), x.pending])).toEqual([
      ['cy', 11, [], { wait: [309], back: [], unlabel: [] }],
      ['ann', 10, [110], { wait: [], back: [], unlabel: [111] }],
    ]);
  });

  const onBoard = (n: number, boardStatus: string, assignees: string[] = []) => ({
    number: n,
    title: `Issue ${n}`,
    url: `u${n}`,
    assignees,
    labels: [],
    createdAt: null,
    boardStatus,
  });

  it('me: the counts of my work by stage, and its first items', () => {
    const snapshot = { ...s, board: [onBoard(500, 'Todo', ['alice']), onBoard(501, 'Todo'), onBoard(502, 'Todo')] };
    const work = buildMyWork('ALICE', snapshot);
    // Her PRs, each in the stage of its next move; her Todo issue up next.
    expect(Object.fromEntries(work.items.map((i) => [i.key, i.stage]))).toMatchObject({
      'pr-1': 'others',
      'pr-2': 'flight',
      'pr-3': 'flight',
      'pr-4': 'flight',
      'pr-5': 'act',
      'pr-6': 'flight',
      'pr-7': 'act',
      'pr-8': 'parked',
      'issue-500': 'next',
    });
    const m = buildMe('ALICE', snapshot);
    if (m.id !== 'me') throw new Error();
    expect(m.counts).toEqual(work.counts);
    expect(m.top.map((i) => i.key)).toEqual(
      work.items
        .filter((i) => i.stage === 'act' || i.stage === 'next')
        .map((i) => i.key)
        .slice(0, ME_TOP),
    );
  });

  it("me: only the board's Todo is up next, not the issues picked up, waiting for a test or not yet planned", () => {
    const mine = (n: number) => ({ number: n, title: `Issue ${n}`, url: `u${n}`, assignees: ['alice'], labels: [] });
    const work = buildMyWork('alice', {
      ...s,
      prs: [],
      issues: [500, 501, 502, 503, 504, 505].map((n) => ({ ...mine(n), updatedAt: T(5) })),
      // #505 is on no board.
      board: [
        onBoard(500, 'Todo', ['alice']),
        onBoard(501, 'In progress', ['alice']),
        onBoard(502, 'Waiting Review', ['alice']),
        onBoard(503, 'Triage', ['alice']),
        onBoard(504, 'Done', ['alice']),
      ],
    });
    expect(work.items.map((i) => [i.key, i.stage])).toEqual([
      ['issue-500', 'next'],
      ['issue-501', 'flight'],
      ['issue-502', 'others'],
    ]);
  });

  it("the planners' preview takes the board's Todo, epics left out", () => {
    const p = previewQueue(
      {
        ...s,
        issues: [
          ...s.issues,
          { number: 503, title: 'Tested', url: 'u503', assignees: [], labels: [], updatedAt: T(6) },
        ],
        board: [
          onBoard(500, 'Todo'),
          onBoard(501, 'In progress'),
          onBoard(502, 'Todo'),
          onBoard(503, 'Waiting Review'),
        ],
      },
      [],
    );
    expect(p.up.flatMap((u) => (u.kind === 'issue' ? [u.issue.number] : []))).toEqual([500]);
  });

  it('bots appear nowhere', () => {
    const all = ['decisions', 'mergequeue', 'queue', 'waiting', 'review'] as const;
    for (const id of all) expect(JSON.stringify(buildShared(id, s))).not.toContain('dependabot');
    expect(JSON.stringify(buildMe('dependabot[bot]', s))).not.toContain('"number":9');
  });
});
