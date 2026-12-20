import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { ReviewDuty, TeamPriorities } from '../../src/domain/priorities.js';
import type { ClaimItem } from '../../src/domain/review-claims.js';
import {
  type MergedPr,
  queueEntries,
  reviewHold,
  routeOf,
  type Snapshot,
  type SnapshotIssue,
  type SnapshotPr,
} from '../../src/widgets/model.js';
import { buildMyWork, type MyWork, pickedUp, STAGES, type Stage, workRoles } from '../../src/widgets/my-work.js';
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
  ...o,
});

const stages = (m: MyWork) =>
  Object.fromEntries(STAGES.map((s) => [s, m.items.filter((i) => i.stage === s).map((i) => i.key)])) as Record<
    Stage,
    string[]
  >;
const item = (m: MyWork, key: string) => m.items.find((i) => i.key === key);
const DEV = { roles: ['dev'] };
/** A planner alone, on no team: the project manager. */
const PLANNER = { roles: ['planner'] };
const MAINTAINER = { roles: ['dev', 'maintainer'] };

/** A Focus on `label`, Focus only: the old team focus with one limit. */
const focusOnly = (label: string): TeamPriorities => ({
  focus: {
    items: [{ label }],
    follow: false,
    only: true,
    endsAt: '2099-01-01T00:00:00.000Z',
    untilMilestone: null,
    setBy: 'pm',
    setAt: '2026-11-01T00:00:00.000Z',
  },
  reviewsFirst: false,
  areas: {},
});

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
    expect(item(asMaintainer, 'pr-8')).toMatchObject({ reason: 'runs-to-approve', role: 'maintainer' });
    expect(item(asMaintainer, 'pr-9')?.reason).toBe('queue-blocked');
    expect(item(asMaintainer, 'pr-7')?.reason).toBe('to-merge');
    expect(asMaintainer.maintainer).toBe(true);

    const asPlanner = buildMyWork('alice', snap(), { roles: ['dev', 'planner'] });
    expect(asPlanner.planner).toBe(true);
    expect(asPlanner.items.some((i) => i.relation === 'maintainer')).toBe(false);
    for (const i of asPlanner.items.filter((x) => x.relation === 'planner'))
      expect(['runs-to-approve', 'decision', 'to-merge', 'queue-blocked', 'queue-stuck']).not.toContain(i.reason);
  });

  it('gives each founder a PR that waits on the founders, but not their own', () => {
    const waiting = (n: number, author: string) => ({
      ...snapPr(pr(n, { rollup: 'SUCCESS', comments: [[RECENT, OK]] }), { author }),
      founderReview: 'waiting' as const,
    });
    const s = snap({ prs: [waiting(40, 'bob'), waiting(41, 'alice')], founders: ['alice', 'carol'] });
    const m = buildMyWork('alice', s, DEV);
    expect(item(m, 'pr-40')).toMatchObject({ stage: 'act', reason: 'founder-review', relation: 'reviewer' });
    expect(item(m, 'pr-41')).toMatchObject({ stage: 'flight', reason: 'awaits-founder', relation: 'author' });
    expect(m.items.filter((i) => i.key === 'pr-40')).toHaveLength(1);
    expect(item(m, 'pr-40')?.role).toBe('dev');
    // A maintainer founder: a founder's move, not one to merge, under their Maintainer hat.
    expect(item(buildMyWork('alice', s, MAINTAINER), 'pr-40')).toMatchObject({
      reason: 'founder-review',
      role: 'maintainer',
    });
    // Someone else, or nobody once the founders can't be listed.
    expect(item(buildMyWork('dan', s, DEV), 'pr-40')).toBeUndefined();
    expect(item(buildMyWork('alice', { ...s, founders: [] }, DEV), 'pr-40')).toBeUndefined();
    expect(item(buildMyWork('Carol', s, DEV), 'pr-41')?.reason).toBe('founder-review');
    // Reviewing it already (their reporter says so): approving on GitHub is how that review ends.
    const reviewing = snap({ ...s, prs: [{ ...waiting(40, 'bob'), reviewing: ['alice'] }] });
    expect(item(buildMyWork('alice', reviewing, MAINTAINER), 'pr-40')).toMatchObject({
      reason: 'founder-review',
      role: 'maintainer',
    });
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

  it('puts a collision of one of their tasks in Act now, for them alone, with whom and what', () => {
    const agents: SnapshotAgentRow[] = [
      {
        login: 'alice',
        machine: 'desk',
        reportedAt: NOW,
        task: {
          name: 'hud-904',
          branch: 'fix/hud-904',
          lastCommitAt: NOW,
          lastCommit: 'x',
          lastChangeAt: null,
          agentAt: null,
          changedFiles: 1,
          ahead: 1,
          firstSeenAt: NOW,
        },
      },
    ];
    const collision = {
      login: 'Alice',
      machine: 'desk',
      task: 'hud-904',
      with: 'Bo',
      tasks: [{ machine: 'pc', name: 'hud', branch: 'feat/hud-904', issue: true }],
      prs: [],
      issuePrs: [],
      issues: [904],
      paths: ['src/hud.rs'],
      pathCount: 1,
      allPaths: ['src/hud.rs'],
    };
    const { allPaths: _, ...shown } = collision;
    const s = snap({ agents, collisions: [collision, { ...collision, login: 'bo', with: 'alice' }] });
    const m = buildMyWork('alice', s, DEV);
    expect(item(m, 'collision-desk-hud-904')).toMatchObject({
      stage: 'act',
      kind: 'task',
      relation: 'author',
      reason: 'collision',
      why: 'Bo is on #904 too, and changes src/hud.rs too',
      since: null,
      // Never every shared file in what the page gets.
      collisions: [shown],
    });
    expect(item(m, 'collision-desk-hud-904')?.collisions?.[0]).not.toHaveProperty('allPaths');
    expect(item(m, 'collision-desk-hud-904')?.tasks.map((t) => t.name)).toEqual(['hud-904']);
    // Bo's side is Bo's.
    expect(m.items.filter((i) => i.reason === 'collision')).toHaveLength(1);
    expect(buildMyWork('cy', s, DEV).items.some((i) => i.reason === 'collision')).toBe(false);
    // Read by someone else (their person page, View as, Priorities): theirs alone, left out.
    expect(buildMyWork('alice', s, { ...DEV, others: true }).items.some((i) => i.reason === 'collision')).toBe(false);
    // Marked seen: In flight, until it grows.
    const seen = {
      login: 'alice',
      key: 'collision-desk-hud-904',
      logins: ['bo'],
      issues: [904],
      prs: [],
      paths: ['src/hud.rs'],
      pathCount: 1,
      seenAt: '2026-11-27T11:00:00.000Z',
    };
    const quiet = buildMyWork('alice', snap({ agents, collisions: [collision], collisionsSeen: [seen] }), DEV);
    expect(item(quiet, 'collision-desk-hud-904')).toMatchObject({ stage: 'flight', flags: { seen: true } });
    const grown = {
      ...collision,
      paths: ['src/hud.rs', 'src/ui.rs'],
      pathCount: 2,
      allPaths: ['src/hud.rs', 'src/ui.rs'],
    };
    const back = buildMyWork('alice', snap({ agents, collisions: [grown], collisionsSeen: [seen] }), DEV);
    // Back in Act now, news again: its time is the mark's, which a notice's key reads.
    expect(item(back, 'collision-desk-hud-904')).toMatchObject({ stage: 'act', flags: {}, since: seen.seenAt });
    // Shrunk: still seen.
    const shrunk = { ...collision, paths: [], pathCount: 0, allPaths: [] };
    expect(
      item(
        buildMyWork('alice', snap({ agents, collisions: [shrunk], collisionsSeen: [seen] }), DEV),
        'collision-desk-hud-904',
      )?.stage,
    ).toBe('flight');
    // Files for the team alone: a contributor sees the issue, never the files; one on files alone goes.
    const asContributor = buildMyWork('alice', s, { roles: ['contributor'] });
    expect(item(asContributor, 'collision-desk-hud-904')).toMatchObject({
      why: 'Bo is on #904 too',
      collisions: [{ paths: [], pathCount: 0, issues: [904] }],
    });
    const filesOnly = snap({ agents, collisions: [{ ...collision, issues: [] }] });
    expect(
      buildMyWork('alice', filesOnly, { roles: ['contributor'] }).items.some((i) => i.reason === 'collision'),
    ).toBe(false);
    // A PR on the same files alone, and a task on them alone, aren't a contributor's either, nor named to them.
    const viaPr = {
      ...collision,
      issues: [],
      tasks: [{ ...collision.tasks[0], issue: false }],
      prs: [47],
      issuePrs: [],
    };
    expect(
      buildMyWork('alice', snap({ agents, collisions: [viaPr] }), { roles: ['contributor'] }).items.some(
        (i) => i.reason === 'collision',
      ),
    ).toBe(false);
    const mixed = { ...collision, tasks: [{ ...collision.tasks[0], issue: false }], prs: [47, 48], issuePrs: [48] };
    expect(
      item(
        buildMyWork('alice', snap({ agents, collisions: [mixed] }), { roles: ['contributor'] }),
        'collision-desk-hud-904',
      )?.collisions,
    ).toMatchObject([{ tasks: [], prs: [48], paths: [] }]);
    // No role at all reads as a dev, here too: the files shown.
    expect(item(buildMyWork('alice', s, { roles: [] }), 'collision-desk-hud-904')?.collisions?.[0]?.pathCount).toBe(1);
    // What they share they may not see (the issue hidden, the PR shown): said all the same.
    const prOnly = { ...collision, issues: [], paths: [], pathCount: 0, allPaths: [], prs: [47], issuePrs: [47] };
    expect(item(buildMyWork('alice', snap({ agents, collisions: [prOnly] }), DEV), 'collision-desk-hud-904')?.why).toBe(
      'Bo has PR #47 on the same work',
    );
  });

  it("makes one item of a task's collisions, everyone it runs into together, back when someone new joins", () => {
    const agents: SnapshotAgentRow[] = [
      {
        login: 'alice',
        machine: 'desk',
        reportedAt: NOW,
        task: {
          name: 'docs-fix',
          branch: 'docs/fix',
          lastCommitAt: NOW,
          lastCommit: 'x',
          lastChangeAt: null,
          agentAt: null,
          changedFiles: 3,
          ahead: 1,
          firstSeenAt: NOW,
        },
      },
    ];
    const withPerson = (login: string, pr: number, paths: string[]) => ({
      login: 'alice',
      machine: 'desk',
      task: 'docs-fix',
      with: login,
      tasks: [],
      prs: [pr],
      issuePrs: [],
      issues: [],
      paths,
      pathCount: paths.length,
      allPaths: paths,
    });
    const three = [
      withPerson('bo', 47, ['locales/en.ftl']),
      withPerson('cy', 48, ['locales/en.ftl', 'locales/fr.ftl']),
      withPerson('dee', 49, ['NOTICE.md']),
    ];
    const m = buildMyWork('alice', snap({ agents, collisions: three }), DEV);
    const found = m.items.filter((i) => i.reason === 'collision');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      key: 'collision-desk-docs-fix',
      stage: 'act',
      why: 'bo, cy and 1 other change NOTICE.md, locales/en.ftl +1 too',
    });
    expect(found[0]?.collisions?.map((c) => c.with)).toEqual(['bo', 'cy', 'dee']);
    const seen = {
      login: 'alice',
      key: 'collision-desk-docs-fix',
      logins: ['bo', 'cy', 'dee'],
      issues: [],
      prs: [47, 48, 49],
      paths: ['NOTICE.md', 'locales/en.ftl', 'locales/fr.ftl'],
      pathCount: 3,
      seenAt: '2026-11-27T11:00:00.000Z',
    };
    const at = (list: typeof three) =>
      item(
        buildMyWork('alice', snap({ agents, collisions: list, collisionsSeen: [seen] }), DEV),
        'collision-desk-docs-fix',
      );
    expect(at(three)).toMatchObject({ stage: 'flight', flags: { seen: true } });
    // One of them gone: still seen.
    expect(at(three.slice(0, 2))?.stage).toBe('flight');
    // Someone new on files already seen: news again.
    const eve = { ...withPerson('eve', 49, ['NOTICE.md']) };
    expect(at([...three, eve])).toMatchObject({ stage: 'act', since: seen.seenAt });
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

  it('asks for no PR for a task whose PR merged, unless worked on since', () => {
    const task = (name: string, o: Partial<NonNullable<SnapshotAgentRow['task']>> = {}) => ({
      name,
      branch: name,
      // Old enough to ask "Open a PR?" were it waiting for one.
      lastCommitAt: '2026-11-24T00:00:00.000Z',
      lastCommit: 'x',
      lastChangeAt: null,
      agentAt: null,
      changedFiles: 0,
      // A squash merge leaves the branch's commits ahead of main.
      ahead: 3,
      firstSeenAt: '2026-11-20T00:00:00.000Z',
      ...o,
    });
    const row = (t: ReturnType<typeof task>): SnapshotAgentRow => ({
      login: 'alice',
      machine: 'desk',
      reportedAt: NOW,
      task: t,
    });
    const merged = (headRef: string, author = 'alice') =>
      ({
        number: 90,
        author,
        headRef,
        mergedAt: '2026-11-25T00:00:00.000Z',
        isBot: false,
        issues: [],
        labels: [],
      }) as unknown as MergedPr;
    const m = buildMyWork(
      'alice',
      snap({
        agents: [
          row(task('done')), // its PR merged after its last commit
          row(task('pruned', { upstream: 'gone' })), // merged, its branch deleted on GitHub since
          row(task('dropped', { upstream: 'gone' })), // its branch deleted unmerged: the work is still only here
          row(task('cased')), // her PR, her login in another case
          row(task('unpushed', { unpushed: 1 })), // a commit before the merge never pushed: not in it
          row(task('undated', { lastCommitAt: null })), // no commit time: nothing says none came after
          row(task('more', { lastCommitAt: '2026-11-26T00:00:00.000Z' })), // committed on since the merge
          row(task('bobs')), // a branch of that name Bob merged is not hers
        ],
        mergedRecent: [
          merged('done'),
          merged('pruned'),
          merged('more'),
          merged('bobs', 'bob'),
          merged('cased', 'Alice'),
          merged('unpushed'),
          merged('undated'),
        ],
      }),
      DEV,
    );
    const flight = m.items.filter((i) => i.reason === 'no-pr').map((i) => i.key);
    expect(flight.sort()).toEqual([
      'task-desk-bobs',
      'task-desk-dropped',
      'task-desk-more',
      'task-desk-undated',
      'task-desk-unpushed',
    ]);
  });

  it('parks what the limits leave out, so the counts add up, and never a claim', () => {
    const queue = focusOnly('audio');
    const s = snap({
      priorities: queue,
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
    const m = buildMyWork('alice', s, PLANNER);
    expect(m.roles).toEqual(['planner']);
    const project = m.items.filter((i) => i.relation === 'planner');
    expect(Object.fromEntries(project.map((i) => [i.key, i.reason]))).toEqual({
      'issue-60': 'triage',
      'issue-61': 'triage',
      'issue-63': 'nobody-on-it',
      'issue-64': 'stuck-issue',
      'claim-65': 'claim-quiet',
      'session-pc-z': 'blocked-session',
      'pr-70': 'stuck-pr',
    });
    expect(project.every((i) => i.stage === 'act' && i.role === 'planner')).toBe(true);
    expect(item(m, 'issue-60')?.why).toBe('Triage: no Priority, nobody assigned');
    expect(item(m, 'claim-65')).toMatchObject({ person: 'dave' });
    expect(item(m, 'claim-65')?.why).toBe('claimed by dave, quiet for 3 days');
    // With the release on, when the Hub lets it go: 14 days after it went quiet.
    const releasing = buildMyWork('alice', { ...s, releaseDays: 14 }, PLANNER);
    expect(item(releasing, 'claim-65')?.why).toBe('quiet: released in 6 days');
    expect(item(m, 'pr-70')).toMatchObject({ person: 'carol', why: 'stuck: CI FAIL' });
    expect(m.items.some((i) => i.key === 'pr-72' && i.relation === 'planner')).toBe(false);

    // Her own part in a PR comes first; but one a limit left out of her reviews stays the project's signal.
    const reviewer = snapPr(pr(73, { rollup: 'SUCCESS' }), { author: 'carol' }); // stuck in review 8 days
    const own = buildMyWork('alice', { ...s, prs: [reviewer] }, PLANNER);
    expect(item(own, 'pr-73')).toMatchObject({ stage: 'next', reason: 'next-review' });
    const hard = focusOnly('audio');
    const limitedOut = buildMyWork('alice', { ...s, prs: [reviewer], priorities: hard }, PLANNER);
    expect(item(limitedOut, 'pr-73')).toMatchObject({ stage: 'act', reason: 'stuck-pr', relation: 'planner' });
  });

  it('gives a planner the forgotten work: QA, reporters, Todo, offers, and a contributor free after a merge', () => {
    const merged = (n: number, author: string, at: string, labels: string[], association = 'CONTRIBUTOR') => ({
      number: n,
      title: `PR ${n}`,
      url: `https://github.com/x/y/pull/${n}`,
      author,
      authorAssociation: association,
      isBot: false,
      labels,
      issues: [],
      createdAt: '2026-11-10T00:00:00Z',
      mergedAt: at,
      firstReviewAt: null,
      mergedBy: null,
    });
    const s = snap({
      staleDays: 7,
      prs: [snapPr(pr(90, { rollup: 'SUCCESS', head: '2026-11-27T09:00:00Z' }), { author: 'busy' })],
      issues: [80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94].map((n) =>
        issue(n, n === 92 ? 'High' : null, { assignees: [] }),
      ),
      board: [
        // Waiting Review: a QA quiet for 4 days; one who commented since; one there 2 days; none named; her own test.
        board(80, 'Waiting Review', {
          assignees: ['carol'],
          labels: ['qa-assigned'],
          qa: 'tess',
          statusSince: '2026-11-24T00:00:00Z',
        }),
        board(81, 'Waiting Review', {
          labels: ['qa-assigned'],
          qa: 'tess',
          statusSince: '2026-11-20T00:00:00Z',
          qaCommentedAt: '2026-11-21T00:00:00Z',
        }),
        board(82, 'Waiting Review', {
          assignees: ['carol'],
          labels: ['qa-assigned'],
          qa: 'tess',
          statusSince: '2026-11-26T00:00:00Z',
        }),
        board(83, 'Waiting Review', { assignees: ['carol'], statusSince: '2026-11-27T00:00:00Z' }),
        board(84, 'Waiting Review', { labels: ['qa-assigned'], qa: 'alice', statusSince: '2026-11-01T00:00:00Z' }),
        // Waiting for the reporter: answered since; silent for 15 days; silent for 3.
        board(85, 'Waiting for user response', {
          assignees: ['carol'],
          statusSince: '2026-11-20T00:00:00Z',
          reporterCommentedAt: '2026-11-26T00:00:00Z',
        }),
        board(86, 'Waiting for user response', { assignees: ['carol'], statusSince: '2026-11-13T00:00:00Z' }),
        board(87, 'Waiting for user response', { assignees: ['carol'], statusSince: '2026-11-25T00:00:00Z' }),
        // Todo: carol's, untouched 18 days; dave's, touched lately.
        board(88, 'Todo', { assignees: ['carol'], updatedAt: '2026-11-10T00:00:00Z' }),
        board(89, 'Todo', { assignees: ['dave'], updatedAt: '2026-11-25T00:00:00Z' }),
        // Free Todo issues: offered 9 days ago; offered 2 days ago; to suggest (inventory, and the more urgent one).
        board(91, 'Todo', { assignees: [], updatedAt: '2026-11-25T00:00:00Z' }),
        board(92, 'Todo', { assignees: [], labels: ['inventory'], updatedAt: '2026-11-25T00:00:00Z' }),
        board(93, 'Todo', { assignees: [], labels: ['inventory'], updatedAt: '2026-11-25T00:00:00Z' }),
        board(94, 'Todo', { assignees: [], labels: ['audio'], updatedAt: '2026-11-25T00:00:00Z' }),
      ],
      offers: [
        { number: 91, login: 'nell', by: 'alice', at: '2026-11-19T00:00:00Z' },
        { number: 94, login: 'olga', by: 'alice', at: '2026-11-26T00:00:00Z' },
      ],
      mergedRecent: [
        merged(100, 'mira', '2026-11-23T00:00:00Z', ['inventory', 'waiting-for-slot']), // free: suggested #92
        merged(101, 'busy', '2026-11-23T00:00:00Z', ['inventory']), // has an open PR
        merged(102, 'olga', '2026-11-23T00:00:00Z', ['audio']), // has an offer to take
        merged(103, 'old', '2026-11-01T00:00:00Z', ['inventory']), // merged too long ago
        merged(104, 'bob', '2026-11-23T00:00:00Z', ['inventory'], 'MEMBER'), // the team
      ],
    });
    const m = buildMyWork('alice', s, PLANNER);
    const project = m.items.filter((i) => i.relation === 'planner');
    expect(Object.fromEntries(project.map((i) => [i.key, i.reason]))).toEqual({
      'issue-80': 'qa-quiet',
      'issue-83': 'no-qa',
      'issue-85': 'reporter-answered',
      'issue-86': 'no-answer',
      'issue-88': 'todo-untouched',
      'offer-91-nell': 'offer-quiet',
      'next-mira': 'offer-next',
    });
    expect(item(m, 'issue-80')).toMatchObject({ person: 'tess', why: 'QA quiet for 3 days' });
    expect(item(m, 'issue-83')).toMatchObject({ person: 'carol', why: 'Waiting Review, no QA named' });
    expect(item(m, 'issue-85')?.since).toBe('2026-11-26T00:00:00Z');
    expect(item(m, 'issue-88')).toMatchObject({ person: 'carol', why: 'Todo, assigned and untouched for 14 days' });
    expect(item(m, 'offer-91-nell')).toMatchObject({ person: 'nell', why: 'offered to nell, not taken for 7 days' });
    expect(item(m, 'next-mira')).toMatchObject({
      person: 'mira',
      why: 'mira is free since #100 merged · same label: inventory',
      issue: { number: 92 },
    });
    // Her own test is hers, not the project's.
    expect(item(m, 'test-84')).toMatchObject({ stage: 'act', reason: 'to-test', relation: 'qa' });

    // Nothing that matches: a good first issue still is one; with none, no suggestion.
    const firstIssue = buildMyWork(
      'alice',
      {
        ...s,
        board: [board(95, 'Todo', { assignees: [], labels: ['good first issue'] })],
        issues: [issue(95, null, { assignees: [] })],
      },
      PLANNER,
    );
    expect(item(firstIssue, 'next-mira')).toMatchObject({ issue: { number: 95 } });
    expect(item(firstIssue, 'next-mira')?.why).toBe('mira is free since #100 merged · good first issue');
    const nothing = buildMyWork('alice', { ...s, board: [], issues: [] }, PLANNER);
    expect(nothing.items.some((i) => i.reason === 'offer-next')).toBe(false);

    // Someone's open PR on an issue: no offer to chase, and not the one to suggest.
    const worked = buildMyWork(
      'alice',
      { ...s, prs: [...s.prs, snapPr(pr(98), { author: 'zed', closes: [91, 92] })] },
      PLANNER,
    );
    expect(item(worked, 'offer-91-nell')).toBeUndefined();
    expect(item(worked, 'next-mira')).toMatchObject({ issue: { number: 93 } });

    // Two free contributors: the newer merge's gets the best issue, the other the next, never the same one.
    const two = buildMyWork(
      'alice',
      { ...s, mergedRecent: [...(s.mergedRecent ?? []), merged(105, 'nina', '2026-11-22T00:00:00Z', ['inventory'])] },
      PLANNER,
    );
    expect([item(two, 'next-mira')?.issue?.number, item(two, 'next-nina')?.issue?.number]).toEqual([92, 93]);
    // With only one issue to suggest, the second has none.
    const one = buildMyWork(
      'alice',
      {
        ...s,
        board: s.board.filter((b) => b.number !== 93),
        mergedRecent: [...(s.mergedRecent ?? []), merged(105, 'nina', '2026-11-22T00:00:00Z', ['inventory'])],
      },
      PLANNER,
    );
    expect(item(one, 'next-nina')).toBeUndefined();

    // No QA named and an answer not acted on age as the others do: slow after 3 days, stuck after 7.
    const aged = buildMyWork(
      'alice',
      {
        ...s,
        board: s.board.map((b) =>
          b.number === 83
            ? { ...b, statusSince: '2026-11-20T00:00:00Z' }
            : b.number === 85
              ? { ...b, reporterCommentedAt: '2026-11-24T00:00:00Z' }
              : b,
        ),
      },
      PLANNER,
    );
    expect([item(m, 'issue-83')?.age, item(m, 'issue-85')?.age]).toEqual(['fresh', 'fresh']);
    expect([item(aged, 'issue-83')?.age, item(aged, 'issue-85')?.age]).toEqual(['stuck', 'slow']);

    // A QA named late (the label touched the issue yesterday) isn't quiet yet; three days on, they are.
    const late = (updatedAt: string) =>
      buildMyWork(
        'alice',
        {
          ...s,
          board: s.board.map((b) => (b.number === 80 ? { ...b, statusSince: '2026-11-10T00:00:00Z', updatedAt } : b)),
        },
        PLANNER,
      );
    expect(item(late('2026-11-27T12:00:00Z'), 'issue-80')).toBeUndefined();
    expect(item(late('2026-11-24T00:00:00Z'), 'issue-80')).toMatchObject({
      reason: 'qa-quiet',
      since: '2026-11-24T00:00:00Z',
    });

    // An issue with a board item and an offer or a claim shows both, each with its own move.
    const both = buildMyWork(
      'alice',
      {
        ...s,
        board: [
          ...s.board,
          board(99, 'Waiting for user response', { assignees: [], statusSince: '2026-11-01T00:00:00Z' }),
        ],
        issues: [...s.issues, issue(99, null, { assignees: [] })],
        offers: [...(s.offers ?? []), { number: 99, login: 'nell', by: 'alice', at: '2026-11-01T00:00:00Z' }],
      },
      PLANNER,
    );
    expect([item(both, 'issue-99')?.reason, item(both, 'offer-99-nell')?.reason]).toEqual(['no-answer', 'offer-quiet']);
  });

  it('parks a maintainer’s move and a test the limits leave out, each once', () => {
    const queue = focusOnly('audio');
    const s = snap({
      priorities: queue,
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

  it('waits on the reporter once a `Refs #n` PR merged: a claim kept, never "Start it" again until it is back in Todo', () => {
    const s = snap({
      prs: [],
      issues: [issue(62, null, { assignees: [] }), issue(63, null)],
      board: [
        board(62, 'Waiting for user response', { assignees: ['alice'], statusSince: '2026-11-28T00:00:00Z' }),
        board(63, 'Waiting for user response'),
      ],
      claims: [{ number: 62, login: 'alice', at: '2026-11-27T00:00:00Z' }],
    });
    const m = buildMyWork('alice', s, DEV);
    expect(m.items.map((i) => [i.key, i.stage, i.reason, i.relation, i.why])).toEqual([
      // The longer wait first.
      ['issue-63', 'others', 'with-reporter', 'assignee', 'waiting for its reporter'],
      ['issue-62', 'others', 'with-reporter', 'claimer', 'waiting for its reporter'],
    ]);
    // Waiting since it was put there, not since it was opened; without that date, its last update.
    expect(item(m, 'issue-62')?.since).toBe('2026-11-28T00:00:00Z');
    expect(item(m, 'issue-63')?.since).toBe('2026-11-10T00:00:00Z');
    // The reporter says it still happens, a planner moves it back: hers to start again.
    (s.board[0] as { boardStatus: string }).boardStatus = 'Todo';
    expect(item(buildMyWork('alice', s, DEV), 'issue-62')).toMatchObject({ stage: 'next', reason: 'claimed' });
  });

  it('maps sign-in roles onto the Hub’s', () => {
    expect(workRoles(['dev'])).toEqual(['dev']);
    expect(workRoles(['dev', 'maintainer', 'qa', 'planner'])).toEqual(['dev', 'maintainer', 'qa', 'planner']);
    // A maintainer is a dev too.
    expect(workRoles(['maintainer'])).toEqual(['dev', 'maintainer']);
    expect(workRoles(['contributor'])).toEqual(['contributor']);
    expect(workRoles(['qa'])).toEqual(['qa']);
    // A community manager alone has no dev hat: Today isn't theirs.
    expect(workRoles(['community'])).toEqual(['community']);
    expect(workRoles(['dev', 'community'])).toEqual(['dev', 'community']);
    expect(workRoles(['team'])).toEqual(['dev']);
    expect(workRoles([])).toEqual(['dev']);
    expect(workRoles(['planner'])).toEqual(['planner']);
    expect(workRoles(undefined)).toEqual(['dev']);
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

describe('the open issues of a dev’s areas', () => {
  /** Alice owns `ui` and epic #60; the team's switch as `on` says. */
  const areas = (on: boolean, o: Partial<TeamPriorities> = {}): TeamPriorities => ({
    focus: null,
    reviewsFirst: false,
    devOffers: on,
    areas: { alice: ['ui'] },
    areaEpics: { alice: [60] },
    ...o,
  });
  const free = { assignees: [] as string[] };
  const s = (p: TeamPriorities, o: Partial<Snapshot> = {}) =>
    snap({
      priorities: p,
      prs: [],
      issues: [
        issue(38, null), // hers, Todo
        issue(50, 'High', { ...free, labels: ['ui'] }),
        issue(51, null, { ...free, labels: ['ui'], createdAt: '2026-10-01T00:00:00Z' }),
        issue(52, null, { ...free, labels: ['ui'] }),
        issue(53, null, { ...free, labels: ['ui'] }),
        issue(54, null, { ...free, labels: ['render'] }),
        issue(60, null, { ...free, issueType: 'Epic' }),
        issue(61, null, free),
        issue(62, null, { ...free, labels: ['ui'] }),
      ],
      board: [
        board(38, 'Todo'),
        board(50, 'Todo', { ...free, labels: ['ui'] }), // High: first of the open ones
        board(51, 'Todo', { ...free, labels: ['ui'], createdAt: '2026-10-01T00:00:00Z' }), // the longest waiting
        board(52, 'Todo', { labels: ['ui'], assignees: ['bob'] }), // someone's: not offered
        board(53, 'In progress', { ...free, labels: ['ui'] }), // not Todo
        board(54, 'Todo', { ...free, labels: ['render'] }), // not in her areas
        board(60, 'In progress', { ...free, issueType: 'Epic' }),
        board(61, 'Todo', { ...free, parentNumber: 60 }), // under her epic
        board(62, 'Todo', { labels: ['ui'], assignees: ['carla'] }), // claimed: the claimer is its assignee
      ],
      claims: [{ number: 62, login: 'carla', at: '2026-11-20T00:00:00Z' }],
      ...o,
    });
  const next = (m: MyWork) => stages(m).next;

  it('changes nothing with the switch off, or for someone without the dev role', () => {
    expect(next(buildMyWork('alice', s(areas(false)), DEV))).toEqual(['issue-38']);
    expect(next(buildMyWork('alice', s(areas(true)), { roles: ['contributor'] }))).toEqual(['issue-38']);
    expect(next(buildMyWork('alice', s(areas(true)), { roles: ['qa'] }))).toEqual(['issue-38']);
  });

  it('offers the open ones nobody is on, after her own, in the queue’s order, the first ten', () => {
    const m = buildMyWork('alice', s(areas(true)), DEV);
    // Her Todo first; then High #50, then the longest waiting: #51, then #61 under her epic.
    expect(next(m)).toEqual(['issue-38', 'issue-50', 'issue-51', 'issue-61']);
    expect(item(m, 'issue-50')).toMatchObject({
      reason: 'area-open',
      relation: 'area',
      role: 'dev',
      why: 'ui',
      issue: { number: 50, status: 'Todo' },
    });
    expect(item(m, 'issue-61')?.why).toBe('Issue 60');
    // Many open ones: the queue's first ten (#100 to #109, the longest waiting first).
    const many = Array.from({ length: 12 }, (_, k) => 100 + k);
    const lots = s(areas(true), {
      issues: many.map((n) => issue(n, null, { ...free, labels: ['ui'] })),
      board: many.map((n) =>
        board(n, 'Todo', {
          ...free,
          labels: ['ui'],
          createdAt: `2026-11-${String(n - 90).padStart(2, '0')}T00:00:00Z`,
        }),
      ),
    });
    expect(next(buildMyWork('alice', lots, DEV))).toEqual(many.slice(0, 10).map((n) => `issue-${n}`));
    // Behind ten High ones, one without a Priority highlighted, for her or for everyone: the cap never
    // cuts it, and it shows once.
    const highs = s(areas(true), {
      issues: many.map((n) => issue(n, n < 110 ? 'High' : null, { ...free, labels: ['ui'] })),
      board: lots.board,
    });
    expect(next(buildMyWork('alice', highs, DEV))).not.toContain('issue-111');
    for (const people of [['alice'], []]) {
      const lit = { number: 111, note: null, for: people, setBy: 'pm', setAt: '2026-12-07T00:00:00Z' };
      const kept = next(buildMyWork('alice', { ...highs, priorities: areas(true, { highlights: [lit] }) }, DEV));
      expect(kept.filter((k) => k === 'issue-111')).toHaveLength(1);
      expect(kept).toHaveLength(11);
    }
  });

  it('offers a maintainer them too, whatever else their teams give', () => {
    expect(next(buildMyWork('alice', s(areas(true)), { roles: ['maintainer'] }))).toEqual([
      'issue-38',
      'issue-50',
      'issue-51',
      'issue-61',
    ]);
  });

  it('waits since no time when the board has no date, rather than a made-up one', () => {
    const undated = s(areas(true), {
      issues: [issue(50, null, { ...free, labels: ['ui'] })],
      board: [board(50, 'Todo', { ...free, labels: ['ui'], createdAt: undefined, updatedAt: undefined })],
    });
    expect(item(buildMyWork('alice', undated, DEV), 'issue-50')).toMatchObject({ reason: 'area-open', since: null });
  });

  it('lists what a planner offered her, after her own and before her areas’, once', () => {
    const offers = [
      { number: 54, login: 'alice', by: 'pm', at: RECENT }, // not in her areas
      { number: 51, login: 'Alice', by: 'pm', at: RECENT }, // in her areas: a pick, once
      { number: 52, login: 'alice', by: 'pm', at: RECENT }, // someone's: not offered
    ];
    // With the switch off too, and to a contributor: a pick is the planner's, not the areas'.
    for (const [on, roles] of [
      [false, ['dev']],
      [true, ['contributor']],
    ] as const) {
      const m = buildMyWork('alice', s(areas(on), { offers }), { roles: [...roles] });
      expect(next(m)).toEqual(['issue-38', 'issue-51', 'issue-54']);
    }
    const m = buildMyWork('alice', s(areas(true), { offers }), DEV);
    expect(next(m)).toEqual(['issue-38', 'issue-51', 'issue-54', 'issue-50', 'issue-61']);
    expect(item(m, 'issue-54')).toMatchObject({ reason: 'offered', relation: 'offered', why: 'offered by pm' });
    expect(item(m, 'issue-51')?.reason).toBe('offered');
  });

  it('leaves out what Focus only leaves out, without parking it: not hers', () => {
    const only = focusOnly('audio');
    const m = buildMyWork('alice', s({ ...areas(true), focus: only.focus }), DEV);
    expect(m.items.filter((i) => i.reason === 'area-open')).toEqual([]);
    expect(stages(m).parked).toEqual(['issue-38']);
  });

  it('offers her a claimed one no more, and her own claim is hers', () => {
    const claimed = s(areas(true), {
      board: [board(50, 'Todo', { labels: ['ui'], assignees: ['alice'] })],
      issues: [issue(50, 'High', { labels: ['ui'] })],
      claims: [{ number: 50, login: 'alice', at: '2026-11-20T00:00:00Z' }],
    });
    expect(item(buildMyWork('alice', claimed, DEV), 'issue-50')).toMatchObject({
      reason: 'claimed',
      relation: 'claimer',
    });
  });
});

describe('reviewers and reviewer of record', () => {
  /** pr-5 is bob's, ready for a review; the reviewers as named. */
  const named = (reviewers: Record<string, string[]>, o: Partial<Snapshot> = {}) =>
    snap({ priorities: { focus: null, reviewsFirst: false, areas: {}, reviewers }, ...o });
  const reviews = (m: MyWork) => m.items.filter((i) => i.reason === 'next-review').map((i) => i.key);

  it('suggests reviews to everyone while nobody is named', () => {
    expect(reviews(buildMyWork('alice', named({}), DEV))).toContain('pr-5');
    expect(reviewHold('alice', named({}))).toEqual({ quiet: 0, held: [] });
  });

  it('suggests none to someone who is not a reviewer, and says so', () => {
    const s = named({ carol: [] });
    expect(reviews(buildMyWork('alice', s, DEV))).toEqual([]);
    expect(reviewHold('alice', s).quiet).toBeGreaterThan(0);
    // Their own reviews in progress stay theirs.
    expect(item(buildMyWork('alice', s, DEV), 'pr-4')).toBeDefined();
  });

  it("gives a contributor's PR to their reviewer of record, said so", () => {
    const m = buildMyWork('alice', named({ alice: ['bob'] }), DEV);
    expect(item(m, 'pr-5')).toMatchObject({
      stage: 'next',
      reason: 'next-review',
      why: 'your contributor: next for you to review',
      flags: { record: true },
      record: { reviewer: 'alice' },
    });
  });

  it('holds it from another reviewer until the days are up, then gives it to them', () => {
    const s = named({ alice: [], carol: ['bob'] });
    const p = s.prs.find((x) => x.number === 5) as SnapshotPr;
    const until = routeOf('alice', p, s).record?.until as string;
    // While carol has it alone (now before `until`).
    const early = { ...s, computedAt: new Date(Date.parse(until) - 86_400_000).toISOString() };
    expect(reviews(buildMyWork('alice', early, DEV))).not.toContain('pr-5');
    const held = reviewHold('alice', early);
    expect(held.quiet).toBe(0);
    expect(held.held.find((h) => h.number === 5)).toMatchObject({ record: { reviewer: 'carol', until } });
    // Once they are up.
    const late = { ...s, computedAt: new Date(Date.parse(until) + 1000).toISOString() };
    expect(item(buildMyWork('alice', late, DEV), 'pr-5')).toMatchObject({
      reason: 'next-review',
      why: 'next for you to review',
      record: { reviewer: 'carol', until },
    });
    expect(item(buildMyWork('alice', late, DEV), 'pr-5')?.flags.record).toBeUndefined();
    expect(reviewHold('alice', late).held.map((h) => h.number)).not.toContain(5);
  });
});

describe('weekly review duty', () => {
  /** alice reviews (pr-5 and pr-8 are ready for her), with `duty`, `done` this week. */
  const duty = (d: ReviewDuty | null, done = 0, o: Partial<TeamPriorities> = {}, s: Partial<Snapshot> = {}) =>
    snap({
      priorities: {
        focus: null,
        reviewsFirst: false,
        areas: {},
        reviewers: { alice: [] },
        reviewDuty: d ? { alice: d } : {},
        ...o,
      },
      reviewWeeks: { alice: done },
      ...s,
    });
  const reviews = (m: MyWork) => m.items.filter((i) => i.reason === 'next-review').map((i) => i.key);

  it('changes nothing without a duty', () => {
    const m = buildMyWork('alice', duty(null, 3), DEV);
    expect(m.reviewWeek).toBeUndefined();
    expect(reviews(m)).toEqual(['pr-5', 'pr-8']);
  });

  it('as many as they can: their PRs first, whatever the team says', () => {
    const m = buildMyWork('alice', duty({ kind: 'most' }, 34), DEV);
    expect(m.reviewWeek).toEqual({ duty: { kind: 'most' }, done: 34, first: true, capped: false });
    expect(queueEntries('alice', duty({ kind: 'most' }, 34))[0]).toMatchObject({ review: true });
    expect(reviews(m)).toEqual(['pr-5', 'pr-8']);
  });

  it("at least N: PRs first until N are reviewed this week, then the team's order", () => {
    const d = { kind: 'atLeast' as const, count: 20 };
    expect(buildMyWork('alice', duty(d, 12), DEV).reviewWeek).toMatchObject({ done: 12, first: true });
    expect(queueEntries('alice', duty(d, 12))[0]).toMatchObject({ review: true });
    expect(buildMyWork('alice', duty(d, 20), DEV).reviewWeek).toMatchObject({ done: 20, first: false });
    expect(queueEntries('alice', duty(d, 20)).some((e) => 'review' in e)).toBe(false);
    // The team's "reviews before new work" decides once N is reached.
    expect(buildMyWork('alice', duty(d, 20, { reviewsFirst: true }), DEV).reviewWeek?.first).toBe(true);
    // Suggestions never stop.
    expect(reviews(buildMyWork('alice', duty(d, 25), DEV))).toEqual(['pr-5', 'pr-8']);
  });

  it('up to N: what is left of N, none at the cap, until Monday', () => {
    const d = { kind: 'upTo' as const, count: 5 };
    expect(reviews(buildMyWork('alice', duty(d, 3), DEV))).toEqual(['pr-5', 'pr-8']);
    expect(reviews(buildMyWork('alice', duty(d, 4), DEV))).toEqual(['pr-5']);
    const capped = buildMyWork('alice', duty(d, 5), DEV);
    expect(reviews(capped)).toEqual([]);
    expect(capped.reviewWeek).toEqual({ duty: d, done: 5, first: false, capped: true });
    // Left out by the cap, not parked as if the limits had.
    expect(capped.items.filter((i) => i.stage === 'parked' && i.reason === 'next-review')).toEqual([]);
  });

  it('keeps a PR the planners highlight for them past the cap, and only for them', () => {
    const d = { kind: 'upTo' as const, count: 5 };
    const lit = (people: string[]) => ({ number: 8, note: null, for: people, setBy: 'pm', setAt: NOW });
    expect(reviews(buildMyWork('alice', duty(d, 5, { highlights: [lit(['alice'])] }), DEV))).toEqual(['pr-8']);
    expect(reviews(buildMyWork('alice', duty(d, 5, { highlights: [lit([])] }), DEV))).toEqual([]);
  });

  it("opens a capped reviewer of record's contributors' PRs to every reviewer at once", () => {
    // pr-5 is bob's; carol is his reviewer of record, up to 2 a week.
    const base = (done: number) =>
      snap({
        priorities: {
          focus: null,
          reviewsFirst: false,
          areas: {},
          reviewers: { alice: [], carol: ['bob'] },
          reviewDuty: { carol: { kind: 'upTo', count: 2 } },
        },
        reviewWeeks: { carol: done },
      });
    // While carol still has it alone: a day before her days are up.
    const p5 = base(0).prs.find((x) => x.number === 5) as SnapshotPr;
    const until = routeOf('alice', p5, base(0)).record?.until as string;
    const s = (done: number) => ({ ...base(done), computedAt: new Date(Date.parse(until) - 86_400_000).toISOString() });
    expect(reviews(buildMyWork('alice', s(1), DEV))).not.toContain('pr-5');
    expect(reviewHold('alice', s(1)).held.map((h) => h.number)).toContain(5);
    expect(reviews(buildMyWork('alice', s(2), DEV))).toContain('pr-5');
    expect(reviewHold('alice', s(2)).held.map((h) => h.number)).not.toContain(5);
    // carol herself: none, at her cap.
    expect(reviews(buildMyWork('carol', s(2), DEV))).toEqual([]);
    // Under her cap it is hers alone, said so; at it, highlighted for her, it no longer is.
    const flagged = (done: number, o: Partial<Snapshot> = {}) =>
      buildMyWork('carol', { ...s(done), ...o }, DEV).items.find((i) => i.key === 'pr-5')?.flags.record;
    expect(flagged(1)).toBe(true);
    const lit = {
      ...s(2).priorities,
      highlights: [{ number: 5, note: null, for: ['carol'], setBy: 'pm', setAt: NOW }],
    };
    expect(flagged(2, { priorities: lit } as Partial<Snapshot>)).toBeUndefined();
  });

  it('counts from the reviews posted when the snapshot carries no weekly counts', () => {
    const d = { kind: 'upTo' as const, count: 1 };
    const s = duty(d, 0, {}, { reviewWeeks: undefined, reviewsPosted: [{ pr: 40, author: 'Alice', at: NOW }] });
    expect(buildMyWork('alice', s, DEV).reviewWeek).toMatchObject({ done: 1, capped: true });
  });
});

describe('highlights', () => {
  const lit = (n: number, people: string[] = []) => ({
    number: n,
    note: null,
    for: people,
    setBy: 'pm',
    setAt: '2026-12-07T00:00:00Z',
  });
  const withLit = (highlights: ReturnType<typeof lit>[], o: Partial<TeamPriorities> = {}, s: Partial<Snapshot> = {}) =>
    snap({ priorities: { focus: null, reviewsFirst: false, areas: {}, highlights, ...o }, ...s });

  it('moves a highlight for everyone to the top of its Priority in her Up next, said in its rank', () => {
    expect(stages(buildMyWork('alice', withLit([]), DEV)).next).toEqual([
      'issue-30',
      'issue-34',
      'issue-38',
      'pr-5',
      'pr-8',
    ]);
    const m = buildMyWork('alice', withLit([lit(8)]), DEV);
    expect(item(m, 'pr-8')?.rank?.highlight).toEqual({ note: null, personal: false });
    // pr-8 has no Priority: first of those with none, after the Urgent issues.
    expect(stages(m).next).toEqual(['issue-30', 'issue-34', 'pr-8', 'issue-38', 'pr-5']);
  });

  it('brings an issue highlighted for her, not hers, into her Up next with Claim; the others get nothing', () => {
    const free = { assignees: [] as string[] };
    const s = (people: string[]) =>
      withLit(
        [lit(70, people)],
        {},
        {
          issues: [...snap().issues, issue(70, 'High', free)],
          board: [...snap().board, board(70, 'Todo', free)],
        },
      );
    expect(item(buildMyWork('alice', s(['alice']), DEV), 'issue-70')).toMatchObject({
      stage: 'next',
      reason: 'highlighted',
      relation: 'highlight',
      flags: { claimable: true },
    });
    expect(item(buildMyWork('alice', s(['bob']), DEV), 'issue-70')).toBeUndefined();
    // Focus only leaves it out, as anything outside the Focus.
    const only = withLit([lit(70, ['alice'])], focusOnly('audio'), {
      issues: [...snap().issues, issue(70, 'High', free)],
      board: [...snap().board, board(70, 'Todo', free)],
    });
    expect(item(buildMyWork('alice', only, DEV), 'issue-70')).toBeUndefined();
  });

  it('gives her a PR highlighted for her to review, past the reviewers named', () => {
    // pr-5 is bob's, ready for review; carol alone reviews.
    const routed = withLit([], { reviewers: { carol: [] } });
    expect(item(buildMyWork('alice', routed, DEV), 'pr-5')).toBeUndefined();
    const named = withLit([lit(5, ['alice'])], { reviewers: { carol: [] } });
    expect(item(buildMyWork('alice', named, DEV), 'pr-5')).toMatchObject({
      reason: 'next-review',
      rank: { highlight: { note: null, personal: true } },
    });
  });
});

describe("a QA's Fail (#101, PR 9b)", () => {
  const FAILED_AT = '2026-11-27T00:00:00Z';
  const fail = {
    number: 38,
    verdict: 'fail' as const,
    login: 'tess',
    at: FAILED_AT,
    url: 'https://x/38#c',
    movedAt: '2026-11-27T00:01:00Z',
  };
  const withBoard = (status: string, statusSince: string | null) =>
    snap({
      qaReports: [fail],
      board: snap().board.map((b) => (b.number === 38 ? board(38, status, { statusSince }) : b)),
    });

  it('is an Act now item for the dev, with the report, in place of the Todo', () => {
    // The Fail's own move back to Todo, after the report.
    const m = buildMyWork('alice', withBoard('Todo', '2026-11-27T00:05:00Z'), DEV);
    expect(item(m, 'issue-38')).toMatchObject({
      stage: 'act',
      reason: 'qa-failed',
      why: "tess's test failed",
      since: FAILED_AT,
      report: { by: 'tess', at: FAILED_AT, url: 'https://x/38#c' },
    });
    expect(m.items.filter((i) => i.key === 'issue-38')).toHaveLength(1);
    // Someone else's issue: nothing for them.
    expect(item(buildMyWork('bob', withBoard('Todo', null), DEV), 'issue-38')).toBeUndefined();
  });

  it('stays while the board was left in Waiting Review (the board switched off)', () => {
    const m = buildMyWork('alice', withBoard('Waiting Review', '2026-11-20T00:00:00Z'), DEV);
    expect(item(m, 'issue-38')).toMatchObject({ stage: 'act', reason: 'qa-failed' });
  });

  it('goes once they pick it up: In progress, the board moved on since, or a PR naming it opened since', () => {
    expect(item(buildMyWork('alice', withBoard('In progress', '2026-11-27T09:00:00Z'), DEV), 'issue-38')).toMatchObject(
      { reason: 'in-progress' },
    );
    expect(
      item(buildMyWork('alice', withBoard('Waiting Review', '2026-11-27T09:00:00Z'), DEV), 'issue-38'),
    ).toMatchObject({ reason: 'with-qa' });
    const opened = { ...snapPr(pr(20, { rollup: 'SUCCESS' }), { author: 'alice', closes: [38] }) };
    const s = withBoard('Todo', null);
    expect(
      item(
        buildMyWork('alice', { ...s, prs: [...s.prs, { ...opened, createdAt: '2026-11-27T08:00:00Z' }] }, DEV),
        'issue-38',
      )?.reason,
    ).not.toBe('qa-failed');
    // One opened before the Fail and not pushed since: not picked up.
    expect(
      item(
        buildMyWork('alice', { ...s, prs: [...s.prs, { ...opened, createdAt: '2026-11-19T00:00:00Z' }] }, DEV),
        'issue-38',
      )?.reason,
    ).toBe('qa-failed');
  });

  it('back in Todo after another column counts as picked up: the Hub’s own move to Todo does not', () => {
    // The Hub's move, as GitHub's clock has it, a few seconds off.
    expect(pickedUp({ prs: [] }, 38, fail, 'Todo', '2026-11-27T00:01:05Z')).toBe(false);
    // In progress, then back to Todo hours later.
    expect(pickedUp({ prs: [] }, 38, fail, 'Todo', '2026-11-27T09:00:00Z')).toBe(true);
    // The board not moved by the Hub (switched off): a Todo set by hand is the Fail's, not a pick-up.
    expect(pickedUp({ prs: [] }, 38, { ...fail, movedAt: null }, 'Todo', '2026-11-27T09:00:00Z')).toBe(false);
  });

  it('a push to a PR naming it counts as picking it up', () => {
    const p = snapPr(pr(20), { closes: [38] });
    const pushed = { ...p, state: { ...p.state, lastAuthoredCommitAt: '2026-11-27T08:00:00Z' } };
    expect(pickedUp({ prs: [pushed] }, 38, fail, 'Todo', null)).toBe(true);
    expect(pickedUp({ prs: [{ ...pushed, closesIssues: [], refsIssues: [38] }] }, 38, fail, 'Todo', null)).toBe(true);
    expect(pickedUp({ prs: [p] }, 38, fail, 'Todo', null)).toBe(false);
  });
});

describe('review claims on Today (#101, PR 11a)', () => {
  const claim = (claims: { login: string; since: string | null }[], events: ClaimItem['events'] = []): ClaimItem => ({
    number: 5,
    title: 'PR 5',
    url: 'u5',
    author: 'bob',
    state: 'OPEN',
    claims,
    said: [],
    events,
  });
  const withClaim = (c: ClaimItem, n = 5) =>
    snap({ prs: snap().prs.map((p) => (p.number === n ? { ...p, reviewClaim: c } : p)) });

  it('leaves a PR another reviewer claimed out of her next reviews; one she claimed comes first, said so', () => {
    expect(
      item(buildMyWork('alice', withClaim(claim([{ login: 'tom', since: RECENT }])), DEV), 'pr-5'),
    ).toBeUndefined();
    const mine = buildMyWork('alice', withClaim(claim([{ login: 'Alice', since: RECENT }])), DEV);
    expect(item(mine, 'pr-5')).toMatchObject({ stage: 'next', reason: 'next-review', why: 'you claimed its review' });
    const reviews = mine.items.filter((i) => i.reason === 'next-review').map((i) => i.key);
    expect(reviews[0]).toBe('pr-5');
    // First in Up next, before her issues too; the other reviews keep their place among them.
    expect(stages(mine).next[0]).toBe('pr-5');
    expect(stages(mine).next.slice(1)).toEqual(
      stages(buildMyWork('alice', snap(), DEV)).next.filter((k) => k !== 'pr-5'),
    );
  });

  it('leaves out a re-review held for its previous reviewer, and gives it to them', () => {
    // Tom asked for changes; bob answered an hour before NOW: tom's for two days.
    const held = claim(
      [],
      [
        { kind: 'Other', by: 'tom', at: '2026-11-26T10:00:00.000Z' },
        { kind: 'Commit', by: 'bob', at: '2026-11-28T09:00:00.000Z' },
      ],
    );
    expect(item(buildMyWork('alice', withClaim(held), DEV), 'pr-5')).toBeUndefined();
    expect(item(buildMyWork('tom', withClaim(held), DEV), 'pr-5')).toMatchObject({ reason: 'next-review' });
  });
});
