import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { Snapshot, SnapshotPr } from '../../src/widgets/model.js';
import { buildEpic, buildMilestone, buildPerson, byStatus, type PageIssueRow } from '../../src/widgets/pages.js';
import { EMPTY_PHASE2, type SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import { pr } from '../fixtures/prs/cases.js';

const NOW = new Date('2026-11-21T10:00:00Z');
const OK = '## Review\n**Verdict: ✅ ready to merge**';

function snapPr(
  node: GqlPullRequest,
  o: { author?: string; closes?: number[]; reviewing?: string[]; bot?: boolean } = {},
) {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: o.author ?? 'alice',
    authorAssociation: 'MEMBER',
    isBot: o.bot ?? false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    state: classify(fromGraphQl(node)),
    awaitingApproval: [],
    closesIssues: o.closes ?? [],
    reviewing: o.reviewing ?? [],
  } satisfies SnapshotPr;
}

const board = (n: number, status: string | null, o: Partial<SnapshotBoardIssue> = {}): SnapshotBoardIssue => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  assignees: ['Alice'],
  labels: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: `2026-11-${String(10 + (n % 10)).padStart(2, '0')}T00:00:00Z`,
  boardStatus: status,
  ...o,
});

const row = (n: number, o: Partial<PageIssueRow> = {}): PageIssueRow => ({
  number: n,
  title: `Issue ${n}`,
  url: `u${n}`,
  state: 'open',
  assignees: [],
  labels: [],
  boardStatus: 'Todo',
  issueType: null,
  subTotal: null,
  subDone: null,
  updatedAt: '2026-11-15T00:00:00Z',
  closedAt: null,
  ...o,
});

const snapshot = (prs: SnapshotPr[], issues: SnapshotBoardIssue[] = []): Snapshot => ({
  ...EMPTY_PHASE2,
  board: issues,
  agents: [],
  staleDays: 7,
  issues: [],
  prs,
  computedAt: NOW.toISOString(),
});

describe('the person page', () => {
  const s = snapshot(
    [
      snapPr(pr(1, { rollup: 'SUCCESS' })), // to review
      snapPr(pr(2, { rollup: 'SUCCESS', comments: [[NOW.toISOString(), OK]] }), { closes: [12] }), // ready
      snapPr(pr(3, { rollup: 'FAILURE' })), // waiting
      snapPr(pr(4, { labels: ['on-hold'] })), // on hold
      snapPr(pr(5, { rollup: 'SUCCESS' }), { author: 'bob', reviewing: ['alice'] }),
      snapPr(pr(7, { rollup: 'SUCCESS' }), { author: 'bob' }), // to review, by someone else
      snapPr(pr(6, { rollup: 'SUCCESS' }), { author: 'renovate[bot]', bot: true }),
    ],
    [
      board(11, 'In progress'),
      board(12, 'Todo'),
      board(13, 'Todo', { issueType: 'Epic' }),
      board(14, 'Todo', { assignees: ['bob'] }),
    ],
  );
  const merged = [{ number: 9, title: 'PR 9', url: 'u9', at: '2026-11-21T09:00:00Z' }];
  const m = buildPerson('ALICE', s, merged, NOW);

  it('lists their PRs furthest along first, each with its lane, on hold last', () => {
    expect(m.prs.map((p) => [p.pr.number, p.lane, p.onHold])).toEqual([
      [2, 'ready', false],
      [1, 'review', false],
      [3, 'waiting', false],
      [4, 'review', true],
    ]);
    expect(m.prs[0]?.laneLabel).toBe('Ready to merge');
  });

  it('shows what they review, what to review next, their issues by column and their merges', () => {
    expect(m.reviewing.map((p) => p.number)).toEqual([5]);
    // Not their own, not one someone is reviewing already.
    expect(m.next.map((p) => p.number)).toEqual([7]);
    expect(m.nextLimited).toBe(0);
    // A limit their next review doesn't match: none suggested, and the page says how many.
    const limited = buildPerson(
      'ALICE',
      {
        ...s,
        queue: {
          profiles: [{ id: 1, name: 'Crashes', description: '', entries: [{ label: 'crash', hard: true }] }],
          teamProfileId: 1,
          picks: {},
        },
      },
      merged,
      NOW,
    );
    expect(limited.next).toEqual([]);
    expect(limited.nextLimited).toBe(1);
    expect(m.issues.map((g) => [g.status, g.items.map((i) => i.number)])).toEqual([
      ['Todo', [12]],
      ['In progress', [11]],
    ]);
    expect(m.issues[0]?.items[0]?.pr?.pr.number).toBe(2);
    expect(m.epics.map((e) => e.number)).toEqual([13]);
    expect(m.merged).toEqual(merged);
    // Their own commits, not the merge (a maintainer's) nor a PR's update time.
    expect(m.lastActive).toBe('2026-11-20T10:00:00Z');
    expect(m.login).toBe('alice');
  });
});

describe('the epic page', () => {
  it('groups open sub-issues by column, lists the closed ones latest first, with the PRs closing them', () => {
    const s = snapshot([
      snapPr(pr(1, { rollup: 'SUCCESS' }), { closes: [21] }),
      snapPr(pr(2, { rollup: 'SUCCESS', comments: [[NOW.toISOString(), OK]] }), { closes: [21] }),
      // On #22: one on hold but further along, one active.
      snapPr(pr(3, { labels: ['on-hold'], rollup: 'SUCCESS', comments: [[NOW.toISOString(), OK]] }), { closes: [22] }),
      snapPr(pr(4, { rollup: 'SUCCESS' }), { closes: [22] }),
    ]);
    const m = buildEpic(
      row(20, { issueType: 'Epic', subTotal: 4, subDone: 2 }),
      [
        row(21, { boardStatus: 'In progress', assignees: ['alice'] }),
        row(22, { boardStatus: null, assignees: ['alice', 'bob'] }),
        row(23, { state: 'closed', closedAt: '2026-11-01T00:00:00Z' }),
        row(24, { state: 'closed', closedAt: '2026-11-05T00:00:00Z' }),
      ],
      s,
      NOW,
    );
    expect(m.epic.sub).toEqual({ total: 4, done: 2 });
    expect(m.open.map((g) => [g.status, g.items.map((i) => i.number)])).toEqual([
      ['In progress', [21]],
      ['Not on the board', [22]],
    ]);
    // Two PRs close #21: the one further along; on #22, the active one before the one on hold.
    expect(m.open[0]?.items[0]?.pr?.pr.number).toBe(2);
    expect(m.open[1]?.items[0]?.pr?.pr.number).toBe(4);
    expect(m.closed.map((i) => i.number)).toEqual([24, 23]);
    expect(m.people).toEqual([
      { login: 'alice', open: 2 },
      { login: 'bob', open: 1 },
    ]);
  });
});

describe('the milestone page', () => {
  it('is overdue once its whole due day has passed, as the Milestones card says', () => {
    const due = (dueOn: string) =>
      buildMilestone(
        { number: 3, title: '1.0', url: 'm3', state: 'open', dueOn, openIssues: 0, closedIssues: 0 },
        [],
        snapshot([]),
        NOW,
      ).milestone.overdue;
    // NOW is 2026-11-21T10:00Z: the 21st is still its due day.
    expect([due('2026-11-21T00:00:00Z'), due('2026-11-20T00:00:00Z')]).toEqual([false, true]);
  });

  it('says when it is overdue, and keeps its epics apart', () => {
    const m = buildMilestone(
      {
        number: 3,
        title: '1.0',
        url: 'm3',
        state: 'open',
        dueOn: '2026-11-20T00:00:00Z',
        openIssues: 2,
        closedIssues: 5,
      },
      [row(31), row(32, { issueType: 'Epic' }), row(33, { state: 'closed', closedAt: '2026-11-02T00:00:00Z' })],
      snapshot([]),
      NOW,
    );
    expect(m.milestone).toMatchObject({ overdue: true, open: 2, closed: 5 });
    expect(m.open.flatMap((g) => g.items.map((i) => i.number))).toEqual([31]);
    expect(m.epics.map((e) => e.number)).toEqual([32]);
    expect(m.closed.map((i) => i.number)).toEqual([33]);
  });

  it('orders columns as the board does, unknown ones after', () => {
    const groups = byStatus(
      ['Done', 'Odd', 'Triage', null].map((st, k) => ({
        ...row(40 + k, { boardStatus: st }),
        status: st,
        type: null,
        sub: null,
        pr: null,
      })),
    );
    expect(groups.map((g) => g.status)).toEqual(['Triage', 'Done', 'Odd', 'Not on the board']);
  });
});
