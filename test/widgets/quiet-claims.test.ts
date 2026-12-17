// A claim gone quiet (src/widgets/quiet-claims.ts): when it last moved,
// which claims can't go quiet, when the Hub releases one, and what the
// claimer sees of it on Contribute.

import { describe, expect, it } from 'vitest';
import type { IssueClaim } from '../../src/domain/contribute.js';
import { contributePerson } from '../../src/widgets/contribute.js';
import type { Snapshot } from '../../src/widgets/model.js';
import { claimActivity, claimsToRelease } from '../../src/widgets/quiet-claims.js';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

/** Issues 1 to `updated.length` claimed by carla, each last updated `updated` days ago. */
function snap(
  o: { updated: number[]; claimedDaysAgo?: number; releaseDays?: number | null } & Partial<Snapshot>,
): Snapshot {
  const numbers = o.updated.map((_, i) => i + 1);
  const claims: IssueClaim[] = numbers.map((n) => ({
    number: n,
    login: 'carla',
    at: ago(o.claimedDaysAgo ?? 30),
    github: 'assigned',
  }));
  return {
    computedAt: NOW.toISOString(),
    staleDays: 7,
    prs: [],
    issues: numbers.map((n, i) => ({
      number: n,
      title: `Issue ${n}`,
      url: `https://github.com/x/y/issues/${n}`,
      assignees: ['carla'],
      labels: [],
      updatedAt: ago(o.updated[i] as number),
    })),
    board: numbers.map((n, i) => ({
      number: n,
      title: `Issue ${n}`,
      url: `https://github.com/x/y/issues/${n}`,
      assignees: ['carla'],
      labels: [],
      boardStatus: 'In progress',
      updatedAt: ago(o.updated[i] as number),
    })),
    claims,
    releaseDays: o.releaseDays === undefined ? 14 : o.releaseDays,
    ...o,
  } as unknown as Snapshot;
}

describe('a quiet claim', () => {
  it('last moved at its issue’s last update, or its claim if later; released 14 days after', () => {
    const s = snap({ updated: [20, 2], claimedDaysAgo: 10 });
    expect(claimActivity(s).map((a) => [a.claim.number, a.since, a.releaseAt])).toEqual([
      [1, ago(10), ago(10 - 14)],
      [2, ago(2), ago(2 - 14)],
    ]);
    expect(claimsToRelease(s, NOW)).toEqual([]);
    expect(claimsToRelease(snap({ updated: [20, 14, 13], claimedDaysAgo: 30 }), NOW).map((c) => c.number)).toEqual([
      1, 2,
    ]);
  });

  it('never while an open PR names its issue, nor once it waits for its test, its reporter or is Done, nor an epic', () => {
    const s = snap({ updated: [30, 30, 30, 30, 30, 30] });
    s.prs = [{ number: 9, isBot: false, closesIssues: [1], refsIssues: [] } as unknown as Snapshot['prs'][number]];
    (s.board[1] as { boardStatus: string }).boardStatus = 'Waiting Review';
    (s.board[2] as { boardStatus: string }).boardStatus = 'Done';
    (s.issues[3] as { issueType: string }).issueType = 'Epic';
    // A `Refs #n` PR merged and the reporter is asked: the claimer's turn is over until they answer.
    (s.board[5] as { boardStatus: string }).boardStatus = 'Waiting for user response';
    expect(claimsToRelease(s, NOW).map((c) => c.number)).toEqual([5]);
    // A bot's PR doesn't count.
    s.prs = [{ number: 9, isBot: true, closesIssues: [5], refsIssues: [] } as unknown as Snapshot['prs'][number]];
    expect(claimsToRelease(s, NOW).map((c) => c.number)).toContain(5);
  });

  it("moved when the claimer's own task on its issue moved on their reporter, not someone else's", () => {
    const s = snap({ updated: [20, 20], claimedDaysAgo: 30 });
    const task = (login: string, branch: string, at: string) => ({
      login,
      machine: 'desk',
      reportedAt: at,
      task: {
        name: branch,
        branch,
        lastCommitAt: at,
        lastCommit: 'Work',
        lastChangeAt: null,
        agentAt: null,
        changedFiles: 0,
        ahead: 1,
        firstSeenAt: ago(25),
      },
    });
    // carla's worktree for #1 (its branch ends with the number) had a commit 3 days ago; someone else's on #2.
    s.agents = [task('Carla', 'fix/fog-1', ago(3)), task('dee', 'fix/wind-2', ago(1))];
    expect(claimActivity(s).map((a) => [a.claim.number, a.since])).toEqual([
      [1, ago(3)],
      [2, ago(20)],
    ]);
    expect(claimsToRelease(s, NOW).map((c) => c.number)).toEqual([2]);
  });

  it("moved when the claimer's task drafted on it through the Hub, whatever its branch is named", () => {
    const s = snap({ updated: [20, 20], claimedDaysAgo: 30 });
    s.agents = [
      {
        login: 'carla',
        machine: 'desk',
        reportedAt: ago(2),
        task: {
          name: 'fog',
          branch: 'fix/fog',
          lastCommitAt: ago(2),
          lastCommit: 'Work',
          lastChangeAt: null,
          agentAt: null,
          changedFiles: 0,
          ahead: 1,
          firstSeenAt: ago(25),
          sessions: [
            {
              id: 'aaaa1111',
              state: 'idle',
              startedAt: ago(3),
              lastAt: ago(2),
              hub: [{ tool: 'draft', number: 1, at: ago(2) }],
            },
          ],
        },
      },
    ] as Snapshot['agents'];
    expect(claimActivity(s).map((a) => [a.claim.number, a.since])).toEqual([
      [1, ago(2)],
      [2, ago(20)],
    ]);
  });

  it('moved when a PR naming its issue merged (a `Refs #n` PR leaves it open)', () => {
    const s = snap({ updated: [20, 20], claimedDaysAgo: 30 });
    s.assignedMerged = [
      { number: 7, title: '', url: '', author: 'carla', labels: [], issues: [1], mergedAt: ago(3) },
      { number: 8, title: '', url: '', author: 'carla', labels: [], issues: [1], mergedAt: ago(25) },
    ];
    expect(claimActivity(s).map((a) => [a.claim.number, a.since])).toEqual([
      [1, ago(3)],
      [2, ago(20)],
    ]);
    expect(claimsToRelease(s, NOW).map((c) => c.number)).toEqual([2]);
    expect(contributePerson('carla', ['contributor'], s).claimed[0]?.prs).toEqual([
      { number: 7, title: '', url: '', draft: false, merged: true, author: 'carla' },
      { number: 8, title: '', url: '', draft: false, merged: true, author: 'carla' },
    ]);
  });

  it('never released with the release off: no time given', () => {
    const s = snap({ updated: [30], releaseDays: null });
    expect(claimActivity(s)[0]?.releaseAt).toBeNull();
    expect(claimsToRelease(s, NOW)).toEqual([]);
  });

  it('tells its claimer on Contribute once quiet for staleDays, with when the Hub lets it go', () => {
    const s = snap({ updated: [10, 3], claimedDaysAgo: 20 });
    const claimed = contributePerson('carla', ['contributor'], s).claimed;
    expect(claimed.map((c) => [c.number, c.quiet])).toEqual([
      [1, { since: ago(10), releaseAt: ago(-4) }],
      [2, null],
    ]);
    const off = contributePerson(
      'carla',
      ['contributor'],
      snap({ updated: [10], claimedDaysAgo: 20, releaseDays: null }),
    );
    expect(off.claimed[0]?.quiet).toEqual({ since: ago(10), releaseAt: null });
  });
});
