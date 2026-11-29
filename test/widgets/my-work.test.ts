import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { QueueChoice } from '../../src/domain/priorities.js';
import type { Snapshot, SnapshotIssue, SnapshotPr } from '../../src/widgets/model.js';
import { buildMyWork, type MyWork, STAGES, type Stage, workRoles } from '../../src/widgets/my-work.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';
import { pr } from '../fixtures/prs/cases.js';

// The fixtures' commits are at 2026-11-20T10:00Z, eight days before NOW.
const NOW = '2026-11-28T10:00:00.000Z';
const RECENT = '2026-11-27T10:00:00Z';
const OK = '## Review\n**Verdict: ✅ ready to merge**';
const WARN = '## Review\n**Verdict: ⚠️**';

function snapPr(
  node: GqlPullRequest,
  o: {
    author?: string;
    association?: string;
    reviewing?: string[];
    conflicting?: boolean;
    awaiting?: boolean;
    closes?: number[];
    bot?: boolean;
  } = {},
): SnapshotPr {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: o.author ?? 'bob',
    authorAssociation: o.association ?? 'MEMBER',
    isBot: o.bot ?? false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    createdAt: '2026-11-19T00:00:00Z',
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

/** Alice's work: her PRs in every lane, reviews, issues in every column. */
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues: [
    issue(30, 'Urgent'),
    issue(31, null),
    issue(32, null),
    issue(33, 'Urgent'),
    issue(34, 'Urgent'),
    issue(35, null),
    issue(36, null),
    issue(37, null, { issueType: 'Epic' }),
    issue(38, null),
  ],
  board: [
    board(30, 'Todo'), // urgent, not started
    board(31, 'In progress'), // quiet, no PR
    board(32, 'In progress'), // has a PR
    board(33, 'In progress', { assignees: ['bob'] }), // not hers
    board(34, 'Triage'), // urgent in Triage
    board(35, 'Triage'), // not urgent: nobody's next
    board(36, 'Waiting Review'), // with the QA
    board(37, 'Todo', { issueType: 'Epic' }), // an epic: never
    board(38, 'Todo'),
  ],
  prs: [
    snapPr(pr(1, { rollup: 'FAILURE' }), { author: 'alice' }), // red CI
    snapPr(pr(2, { rollup: 'SUCCESS' }), { author: 'alice', conflicting: true }), // a rebase
    snapPr(pr(3, { draft: true }), { author: 'alice', conflicting: true }), // a draft: parked, conflict or not
    snapPr(pr(4, { rollup: 'SUCCESS' }), { reviewing: ['alice'] }), // she reviews it
    snapPr(pr(5, { rollup: 'SUCCESS' })), // next to review
    snapPr(pr(6, { rollup: 'SUCCESS', comments: [[RECENT, WARN]] })), // a decision
    snapPr(pr(7, { rollup: 'SUCCESS', comments: [[RECENT, OK]] }), { closes: [32] }), // ready
    snapPr(pr(8), { awaiting: true }), // runs to approve
    snapPr(pr(9, { rollup: 'SUCCESS', queue: { position: 1, state: 'UNMERGEABLE' } })), // blocked in the queue
    snapPr(pr(10, { labels: ['on-hold'] }), { author: 'alice', conflicting: true }), // on hold
    snapPr(pr(11, { rollup: 'SUCCESS', comments: [[RECENT, WARN]] }), { author: 'alice' }), // hers, to decide
    snapPr(pr(12, { rollup: 'SUCCESS', comments: [[RECENT, OK]] }), { author: 'alice' }), // hers, ready
    snapPr(pr(13, { rollup: 'SUCCESS', queue: { position: 2, state: 'QUEUED' } }), { author: 'alice' }), // queued
    snapPr(pr(14, { rollup: 'SUCCESS' }), { author: 'alice' }), // hers, in review
    snapPr(pr(15, { rollup: 'SUCCESS' }), { author: 'alice', awaiting: true }), // hers, runs pending
    snapPr(pr(16, { rollup: 'SUCCESS', labels: ['waiting-for-slot'] }), { author: 'alice' }), // a slot
    snapPr(pr(17, { rollup: 'SUCCESS' }), { bot: true }), // a bot's: never
  ],
  computedAt: NOW,
  planners: [],
  ...o,
});

const stages = (m: MyWork) =>
  Object.fromEntries(STAGES.map((s) => [s, m.items.filter((i) => i.stage === s).map((i) => i.key)])) as Record<
    Stage,
    string[]
  >;
const item = (m: MyWork, key: string) => m.items.find((i) => i.key === key);
const DEV = { roles: ['dev'] };
const MAINTAINER = { roles: ['dev', 'maintainer'] };

describe('a person’s work', () => {
  it('places each of a dev’s items in the stage of its next move', () => {
    const m = buildMyWork('alice', snap(), DEV);
    expect(stages(m)).toEqual({
      // Her move and the review she is in; then, by rank, the urgent issues, the oldest one, the reviews.
      act: ['pr-1', 'pr-2', 'pr-4'],
      // #8's runs wait for approval: a maintainer's move, but for her only a review.
      next: ['issue-30', 'issue-34', 'issue-38', 'pr-5', 'pr-8'],
      // Quiet first; then by rank.
      flight: ['issue-31', 'issue-32', 'pr-11', 'pr-12', 'pr-13'],
      others: ['issue-36', 'pr-14', 'pr-15', 'pr-16'],
      parked: ['pr-3', 'pr-10'],
    });
    expect(m.counts).toEqual({ act: 3, next: 5, flight: 5, others: 4, parked: 2 });
    expect(m).toMatchObject({ planner: false, maintainer: false, roles: ['dev'], mainRed: null });
    const reasons = Object.fromEntries(m.items.map((i) => [i.key, i.reason]));
    expect(reasons).toMatchObject({
      'pr-1': 'ci-failed',
      'pr-2': 'conflict',
      'pr-3': 'draft',
      'pr-4': 'reviewing',
      'pr-5': 'next-review',
      'pr-10': 'on-hold',
      'pr-11': 'awaits-decision',
      'pr-12': 'ready',
      'pr-13': 'merge-queue',
      'pr-14': 'in-review',
      'pr-15': 'runs-pending',
      'pr-16': 'slot',
      'issue-30': 'urgent',
      'issue-31': 'in-progress',
      'issue-34': 'urgent',
      'issue-36': 'with-qa',
      'issue-38': 'todo',
    });
    expect(item(m, 'pr-2')).toMatchObject({ why: 'needs rebase', flags: { conflict: true }, relation: 'author' });
    expect(item(m, 'issue-31')).toMatchObject({ flags: { quiet: true }, why: 'In progress, no PR, quiet for 7 days' });
    expect(item(m, 'issue-32')).toMatchObject({ issue: { prs: [7] }, flags: {} });
    // Every item the dev's: no role tag to tell.
    expect(new Set(m.items.map((i) => i.role))).toEqual(new Set(['dev']));
  });

  it('waits on one clock: a PR since its lane, an issue since opened unless urgent or quiet', () => {
    const m = buildMyWork('alice', snap(), DEV);
    expect(item(m, 'issue-38')?.since).toBe('2026-11-01T00:00:00Z'); // opened
    expect(item(m, 'issue-30')?.since).toBe('2026-11-10T00:00:00Z'); // urgent: since its update
    expect(item(m, 'issue-31')?.since).toBe('2026-11-10T00:00:00Z'); // quiet: since its update
    expect(item(m, 'pr-1')?.since).toBe('2026-11-20T10:00:00Z'); // red CI: since her last commit
    expect(
      item(buildMyWork('alice', snap({ prs: [{ ...snap().prs[11], reviewedAt: RECENT } as SnapshotPr] }), DEV), 'pr-12')
        ?.since,
    ).toBe(RECENT); // ready: since its review
    expect(item(m, 'issue-30')).toMatchObject({ age: 'stuck', flags: { urgent: true } });
  });

  it('gives a maintainer dev the maintainer’s moves, and a planner none of them', () => {
    const asMaintainer = buildMyWork('alice', snap(), MAINTAINER);
    const act = stages(asMaintainer).act;
    // #6 to decide, #7 ready, #8's runs, #9 blocked; her own #11 and #12 come up to act, once.
    for (const k of ['pr-6', 'pr-7', 'pr-8', 'pr-9', 'pr-11', 'pr-12']) expect(act).toContain(k);
    expect(asMaintainer.items.filter((i) => i.key === 'pr-11')).toHaveLength(1);
    expect(item(asMaintainer, 'pr-11')).toMatchObject({ stage: 'act', reason: 'decision', relation: 'maintainer' });
    expect(item(asMaintainer, 'pr-8')).toMatchObject({ reason: 'runs-to-approve', role: 'dev' });
    expect(item(asMaintainer, 'pr-9')?.reason).toBe('queue-blocked');
    expect(item(asMaintainer, 'pr-7')?.reason).toBe('to-merge');
    expect(asMaintainer.maintainer).toBe(true);

    const asPlanner = buildMyWork('alice', snap({ planners: ['ALICE'] }), DEV);
    expect(asPlanner.planner).toBe(true);
    expect(asPlanner.items.some((i) => i.relation === 'maintainer')).toBe(false);
    for (const i of asPlanner.items.filter((x) => x.relation === 'planner'))
      expect(['runs-to-approve', 'decision', 'to-merge', 'queue-blocked', 'queue-stuck']).not.toContain(i.reason);
  });

  it('keeps a PR once, where it presses most: runs to approve before its review', () => {
    // #8 is next to review for a dev; for a maintainer its runs come first.
    const s = snap({ prs: [snapPr(pr(8, { rollup: 'SUCCESS' }), { awaiting: true })] });
    expect(stages(buildMyWork('alice', s, DEV)).next).toContain('pr-8');
    const m = buildMyWork('alice', s, MAINTAINER);
    expect(m.items.filter((i) => i.key === 'pr-8').map((i) => [i.stage, i.reason])).toEqual([
      ['act', 'runs-to-approve'],
    ]);
  });

  it('brings a review back when the author answered, and leaves it with them until then', () => {
    const s = snap({
      prs: [
        snapPr(pr(20, { rollup: 'SUCCESS', updatedAt: '2026-11-22T00:00:00Z' })), // answered: committed after
        snapPr(pr(21, { rollup: 'SUCCESS', updatedAt: '2026-11-22T00:00:00Z' })), // not answered
        snapPr(pr(22, { rollup: 'SUCCESS' }), { author: 'carol', association: 'FIRST_TIME_CONTRIBUTOR' }),
        snapPr(pr(23, { rollup: 'SUCCESS' }), { author: 'dave', association: 'CONTRIBUTOR' }),
      ],
      reviewsPosted: [
        { pr: 20, author: 'alice', at: '2026-11-19T00:00:00.000Z', askedChanges: true },
        { pr: 21, author: 'Alice', at: '2026-11-21T00:00:00.000Z', askedChanges: true },
      ],
    });
    const m = buildMyWork('alice', s, DEV);
    expect(item(m, 'pr-20')).toMatchObject({ stage: 'act', reason: 're-review', relation: 'reviewer' });
    expect(item(m, 'pr-21')).toMatchObject({
      stage: 'others',
      reason: 'with-author',
      since: '2026-11-21T00:00:00.000Z',
    });
    // Neither takes one of the next places: only the PRs nobody reviewed.
    expect(stages(m).next.filter((k) => k.startsWith('pr-'))).toEqual(['pr-22', 'pr-23']);
    expect(item(m, 'pr-22')?.flags).toEqual({ contributor: true, firstPr: true });
    expect(item(m, 'pr-23')?.flags).toEqual({ contributor: true });
  });

  it('reads the reporter when there is one, and does without', () => {
    const at = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
    const task = (name: string, o: Partial<NonNullable<SnapshotAgentRow['task']>> = {}) => ({
      name,
      branch: name,
      lastCommitAt: '2026-11-27T10:00:00.000Z',
      lastCommit: 'x',
      lastChangeAt: null,
      agentAt: null,
      changedFiles: 0,
      ahead: 2,
      firstSeenAt: '2026-11-20T00:00:00.000Z',
      ...o,
    });
    const agents: SnapshotAgentRow[] = [
      {
        login: 'alice',
        machine: 'desk',
        reportedAt: at(1),
        sessions: [{ id: 's1', state: 'waiting', lastAt: at(30), startedAt: at(60), waitingFor: 'question' }],
        task: task('branch-14'), // her PR #14's branch: on its row
      },
      { login: 'alice', machine: 'desk', reportedAt: at(1), task: task('new-thing') }, // commits, no PR
      {
        login: 'alice',
        machine: 'desk',
        reportedAt: at(1),
        task: task('old-thing', { lastCommitAt: '2026-11-24T00:00:00.000Z', ahead: 1 }),
      },
      { login: 'alice', machine: 'desk', reportedAt: at(1), task: task('review/5') }, // a review checkout
      { login: 'alice', machine: 'desk', reportedAt: at(1), task: task('empty', { ahead: 0 }) },
      {
        login: 'alice',
        machine: 'laptop',
        reportedAt: at(60), // offline: its session isn't current
        sessions: [{ id: 's2', state: 'waiting', lastAt: at(90), startedAt: at(120) }],
        task: null,
      },
    ];
    const without = buildMyWork('alice', snap(), DEV);
    const m = buildMyWork('alice', snap({ agents }), DEV);
    expect(stages(m).act[0]).toBe('session-desk-s1');
    expect(item(m, 'session-desk-s1')).toMatchObject({ why: 'Claude asks you a question', kind: 'session' });
    expect(m.items.some((i) => i.key === 'session-laptop-s2')).toBe(false);
    expect(item(m, 'pr-14')?.tasks.map((t) => t.name)).toEqual(['branch-14']);
    expect(item(m, 'task-desk-new-thing')).toMatchObject({
      stage: 'flight',
      reason: 'no-pr',
      why: '2 commits, no PR yet',
    });
    expect(item(m, 'task-desk-old-thing')).toMatchObject({ reason: 'no-pr', why: 'Open a PR?' });
    expect(m.items.some((i) => i.key === 'task-desk-review/5' || i.key === 'task-desk-empty')).toBe(false);
    // Without it, the same items but the session and the tasks.
    const keys = (x: MyWork) => x.items.map((i) => i.key).filter((k) => !/^(session|task)-/.test(k));
    expect(keys(m)).toEqual(keys(without));
    expect(item(without, 'pr-14')?.tasks).toEqual([]);
    // The days before "Open a PR?" are a setting.
    expect(item(buildMyWork('alice', snap({ agents, openPrDays: 5 }), DEV), 'task-desk-old-thing')?.why).toBe(
      '1 commit, no PR yet',
    );
  });

  it('parks what the limits leave out, so the counts add up, and never a claim', () => {
    const queue: QueueChoice = {
      profiles: [{ id: 1, name: 'Audio', description: '', entries: [{ label: 'audio', hard: true }] }],
      teamProfileId: 1,
      picks: {},
    };
    const s = snap({
      queue,
      issues: [issue(40, null, { labels: ['audio'] }), issue(41, null), issue(42, null)],
      board: [board(40, 'Todo'), board(41, 'Todo'), board(42, 'On hold')],
      claims: [{ number: 42, login: 'alice', at: '2026-11-20T00:00:00Z' }],
      prs: [snapPr(pr(5, { rollup: 'SUCCESS' }))],
    });
    const m = buildMyWork('alice', s, DEV);
    expect(stages(m)).toMatchObject({ next: ['issue-40', 'issue-42'], parked: ['issue-41', 'pr-5'] });
    expect(item(m, 'issue-41')).toMatchObject({ limited: true, reason: 'todo' });
    expect(item(m, 'pr-5')).toMatchObject({ limited: true, reason: 'next-review' });
    expect(item(m, 'issue-42')).toMatchObject({ reason: 'claimed', relation: 'claimer', limited: false });
    expect(Object.values(m.counts).reduce((a, b) => a + b, 0)).toBe(m.items.length);
  });

  it('puts a contributor’s claims under their hat, and a QA’s tests under theirs', () => {
    const s = snap({
      prs: [],
      issues: [issue(50, null)],
      board: [
        board(50, 'Todo', { assignees: ['alice'] }),
        board(51, 'Waiting Review', { qa: 'alice', labels: ['qa-assigned'], statusSince: RECENT }),
      ],
      claims: [{ number: 50, login: 'alice', at: '2026-11-20T00:00:00Z' }],
    });
    const m = buildMyWork('alice', s, { roles: ['contributor', 'qa'] });
    expect(m.roles).toEqual(['qa', 'contributor']);
    expect(m.items.map((i) => [i.key, i.stage, i.role])).toEqual([
      ['test-51', 'act', 'qa'],
      ['issue-50', 'next', 'contributor'],
    ]);
  });

  it('gives a planner the project manager’s items', () => {
    const fresh = '2026-11-27T09:00:00Z';
    const s = snap({
      planners: ['alice'],
      staleDays: 3,
      issues: [
        issue(60, null, { assignees: [] }),
        issue(61, 'High', { assignees: [] }),
        issue(62, 'High'),
        issue(63, null, { assignees: [] }),
        issue(64, null, { assignees: ['carol'] }),
        issue(65, null, { assignees: ['dave'] }),
      ],
      board: [
        board(60, 'Triage', { assignees: [] }), // no Priority, nobody
        board(61, 'Triage', { assignees: [] }), // nobody
        board(62, 'Triage'), // sorted: not hers to sort
        board(63, 'In progress', { assignees: [] }), // nobody on it
        board(64, 'In progress', { assignees: ['carol'], updatedAt: '2026-11-01T00:00:00Z' }), // untouched
        board(65, 'Todo', { assignees: ['dave'] }), // dave's claim, quiet
      ],
      claims: [{ number: 65, login: 'dave', at: '2026-11-20T00:00:00Z' }],
      milestones: [
        {
          number: 1,
          title: 'v1',
          state: 'open',
          url: null,
          dueOn: '2026-12-01T00:00:00Z',
          openIssues: 3,
          closedIssues: 1,
          closedAt: null,
          updatedAt: NOW,
        },
        {
          number: 2,
          title: 'v2',
          state: 'open',
          url: null,
          dueOn: '2026-12-30T00:00:00Z',
          openIssues: 3,
          closedIssues: 0,
          closedAt: null,
          updatedAt: NOW,
        },
        {
          number: 3,
          title: 'v0',
          state: 'open',
          url: null,
          dueOn: '2026-11-25T00:00:00Z',
          openIssues: 0,
          closedIssues: 5,
          closedAt: null,
          updatedAt: NOW,
        },
      ],
      prs: [
        snapPr(pr(70, { rollup: 'FAILURE' }), { author: 'carol' }), // stuck on its author for 8 days
        snapPr(pr(71, { rollup: 'SUCCESS', head: fresh })), // fresh in review
        snapPr(pr(72, { rollup: 'SUCCESS', comments: [['2026-11-20T11:00:00Z', WARN]] })), // a stuck decision: a maintainer's
      ],
      agents: [
        {
          login: 'erin',
          machine: 'pc',
          reportedAt: '2026-11-28T09:59:00.000Z',
          sessions: [{ id: 'z', state: 'waiting', lastAt: '2026-11-26T00:00:00.000Z', startedAt: null }],
          task: null,
        },
      ],
    });
    const m = buildMyWork('alice', s, {});
    expect(m.roles).toEqual(['planner']);
    const project = m.items.filter((i) => i.relation === 'planner');
    expect(Object.fromEntries(project.map((i) => [i.key, i.reason]))).toEqual({
      'issue-60': 'triage',
      'issue-61': 'triage',
      'issue-63': 'nobody-on-it',
      'issue-64': 'stuck-issue',
      'issue-65': 'claim-quiet',
      'milestone-1': 'milestone-due',
      'session-pc-z': 'blocked-session',
      'pr-70': 'stuck-pr',
    });
    expect(project.every((i) => i.stage === 'act' && i.role === 'planner')).toBe(true);
    expect(item(m, 'issue-60')?.why).toBe('Triage: no Priority, nobody assigned');
    expect(item(m, 'issue-65')).toMatchObject({ person: 'dave' });
    expect(item(m, 'pr-70')).toMatchObject({ person: 'carol', why: 'stuck: CI FAIL' });
    expect(m.items.some((i) => i.key === 'pr-72' && i.relation === 'planner')).toBe(false);

    // Her own part in a PR comes first; but one a limit left out of her reviews stays the project's signal.
    const reviewer = snapPr(pr(73, { rollup: 'SUCCESS' }), { author: 'carol' }); // stuck in review 8 days
    const own = buildMyWork('alice', { ...s, prs: [reviewer] }, {});
    expect(item(own, 'pr-73')).toMatchObject({ stage: 'next', reason: 'next-review' });
    const hard: QueueChoice = {
      profiles: [{ id: 1, name: 'Audio', description: '', entries: [{ label: 'audio', hard: true }] }],
      teamProfileId: 1,
      picks: {},
    };
    const limitedOut = buildMyWork('alice', { ...s, prs: [reviewer], queue: hard }, {});
    expect(item(limitedOut, 'pr-73')).toMatchObject({ stage: 'act', reason: 'stuck-pr', relation: 'planner' });
  });

  it('parks a maintainer’s move and a test the limits leave out, each once', () => {
    const queue: QueueChoice = {
      profiles: [{ id: 1, name: 'Audio', description: '', entries: [{ label: 'audio', hard: true }] }],
      teamProfileId: 1,
      picks: {},
    };
    const s = snap({
      queue,
      prs: [
        snapPr(pr(8, { rollup: 'SUCCESS' }), { awaiting: true }), // runs, and a review: left out of both
        snapPr(pr(9, { rollup: 'SUCCESS', queue: { position: 1, state: 'QUEUED' }, labels: ['audio'] })), // queued 8 days
      ],
      issues: [],
      board: [board(51, 'Waiting Review', { qa: 'ALICE', labels: ['qa-assigned'], statusSince: RECENT })],
    });
    const m = buildMyWork('Alice', s, MAINTAINER);
    expect(item(m, 'pr-9')).toMatchObject({ stage: 'act', reason: 'queue-stuck' });
    expect(m.items.filter((i) => i.key === 'pr-8').map((i) => [i.stage, i.limited])).toEqual([['parked', true]]);
    expect(item(m, 'test-51')).toMatchObject({ stage: 'parked', limited: true, reason: 'to-test' });
  });

  it('follows a claim through In progress and Waiting Review, whatever the case of the login', () => {
    const s = snap({
      prs: [],
      issues: [issue(60, null, { assignees: [] }), issue(61, null, { assignees: [] })],
      board: [
        board(60, 'In progress', { assignees: ['ALICE'] }),
        board(61, 'Waiting Review', { assignees: ['ALICE'] }),
      ],
      claims: [
        { number: 60, login: 'ALICE', at: '2026-11-27T00:00:00Z' },
        { number: 61, login: 'ALICE', at: '2026-11-27T00:00:00Z' },
      ],
    });
    const m = buildMyWork('alice', s, DEV);
    expect(m.items.map((i) => [i.key, i.stage, i.reason, i.relation])).toEqual([
      ['issue-60', 'flight', 'in-progress', 'claimer'],
      ['issue-61', 'others', 'with-qa', 'claimer'],
    ]);
  });

  it('maps sign-in roles onto the Hub’s', () => {
    expect(workRoles(['dev'], false)).toEqual(['dev']);
    expect(workRoles(['dev', 'maintainer', 'qa'], true)).toEqual(['dev', 'qa', 'planner']);
    expect(workRoles(['contributor'], false)).toEqual(['contributor']);
    expect(workRoles(['qa'], false)).toEqual(['qa']);
    expect(workRoles(['team'], false)).toEqual(['dev']);
    expect(workRoles([], false)).toEqual(['dev']);
    expect(workRoles(undefined, true)).toEqual(['planner']);
  });

  it('shows main’s CI when it is red', () => {
    const s = snap({
      repo: {
        owner: 'o',
        name: 'n',
        defaultBranch: 'main',
        head: { sha: 'abc', committedAt: NOW, message: 'm' },
        headRollup: { state: 'FAILURE', source: 'graphql', contexts: [] },
      },
    });
    expect(buildMyWork('alice', s, DEV).mainRed?.state).toBe('Fail');
  });
});
