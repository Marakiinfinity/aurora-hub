import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { QueueChoice } from '../../src/domain/priorities.js';
import { buildPerUser, type Snapshot, type SnapshotIssue, type SnapshotPr } from '../../src/widgets/model.js';
import { buildMyWork } from '../../src/widgets/my-work.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import { buildToday } from '../../src/widgets/today.js';
import { pr } from '../fixtures/prs/cases.js';

// The fixtures' commits are at 2026-11-20T10:00Z.
const NOW = '2026-11-28T10:00:00.000Z';
const OK = '## Review\n**Verdict: ✅ ready to merge**';
const WARN = '## Review\n**Verdict: ⚠️**';

function snapPr(
  node: GqlPullRequest,
  o: { author?: string; reviewing?: string[]; conflicting?: boolean; awaiting?: boolean; closes?: number[] } = {},
): SnapshotPr {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: o.author ?? 'bob',
    authorAssociation: 'MEMBER',
    isBot: false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    state: classify(fromGraphQl(node)),
    awaitingApproval: o.awaiting ? [{ id: 1, name: 'CI', url: null, createdAt: '2026-11-27T00:00:00Z' }] : [],
    closesIssues: o.closes ?? [],
    reviewing: o.reviewing ?? [],
    mergeable: o.conflicting ? 'CONFLICTING' : 'MERGEABLE',
  };
}

const board = (n: number, status: string, o: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: ['Alice'],
  labels: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
  boardStatus: status,
  ...o,
});
const RANKS: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
const issue = (n: number, priority: string | null, o: Partial<SnapshotIssue> = {}): SnapshotIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: ['Alice'],
  labels: [],
  updatedAt: '2026-11-10T00:00:00Z',
  createdAt: '2026-11-01T00:00:00Z',
  priority,
  priorityRank: priority ? (RANKS[priority] ?? null) : null,
  ...o,
});

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues: [issue(30, 'Urgent'), issue(31, null), issue(32, null), issue(33, 'Urgent')],
  board: [
    board(30, 'Todo'), // urgent, not started
    board(31, 'In progress'), // quiet, no PR
    board(32, 'In progress'), // has a PR
    board(33, 'In progress', { assignees: ['bob'] }), // not hers
  ],
  prs: [
    snapPr(pr(1, { rollup: 'FAILURE' }), { author: 'alice' }), // her move: red CI
    snapPr(pr(2, { rollup: 'SUCCESS' }), { author: 'alice', conflicting: true }), // her move: rebase
    snapPr(pr(3, { draft: true }), { author: 'alice' }), // a draft: not pressing
    snapPr(pr(4, { rollup: 'SUCCESS' }), { reviewing: ['alice'] }), // she reviews it
    snapPr(pr(5, { rollup: 'SUCCESS' })), // next to review
    snapPr(pr(6, { rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', WARN]] })), // a decision
    snapPr(pr(7, { rollup: 'SUCCESS', comments: [['2026-11-26T10:00:00Z', OK]] }), { closes: [32] }), // ready
    snapPr(pr(8), { awaiting: true }), // runs to approve
    snapPr(pr(9, { rollup: 'SUCCESS', queue: { position: 1, state: 'UNMERGEABLE' } })), // blocked in the queue
    snapPr(pr(10, { labels: ['on-hold'] }), { author: 'alice', conflicting: true }), // on hold: nobody's today
  ],
  computedAt: NOW,
  planners: [],
  ...o,
});

/** Today's lists by stage; the parked ones only counted. */
const keys = (m: ReturnType<typeof buildToday>) =>
  Object.fromEntries(m.groups.map((g) => [g.id, g.items.map((i) => i.key)]));
const items = (m: ReturnType<typeof buildToday>) => m.groups.flatMap((g) => g.items);
const MAINTAINER = { roles: ['dev', 'maintainer'] };

describe('Today', () => {
  it('lists what waits on you, your reviews, a maintainer’s moves and your issues, by stage', () => {
    const m = buildToday('alice', snap(), MAINTAINER);
    expect(keys(m)).toEqual({
      // Her move, the review she is in, a maintainer's moves: #8's runs before its review.
      act: ['pr-1', 'pr-2', 'pr-4', 'pr-6', 'pr-7', 'pr-8', 'pr-9'],
      // Urgent #30 by its Priority before #5 to review.
      next: ['issue-30', 'pr-5'],
      // Quiet #31 first.
      flight: ['issue-31', 'issue-32'],
    });
    const why = (key: string) => items(m).find((i) => i.key === key)?.why;
    expect([why('pr-1'), why('pr-2'), why('pr-8'), why('pr-9'), why('pr-7')]).toEqual([
      'CI FAIL',
      'needs rebase',
      'runs to approve',
      'blocked in the merge queue',
      'ready to merge',
    ]);
    expect(why('pr-6')).toMatch(/^decide: /);
    expect(why('issue-30')).toBe('urgent, not started');
    expect(why('issue-31')).toBe('In progress, no PR, quiet for 7 days');
    expect(items(m).find((i) => i.key === 'issue-32')).toMatchObject({
      why: 'In progress',
      age: 'fresh',
      since: '2026-11-01T00:00:00Z',
      issue: { status: 'In progress', prs: [7] },
    });
    expect(items(m).find((i) => i.key === 'issue-30')?.rank).toEqual({
      priority: 'Urgent',
      label: null,
      review: false,
    });
    // #3, a draft, and #10, on hold: parked, counted.
    expect(m).toMatchObject({ maintainer: true, planner: false, count: 7, parked: 2, limited: 0, mainRed: null });
    // Counted by role too, for the role selector: both a dev's.
    expect(m.parkedBy).toEqual({ dev: { parked: 2, limited: 0 } });
    expect(m.groups.map((g) => [g.id, g.folded])).toEqual([
      ['act', false],
      ['next', false],
      ['flight', true],
    ]);
  });

  it("follows the planner's order: Priority, then her profile's and the team focus's labels, then the longest waiting", () => {
    const queue: QueueChoice = {
      profiles: [
        { id: 1, name: 'Release', description: '', entries: [{ label: 'ui', hard: false }] },
        { id: 2, name: '@alice', description: '', entries: [{ label: 'audio', hard: false }], owner: 'alice' },
      ],
      teamProfileId: 1,
      picks: {},
    };
    const at = (d: string) => `2026-11-${d}T00:00:00Z`;
    const s = snap({
      prs: [
        // Hers, all red: the one closing a High issue first, then the team's label, then the oldest.
        snapPr(pr(40, { rollup: 'FAILURE' }), { author: 'alice' }),
        snapPr(pr(41, { rollup: 'FAILURE', labels: ['UI'] }), { author: 'alice' }),
        snapPr(pr(42, { rollup: 'FAILURE' }), { author: 'alice', closes: [53] }),
      ],
      issues: [
        issue(50, null, { createdAt: at('01') }),
        issue(51, null, { labels: ['ui'], createdAt: at('05') }),
        issue(52, null, { labels: ['audio'], createdAt: at('06') }),
        issue(53, 'High', { createdAt: at('07') }),
        issue(54, 'Low', { labels: ['audio'], createdAt: at('02') }),
        issue(55, 'High', { createdAt: at('03') }),
        issue(56, 'Medium', { assignees: ['bob'] }), // not hers
        issue(57, 'Urgent'), // On hold: not at work
        issue(58, 'Urgent'), // not on the board
        issue(59, null, { labels: ['ui'], createdAt: at('04') }),
      ],
      board: [
        board(50, 'Todo'),
        board(51, 'Triage'), // not urgent: nobody's next yet
        board(52, 'Todo'),
        board(53, 'In progress'),
        board(54, 'Todo'),
        board(55, 'Todo'),
        board(56, 'Todo', { assignees: ['bob'] }),
        board(57, 'On hold'),
        board(59, 'Todo'),
      ],
    });
    const order = (q: QueueChoice) => {
      const m = buildToday('alice', { ...s, queue: q });
      return Object.fromEntries(m.groups.map((g) => [g.id, g.items.map((i) => [i.key, i.rank?.label ?? null])]));
    };
    // No profile: Priority, then the longest waiting.
    expect(order({ profiles: [], teamProfileId: null, picks: {} }).next?.map(([k]) => k)).toEqual([
      'issue-55',
      'issue-54',
      'issue-50',
      'issue-59',
      'issue-52',
    ]);
    // The team focus.
    expect(order(queue)).toEqual({
      act: [
        ['pr-42', null],
        ['pr-41', 'ui'],
        ['pr-40', null],
      ],
      next: [
        ['issue-55', null],
        ['issue-54', null],
        ['issue-59', 'ui'],
        ['issue-50', null],
        ['issue-52', null],
      ],
      flight: [['issue-53', null]],
    });
    // Her own labels come before the team focus's.
    expect(order({ ...queue, picks: { alice: 2 } }).next).toEqual([
      ['issue-55', null],
      ['issue-54', 'audio'],
      ['issue-52', 'audio'],
      ['issue-59', 'ui'],
      ['issue-50', null],
    ]);
    const m = buildToday('alice', { ...s, queue: { ...queue, picks: { alice: 2 } } });
    expect(m.focus).toEqual({ team: 'Release', mine: null, mineIsOwn: true });
    expect(m.groups.find((g) => g.id === 'act')?.items[0]?.rank).toEqual({
      priority: 'High',
      label: null,
      review: false,
    });
    expect(m.limited).toBe(0);

    // A limit of the team focus: only her ui issue is left to pick up, the others are parked;
    // her own PRs, already hers to move, and her work In progress all stay.
    const uiOnly: QueueChoice = {
      ...queue,
      profiles: [{ id: 1, name: 'Release', description: '', entries: [{ label: 'ui', hard: true }] }],
    };
    expect(order(uiOnly)).toEqual({
      act: [
        ['pr-42', null],
        ['pr-41', 'ui'],
        ['pr-40', null],
      ],
      next: [['issue-59', 'ui']],
      flight: [['issue-53', null]],
    });
    const limitedUi = buildToday('alice', { ...s, queue: uiOnly });
    expect(limitedUi.limited).toBe(4);
    expect(limitedUi.parkedBy?.dev?.limited).toBe(4);
  });

  it('ranks by the time an item shows: a PR in its lane, a flagged issue since its last update', () => {
    const m = buildToday(
      'alice',
      snap({
        prs: [
          // Opened first, but pushed to last: in its lane for less time.
          {
            ...snapPr(pr(60, { rollup: 'FAILURE', head: '2026-11-25T00:00:00Z' }), { author: 'alice' }),
            createdAt: '2026-11-01T00:00:00Z',
          },
          {
            ...snapPr(pr(61, { rollup: 'FAILURE', head: '2026-11-22T00:00:00Z' }), { author: 'alice' }),
            createdAt: '2026-11-15T00:00:00Z',
          },
        ],
        issues: [
          issue(70, 'Urgent', { createdAt: '2026-11-01T00:00:00Z' }),
          issue(71, 'Urgent', { createdAt: '2026-11-10T00:00:00Z' }),
        ],
        board: [
          board(70, 'Todo', { updatedAt: '2026-11-20T00:00:00Z' }),
          board(71, 'Todo', { updatedAt: '2026-11-12T00:00:00Z' }),
        ],
      }),
    );
    const group = (id: string) => m.groups.find((g) => g.id === id)?.items.map((i) => [i.key, i.since]);
    expect(group('act')?.map(([k]) => k)).toEqual(['pr-61', 'pr-60']);
    expect(group('next')).toEqual([
      ['issue-71', '2026-11-12T00:00:00Z'],
      ['issue-70', '2026-11-20T00:00:00Z'],
    ]);
  });

  it('places the next reviews by the PR review entry, and counts what the limits take, once', () => {
    const focus = (entries: QueueChoice['profiles'][number]['entries']): QueueChoice => ({
      profiles: [{ id: 1, name: 'Focus', description: '', entries }],
      teamProfileId: 1,
      picks: {},
    });
    const tags = (m: ReturnType<typeof buildToday>, key: string) => {
      const i = items(m).find((x) => x.key === key);
      return [i?.rank?.label ?? null, i?.rank?.review ?? null];
    };
    // A soft review entry: the next reviews say it placed them; the review she is in doesn't match it.
    const soft = buildToday('alice', snap({ queue: focus([{ review: true, hard: false }]) }));
    expect(tags(soft, 'pr-4')).toEqual([null, false]);
    expect(tags(soft, 'pr-5')).toEqual(['PR review', true]);
    expect(keys(soft).next).toEqual(['issue-30', 'pr-5', 'pr-8']);
    expect(soft.limited).toBe(0);

    // A ui limit: #5 and #8 lose their places in the next reviews; #6 to #9, a maintainer's
    // moves without ui, go too; and her Todo issue. Each counted once.
    const ui = focus([{ label: 'ui', hard: true }]);
    const maintainer = buildToday('alice', snap({ queue: ui }), MAINTAINER);
    expect(keys(maintainer).act).toEqual(['pr-1', 'pr-2', 'pr-4']);
    expect(keys(maintainer).next).toEqual([]);
    expect(maintainer.limited).toBe(5 + 1);
    // Not a maintainer: only #5, #8 and the issue would have shown.
    expect(buildToday('alice', snap({ queue: ui })).limited).toBe(2 + 1);

    // A limit on reviews keeps the next reviews, and leaves a maintainer's moves alone; the issue is parked.
    const reviewsOnly = buildToday('alice', snap({ queue: focus([{ review: true, hard: true }]) }), MAINTAINER);
    expect(keys(reviewsOnly).next).toEqual(['pr-5']);
    expect(keys(reviewsOnly).act).toEqual(['pr-1', 'pr-2', 'pr-4', 'pr-6', 'pr-7', 'pr-8', 'pr-9']);
    expect(reviewsOnly.limited).toBe(1);
  });

  it('lists the issues you claimed from any column until In progress, whatever the limits: you chose them', () => {
    const claim = (number: number) => ({ number, login: 'Alice', at: '2026-11-27T09:00:00Z' });
    const claimed = snap({
      // In the snapshot a claim is among the assignees already (withClaims).
      issues: [issue(34, null), issue(35, null), issue(36, null), issue(37, null), issue(38, null), issue(39, null)],
      board: [
        board(34, 'Backlog'),
        board(35, 'Backlog'),
        // On no board, and on to its review.
        { ...board(36, 'Todo'), boardStatus: null },
        board(37, 'Waiting Review'),
        board(38, 'Todo'),
        board(39, 'Todo'),
      ],
      claims: [claim(34), claim(36), claim(37), claim(38)],
      queue: {
        profiles: [{ id: 1, name: 'Focus', description: '', entries: [{ label: 'ui', hard: true }] }],
        teamProfileId: 1,
        picks: {},
      },
    });
    const m = buildToday('alice', claimed);
    // #35, assigned on GitHub in Backlog, is no work yet; #37 is with the QA; #39 is past the limit.
    expect(keys(m).next?.filter((k) => k.startsWith('issue-'))).toEqual(['issue-34', 'issue-36', 'issue-38']);
    expect(keys(m).others).toEqual(['issue-37']);
    expect(items(m).find((i) => i.key === 'issue-34')).toMatchObject({
      why: 'you claimed it',
      relation: 'claimer',
      issue: { number: 34, status: 'Backlog' },
    });
    const work = buildMyWork('alice', claimed);
    expect(work.items.find((i) => i.key === 'issue-39')).toMatchObject({ stage: 'parked', limited: true });
  });

  it('lists the issues given to you as QA in Waiting Review, until you comment after they got there', () => {
    const qa = (n: number, o: Partial<SnapshotBoardIssue> = {}) =>
      board(n, 'Waiting Review', {
        assignees: ['bob'],
        labels: ['QA-Assigned'],
        qa: 'Alice',
        statusSince: '2026-11-25T00:00:00Z',
        ...o,
      });
    const m = buildToday(
      'alice',
      snap({
        issues: [issue(40, null), issue(41, 'High')],
        board: [
          qa(40, { statusSince: '2026-11-20T00:00:00Z' }),
          qa(41),
          // Her note after it got there: her part is done.
          qa(42, { qaCommentedAt: '2026-11-26T00:00:00Z' }),
          // A note from an earlier round: back in Waiting Review since, hers again.
          qa(43, { statusSince: '2026-11-27T00:00:00Z', qaCommentedAt: '2026-11-26T00:00:00Z' }),
          // Not hers, not labelled, not yet waiting for a test.
          qa(44, { qa: 'carol' }),
          qa(45, { labels: [] }),
          qa(46, { boardStatus: 'In progress' }),
        ],
      }),
      { roles: ['dev', 'qa'] },
    );
    // High first; then the longest waiting, her own PRs among them.
    expect(keys(m).act).toEqual(['test-41', 'test-40', 'pr-1', 'pr-2', 'pr-4', 'test-43']);
    expect(items(m).find((i) => i.key === 'test-40')).toMatchObject({
      why: 'waiting for your test',
      since: '2026-11-20T00:00:00Z',
      age: 'stuck',
      role: 'qa',
      issue: { number: 40, status: 'Waiting Review', prs: [] },
    });
    // Two hats: each item says which.
    expect(m.tagRoles).toBe(true);
    expect(items(m).find((i) => i.key === 'pr-1')?.role).toBe('dev');

    // The limits hold for it as for her issues: parked when they take it.
    const ui: QueueChoice = {
      profiles: [{ id: 1, name: 'Focus', description: '', entries: [{ label: 'ui', hard: true }] }],
      teamProfileId: 1,
      picks: {},
    };
    const limited = buildToday('alice', snap({ queue: ui, board: [qa(41)], issues: [issue(41, null)] }));
    expect(keys(limited).act).toEqual(['pr-1', 'pr-2', 'pr-4']);
    // With #5 and #8, next to review without ui.
    expect(limited.limited).toBe(1 + 2);
  });

  it("keeps a maintainer's moves to the label limits: the PR's labels or its issues'", () => {
    const own = (entries: QueueChoice['profiles'][number]['entries']): QueueChoice => ({
      profiles: [{ id: 1, name: '@alice', description: '', entries, owner: 'alice' }],
      teamProfileId: null,
      picks: { alice: 1 },
    });
    const base = snap();
    const m = buildToday(
      'alice',
      snap({
        queue: own([
          { review: true, hard: true },
          { label: 'renderer', hard: true },
        ]),
        // #6 has the label; #7 closes an issue that has it.
        prs: base.prs.map((p) => (p.number === 6 ? { ...p, labels: ['Renderer'] } : p)),
        issues: base.issues.map((i) => (i.number === 32 ? { ...i, labels: ['renderer'] } : i)),
      }),
      MAINTAINER,
    );
    const maintain = items(m).filter((i) => i.relation === 'maintainer');
    // #8 has neither, but is next for her to review: its runs to approve show first.
    expect(maintain.map((i) => i.key).sort()).toEqual(['pr-6', 'pr-7', 'pr-8']);
    expect(maintain.filter((i) => i.key !== 'pr-8').map((i) => i.rank?.label)).toEqual(['renderer', 'renderer']);
  });

  it("keeps a maintainer's own PR, and runs to approve on a PR suggested for review, whatever the label limits", () => {
    const ui: QueueChoice = {
      profiles: [
        {
          id: 1,
          name: 'Focus',
          description: '',
          entries: [
            { review: true, hard: true },
            { label: 'ui', hard: true },
          ],
        },
      ],
      teamProfileId: 1,
      picks: {},
    };
    const base = snap();
    // #6 waits for her decision on her own PR; #8's runs wait, and it is next for her to review.
    const m = buildToday(
      'alice',
      snap({ queue: ui, prs: base.prs.map((p) => (p.number === 6 ? { ...p, author: 'alice' } : p)) }),
      MAINTAINER,
    );
    const maintain = items(m).filter((i) => i.relation === 'maintainer');
    expect(maintain.map((i) => i.key).sort()).toEqual(['pr-6', 'pr-8']);
    expect(maintain.find((i) => i.key === 'pr-8')?.why).toBe('runs to approve');
    expect(keys(m).next).toEqual(['pr-5']);
    // #7, #9, and her Todo issue.
    expect(m.limited).toBe(2 + 1);
  });

  it('gives the maintainer’s moves to the maintainer role, not to planners', () => {
    const planner = buildToday('alice', snap({ planners: ['ALICE'] }), { roles: ['dev'] });
    expect(planner.planner).toBe(true);
    expect(items(planner).some((i) => i.relation === 'maintainer')).toBe(false);
    expect(items(buildToday('alice', snap(), MAINTAINER)).some((i) => i.relation === 'maintainer')).toBe(true);
    expect(items(buildToday('alice', snap())).some((i) => i.relation === 'maintainer')).toBe(false);
  });

  it('shows each item once, where it presses most, and parks conflicting drafts', () => {
    const m = buildToday(
      'alice',
      snap({
        prs: [
          // Hers, conflicting, with a decision to take: waiting on her first.
          snapPr(pr(20, { rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', WARN]] }), {
            author: 'alice',
            conflicting: true,
          }),
          // She reviews it, and it is ready: her review first.
          snapPr(pr(21, { rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', OK]] }), { reviewing: ['alice'] }),
          // A draft of hers that conflicts: still being written.
          snapPr(pr(22, { draft: true }), { author: 'alice', conflicting: true }),
        ],
      }),
      MAINTAINER,
    );
    const all = m.groups.flatMap((g) => g.items.map((i) => `${g.id}:${i.key}:${i.reason}`));
    expect(all.filter((k) => /:pr-2[012]:/.test(k))).toEqual(['act:pr-20:conflict', 'act:pr-21:reviewing']);
    expect(m.parked).toBe(1);
  });

  it('lists your sessions waiting on you, from an online reporter only, the longest waiting first', () => {
    const session = (id: string, lastAt: string | null) => ({
      id,
      state: 'waiting' as const,
      startedAt: '2026-11-28T08:00:00Z',
      lastAt,
    });
    const row = (login: string, machine: string, reportedAt: string, sessions: ReturnType<typeof session>[]) => ({
      login,
      machine,
      reportedAt,
      sessions,
      task: null,
    });
    const m = buildToday(
      'alice',
      snap({
        prs: [],
        agents: [
          row('Alice', 'pc', '2026-11-28T09:55:00Z', [
            session('s1', '2026-11-28T09:50:00Z'),
            session('s2', '2026-11-28T08:30:00Z'),
          ]),
          // Her laptop's reporter stopped an hour ago: its sessions aren't current.
          row('alice', 'laptop', '2026-11-28T09:00:00Z', [session('s3', '2026-11-28T08:59:00Z')]),
          row('bob', 'pc', '2026-11-28T09:55:00Z', [session('s4', '2026-11-28T09:00:00Z')]),
        ],
      }),
    );
    const act = m.groups.find((g) => g.id === 'act');
    expect(act?.items.map((i) => [i.key, i.age])).toEqual([
      ['session-pc-s2', 'stuck'],
      ['session-pc-s1', 'fresh'],
    ]);
    expect(act?.items[0]).toMatchObject({
      why: 'a Claude session waits for you',
      session: { machine: 'pc', task: null, waitingFor: null, startedAt: '2026-11-28T08:00:00Z', pr: null },
    });
  });

  it('says what a session waits for, and the PR it works on', () => {
    const m = buildToday(
      'alice',
      snap({
        prs: [snapPr(pr(3935, {}), { author: 'bob' })],
        agents: [
          {
            login: 'alice',
            machine: 'pc',
            reportedAt: '2026-11-28T09:55:00Z',
            sessions: [
              {
                id: 's1',
                state: 'waiting',
                startedAt: null,
                lastAt: '2026-11-28T09:50:00Z',
                waitingFor: 'question',
                pr: 3935,
              },
              {
                id: 's2',
                state: 'waiting',
                startedAt: null,
                lastAt: '2026-11-28T09:51:00Z',
                waitingFor: 'permission',
                pr: 77,
              },
            ],
            task: null,
          },
        ],
      }),
    );
    const sessions = items(m).filter((i) => i.kind === 'session');
    expect(sessions.map((i) => [i.why, i.session?.pr])).toEqual([
      ['Claude asks you a question', { number: 3935, title: 'PR 3935' }],
      // A PR the Hub doesn't follow (closed, another repository, hidden from them): none.
      ['Claude asks for your approval', null],
    ]);
  });

  it("says when main's CI is red", () => {
    const m = buildToday(
      'alice',
      snap({
        repo: {
          owner: 'o',
          name: 'n',
          defaultBranch: 'main',
          head: { sha: 'abc', message: 'm', committedAt: NOW },
          headRollup: { state: 'FAILURE', contexts: [], source: 'graphql' },
        } as Snapshot['repo'],
      }),
    );
    expect(m.mainRed?.state).toBe('Fail');
  });

  it('is a per-user widget, built with the roles', () => {
    const m = buildPerUser('today', { login: 'alice', roles: ['dev', 'maintainer'] }, snap());
    expect(m).toMatchObject({ id: 'today', login: 'alice', maintainer: true, roles: ['dev'] });
  });
});

describe('what they did lately, for Done today', () => {
  it("keeps their reviews posted and their PRs merged in the last 36 hours, nobody else's", () => {
    const merged = (number: number, author: string, at: string) => ({
      number,
      title: `PR ${number}`,
      url: 'u',
      author,
      at,
    });
    const m = buildToday(
      'Alice',
      snap({
        reviewsPosted: [
          { pr: 40, author: 'alice', at: '2026-11-28T08:00:00.000Z' },
          { pr: 41, author: 'bob', at: '2026-11-28T08:00:00.000Z' },
          // Her own review of her own PR: not a review done.
          { pr: 50, author: 'alice', at: '2026-11-28T08:30:00.000Z' },
          // Two days ago: not today, wherever the reader is.
          { pr: 39, author: 'alice', at: '2026-11-26T08:00:00.000Z' },
        ],
        activity: {
          merged: [
            merged(50, 'alice', '2026-11-28T09:00:00.000Z'),
            merged(51, 'bob', '2026-11-28T09:00:00.000Z'),
            merged(49, 'alice', '2026-11-26T09:00:00.000Z'),
          ],
          opened: [],
        },
      }),
    );
    expect(m.done?.reviewed).toEqual([{ pr: 40, at: '2026-11-28T08:00:00.000Z' }]);
    expect(m.done?.merged.map((x) => x.number)).toEqual([50]);
  });

  it("counts a contributor's PR they merged, and theirs whoever merged it, each once", () => {
    const merged = (number: number, author: string, mergedBy: string | null) => ({
      number,
      title: `PR ${number}`,
      url: 'u',
      author,
      mergedBy,
      at: '2026-11-28T09:00:00.000Z',
    });
    const m = buildToday(
      'Alice',
      snap({
        activity: {
          merged: [
            // A contributor's, merged by her.
            merged(60, 'carol', 'ALICE'),
            // Hers, merged by someone else.
            merged(61, 'alice', 'bob'),
            // Hers, merged by her: once.
            merged(62, 'alice', 'alice'),
            // Nobody she knows: not hers to count.
            merged(63, 'carol', 'bob'),
            // A contributor's, who merged it unknown.
            merged(64, 'carol', null),
          ],
          opened: [],
        },
      }),
    );
    expect(m.done?.merged.map((x) => x.number)).toEqual([60, 61, 62]);
  });
});
