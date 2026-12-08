// The planners' Control room (src/widgets/control-room.ts): the project
// manager's items alone, the Triage inbox, the team's load, the six cards.

import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import {
  bugsCard,
  buildControlRoom,
  buildTeamLoad,
  crashesCard,
  qaQueueCard,
  shipCard,
  timeCard,
} from '../../src/widgets/control-room.js';
import type { MergedPr, QaIssue, Snapshot, SnapshotIssue, SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import { pr } from '../fixtures/prs/cases.js';

// The fixtures' commits are at 2026-11-20T10:00Z.
const NOW = '2026-11-28T10:00:00.000Z';
const OK = '## Review\n**Verdict: ✅ ready to merge**';
// A commit yesterday: no PR but #5 has waited long.
const HEAD = '2026-11-27T10:00:00Z';

function snapPr(
  node: GqlPullRequest,
  o: { author?: string; association?: string; createdAt?: string; reviewing?: string[]; awaiting?: boolean } = {},
): SnapshotPr {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: o.author ?? 'bob',
    authorAssociation: o.association ?? 'MEMBER',
    isBot: false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    createdAt: o.createdAt ?? '2026-11-27T10:00:00Z',
    state: classify(fromGraphQl(node)),
    awaitingApproval: o.awaiting ? [{ id: 1, name: 'CI', url: null, createdAt: '2026-11-20T00:00:00Z' }] : [],
    closesIssues: [],
    reviewing: o.reviewing ?? [],
    mergeable: 'MERGEABLE',
  };
}
const board = (n: number, status: string, o: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: [],
  labels: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
  boardStatus: status,
  ...o,
});
const issue = (n: number, o: Partial<SnapshotIssue> = {}): SnapshotIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: [],
  labels: [],
  updatedAt: '2026-11-10T00:00:00Z',
  createdAt: '2026-11-01T00:00:00Z',
  ...o,
});

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues: [issue(30), issue(31), issue(32, { priority: 'High' }), issue(33)],
  board: [
    board(30, 'Triage', { statusSince: '2026-11-20T00:00:00Z' }), // to sort, the newer
    board(31, 'Triage', { statusSince: '2026-11-15T00:00:00Z' }), // to sort, the older
    board(32, 'Triage', { assignees: ['bob'], statusSince: '2026-11-25T00:00:00Z' }), // sorted, still in Triage
    board(33, 'In progress'), // nobody on it
  ],
  prs: [
    // The planner's own, ready to merge: a maintainer's move, never in the Control room.
    snapPr(pr(1, { head: HEAD, rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', OK]] }), { author: 'pm' }),
    // Waiting for a first review: a contributor's for 2 days and 4 days, the team's for 1 day.
    snapPr(pr(2, { head: HEAD, rollup: 'SUCCESS' }), { association: 'CONTRIBUTOR', createdAt: '2026-11-26T10:00:00Z' }),
    snapPr(pr(3, { head: HEAD, rollup: 'SUCCESS' }), { association: 'CONTRIBUTOR', createdAt: '2026-11-24T10:00:00Z' }),
    snapPr(pr(4, { head: HEAD, rollup: 'SUCCESS' }), { createdAt: '2026-11-27T10:00:00Z', reviewing: ['ann'] }),
    // Waiting on its author for 8 days: stuck.
    snapPr(pr(5, { rollup: 'FAILURE' })),
    // An outside PR in line for a slot.
    snapPr(pr(6, { rollup: 'SUCCESS', labels: ['waiting-for-slot'] }), { association: 'CONTRIBUTOR' }),
  ],
  reviewsPosted: [{ pr: 99, author: 'ann', at: '2026-11-27T00:00:00Z' }],
  computedAt: NOW,
  ...o,
});
const PM = { login: 'pm', roles: ['dev', 'maintainer', 'planner'] };

describe('the Control room', () => {
  it("has the project manager's items, and none of a maintainer's", () => {
    const m = buildControlRoom(PM, snap(), []);
    expect(m.act.map((i) => [i.key, i.reason])).toEqual(
      expect.arrayContaining([
        ['issue-31', 'triage'],
        ['issue-30', 'triage'],
        ['issue-33', 'nobody-on-it'],
      ]),
    );
    expect(m.act.every((i) => i.relation === 'planner')).toBe(true);
    expect(m.act.map((i) => i.key)).not.toContain('pr-1');
  });

  it('lists the Triage inbox oldest first, sorted ones included', () => {
    const m = buildControlRoom(PM, snap(), []);
    expect(m.triage.map((i) => [i.number, i.priority, i.assignees])).toEqual([
      [31, null, []],
      [30, null, []],
      [32, 'High', ['bob']],
    ]);
  });

  it("compares the wait for a first review on contributors' PRs with the team's", () => {
    const { reviewWait } = buildControlRoom(PM, snap(), []).cards;
    // 2 d and 4 d: 3 d; the team's PR waits 1 d; the PR with red CI waits on its author, not on a review.
    expect(reviewWait).toEqual({ waiting: 3, oldestHours: 96, team: 24, contributors: 72, inLine: 1 });
  });

  it('counts a PR its author reviewed alone as waiting, and one someone else reviewed as not', () => {
    const s = snap({
      reviewsPosted: [
        { pr: 4, author: 'bob', at: '2026-11-27T12:00:00Z' }, // the author's own verdict
        { pr: 2, author: 'ann', at: '2026-11-27T12:00:00Z' }, // reviewed by ann
      ],
      prs: [
        snapPr(pr(4, { head: HEAD, rollup: 'SUCCESS', comments: [['2026-11-27T12:00:00Z', OK]] }), {
          createdAt: '2026-11-27T10:00:00Z',
        }),
        snapPr(pr(2, { head: HEAD, rollup: 'SUCCESS' }), { association: 'CONTRIBUTOR' }),
      ],
    });
    expect(buildControlRoom(PM, s, []).cards.reviewWait).toMatchObject({ waiting: 1, contributors: null });
  });

  it('never asks the project manager to approve runs: a stuck PR with runs waiting is a maintainer’s', () => {
    const s = snap({ prs: [snapPr(pr(8), { association: 'CONTRIBUTOR', awaiting: true })] });
    expect(buildControlRoom({ login: 'pm', roles: ['planner'] }, s, []).act.map((i) => i.key)).not.toContain('pr-8');
  });

  it('counts what each dev, QA and contributor has on, each piece of work once', () => {
    const s = snap({
      board: [
        board(40, 'Todo', { assignees: ['ann'] }), // ann's, no PR yet
        board(41, 'In progress', { assignees: ['ann'] }), // ann's, but cy's open PR closes it: cy's
        board(42, 'Waiting Review', { assignees: ['ann'], labels: ['qa-assigned'], qa: 'Tess' }), // tess's test
        board(43, 'Waiting Review', { assignees: ['ann'], labels: ['qa-assigned'], qa: 'vale' }), // vale's test
        board(44, 'Done', { assignees: ['ann'] }), // done: nobody's
        board(45, 'Todo', { assignees: ['ann'], issueType: 'Epic' }), // an epic: nobody's
        board(46, 'In progress', { assignees: ['lumen'] }), // a contributor's claim, no PR
        board(47, 'Waiting Review', { assignees: ['ann'] }), // no QA named: nobody's test
        board(48, 'Waiting Review', { labels: ['qa-assigned'], qa: 'cy' }), // a dev named to test: in QA too
        // Answered by tess since it got there: no longer hers to test.
        board(49, 'Waiting Review', {
          labels: ['qa-assigned'],
          qa: 'tess',
          statusSince: '2026-11-20T00:00:00Z',
          qaCommentedAt: '2026-11-21T00:00:00Z',
        }),
      ],
      prs: [
        { ...snapPr(pr(60, { rollup: 'SUCCESS' }), { author: 'cy' }), closesIssues: [41] },
        snapPr(pr(61, { draft: true }), { author: 'vale' }), // a draft counts
        snapPr(pr(62, { rollup: 'SUCCESS' }), { author: 'outsider', association: 'CONTRIBUTOR' }), // no sign-in
      ],
    });
    const people = [
      { login: 'ann', roles: ['dev'] },
      { login: 'cy', roles: ['dev', 'maintainer'] },
      { login: 'vale', roles: ['dev', 'qa'] },
      { login: 'tess', roles: ['qa'] },
      { login: 'quinn', roles: ['qa'] }, // idle: still listed
      { login: 'lumen', roles: ['contributor'] },
      { login: 'idle', roles: ['contributor'] }, // idle: counted, not listed
      { login: 'pm', roles: ['planner'] }, // a planner alone: in no group
    ];
    const t = buildTeamLoad(people, s);
    const rows = (list: typeof t.devs) => list.map((r) => [r.login, r.issues, r.prs, r.toTest, r.also]);
    expect(rows(t.devs)).toEqual([
      ['ann', 1, 0, 0, null],
      ['cy', 0, 1, 1, 'qa'],
      ['vale', 0, 1, 1, 'qa'],
    ]);
    expect(rows(t.qa)).toEqual([
      ['cy', 0, 1, 1, 'dev'],
      ['tess', 0, 0, 1, null],
      ['vale', 0, 1, 1, 'dev'],
      ['quinn', 0, 0, 0, null],
    ]);
    expect(rows(t.contributors)).toEqual([
      ['lumen', 1, 0, 0, null],
      ['outsider', 0, 1, 0, null],
    ]);
    expect(t.contributorCount).toBe(3);
  });

  it("gives each reviewer named this week's reviews and their duty; nobody else", () => {
    const s = snap({
      priorities: {
        focus: null,
        reviewsFirst: false,
        areas: {},
        reviewers: { ann: [], cy: [] },
        reviewDuty: { ann: { kind: 'atLeast', count: 20 } },
      },
      reviewWeeks: { ann: 12, vale: 4 },
    });
    const t = buildTeamLoad(
      [
        { login: 'Ann', roles: ['dev'] },
        { login: 'cy', roles: ['dev'] },
        { login: 'vale', roles: ['dev'] },
      ],
      s,
    );
    expect(t.devs.map((r) => [r.login, r.reviews])).toEqual([
      ['Ann', { done: 12, duty: { kind: 'atLeast', count: 20 } }],
      ['cy', { done: 0, duty: null }],
      ['vale', undefined],
    ]);
  });

  it('names whoever signs in, with their hats', () => {
    const m = buildControlRoom(PM, snap(), [
      { login: 'ann', roles: ['dev'] },
      { login: 'pm', roles: ['planner'] },
    ]);
    expect(m.people).toEqual([
      { login: 'ann', roles: ['dev'] },
      { login: 'pm', roles: ['planner'] },
    ]);
  });
});

const merged = (n: number, o: Partial<MergedPr> = {}): MergedPr => ({
  number: n,
  title: `PR ${n}`,
  url: `p${n}`,
  author: 'bob',
  authorAssociation: 'MEMBER',
  isBot: false,
  labels: [],
  issues: [],
  createdAt: '2026-11-20T00:00:00Z',
  mergedAt: '2026-11-25T00:00:00Z',
  firstReviewAt: null,
  mergedBy: 'pm',
  ...o,
});
const qaIssue = (n: number, o: Partial<QaIssue> = {}): QaIssue => ({
  number: n,
  qa: 'tess',
  boardStatus: 'Waiting Review',
  state: 'open',
  statusSince: null,
  qaCommentedAt: null,
  closedAt: null,
  ...o,
});
const now = new Date(NOW);

describe('the six cards', () => {
  it('splits the time from opened to done into first review, review and QA, against the 30 days before', () => {
    const s = snap({
      qaIssues: [
        qaIssue(70, { qaCommentedAt: '2026-11-27T00:00:00Z' }), // tested 2 d after the merge
        qaIssue(71), // still to test
      ],
      mergedRecent: [
        // 1 d to a first review, 4 d of review, 2 d of QA: done in 7 d.
        merged(1, { firstReviewAt: '2026-11-21T00:00:00Z', issues: [70] }),
        // No QA issue: done at the merge, 5 d; reviewed in 2 d, merged 3 d later.
        merged(2, { firstReviewAt: '2026-11-22T00:00:00Z' }),
        // Still to test: in the review stages, not done yet.
        merged(3, { firstReviewAt: '2026-11-23T00:00:00Z', issues: [71] }),
        // Merged 40 days ago: the span before, 10 d.
        merged(4, { createdAt: '2026-10-09T10:00:00Z', mergedAt: '2026-10-19T10:00:00Z' }),
      ],
    });
    expect(timeCard(s, now)).toEqual({
      days: 30,
      count: 2,
      hours: 6 * 24,
      previous: 10 * 24,
      stages: { firstReview: 2 * 24, review: 3 * 24, qa: 2 * 24 },
    });
  });

  it('takes a QA issue set Done after the merge as tested, and one closed before it as nothing to test', () => {
    const s = snap({
      qaIssues: [
        qaIssue(72, { boardStatus: 'Done', statusSince: '2026-11-26T00:00:00Z' }), // Done 1 d after the merge
        qaIssue(73, { state: 'closed', closedAt: '2026-11-10T00:00:00Z' }), // closed before the merge
      ],
      mergedRecent: [merged(5, { issues: [72] }), merged(6, { issues: [73] })],
    });
    expect(timeCard(s, now)).toMatchObject({
      count: 2,
      hours: (6 * 24 + 5 * 24) / 2,
      stages: { firstReview: null, review: null, qa: 24 },
    });
    expect(shipCard(s)).toMatchObject({ since: null, merged: 2, tested: 1, testing: 0, noQa: 1 });
  });

  it("takes the merge's own close (Closes #n) as no test, and a close with a Done set by the merge as nothing to test", () => {
    const s = snap({
      qaIssues: [
        // Closed by the merge a second later, still in Waiting Review: its QA hasn't had their say.
        qaIssue(74, { state: 'closed', closedAt: '2026-11-25T00:00:01Z' }),
        // Closed in the same second as the merge: the same.
        qaIssue(75, { state: 'closed', closedAt: '2026-11-25T00:00:00Z' }),
        // Closed by the merge and set Done by the board's workflow: nothing left to test.
        qaIssue(76, {
          state: 'closed',
          closedAt: '2026-11-25T00:00:01Z',
          boardStatus: 'Done',
          statusSince: '2026-11-25T00:00:30Z',
        }),
        // Closed by the merge, tested a day later.
        qaIssue(77, { state: 'closed', closedAt: '2026-11-25T00:00:01Z', qaCommentedAt: '2026-11-26T00:00:00Z' }),
      ],
      mergedRecent: [
        merged(7, { issues: [74] }),
        merged(8, { issues: [75] }),
        merged(9, { issues: [76] }),
        merged(10, { issues: [77] }),
      ],
    });
    // #9 done at the merge (5 d), #10 a day after it (6 d); #7 and #8 still to test.
    expect(timeCard(s, now)).toMatchObject({ count: 2, hours: (5 * 24 + 6 * 24) / 2, stages: { qa: 24 } });
    expect(shipCard(s)).toMatchObject({ merged: 4, tested: 1, testing: 2, noQa: 1 });
  });

  it("counts the QA queue's tested as the other cards do: a say since the latest merge, a comment, a close or Done", () => {
    const s = snap({
      qaIssues: [
        qaIssue(85, { boardStatus: 'Done', statusSince: '2026-11-27T00:00:00Z' }), // set Done, no comment
        qaIssue(86, { qaCommentedAt: '2026-11-24T00:00:00Z' }), // a note before the merge that sent it back
        qaIssue(87, { state: 'closed', closedAt: '2026-11-26T00:00:01Z' }), // closed by its merge: no test
        qaIssue(88, { qaCommentedAt: '2026-11-27T00:00:00Z' }), // no merge the Hub knows: their comment counts
        // Closed and set Done by its QA without a comment, no merge the Hub knows.
        qaIssue(89, {
          state: 'closed',
          closedAt: '2026-11-27T00:00:00Z',
          boardStatus: 'Done',
          statusSince: '2026-11-27T00:00:00Z',
        }),
      ],
      mergedRecent: [
        merged(1, { issues: [85], mergedAt: '2026-11-24T00:00:00Z' }),
        merged(2, { issues: [86], mergedAt: '2026-11-25T00:00:00Z' }),
        merged(3, { issues: [87], mergedAt: '2026-11-26T00:00:00Z' }),
      ],
    });
    expect(qaQueueCard(s, now)).toMatchObject({ tested: 3, arrived: 3 });
  });

  it('counts the QA queue as To test has it, and the week in and out', () => {
    const s = snap({
      board: [
        board(80, 'Waiting Review', { labels: ['qa-assigned'], qa: 'tess', statusSince: '2026-11-23T10:00:00Z' }),
        board(81, 'Waiting Review', { labels: ['qa-assigned'], qa: 'tess', statusSince: '2026-11-26T10:00:00Z' }),
        // Answered since it got there: their part done.
        board(82, 'Waiting Review', {
          labels: ['qa-assigned'],
          qa: 'tess',
          statusSince: '2026-11-20T00:00:00Z',
          qaCommentedAt: '2026-11-27T00:00:00Z',
        }),
        board(83, 'Waiting Review', { labels: ['qa-assigned'] }), // no QA named: Needs you has it
      ],
      qaIssues: [
        qaIssue(80),
        qaIssue(81),
        qaIssue(82, { qaCommentedAt: '2026-11-27T00:00:00Z' }),
        qaIssue(84, { state: 'closed', qaCommentedAt: '2026-11-15T00:00:00Z' }), // tested before the week
      ],
      mergedRecent: [
        merged(1, { issues: [80, 81], mergedAt: '2026-11-23T00:00:00Z' }),
        merged(2, { issues: [84], mergedAt: '2026-11-10T00:00:00Z' }),
      ],
    });
    expect(qaQueueCard(s, now)).toEqual({ toTest: 2, oldestHours: 5 * 24, tested: 1, arrived: 2 });
  });

  it('counts the bugs opened and those closed as done in 14 days', () => {
    const s = snap({
      recentBugs: [
        { number: 1, createdAt: '2026-11-20T00:00:00Z', closedAt: null, stateReason: null },
        { number: 2, createdAt: '2026-11-25T00:00:00Z', closedAt: '2026-11-27T00:00:00Z', stateReason: 'completed' },
        { number: 3, createdAt: '2026-10-01T00:00:00Z', closedAt: '2026-11-21T00:00:00Z', stateReason: 'completed' },
        { number: 4, createdAt: '2026-10-01T00:00:00Z', closedAt: '2026-11-21T00:00:00Z', stateReason: 'not_planned' },
        { number: 5, createdAt: '2026-10-01T00:00:00Z', closedAt: '2026-11-22T00:00:00Z', stateReason: 'duplicate' },
        { number: 6, createdAt: '2026-11-02T00:00:00Z', closedAt: '2026-11-03T00:00:00Z', stateReason: 'completed' },
        // Opened and closed as a duplicate in the span: never one to fix, in neither.
        { number: 7, createdAt: '2026-11-26T00:00:00Z', closedAt: '2026-11-27T00:00:00Z', stateReason: 'duplicate' },
      ],
    });
    expect(bugsCard(s, now)).toEqual({ days: 14, opened: 2, closed: 2 });
  });

  it('compares the crash reports since the latest nightly with those since the one before', () => {
    const rel = (tag: string, publishedAt: string, prerelease = true) => ({
      id: tag.length,
      tag,
      name: tag,
      prerelease,
      url: null,
      publishedAt,
      updatedAt: publishedAt,
      assets: [],
    });
    const crash = (n: number, signature: string | null, createdAt: string) => ({
      number: n,
      title: `Crash ${n}`,
      url: `c${n}`,
      state: 'open' as const,
      triaged: !!signature,
      signature,
      version: null,
      kind: null,
      os: null,
      createdAt,
    });
    const s = snap({
      releases: [
        rel('nightly-25', '2026-11-25T00:00:00Z'),
        rel('nightly-27', '2026-11-27T00:00:00Z'),
        rel('v1.2.0', '2026-11-27T12:00:00Z', false),
      ],
      crashes: [
        crash(1, 'A::old', '2026-11-20T00:00:00Z'),
        crash(2, 'A::old', '2026-11-26T00:00:00Z'), // before the latest nightly
        crash(3, null, '2026-11-25T12:00:00Z'), // not triaged yet: a report still
        crash(4, 'a::OLD', '2026-11-27T05:00:00Z'),
        crash(5, 'B::new', '2026-11-27T06:00:00Z'),
        crash(6, 'B::new', '2026-11-28T06:00:00Z'),
        crash(7, 'A::old', '2026-11-28T07:00:00Z'),
        crash(8, 'B::new', '2026-11-28T08:00:00Z'),
      ],
    });
    expect(crashesCard(s, now)).toEqual({
      build: { tag: 'nightly-27', publishedAt: '2026-11-27T00:00:00Z' },
      previousBuild: { tag: 'nightly-25', publishedAt: '2026-11-25T00:00:00Z' },
      reports: 5,
      previous: 2,
      newSignatures: 1,
      top: { signature: 'B::new', reports: 3 },
    });
  });

  it("splits what the next stable release would ship by what QA says, by the Releases page's rule", () => {
    const stable = [
      { tag: 'v1.2.0', name: 'Aurora 1.2.0', url: 'r2', prerelease: false, publishedAt: '2026-11-20T00:00:00Z' },
      { tag: 'v1.1.0', name: null, url: 'r1', prerelease: false, publishedAt: '2026-11-01T00:00:00Z' },
    ];
    const s = snap({
      stableReleases: stable,
      qaIssues: [
        qaIssue(70, { qaCommentedAt: '2026-11-26T00:00:00Z' }), // tested after #1 merged
        qaIssue(71, { qaCommentedAt: '2026-11-21T00:00:00Z' }), // a note before #2 merged: still to test
        qaIssue(72, { boardStatus: 'Done' }),
      ],
      mergedRecent: [
        merged(1, { issues: [70] }),
        merged(2, { issues: [71], mergedAt: '2026-11-24T00:00:00Z' }),
        merged(3, { issues: [72] }),
        merged(4), // no QA issue
        merged(5, { mergedAt: '2026-11-10T00:00:00Z', issues: [71] }), // in v1.2.0 already
      ],
    });
    expect(shipCard(s)).toEqual({
      since: { tag: 'v1.2.0', name: 'Aurora 1.2.0', url: 'r2', publishedAt: '2026-11-20T00:00:00Z' },
      merged: 4,
      tested: 2,
      testing: 1,
      noQa: 1,
    });
  });
});
