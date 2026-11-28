import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { QueueChoice } from '../../src/domain/priorities.js';
import {
  buildPerUser,
  type MeModel,
  type Snapshot,
  type SnapshotIssue,
  type SnapshotPr,
} from '../../src/widgets/model.js';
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
  planners: ['ALICE'],
  ...o,
});

const keys = (m: ReturnType<typeof buildToday>) =>
  Object.fromEntries(m.groups.map((g) => [g.id, g.items.map((i) => i.key)]));

describe('Today', () => {
  it('lists what waits on you, your reviews, a maintainer’s work and your issues', () => {
    const m = buildToday('alice', snap());
    const { maintain, ...rest } = keys(m);
    // Every issue of hers at work, #32 with its PR. Urgent #30 first; then
    // #32, waiting since opened, before quiet #31, since its last update.
    expect(rest).toEqual({
      you: ['pr-1', 'pr-2'],
      review: ['pr-4', 'pr-5'],
      issues: ['issue-30', 'issue-32', 'issue-31'],
    });
    // #8's runs wait for approval: a maintainer's first, so not also next to review.
    expect([...(maintain ?? [])].sort()).toEqual(['pr-6', 'pr-7', 'pr-8', 'pr-9']);
    const why = (key: string) => m.groups.flatMap((g) => g.items).find((i) => i.key === key)?.why;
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
    const item = (key: string) => m.groups.flatMap((g) => g.items).find((i) => i.key === key);
    expect(item('issue-32')).toMatchObject({
      why: 'In progress',
      age: 'fresh',
      since: '2026-11-01T00:00:00Z',
      issue: { status: 'In progress', prs: [7] },
    });
    expect(item('issue-30')?.rank).toEqual({ priority: 'Urgent', label: null, review: false });
    expect(m).toMatchObject({ planner: true, count: 11, mainRed: null });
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
      planners: [],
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
      ],
      board: [
        board(50, 'Todo'),
        board(51, 'Triage'),
        board(52, 'Todo'),
        board(53, 'In progress'),
        board(54, 'Todo'),
        board(55, 'Todo'),
        board(56, 'Todo', { assignees: ['bob'] }),
        board(57, 'On hold'),
      ],
    });
    const order = (q: QueueChoice) => {
      const m = buildToday('alice', { ...s, queue: q });
      return Object.fromEntries(m.groups.map((g) => [g.id, g.items.map((i) => [i.key, i.rank?.label ?? null])]));
    };
    // No profile: Priority, then the longest waiting.
    expect(order({ profiles: [], teamProfileId: null, picks: {} }).issues?.map(([k]) => k)).toEqual([
      'issue-55',
      'issue-53',
      'issue-54',
      'issue-50',
      'issue-51',
      'issue-52',
    ]);
    // The team focus.
    expect(order(queue)).toEqual({
      you: [
        ['pr-42', null],
        ['pr-41', 'ui'],
        ['pr-40', null],
      ],
      issues: [
        ['issue-55', null],
        ['issue-53', null],
        ['issue-54', null],
        ['issue-51', 'ui'],
        ['issue-50', null],
        ['issue-52', null],
      ],
    });
    // Her own labels come before the team focus's.
    expect(order({ ...queue, picks: { alice: 2 } }).issues).toEqual([
      ['issue-55', null],
      ['issue-53', null],
      ['issue-54', 'audio'],
      ['issue-52', 'audio'],
      ['issue-51', 'ui'],
      ['issue-50', null],
    ]);
    const m = buildToday('alice', { ...s, queue: { ...queue, picks: { alice: 2 } } });
    expect(m.focus).toEqual({ team: 'Release', mine: null, mineIsOwn: true });
    expect(m.groups.find((g) => g.id === 'you')?.items[0]?.rank).toEqual({
      priority: 'High',
      label: null,
      review: false,
    });
    expect(m.limited).toBe(0);

    // A limit of the team focus: only her ui issue is left to pick up, the others are counted;
    // her own PRs, already hers to move, all stay.
    const uiOnly: QueueChoice = {
      ...queue,
      profiles: [{ id: 1, name: 'Release', description: '', entries: [{ label: 'ui', hard: true }] }],
    };
    const limited = buildToday('alice', { ...s, queue: uiOnly });
    expect(order(uiOnly)).toEqual({
      you: [
        ['pr-42', null],
        ['pr-41', 'ui'],
        ['pr-40', null],
      ],
      issues: [['issue-51', 'ui']],
    });
    expect(limited.limited).toBe(5);
  });

  it('ranks by the time an item shows: a PR in its Ship lane, a flagged issue since its last update', () => {
    const m = buildToday(
      'alice',
      snap({
        planners: [],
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
    expect(group('you')?.map(([k]) => k)).toEqual(['pr-61', 'pr-60']);
    expect(group('issues')).toEqual([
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
    const tags = (m: ReturnType<typeof buildToday>, id: string) =>
      m.groups.find((g) => g.id === id)?.items.map((i) => [i.key, i.rank?.label ?? null, i.rank?.review ?? null]);
    // A soft review entry: the next reviews say it placed them; the reviews she is in don't match it.
    const soft = buildToday('alice', snap({ queue: focus([{ review: true, hard: false }]) }));
    expect(tags(soft, 'review')).toEqual([
      ['pr-4', null, false],
      ['pr-5', 'PR review', true],
    ]);
    expect(soft.limited).toBe(0);

    // A ui limit: #5 and #8 lose their places in the next reviews; #6 to #9, a maintainer's
    // work without ui, go too. Each PR is counted once, with her three issues.
    const ui = focus([{ label: 'ui', hard: true }]);
    const planner = buildToday('alice', snap({ queue: ui }));
    expect(keys(planner).review).toEqual(['pr-4']);
    expect(keys(planner).maintain).toEqual([]);
    expect(keys(planner).issues).toBeUndefined();
    expect(planner.limited).toBe(5 + 3);
    // Not a planner: only #5 and #8 would have shown.
    expect(buildToday('alice', snap({ queue: ui, planners: [] })).limited).toBe(2 + 3);

    // A limit on reviews keeps the next reviews, and leaves a maintainer's work alone; the issues are counted.
    const reviewsOnly = buildToday('alice', snap({ queue: focus([{ review: true, hard: true }]) }));
    expect(keys(reviewsOnly).review).toEqual(['pr-4', 'pr-5']);
    expect([...(keys(reviewsOnly).maintain ?? [])].sort()).toEqual(['pr-6', 'pr-7', 'pr-8', 'pr-9']);
    expect(reviewsOnly.limited).toBe(3);
  });

  it('lists the issues you claimed from any column until past In progress, whatever the limits: you chose them (My queue: from Todo)', () => {
    const claim = (number: number) => ({ number, login: 'Alice', at: '2026-11-27T09:00:00Z' });
    const claimed = snap({
      // In the snapshot a claim is among the assignees already (withClaims).
      issues: [issue(34, null), issue(35, null), issue(36, null), issue(37, null)],
      board: [
        board(34, 'Backlog'),
        board(35, 'Backlog'),
        // On no board, and on to its review.
        { ...board(36, 'Todo'), boardStatus: null },
        board(37, 'Waiting Review'),
      ],
      claims: [claim(34), claim(36), claim(37)],
      queue: {
        profiles: [{ id: 1, name: 'Focus', description: '', entries: [{ label: 'ui', hard: true }] }],
        teamProfileId: 1,
        picks: {},
      },
    });
    const m = buildToday('alice', claimed);
    // #35, assigned on GitHub in Backlog, is no work yet; #37 is QA's turn.
    expect(keys(m).issues).toEqual(['issue-34', 'issue-36']);
    expect(m.groups.find((g) => g.id === 'issues')?.items[0]).toMatchObject({
      why: 'you claimed it',
      issue: { number: 34, status: 'Backlog' },
    });
    // My queue too, past the ui limit, but only from the board's Todo: #38; the limit leaves #39 out.
    const me = buildPerUser('me', 'alice', {
      ...claimed,
      issues: [...claimed.issues, issue(38, null), issue(39, null)],
      board: [...claimed.board, board(38, 'Todo'), board(39, 'Todo')],
      claims: [...(claimed.claims ?? []), claim(38)],
    }) as unknown as MeModel;
    expect(me.up.flatMap((u) => (u.kind === 'issue' ? [u.issue.number] : []))).toEqual([38]);
    expect(me.limited).toBeGreaterThanOrEqual(1);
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
    );
    // High first; then the longest waiting.
    expect(keys(m).test).toEqual(['test-41', 'test-40', 'test-43']);
    const item = m.groups.find((g) => g.id === 'test')?.items[1];
    expect(item).toMatchObject({
      why: 'waiting for your test',
      since: '2026-11-20T00:00:00Z',
      age: 'stuck',
      issue: { number: 40, status: 'Waiting Review', prs: [] },
    });
    // After the reviews, before a maintainer's work.
    expect(m.groups.map((g) => g.id)).toEqual(['you', 'review', 'test', 'maintain']);

    // The limits hold for it as for her issues: counted when they take it.
    const ui: QueueChoice = {
      profiles: [{ id: 1, name: 'Focus', description: '', entries: [{ label: 'ui', hard: true }] }],
      teamProfileId: 1,
      picks: {},
    };
    const limited = buildToday('alice', snap({ queue: ui, board: [qa(41)], issues: [issue(41, null)] }));
    expect(keys(limited).test).toBeUndefined();
    // With the five PRs without ui (next to review, a maintainer's work).
    expect(limited.limited).toBe(1 + 5);
  });

  it("keeps a maintainer's work to the label limits: the PR's labels or its issues'", () => {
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
    );
    const maintain = m.groups.find((g) => g.id === 'maintain')?.items ?? [];
    // #8 has neither, but is next for her to review: its runs to approve show first.
    expect(maintain.map((i) => i.key).sort()).toEqual(['pr-6', 'pr-7', 'pr-8']);
    expect(maintain.filter((i) => i.key !== 'pr-8').map((i) => i.rank?.label)).toEqual(['renderer', 'renderer']);
  });

  it("keeps a planner's own PR, and runs to approve on a PR suggested for review, whatever the label limits", () => {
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
    );
    expect([...(keys(m).maintain ?? [])].sort()).toEqual(['pr-6', 'pr-8']);
    const runs = m.groups.find((g) => g.id === 'maintain')?.items.find((i) => i.key === 'pr-8');
    expect(runs?.why).toBe('runs to approve');
    expect(keys(m).review).toEqual(['pr-4', 'pr-5']);
    // #7 and #9 only.
    expect(m.limited).toBe(2 + 3);
  });

  it("leaves the maintainer's group to planners", () => {
    const m = buildToday('alice', snap({ planners: [] }));
    expect(m.groups.map((g) => g.id)).toEqual(['you', 'review', 'issues']);
    // A planner with nothing to do still sees the group, empty.
    const calm = buildToday('alice', snap({ prs: [] }));
    // Without a PR, #32 In progress has gone quiet too.
    expect(calm.groups.map((g) => [g.id, g.items.length])).toEqual([
      ['maintain', 0],
      ['issues', 3],
    ]);
  });

  it('shows each item once, where it presses most, and leaves conflicting drafts alone', () => {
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
    );
    const all = m.groups.flatMap((g) => g.items.map((i) => `${g.id}:${i.key}`));
    expect(all.filter((k) => k.endsWith(':pr-20') || k.endsWith(':pr-21') || k.endsWith(':pr-22'))).toEqual([
      'you:pr-20',
      'review:pr-21',
    ]);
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
    const you = m.groups.find((g) => g.id === 'you');
    expect(you?.items.map((i) => [i.key, i.age])).toEqual([
      ['session-pc-s2', 'stuck'],
      ['session-pc-s1', 'fresh'],
    ]);
    expect(you?.items[0]).toMatchObject({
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
    const items = m.groups.find((g) => g.id === 'you')?.items ?? [];
    expect(items.map((i) => [i.why, i.session?.pr])).toEqual([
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

  it('is a per-user widget', () => {
    const m = buildPerUser('today', 'alice', snap());
    expect(m).toMatchObject({ id: 'today', login: 'alice' });
  });
});
