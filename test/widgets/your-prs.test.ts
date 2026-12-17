// A contributor's own work on Contribute (src/widgets/your-prs.ts): their
// PRs by whose move it is, each in a plain sentence with a progress track.

import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { Snapshot, SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';
import { buildYourWork } from '../../src/widgets/your-prs.js';
import { pr } from '../fixtures/prs/cases.js';

// The fixtures' commits are at 2026-11-20T10:00Z.
const NOW = '2026-11-28T10:00:00.000Z';
const ASKED = '2026-11-21T10:00:00Z';
const CHANGES = '## Changes requested\n\nPlease rename it.';
const COMPLETE =
  'No issue\n\n## What it is for\n\nA fix.\n\n## Legacy Viewer origin\n\nNone.\n\n## What changes\n\n- the map\n\n## Tests\n\n- ran it';

function snapPr(
  node: GqlPullRequest,
  o: Partial<
    Pick<SnapshotPr, 'reviewing' | 'mergeable' | 'createdAt' | 'body' | 'askedAt' | 'reviewedAt' | 'founderReview'>
  > & {
    awaiting?: boolean;
    association?: string;
  } = {},
): SnapshotPr {
  const { awaiting, association, ...rest } = o;
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: 'visitor',
    authorAssociation: association ?? 'FIRST_TIME_CONTRIBUTOR',
    isBot: false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'visitor/Aurora-Viewer',
    updatedAt: node.updatedAt,
    createdAt: '2026-11-19T00:00:00Z',
    state: classify(fromGraphQl(node)),
    awaitingApproval: awaiting ? [{ id: 1, name: 'CI', url: null, createdAt: '2026-11-27T00:00:00Z' }] : [],
    closesIssues: [],
    reviewing: [],
    mergeable: 'MERGEABLE',
    ...rest,
  };
}

const failed = {
  __typename: 'CheckRun' as const,
  name: 'build-linux',
  status: 'COMPLETED',
  conclusion: 'FAILURE',
  startedAt: null,
};
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues: [],
  board: [],
  prs: [
    snapPr(pr(53, { rollup: 'FAILURE', contexts: [failed] })), // red CI
    snapPr(pr(49, { rollup: 'SUCCESS' }), { reviewing: ['tester'] }), // being reviewed
    // Changes asked, then a push: back in the reviewer's queue.
    snapPr(
      pr(47, {
        rollup: 'SUCCESS',
        comments: [[ASKED, CHANGES]],
        commits: [['2026-11-22T10:00:00Z', 1]],
        head: '2026-11-22T10:00:00Z',
      }),
    ),
    snapPr(pr(46, { rollup: 'SUCCESS', comments: [[ASKED, CHANGES]] }), { askedAt: ASKED }), // changes asked
    snapPr(pr(48, { rollup: 'SUCCESS', labels: ['waiting-for-slot'] }), { createdAt: '2026-11-18T00:00:00Z' }),
    snapPr(pr(50, { rollup: 'SUCCESS', labels: ['waiting-for-slot'] }), { createdAt: '2026-11-19T00:00:00Z' }),
    snapPr(pr(45, { draft: true })),
    snapPr(pr(44, { rollup: 'SUCCESS', labels: ['needs-description'] }), { body: 'Please merge.', awaiting: true }),
  ],
  reviewsPosted: [
    { pr: 47, author: 'tester', at: ASKED, askedChanges: true },
    { pr: 46, author: 'tester', at: ASKED, askedChanges: true },
  ],
  computedAt: NOW,
  ...o,
});
const by = (n: number, s = snap()) => buildYourWork('visitor', s).prs.find((p) => p.pr.number === n);
const OK = '## Review\n**Verdict: ✅ ready to merge**';
const sentence = (n: number, s?: Snapshot) => {
  const st = by(n, s)?.status;
  return st ? `${st.lead}${st.at ? ' <at>' : ''}${st.then}` : null;
};

describe("a contributor's own work, explained", () => {
  it('groups their PRs by whose move it is: theirs, the team, a slot, nobody yet', () => {
    const w = buildYourWork('visitor', snap());
    // The groups in order: needs you, with the team, in line, not in review yet.
    expect([...new Set(w.prs.map((p) => p.group))]).toEqual(['you', 'team', 'line', 'parked']);
    const groups = Object.fromEntries(w.prs.map((p) => [p.pr.number, p.group]));
    expect(groups).toEqual({
      53: 'you',
      46: 'you',
      49: 'team',
      47: 'team',
      44: 'team',
      48: 'line',
      50: 'line',
      45: 'parked',
    });
  });

  it('says each status in one plain sentence, the reviewer named from their side', () => {
    expect(sentence(53)).toBe('Checks failed on build-linux: push a fix');
    expect(sentence(46)).toBe('tester asked for changes <at>: push a fix, and it goes back to them');
    expect(by(46)?.status.at).toBe(ASKED);
    expect(sentence(49)).toBe('tester is reviewing it now');
    expect(sentence(47)).toBe("You answered the changes asked: back in tester's queue");
    expect(sentence(44)).toBe('Its checks wait for a maintainer to let them run: nothing to do on your side');
    expect(sentence(45)).toBe('A draft: mark it ready for review when it is done');
  });

  it('counts the PRs ahead of one waiting for a review slot, the oldest first', () => {
    expect(sentence(48)).toBe('Waiting for a review slot: next in line. It comes back on its own');
    expect(sentence(50)).toBe('Waiting for a review slot: 1 ahead of you. It comes back on its own');
    expect(buildYourWork('visitor', snap()).slots).toEqual({
      inReview: 5,
      limit: 10,
      waiting: [48, 50],
    });
  });

  it('has no slots for a member of the team, whose PRs take none', () => {
    const member = snap({ prs: [snapPr(pr(60, { rollup: 'SUCCESS' }), { association: 'MEMBER' })] });
    expect(buildYourWork('visitor', member).slots).toBeNull();
  });

  it('draws the track: the steps done, and whose the next one is', () => {
    expect(by(53)?.track).toEqual({ done: 1, now: 'you' });
    expect(by(46)?.track).toEqual({ done: 2, now: 'you' });
    expect(by(49)?.track).toEqual({ done: 2, now: 'team' });
    expect(by(48)?.track).toEqual({ done: 2, now: 'line' });
    expect(by(45)?.track).toEqual({ done: 1, now: null });
  });

  it('shows the description only while the check finds it incomplete', () => {
    expect(by(44)?.description).toEqual(expect.arrayContaining(['Issue line', 'Sections']));
    // Fixed, the label not gone yet: nothing to show.
    const fixed = snap({
      prs: [snapPr(pr(44, { rollup: 'SUCCESS', labels: ['needs-description'] }), { body: COMPLETE })],
    });
    expect(by(44, fixed)?.description).toBeNull();
    // Without the label, nothing either.
    expect(by(53)?.description).toBeNull();
  });

  it('with a reporter: the PR their agent is on, their waiting sessions and their machines', () => {
    const row = (o: Partial<SnapshotAgentRow>): SnapshotAgentRow => ({
      login: 'visitor',
      machine: 'home-pc',
      reportedAt: '2026-11-28T09:55:00Z',
      task: null,
      ...o,
    });
    const task = (name: string, branch: string, state: 'working' | 'waiting') => ({
      name,
      branch,
      lastCommitAt: null,
      lastCommit: null,
      lastChangeAt: null,
      agentAt: null,
      changedFiles: null,
      ahead: 1,
      firstSeenAt: '2026-11-27T00:00:00Z',
      sessions: [
        {
          id: `s-${name}`,
          state,
          startedAt: '2026-11-28T09:00:00Z',
          lastAt: '2026-11-28T09:50:00Z',
          ...(state === 'waiting' ? { waitingFor: 'question' as const } : {}),
        },
      ],
    });
    const s = snap({
      agents: [
        row({ task: task('red-ci', 'branch-53', 'working') }),
        row({ task: task('slot', 'branch-48', 'waiting') }),
        row({ login: 'tester', machine: 'their-pc' }),
      ],
    });
    const w = buildYourWork('visitor', s);
    expect(w.prs.find((p) => p.pr.number === 53)?.agent).toBe('home-pc');
    expect(w.sessions.map((x) => [x.machine, x.task, x.waitingFor])).toEqual([['home-pc', 'slot', 'question']]);
    expect(w.machines).toEqual([
      {
        machine: 'home-pc',
        online: true,
        reportedAt: '2026-11-28T09:55:00Z',
        tasks: ['red-ci', 'slot'],
        working: true,
      },
    ]);
    // A machine gone quiet: no agent on it, nothing waits, nothing runs.
    const quiet = buildYourWork('visitor', {
      ...s,
      agents: s.agents.map((r) => ({ ...r, reportedAt: '2026-11-28T08:00:00Z' })),
    });
    expect([quiet.prs.some((p) => p.agent), quiet.sessions, quiet.machines[0]?.working]).toEqual([false, [], false]);
    // Without a reporter: none of it.
    const none = buildYourWork('visitor', snap());
    expect([none.sessions, none.machines, none.prs.some((p) => p.agent)]).toEqual([[], [], false]);
  });

  it('names a reviewer from their side: never the author themself, nor a bot', () => {
    const s = snap({
      reviewsPosted: [
        { pr: 46, author: 'tester', at: ASKED, askedChanges: true },
        { pr: 46, author: 'visitor', at: '2026-11-21T11:00:00Z' },
        { pr: 46, author: 'helper[bot]', at: '2026-11-21T12:00:00Z' },
        // The PR description workflow's changes requested count for the state, but it is no reviewer.
        { pr: 46, author: 'github-actions', at: '2026-11-21T13:00:00Z', askedChanges: true },
      ],
    });
    expect(sentence(46, s)).toBe('tester asked for changes <at>: push a fix, and it goes back to them');
  });

  it("explains every place their work gives a PR, whatever else they are: a maintainer's own included", () => {
    const s = snap({
      prs: [
        snapPr(pr(70, { rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', OK]] })),
        snapPr(pr(71, { rollup: 'SUCCESS', queue: { position: 1, state: 'UNMERGEABLE' } })),
        snapPr(pr(72, { rollup: 'SUCCESS' }), { mergeable: 'CONFLICTING' }),
        snapPr(pr(73, { labels: ['on-hold'] })),
      ],
      reviewsPosted: [{ pr: 70, author: 'tester', at: '2026-11-27T10:00:00Z' }],
    });
    const w = buildYourWork('visitor', s);
    expect(w.prs.map((p) => [p.pr.number, p.group, p.track])).toEqual([
      [72, 'you', { done: 2, now: 'you' }],
      [70, 'team', { done: 4, now: 'team' }],
      [71, 'team', { done: 4, now: 'team' }],
      [73, 'parked', { done: 1, now: null }],
    ]);
    expect(sentence(70, s)).toBe('Approved by tester <at>: waiting to be merged');
    expect(sentence(71, s)).toBe('Stuck in the merge queue: a maintainer looks into it');
    expect(sentence(73, s)).toBe('On hold');
  });

  it("says a reviewed PR waits on a founder: the team's move, its review done", () => {
    const s = snap({
      prs: [
        snapPr(pr(74, { rollup: 'SUCCESS', comments: [['2026-11-27T10:00:00Z', OK]] }), {
          founderReview: 'waiting',
          reviewedAt: '2026-11-27T10:00:00Z',
        }),
      ],
      reviewsPosted: [{ pr: 74, author: 'tester', at: '2026-11-27T10:00:00Z' }],
    });
    expect(by(74, s)).toMatchObject({ group: 'team', track: { done: 3, now: 'team' } });
    expect(sentence(74, s)).toBe('Approved by tester <at>: a founder approves it on GitHub next');
  });

  it('folds the guide once GitHub calls them a contributor', () => {
    expect(buildYourWork('visitor', snap()).merged).toBe(false);
    const before = snap({ prs: [snapPr(pr(60, { rollup: 'SUCCESS' }), { association: 'CONTRIBUTOR' })] });
    expect(buildYourWork('visitor', before).merged).toBe(true);
  });
});
