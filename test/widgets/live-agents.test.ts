// Live agents (src/widgets/live-agents.ts): the Claude sessions on each open
// PR and issue now, and when a person's task on an issue last moved.

import { describe, expect, it } from 'vitest';
import type { AgentSession } from '../../src/db/schema.js';
import { branchIssue, heldIssues, liveAgents, taskActivityByIssue } from '../../src/widgets/live-agents.js';
import type { SnapshotPr } from '../../src/widgets/model.js';
import type { SnapshotAgentRow, SnapshotSession } from '../../src/widgets/work.js';

const NOW = '2026-12-09T12:00:00Z';
const pr = (n: number, author: string, headRef: string, extra: Partial<SnapshotPr> = {}): SnapshotPr =>
  ({
    number: n,
    author,
    headRef,
    headSha: `${n}`.padStart(40, 'a'),
    isBot: false,
    closesIssues: [],
    refsIssues: [],
    ...extra,
  }) as unknown as SnapshotPr;
const session = (state: AgentSession['state'], lastAt = NOW): SnapshotSession => ({
  id: Math.random().toString(16).slice(2, 10),
  state,
  startedAt: '2026-12-09T10:00:00Z',
  lastAt,
  pr: null,
  waitingFor: state === 'waiting' ? 'question' : null,
});
const row = (
  login: string,
  machine: string,
  branch: string,
  sessions: SnapshotSession[],
  extra: Partial<NonNullable<SnapshotAgentRow['task']>> = {},
  reportedAt = '2026-12-09T11:59:00Z',
): SnapshotAgentRow => ({
  login,
  machine,
  reportedAt,
  task: {
    name: branch.split('/').at(-1) as string,
    branch,
    lastCommitAt: '2026-12-01T00:00:00Z',
    lastCommit: 'Work',
    lastChangeAt: null,
    agentAt: null,
    changedFiles: 0,
    ahead: 1,
    firstSeenAt: '2026-12-01T00:00:00Z',
    sessions,
    ...extra,
  },
});

describe('live agents', () => {
  it("reads an issue from the end of a branch's name", () => {
    expect(branchIssue('fix/screen-sleep-5698')).toBe(5698);
    expect(branchIssue('feat/avatar-gaze')).toBeNull();
    expect(branchIssue('fix/v2-shader')).toBeNull();
    // A version, not an issue.
    expect(branchIssue('chore/bump-rust-1-100')).toBeNull();
    expect(branchIssue('feat/hud-v2-2')).toBeNull();
    expect(branchIssue('fix/hud-904')).toBe(904);
    expect(branchIssue(null)).toBeNull();
  });

  it("puts a task's sessions on its PR and that PR's issues, and before a PR on the issue its branch names", () => {
    const live = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/gaze', { closesIssues: [5], refsIssues: [6] })],
      issueNumbers: new Set([5, 6, 7]),
      agents: [
        row('ann', 'desk', 'feat/gaze', [session('working'), session('working'), session('waiting')]),
        row('ann', 'laptop', 'feat/gaze', [session('waiting')]),
        // No PR yet: the issue its branch ends with.
        row('bo', 'pc', 'fix/fog-7', [session('working')]),
        // A number that is no open issue names nothing.
        row('bo', 'pc', 'fix/rust-100', [session('working')]),
      ],
    });
    expect(live.prs.get(10)).toEqual([
      { login: 'ann', machine: 'desk', working: 2, waiting: 1 },
      { login: 'ann', machine: 'laptop', working: 0, waiting: 1 },
    ]);
    expect(live.issues.get(5)).toEqual(live.prs.get(10));
    expect(live.issues.get(6)).toEqual(live.prs.get(10));
    expect(live.issues.get(7)).toEqual([{ login: 'bo', machine: 'pc', working: 1, waiting: 0 }]);
    expect(live.issues.has(100)).toBe(false);
  });

  it("shows the newest status its live sessions' agents set, never an idle one's", () => {
    const said = (state: AgentSession['state'], text: string, at: string): SnapshotSession => ({
      ...session(state),
      status: { text, at },
    });
    const live = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/gaze', { closesIssues: [5] }), pr(11, 'bo', 'feat/fog')],
      issueNumbers: new Set([5]),
      agents: [
        row('ann', 'desk', 'feat/gaze', [
          said('working', 'writing the gaze tests', '2026-12-09T11:50:00Z'),
          said('waiting', 'asking about the easing', '2026-12-09T11:55:00Z'),
          // Newer, but its turn ended: about work that stopped.
          said('idle', 'done for now', '2026-12-09T11:58:00Z'),
        ]),
        // Live, with no status said: none shown.
        row('bo', 'pc', 'feat/fog', [session('working'), said('idle', 'old news', '2026-12-09T11:00:00Z')]),
      ],
    });
    const status = { text: 'asking about the easing', at: '2026-12-09T11:55:00Z' };
    expect(live.prs.get(10)).toEqual([{ login: 'ann', machine: 'desk', working: 1, waiting: 1, status }]);
    expect(live.issues.get(5)).toEqual(live.prs.get(10));
    expect(live.prs.get(11)).toEqual([{ login: 'bo', machine: 'pc', working: 1, waiting: 0 }]);
  });

  it('finds their own PR checked out under another branch name, by its head commit', () => {
    const live = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/gaze')],
      issueNumbers: new Set(),
      agents: [row('ann', 'desk', 'pr-10-local', [session('working')], { head: `${10}`.padStart(40, 'a') })],
    });
    expect(live.prs.get(10)).toEqual([{ login: 'ann', machine: 'desk', working: 1, waiting: 0 }]);
  });

  it('leaves out idle sessions, an offline PC, someone else’s PR on a branch, and a review checkout', () => {
    const live = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/gaze', { closesIssues: [5] }), pr(11, 'cy', 'fix/wind')],
      issueNumbers: new Set([5]),
      agents: [
        row('ann', 'desk', 'feat/gaze', [session('idle')]),
        row('ann', 'old-pc', 'feat/gaze', [session('working')], {}, '2026-12-09T11:00:00Z'),
        // Same branch name, another author: not ann's PR.
        row('dee', 'pc', 'feat/gaze', [session('working')]),
        // cy's PR checked out to review it: `reviewing` says that, not this.
        row('ann', 'desk', 'review/11', [session('working')]),
      ],
    });
    expect([...live.prs.keys()]).toEqual([]);
    // From ann's own worktree, a session that ran `gh pr view 11`: reviewing #11, not working on #10.
    const reviewing = { ...session('working'), pr: 11 };
    const mixed = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/gaze'), pr(11, 'cy', 'fix/wind')],
      issueNumbers: new Set(),
      agents: [row('ann', 'desk', 'feat/gaze', [reviewing, { ...session('working'), pr: 10 }])],
    });
    expect(mixed.prs.get(10)).toEqual([{ login: 'ann', machine: 'desk', working: 1, waiting: 0 }]);
    expect(mixed.prs.has(11)).toBe(false);
    expect([...live.prs.keys()]).toEqual([]);
    expect([...live.issues.keys()]).toEqual([]);
  });

  it('puts a task with nothing else naming its issue on the held issue its sessions read or drafted on last', () => {
    const reading = (tool: string, number: number, at: string) => ({
      ...session('working'),
      hub: [{ tool, number, at }],
    });
    const held = heldIssues(
      [
        { number: 5, assignees: ['Ann'] },
        { number: 6, assignees: ['bo'] },
      ],
      [{ number: 7, login: 'ann' }],
    );
    const live = liveAgents({
      computedAt: NOW,
      prs: [pr(10, 'ann', 'feat/with-pr', { closesIssues: [6] })],
      issueNumbers: new Set([5, 6, 7, 8, 9]),
      held,
      agents: [
        // Read #5 (hers), then drafted on #7 (her claim), then read #6 (bo's) and #8 (nobody's): #7, the last of hers.
        row('ann', 'desk', 'feat/gaze', [
          reading('issue', 5, '2026-12-09T11:00:00Z'),
          reading('draft', 7, '2026-12-09T11:10:00Z'),
          reading('issue', 6, '2026-12-09T11:20:00Z'),
          reading('issue', 8, '2026-12-09T11:30:00Z'),
        ]),
        // A search names nothing.
        row('ann', 'laptop', 'feat/wind', [reading('search', 5, NOW)]),
        // A task with its PR, or a branch naming its issue: a lookup changes nothing.
        row('ann', 'pc', 'feat/with-pr', [reading('issue', 5, NOW)]),
        row('ann', 'pc2', 'fix/fog-9', [reading('issue', 5, NOW)]),
      ],
    });
    expect([...live.issues.keys()].sort()).toEqual([6, 7, 9]);
    expect(live.issues.get(7)).toEqual([{ login: 'ann', machine: 'desk', working: 4, waiting: 0 }]);
  });

  it("tells when each person's task on an issue last moved, live or not", () => {
    const activity = taskActivityByIssue({
      computedAt: NOW,
      prs: [],
      issueNumbers: new Set([7]),
      agents: [
        row('Carla', 'desk', 'fix/fog-7', [session('idle', '2026-12-05T00:00:00Z')], {
          lastCommitAt: '2026-12-03T00:00:00Z',
          lastChangeAt: '2026-12-06T00:00:00Z',
        }),
        row('carla', 'laptop', 'fix/fog-again-7', [], { lastCommitAt: '2026-12-04T00:00:00Z' }, '2026-11-30T00:00:00Z'),
      ],
    });
    expect(activity.get(7)?.get('carla')).toBe('2026-12-06T00:00:00Z');
  });
});
