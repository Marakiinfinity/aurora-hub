// The planners' Control room (src/widgets/control-room.ts): the project
// manager's items alone, the Triage inbox, the team's load, the flow.

import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { buildControlRoom, buildTeamLoad } from '../../src/widgets/control-room.js';
import type { Snapshot, SnapshotIssue, SnapshotPr } from '../../src/widgets/model.js';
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
  planners: ['pm'],
  ...o,
});
const PM = { login: 'pm', roles: ['dev', 'maintainer'] };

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
    const { flow } = buildControlRoom(PM, snap(), []);
    // 2 d and 4 d: 3 d; the team's PR waits 1 d; the PR with red CI waits on its author, not on a review.
    expect(flow.firstReview).toEqual({ outside: 72, team: 24, outsideCount: 2, teamCount: 1 });
    expect(flow.inLine).toBe(1);
    expect(flow.stuck).toEqual([5]);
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
    expect(buildControlRoom(PM, s, []).flow.firstReview).toMatchObject({ teamCount: 1, outsideCount: 0 });
  });

  it('never asks the project manager to approve runs: a stuck PR with runs waiting is a maintainer’s', () => {
    const s = snap({ prs: [snapPr(pr(8), { association: 'CONTRIBUTOR', awaiting: true })] });
    expect(buildControlRoom({ login: 'pm', roles: [] }, s, []).act.map((i) => i.key)).not.toContain('pr-8');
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
      { login: 'pm', roles: [] }, // a planner alone: in no group
    ];
    const t = buildTeamLoad(people, s);
    const rows = (list: typeof t.devs) => list.map((r) => [r.login, r.issues, r.prs, r.toTest, r.also]);
    expect(rows(t.devs)).toEqual([
      ['ann', 1, 0, 0, null],
      ['cy', 0, 1, 0, null],
      ['vale', 0, 1, 1, 'qa'],
    ]);
    expect(rows(t.qa)).toEqual([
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

  it('names whoever signs in, with their hats', () => {
    const m = buildControlRoom(PM, snap(), [
      { login: 'ann', roles: ['dev'] },
      { login: 'pm', roles: [] },
    ]);
    expect(m.people).toEqual([
      { login: 'ann', roles: ['dev'] },
      { login: 'pm', roles: ['planner'] },
    ]);
  });
});
