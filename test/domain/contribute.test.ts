// What is offered to whom: a planner's picks, then the person's own
// Areas; and the access rules letting it through.

import { describe, expect, it } from 'vitest';
import { accessKey, hasOffers, type Rule, scopeSnapshot, visibilityFor } from '../../src/access/access.js';
import { claimHolds, liveClaims, type OfferIssue, offeredTo, withClaims } from '../../src/domain/contribute.js';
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

describe('offeredTo', () => {
  it("offers a planner's picks to them alone, while nobody is assigned", () => {
    const offers = [pick(1, 'Carla'), pick(3), pick(4), pick(5), pick(7), pick(9), pick(6, 'dan')];
    expect([...offeredTo('carla', BOARD, offers, [])]).toEqual([
      [1, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
      // Any column: the planner chose it.
      [3, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
    ]);
  });

  it('offers the unassigned Todo issues carrying a label of their Areas, in their order, after the picks', () => {
    expect([...offeredTo('carla', BOARD, [pick(1)], ['docs', 'Good First Issue'])]).toEqual([
      [1, { from: 'planner', by: 'pm', at: '2026-11-27T10:00:00Z' }],
      [2, { from: 'area', label: 'Good First Issue' }],
      [6, { from: 'area', label: 'docs' }],
    ]);
    expect(offeredTo('carla', BOARD, [], []).size).toBe(0);
  });

  it("offers the unassigned Todo issues under an epic of their Areas, named by the epic's title, after the labels'", () => {
    const board = [
      ...BOARD,
      issue(40, { issueType: 'Epic', title: 'Known stack' }),
      issue(41, { parentNumber: 40 }),
      issue(42, { parentNumber: 40, labels: ['docs'] }),
      issue(43, { parentNumber: 40, assignees: ['dan'] }),
      issue(44, { parentNumber: 40, boardStatus: 'In progress' }),
      issue(45, { parentNumber: 39 }),
    ];
    expect([...offeredTo('carla', board, [], ['docs'], [40])]).toEqual([
      [6, { from: 'area', label: 'docs' }],
      [41, { from: 'area', label: 'Known stack' }],
      // A label of theirs names it first.
      [42, { from: 'area', label: 'docs' }],
    ]);
    // An epic not on the board reads by its number; none given offers none.
    expect([...offeredTo('carla', board, [], [], [39])]).toEqual([[45, { from: 'area', label: 'epic #39' }]]);
    expect(offeredTo('carla', board, [], []).size).toBe(0);
  });

  it('keeps a pick its reason when their Areas match it too', () => {
    const offered = offeredTo('carla', BOARD, [pick(2)], ['good first issue']);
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

  it('hold while their claimer is the only assignee: the Hub assigned them on GitHub (docs/writes.md)', () => {
    const c = (github: 'queued' | 'assigned' | 'hub-only' | 'failed' | null) => ({ ...claim(1), github });
    // Nobody assigned: the claim is the assignment, unless GitHub took them off after the Hub assigned them.
    expect(claimHolds([], c(null))).toBe(true);
    expect(claimHolds([], c('queued'))).toBe(true);
    expect(claimHolds([], c('hub-only'))).toBe(true);
    expect(claimHolds([], claim(1))).toBe(true);
    expect(claimHolds([], c('assigned'))).toBe(false);
    // Only them, whatever the case.
    expect(claimHolds(['carla'], c('assigned'))).toBe(true);
    expect(claimHolds(['Carla'], c('queued'))).toBe(true);
    // A claim the Hub isn't writing is spent by their own assignment, as it always was.
    expect(claimHolds(['Carla'], c(null))).toBe(false);
    expect(claimHolds(['Carla'], c('hub-only'))).toBe(false);
    expect(claimHolds(['Carla'], c('failed'))).toBe(false);
    // Someone else, or them and someone else: GitHub wins.
    expect(claimHolds(['dan'], c('assigned'))).toBe(false);
    expect(claimHolds(['Carla', 'dan'], c('assigned'))).toBe(false);
    // liveClaims keeps one assigned to its claimer, and withClaims leaves its assignees as they are.
    const board = BOARD.map((i) => (i.number === 1 ? { ...i, assignees: ['Carla'] } : i));
    expect(liveClaims(board, [c('assigned')])).toEqual([c('assigned')]);
    expect(withClaims(board, [c('assigned')]).find((i) => i.number === 1)?.assignees).toEqual(['Carla']);
  });

  it("take an issue from everyone's offers, the claimer's own included: it is theirs now", () => {
    const board = withClaims(BOARD, [claim(2, 'dan')]);
    const starters = ['good first issue'];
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
    priorities: { focus: null, reviewsFirst: false, areas: {} },
    activity: { merged: [], opened: [] },
  } as unknown as Snapshot;

  it('shows what is offered to them, whatever their issues level', () => {
    for (const issues of [mine, none]) {
      const access = { login: 'carla', from: 'roles' as const, ...rule(issues) };
      const s = scopeSnapshot(snap, visibilityFor(access, snap));
      expect(s.board.map((b) => b.number)).toEqual(issues === mine ? [1, 7] : [1]);
    }
  });

  it('shows a contributor what their Areas offer, and no one else what theirs would', () => {
    const withProfile = {
      ...snap,
      priorities: { focus: null, reviewsFirst: false, areas: { carla: ['docs'] } },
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
