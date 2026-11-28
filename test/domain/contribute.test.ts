// What is offered to whom: a planner's picks, then the person's own
// profile's limits; and the access rules letting it through.

import { describe, expect, it } from 'vitest';
import { accessKey, hasOffers, type Rule, scopeSnapshot, visibilityFor } from '../../src/access/access.js';
import { liveClaims, type OfferIssue, offeredTo, withClaims } from '../../src/domain/contribute.js';
import type { QueueProfile } from '../../src/domain/priorities.js';
import type { Snapshot } from '../../src/widgets/model.js';

const issue = (number: number, o: Partial<OfferIssue> = {}): OfferIssue => ({
  number,
  assignees: [],
  labels: [],
  boardStatus: 'Todo',
  ...o,
});
const BOARD = [
  issue(1),
  issue(2, { labels: ['Good first issue'] }),
  issue(3, { labels: ['good first issue'], boardStatus: 'In progress' }),
  issue(4, { labels: ['good first issue'], assignees: ['dan'] }),
  issue(5, { labels: ['good first issue'], issueType: 'Epic' }),
  issue(6, { labels: ['docs'] }),
  issue(7, { assignees: ['carla'] }),
];
const pick = (number: number, login = 'carla') => ({ number, login, by: 'pm', at: '2026-11-27T10:00:00Z' });
const profile = (entries: QueueProfile['entries']): QueueProfile => ({
  id: 1,
  name: 'carla',
  description: '',
  entries,
});

describe('offeredTo', () => {
  it("offers a planner's picks to them alone, while nobody is assigned", () => {
    const offers = [pick(1, 'Carla'), pick(3), pick(4), pick(5), pick(7), pick(9), pick(6, 'dan')];
    expect([...offeredTo('carla', BOARD, offers, null)]).toEqual([
      [1, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
      // Any column: the planner chose it.
      [3, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
    ]);
  });

  it('offers the unassigned Todo issues carrying a label of their profile, a priority or a limit, after the picks', () => {
    const entries = [
      { label: 'docs', hard: false },
      { label: 'good first issue', hard: true },
      { review: true as const, hard: true },
    ];
    expect([...offeredTo('carla', BOARD, [pick(1)], profile(entries))]).toEqual([
      [1, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
      [2, { from: 'profile', label: 'good first issue' }],
      [6, { from: 'profile', label: 'docs' }],
    ]);
    // A priority alone offers too: what a planner making their profile means.
    expect([...offeredTo('carla', BOARD, [], profile([{ label: 'docs', hard: false }])).keys()]).toEqual([6]);
    // PR review is no label: it offers nothing.
    expect(offeredTo('carla', BOARD, [], profile([{ review: true, hard: false }])).size).toBe(0);
  });

  it('keeps a pick its reason when the profile matches it too', () => {
    const offered = offeredTo('carla', BOARD, [pick(2)], profile([{ label: 'good first issue', hard: true }]));
    expect(offered.get(2)).toMatchObject({ from: 'planner' });
  });
});

describe('claims', () => {
  const claim = (number: number, login = 'Carla') => ({ number, login, at: '2026-11-27T11:00:00Z' });

  it('count as the assignment of an issue nobody is assigned on GitHub, and only then', () => {
    const claimed = withClaims(BOARD, [claim(1), claim(4), claim(6, 'dan')]);
    expect(claimed.map((i) => [i.number, i.assignees])).toEqual([
      [1, ['Carla']],
      [2, []],
      [3, []],
      // Assigned on GitHub: the claim is spent.
      [4, ['dan']],
      [5, []],
      [6, ['dan']],
      [7, ['carla']],
    ]);
    expect(liveClaims(BOARD, [claim(1), claim(4), claim(99)])).toEqual([claim(1)]);
    expect(withClaims(BOARD, [])).toBe(BOARD);
  });

  it("take an issue from everyone's offers, the claimer's own included: it is theirs now", () => {
    const board = withClaims(BOARD, [claim(2, 'dan')]);
    const starters = profile([{ label: 'good first issue', hard: false }]);
    expect([...offeredTo('carla', BOARD, [pick(2)], starters).keys()]).toEqual([2]);
    expect([...offeredTo('carla', board, [pick(2)], starters).keys()]).toEqual([]);
    expect([...offeredTo('dan', board, [pick(2, 'dan')], starters).keys()]).toEqual([]);
  });
});

describe('the access rules', () => {
  const none = { level: 'none' as const, labels: [] };
  const mine = { level: 'mine' as const, labels: [] };
  const rule = (issues: Rule['issues']): Rule => ({ prs: none, issues, qa: 'none' });
  const snap = {
    computedAt: '2026-11-27T12:00:00Z',
    prs: [],
    issues: BOARD.map((b) => ({ number: b.number, assignees: b.assignees, labels: b.labels })),
    board: BOARD,
    offers: [pick(1), pick(6, 'dan')],
    queue: { profiles: [], teamProfileId: null, picks: {} },
    activity: { merged: [], opened: [] },
  } as unknown as Snapshot;

  it('shows what is offered to them, whatever their issues level', () => {
    for (const issues of [mine, none]) {
      const access = { login: 'carla', from: 'roles' as const, ...rule(issues) };
      const s = scopeSnapshot(snap, visibilityFor(access, snap));
      expect(s.board.map((b) => b.number)).toEqual(issues === mine ? [1, 7] : [1]);
    }
  });

  it('shows a contributor what their profile offers, and no one else what theirs would', () => {
    const withProfile = {
      ...snap,
      queue: {
        profiles: [
          { id: 1, name: '@carla', description: '', entries: [{ label: 'docs', hard: false }], owner: 'carla' },
        ],
        teamProfileId: null,
        picks: { carla: 1 },
      },
    } as unknown as Snapshot;
    const board = (roles: string[]) =>
      scopeSnapshot(
        withProfile,
        visibilityFor({ login: 'carla', roles, from: 'roles', ...rule(none) }, withProfile),
      ).board.map((b) => b.number);
    expect(board(['contributor'])).toEqual([1, 6]);
    expect(board(['qa'])).toEqual([1]);
  });

  it('shows them what they claimed, whatever their issues level, and no one else', () => {
    const claims = [{ number: 2, login: 'Carla', at: '2026-11-27T11:00:00Z' }];
    const claimed = {
      ...snap,
      issues: withClaims(snap.issues, claims),
      board: withClaims(BOARD, claims),
      claims,
    } as unknown as Snapshot;
    const sees = (login: string) => {
      const access = { login, from: 'roles' as const, ...rule(none) };
      const s = scopeSnapshot(claimed, visibilityFor(access, claimed));
      return [s.board.map((b) => b.number), s.claims?.map((c) => c.number)];
    };
    expect(sees('carla')).toEqual([[1, 2], [2]]);
    expect(sees('dan')).toEqual([[6], []]);
    expect(hasOffers('carla', [], { ...claimed, offers: [] })).toBe(true);
    expect(hasOffers('eve', [], claimed)).toBe(false);
  });

  it('builds them a view of their own once something is offered', () => {
    const access = { login: 'carla', from: 'roles' as const, ...rule(none) };
    expect(accessKey(access)).toBe(accessKey({ ...access, login: 'dan' }));
    expect(accessKey(access, true)).not.toBe(accessKey({ ...access, login: 'dan' }, true));
  });
});
