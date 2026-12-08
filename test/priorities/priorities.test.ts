import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import {
  areaEpicsOf,
  compareRanked,
  currentMilestone,
  epicOverlapsOf,
  type Focus,
  type FocusItem,
  focusEnded,
  focusItems,
  overlapsOf,
  type ProfileEntry,
  prRankInput,
  rank,
  rankingEntries,
  sortRanked,
  type TeamPriorities,
  withinLimits,
} from '../../src/domain/priorities.js';
import { buildServer } from '../../src/http/server.js';
import { cleanAreaEpics, cleanAreas, cleanFocus, loadTeamPriorities, setAreas } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import {
  buildMe,
  type MeModel,
  NEXT_COUNT,
  nextToReview,
  previewQueue,
  queueEntries,
  type Snapshot,
  type SnapshotIssue,
  type SnapshotPr,
} from '../../src/widgets/model.js';
import { buildMyWork } from '../../src/widgets/my-work.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb, testDbBefore } from '../helpers/db.js';

/** Soft label entries, as an Area's are. */
const softLabels = (labels: string[]): ProfileEntry[] => labels.map((label) => ({ label, hard: false }));
const hard = (label: string): ProfileEntry => ({ label, hard: true });
const REVIEW: ProfileEntry = { review: true, hard: false };
/** A Focus as stored. */
const focus = (o: Partial<Focus> = {}): Focus => ({
  items: [],
  follow: false,
  only: false,
  endsAt: '2026-12-31T00:00:00.000Z',
  untilMilestone: null,
  setBy: 'pm',
  setAt: '2026-11-20T00:00:00.000Z',
  ...o,
});

describe('Areas', () => {
  it("finds the labels someone else's Areas have, without regard to case: a warning", () => {
    const areas = { bob: ['Render', 'ui'], carol: ['web'], dan: ['render'] };
    // The first holder by name.
    expect(overlapsOf(['render', 'audio', 'WEB', 'avatar'], 'carol', areas)).toEqual([
      { label: 'Render', owner: 'bob' },
    ]);
    expect(overlapsOf(['render'], 'Bob', areas)).toEqual([{ label: 'render', owner: 'dan' }]);
  });

  it('checks Areas from the page', () => {
    expect(cleanAreas([' bug ', 'Bug', 'render'])).toEqual(['bug', 'render']);
    expect(cleanAreas('bug')).toMatch(/list/);
    expect(cleanAreas([''])).toMatch(/label/);
    expect(cleanAreas(Array.from({ length: 31 }, (_, i) => `l${i}`))).toMatch(/at most/);
  });

  it("finds the epics someone else's Areas have: a warning, the first holder by name", () => {
    const areaEpics = { bob: [40, 41], carol: [42], dan: [40] };
    expect(epicOverlapsOf([40, 42, 43], 'carol', areaEpics)).toEqual([{ epic: 40, owner: 'bob' }]);
    expect(epicOverlapsOf([40], 'Bob', areaEpics)).toEqual([{ epic: 40, owner: 'dan' }]);
  });

  it("checks an Areas' epics from the page: issue numbers, each once; none sent is none", () => {
    expect(cleanAreaEpics([40, 41, 40])).toEqual([40, 41]);
    expect(cleanAreaEpics(undefined)).toEqual([]);
    expect(cleanAreaEpics(40)).toMatch(/list/);
    expect(cleanAreaEpics(['40'])).toMatch(/issue number/);
    expect(cleanAreaEpics([0])).toMatch(/issue number/);
    expect(cleanAreaEpics(Array.from({ length: 31 }, (_, i) => i + 1))).toMatch(/at most/);
  });

  it('reads the epics of someone with none as none, priorities from before them included', () => {
    const before: TeamPriorities = { focus: null, reviewsFirst: false, areas: { bob: ['ui'] } };
    expect(areaEpicsOf(before, 'bob')).toEqual([]);
    expect(areaEpicsOf({ ...before, areaEpics: { bob: [40] } }, 'Bob')).toEqual([40]);
  });
});

describe('the queue order', () => {
  const item = (o: {
    priority?: string;
    rank?: number;
    labels?: string[];
    since: string;
    milestones?: number[];
    epics?: number[];
  }) => ({
    priority: o.priority ?? null,
    priorityRank: o.rank ?? null,
    labels: o.labels ?? [],
    milestones: o.milestones ?? [],
    epics: o.epics ?? [],
    since: o.since,
  });

  it('puts the board Priority first, then the labels, then the longest wait', () => {
    const labels = softLabels(['render', 'avatar']);
    const items = {
      oldNothing: item({ since: '2026-01-01' }),
      lowRender: item({ priority: 'Low', rank: 3, labels: ['render'], since: '2026-11-01' }),
      urgentNew: item({ priority: 'Urgent', rank: 0, since: '2026-11-20' }),
      urgentAvatar: item({ priority: 'Urgent', rank: 0, labels: ['Avatar'], since: '2026-11-25' }),
      urgentRender: item({ priority: 'Urgent', rank: 0, labels: ['ui', 'render'], since: '2026-11-26' }),
      noneRenderOld: item({ labels: ['render'], since: '2026-10-01' }),
      noneRenderNew: item({ labels: ['render'], since: '2026-11-10' }),
    };
    const order = Object.entries(items)
      .map(([k, v]) => ({ k, r: rank(v, labels) }))
      .sort((a, b) => compareRanked(a.r, b.r))
      .map((x) => x.k);
    expect(order).toEqual([
      'urgentRender',
      'urgentAvatar',
      'urgentNew',
      'lowRender',
      'noneRenderOld',
      'noneRenderNew',
      'oldNothing',
    ]);
    expect(rank(items.urgentAvatar, labels).why).toEqual({
      priority: 'Urgent',
      label: 'avatar',
      review: false,
      since: '2026-11-25',
    });
  });

  it('places a Priority the option list no longer knows after the known ones, before none', () => {
    const labels: ProfileEntry[] = [];
    const low = rank(item({ priority: 'Low', rank: 3, since: '2026-11-25' }), labels);
    const renamed = rank(item({ priority: 'Critical', since: '2026-01-01' }), labels);
    const none = rank(item({ since: '2025-01-01' }), labels);
    expect([none, renamed, low].sort(compareRanked).map((r) => r.why.priority)).toEqual(['Low', 'Critical', null]);
  });

  it('takes reviews first, then the Focus, then the Areas, each entry once; Focus only makes them limits', () => {
    const items = [{ label: 'bug' }, { milestone: 4 }, { epic: 9 }];
    const names = (i: object) => ('milestone' in i ? 'v0.10' : undefined);
    expect(rankingEntries({ items, only: false }, true, ['avatar', 'Bug'], names)).toEqual([
      { review: true, hard: false },
      { label: 'bug', hard: false },
      { milestone: 4, hard: false, name: 'v0.10' },
      { epic: 9, hard: false },
      { label: 'avatar', hard: false },
    ]);
    // Focus only: the Focus's entries, and the reviews when first, limit; the Areas only order.
    expect(rankingEntries({ items: [{ label: 'bug' }], only: true }, true, ['avatar'])).toEqual([
      { review: true, hard: true },
      { label: 'bug', hard: true },
      { label: 'avatar', hard: false },
    ]);
    // Focus only with no Focus in force limits nothing.
    expect(rankingEntries({ items: [], only: true }, true, [])).toEqual([{ review: true, hard: false }]);
    expect(rankingEntries({ items: [], only: false }, false, [])).toEqual([]);
  });

  it("places an item under an epic of someone's Areas after their labels, and changes nothing without one", () => {
    const names = (i: FocusItem) => ('epic' in i && i.epic === 40 ? 'Known stack' : undefined);
    const focus = { items: [{ label: 'crash' }], only: false };
    const without = rankingEntries(focus, false, ['ui'], names);
    expect(rankingEntries(focus, false, ['ui'], names, [])).toEqual(without);
    const entries = rankingEntries(focus, false, ['ui'], names, [40, 41]);
    expect(entries).toEqual([
      { label: 'crash', hard: false },
      { label: 'ui', hard: false },
      { epic: 40, hard: false, name: 'Known stack' },
      { epic: 41, hard: false },
    ]);
    const underEpic = rank(item({ since: '2026-11-01', epics: [40] }), entries);
    const withLabel = rank(item({ since: '2026-11-20', labels: ['ui'] }), entries);
    const neither = rank(item({ since: '2026-01-01', epics: [39] }), entries);
    expect([neither, underEpic, withLabel].sort(compareRanked).map((r) => r.why.label)).toEqual([
      'ui',
      'Known stack',
      null,
    ]);
    // An epic the Focus names already keeps its place there, once.
    const both = rankingEntries({ items: [{ epic: 40 }], only: true }, false, [], names, [40]);
    expect(both).toEqual([{ epic: 40, hard: true, name: 'Known stack' }]);
  });

  it('places an item by the milestone or the epic it belongs to, a PR by those of its issues', () => {
    const entries: ProfileEntry[] = [
      { milestone: 4, hard: false, name: 'v0.10' },
      { epic: 9, hard: false },
    ];
    const inMilestone = rank(item({ since: '2026-11-20', milestones: [4] }), entries);
    const inEpic = rank(item({ since: '2026-11-01', epics: [9] }), entries);
    const neither = rank(item({ since: '2026-01-01', milestones: [5], epics: [8] }), entries);
    expect([neither, inEpic, inMilestone].sort(compareRanked).map((r) => r.why.label)).toEqual([
      'v0.10',
      'epic #9',
      null,
    ]);
    const issues = new Map([
      [10, { number: 10, priority: null, priorityRank: null, labels: [], milestone: 4, epic: null }],
      [11, { number: 11, priority: null, priorityRank: null, labels: [], milestone: null, epic: 9 }],
    ]);
    const input = prRankInput(
      { labels: [], closesIssues: [10], refsIssues: [11], createdAt: null, updatedAt: '2026-11-20' },
      issues,
    );
    expect(input).toMatchObject({ milestones: [4], epics: [9, 10, 11] });
  });

  it('gives a PR the best Priority and the labels of the issues it closes', () => {
    const issues = new Map([
      [10, { number: 10, priority: 'Medium', priorityRank: 2, labels: ['render'] }],
      [11, { number: 11, priority: 'High', priorityRank: 1, labels: ['avatar'] }],
      [12, { number: 12, priority: null, priorityRank: null, labels: ['ui'] }],
    ]);
    expect(
      prRankInput(
        { labels: ['fix'], closesIssues: [10, 11, 12, 404], createdAt: '2026-11-01', updatedAt: '2026-11-20' },
        issues,
      ),
    ).toEqual({
      priority: 'High',
      priorityRank: 1,
      labels: ['fix', 'render', 'avatar', 'ui'],
      milestones: [],
      epics: [10, 11, 12, 404],
      review: false,
      since: '2026-11-01',
    });
    expect(
      prRankInput({ labels: [], closesIssues: [], createdAt: null, updatedAt: '2026-11-20' }, issues),
    ).toMatchObject({ priority: null, since: '2026-11-20' });
  });

  it('places the PRs ready for a review where the review entry is, like a label', () => {
    const entries: ProfileEntry[] = [REVIEW, ...softLabels(['bug'])];
    const toReview = item({ labels: ['bug'], since: '2026-11-20' });
    const reviewRank = rank({ ...toReview, review: true }, entries);
    expect(reviewRank.why).toEqual({ priority: null, label: 'PR review', review: true, since: '2026-11-20' });
    // Its best entry wins: before an older bug, after nothing of a better Priority.
    const oldBug = rank(item({ labels: ['bug'], since: '2026-01-01' }), entries);
    const urgent = rank(item({ priority: 'Urgent', rank: 0, since: '2026-11-26' }), entries);
    expect([oldBug, urgent, reviewRank].sort(compareRanked).map((r) => r.why.label)).toEqual([
      null,
      'PR review',
      'bug',
    ]);
    // Without the review entry, a PR ready for a review is placed by its labels.
    expect(rank({ ...toReview, review: true }, softLabels(['bug'])).why.label).toBe('bug');
  });

  it('shows only what matches a limit when the profiles have limits, and counts the rest', () => {
    const plain = item({ since: '2026-11-01' });
    const ui = item({ labels: ['UI'], since: '2026-11-02' });
    const pr = { ...item({ since: '2026-11-03' }), review: true };
    // Soft entries only order: everything shows.
    expect([plain, ui, pr].every((x) => withinLimits(x, softLabels(['ui'])))).toBe(true);
    const limits: ProfileEntry[] = [hard('ui'), { review: true, hard: true }, ...softLabels(['render'])];
    expect([plain, ui, pr].map((x) => withinLimits(x, limits))).toEqual([false, true, true]);
    const sorted = sortRanked([plain, ui, pr], (x) => x, [hard('ui'), ...softLabels(['render'])]);
    expect(sorted.items.map((x) => x.item)).toEqual([ui]);
    expect(sorted.limited).toBe(2);
  });

  it('checks a Focus from the page: up to three items, time-boxed', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    expect(
      cleanFocus(
        { items: [{ label: ' bug ' }, { label: 'Bug' }, { milestone: 4 }], only: true, endsAt: '2026-12-11T23:59:59Z' },
        now,
      ),
    ).toEqual({
      items: [{ label: 'bug' }, { milestone: 4 }],
      follow: false,
      only: true,
      endsAt: '2026-12-11T23:59:59.000Z',
      untilMilestone: null,
    });
    expect(cleanFocus({ items: [{ epic: 9 }], untilMilestone: 4 }, now)).toMatchObject({
      untilMilestone: 4,
      endsAt: null,
    });
    // Following the oldest open milestone needs no items and no end.
    expect(cleanFocus({ follow: true, items: [{ label: 'x' }] }, now)).toMatchObject({ follow: true, items: [] });
    expect(cleanFocus({ items: [{ label: 'bug' }] }, now)).toMatch(/ends/);
    expect(cleanFocus({ items: [{ label: 'bug' }], endsAt: '2026-12-01' }, now)).toMatch(/to come/);
    expect(cleanFocus({ items: [], endsAt: '2026-12-11' }, now)).toMatch(/items/);
    expect(
      cleanFocus(
        { items: [{ label: 'a' }, { label: 'b' }, { label: 'c' }, { label: 'd' }], endsAt: '2026-12-11' },
        now,
      ),
    ).toMatch(/at most 3/);
    expect(cleanFocus({ items: [{ milestone: 0 }], endsAt: '2026-12-11' }, now)).toMatch(/each is/);
    expect(cleanFocus(null, now)).toMatch(/a Team Focus is/);
  });

  it('ends a Focus on its date or once its milestone closes; following, takes the oldest open milestone', () => {
    const ms = [
      { number: 3, title: 'v0.9', state: 'closed' as const },
      { number: 5, title: 'v0.11', state: 'open' as const },
      { number: 4, title: 'v0.10', state: 'open' as const },
    ];
    const f = focus({ items: [{ label: 'bug' }], endsAt: '2026-12-10T00:00:00.000Z' });
    expect(focusItems(f, ms, '2026-12-09T00:00:00.000Z')).toEqual([{ label: 'bug' }]);
    expect(focusEnded(f, ms, '2026-12-10T00:00:00.000Z')).toEqual({ why: 'date', at: '2026-12-10T00:00:00.000Z' });
    expect(focusItems(f, ms, '2026-12-10T00:00:00.000Z')).toEqual([]);
    const until = focus({ items: [{ label: 'bug' }], endsAt: null, untilMilestone: 3 });
    expect(focusEnded(until, ms, '2026-12-01T00:00:00.000Z')).toEqual({ why: 'milestone', milestone: 3 });
    // A milestone no longer listed (deleted) ended it too.
    expect(focusEnded({ ...until, untilMilestone: 99 }, ms, '2026-12-01T00:00:00.000Z')).toMatchObject({
      why: 'milestone',
    });
    expect(focusEnded({ ...until, untilMilestone: 4 }, ms, '2026-12-01T00:00:00.000Z')).toBeNull();
    expect(currentMilestone(ms)?.title).toBe('v0.10');
    expect(focusItems(focus({ follow: true, endsAt: null }), ms, '2026-12-01T00:00:00.000Z')).toEqual([
      { milestone: 4 },
    ]);
    expect(focusItems(focus({ follow: true, endsAt: null }), [], '2026-12-01T00:00:00.000Z')).toEqual([]);
    expect(focusItems(null, ms, '2026-12-01T00:00:00.000Z')).toEqual([]);
  });
});

describe("the Control room's Focus reminder", () => {
  it('asks a planner to renew an ended Focus, or give one an end; following needs nothing', async () => {
    const { focusDue } = await import('../../src/widgets/control-room.js');
    const ms = [{ number: 4, title: 'v0.10', state: 'closed' as const }] as Snapshot['milestones'];
    const at = (f: Focus | null, computedAt = '2026-12-04T00:00:00.000Z') =>
      focusDue({ priorities: { focus: f, reviewsFirst: false, areas: {} }, milestones: ms, board: [], computedAt });
    expect(at(null)).toBeNull();
    expect(at(focus({ items: [{ label: 'crash' }] }))).toBeNull();
    expect(at(focus({ items: [{ label: 'crash' }], endsAt: '2026-12-01T00:00:00.000Z' }))).toEqual({
      why: 'date',
      at: '2026-12-01T00:00:00.000Z',
      items: 'crash',
    });
    expect(at(focus({ items: [{ milestone: 4 }], endsAt: null, untilMilestone: 4 }))).toEqual({
      why: 'milestone',
      milestone: 'v0.10',
      items: 'v0.10',
    });
    expect(at(focus({ items: [{ label: 'crash' }], endsAt: null }))).toEqual({ why: 'no-end', items: 'crash' });
    expect(at(focus({ follow: true, endsAt: null }))).toBeNull();
  });
});

describe('My queue with the Focus and Areas', () => {
  const snapPr = (n: number, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/x/pull/${n}`,
    author: 'bob',
    authorAssociation: 'MEMBER',
    isBot: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    labels: [],
    headSha: null,
    headRef: null,
    headRepoFullName: null,
    updatedAt: '2026-11-25T00:00:00Z',
    // A day apart from the 11th, the lowest number first: past the month's end too.
    createdAt: new Date(Date.UTC(2026, 10, 10 + n)).toISOString().replace('.000Z', 'Z'),
    state: classify(fromGraphQl(pr(n, { rollup: 'SUCCESS' }))),
    awaitingApproval: [],
    closesIssues: [],
    ...extra,
  });
  const issue = (n: number, extra: Partial<SnapshotIssue> = {}): SnapshotIssue => ({
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    assignees: ['alice'],
    labels: [],
    updatedAt: '2026-11-25T00:00:00Z',
    createdAt: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`,
    priority: null,
    priorityRank: null,
    ...extra,
  });
  const snap = (prs: SnapshotPr[], issues: SnapshotIssue[], areas: Record<string, string[]> = {}): Snapshot => ({
    ...EMPTY_PHASE2,
    prs,
    issues,
    // My queue takes only the board's Todo.
    board: issues.map((i) => ({ number: i.number, boardStatus: 'Todo' })) as Snapshot['board'],
    computedAt: '2026-11-26T12:00:00Z',
    agents: [],
    staleDays: 7,
    priorities: { focus: focus({ items: [{ label: 'bug' }] }), reviewsFirst: false, areas },
  });

  /** A person's Up next (src/widgets/my-work.ts), which My queue and Today show, as `pr3` and `#7`, in order. */
  const nextOf = (s: Snapshot) => buildMyWork('alice', s).items.filter((i) => i.stage === 'next');
  const up = (s: Snapshot) => nextOf(s).map((i) => (i.pr ? `pr${i.pr.number}` : `#${i.issue?.number}`));
  const prsOf = (s: Snapshot) => nextOf(s).flatMap((i) => (i.pr ? [i.pr.number] : []));
  const issuesOf = (s: Snapshot) => nextOf(s).flatMap((i) => (i.kind === 'issue' && i.issue ? [i.issue.number] : []));
  /** What the limits left out of it: parked, counted. */
  const limitedOf = (s: Snapshot) => buildMyWork('alice', s).items.filter((i) => i.limited).length;

  it('orders the PRs to review and my issues in one list, and says why', () => {
    const s = snap(
      [snapPr(1), snapPr(2, { labels: ['bug'] }), snapPr(3, { closesIssues: [20] }), snapPr(4, { labels: ['render'] })],
      [
        issue(5),
        issue(6, { labels: ['bug'] }),
        issue(7, { labels: ['render'] }),
        issue(20, { priority: 'High', priorityRank: 1, assignees: [] }),
      ],
    );
    const team = buildMe('alice', s) as MeModel;
    expect(team.focus).toEqual({ team: 'bug', areas: false });
    expect(prsOf(s)).toEqual([3, 2, 1, 4]);
    expect(nextOf(s)[0]?.rank).toEqual({ priority: 'High', label: null, review: false });
    expect(issuesOf(s)).toEqual([6, 5, 7]);
    // The issues and the PRs interleave: Priority, then the labels, then the longest wait.
    expect(up(s)).toEqual(['pr3', '#6', 'pr2', '#5', '#7', 'pr1', 'pr4']);
    // My queue shows the first of them.
    expect(team.top.map((i) => i.key)).toEqual(['pr-3', 'issue-6', 'pr-2', 'issue-5', 'issue-7']);
    expect(team.limited).toBe(0);

    // A PR closing a bot-filed issue takes that issue's Priority too.
    const fromBot: Snapshot = {
      ...s,
      prs: [snapPr(1), snapPr(8, { closesIssues: [30] })],
      linkedIssues: [{ number: 30, priority: 'Urgent', priorityRank: 0, labels: [] }],
    };
    expect(prsOf(fromBot)).toEqual([8, 1]);

    // Alice's Areas come after the Focus.
    const areas = snap(s.prs, s.issues, { alice: ['render'] });
    expect((buildMe('alice', areas) as MeModel).focus).toEqual({ team: 'bug', areas: true });
    expect(prsOf(areas)).toEqual([3, 2, 4, 1]);
    expect(issuesOf(areas)).toEqual([6, 7, 5]);
    // An ended Focus orders nothing: only the Areas do.
    const ended: Snapshot = { ...areas, computedAt: '2027-01-01T00:00:00Z' };
    expect((buildMe('alice', ended) as MeModel).focus).toEqual({ team: null, areas: true });
    expect(issuesOf(ended)).toEqual([7, 5, 6]);
  });

  it('places and keeps an issue by its milestone or epic, as Today and the preview do', () => {
    const s = snap([], [issue(5), issue(6, { milestone: 4 }), issue(7, { epic: 9 })]);
    const only = (items: { milestone: number }[] | { epic: number }[]): Snapshot => ({
      ...s,
      priorities: { focus: focus({ items, only: true }), reviewsFirst: false, areas: {} },
    });
    expect(issuesOf(only([{ milestone: 4 }]))).toEqual([6]);
    expect(nextOf(only([{ milestone: 4 }]))[0]?.rank).toMatchObject({ label: 'milestone 4' });
    expect(limitedOf(only([{ milestone: 4 }]))).toBe(2);
    expect(issuesOf(only([{ epic: 9 }]))).toEqual([7]);
    const preview = previewQueue(only([{ milestone: 4 }]), queueEntries('alice', only([{ milestone: 4 }])));
    expect(preview.up.map((u) => (u.kind === 'issue' ? u.issue.number : 0))).toEqual([6]);
  });

  it('gives the places for PRs to review by rank, not by age alone', () => {
    // One PR more than the places: the newest has the team focus's label, so it takes a place.
    const prs = Array.from({ length: NEXT_COUNT + 1 }, (_, i) =>
      snapPr(i + 1, { labels: i === NEXT_COUNT ? ['bug'] : [] }),
    );
    expect(prsOf(snap(prs, []))).toEqual([NEXT_COUNT + 1, ...Array.from({ length: NEXT_COUNT - 1 }, (_, i) => i + 1)]);
    expect(limitedOf(snap(prs, []))).toBe(0);
  });

  it('puts the PRs to review first with reviews first, and keeps only what Focus only allows', () => {
    const s = snap(
      [snapPr(1), snapPr(2, { labels: ['bug'] }), snapPr(4, { labels: ['render'] })],
      [issue(5), issue(6, { labels: ['bug'] }), issue(7, { labels: ['render'] })],
    );
    const withP = (p: Partial<TeamPriorities>): Snapshot => ({
      ...s,
      priorities: { focus: null, reviewsFirst: false, areas: {}, ...p },
    });
    // Reviews first for the team: every PR ready for a review comes before the bugs.
    const reviewsFirst = withP({ focus: focus({ items: [{ label: 'bug' }] }), reviewsFirst: true });
    expect(up(reviewsFirst)).toEqual(['pr1', 'pr2', 'pr4', '#6', '#5', '#7']);
    expect(nextOf(reviewsFirst)[0]?.rank).toMatchObject({ label: 'PR review', review: true });

    // Focus only on render: the rest is counted, not shown; Areas never limit.
    const renderOnly = withP({ focus: focus({ items: [{ label: 'render' }], only: true }), areas: { alice: ['bug'] } });
    expect(up(renderOnly)).toEqual(['#7', 'pr4']);
    expect(limitedOf(renderOnly)).toBe(4);
    expect((buildMe('alice', renderOnly) as MeModel).limited).toBe(4);

    // Focus only with reviews first keeps the PRs to review too.
    const withReviews = withP({ focus: focus({ items: [{ label: 'render' }], only: true }), reviewsFirst: true });
    expect(up(withReviews)).toEqual(['pr1', 'pr2', 'pr4', '#7']);
    expect(limitedOf(withReviews)).toBe(2);

    // Ended, Focus only holds back nothing.
    expect(limitedOf({ ...renderOnly, computedAt: '2027-01-01T00:00:00Z' })).toBe(0);
    expect(queueEntries('alice', { ...renderOnly, computedAt: '2027-01-01T00:00:00Z' })).toEqual(softLabels(['bug']));

    // The planners' preview follows the same rules, in one list.
    const preview = previewQueue(
      { ...s, board: [5, 6, 7].map((number) => ({ number, boardStatus: 'Todo' })) as Snapshot['board'] },
      [hard('bug'), REVIEW],
    );
    expect(preview.up.map((u) => (u.kind === 'pr' ? `pr${u.pr.number}` : `#${u.issue.number}`))).toEqual(['#6', 'pr2']);
    expect(preview.limited).toBe(4);
  });

  it('counts the PRs the limits leave out only up to the places My queue has for them', () => {
    const many = Array.from({ length: NEXT_COUNT + 5 }, (_, i) => snapPr(i + 1, { labels: i === 0 ? ['render'] : [] }));
    const s: Snapshot = {
      ...snap(many, []),
      priorities: { focus: focus({ items: [{ label: 'render' }], only: true }), reviewsFirst: false, areas: {} },
    };
    expect(up(s)).toEqual(['pr1']);
    // Without the limit, NEXT_COUNT of them would show: all but one of those places are lost, not every PR.
    expect(limitedOf(s)).toBe(NEXT_COUNT - 1);
    // Today and a person's page suggest within the same limits.
    expect(nextToReview('alice', s).map(({ item }) => item.number)).toEqual([1]);
    // The preview suggests as many PRs as My queue, before the issues.
    const reviewsFirst = previewQueue(
      {
        ...snap(many, [issue(5), issue(6)]),
        board: [5, 6].map((number) => ({ number, boardStatus: 'Todo' })) as Snapshot['board'],
      },
      [REVIEW],
    );
    expect(reviewsFirst.up.map((u) => (u.kind === 'pr' ? `pr${u.pr.number}` : `#${u.issue.number}`))).toEqual([
      ...Array.from({ length: NEXT_COUNT }, (_, i) => `pr${i + 1}`),
      '#5',
      '#6',
    ]);
    expect(reviewsFirst.limited).toBe(0);

    // Named reviewers route each PR to someone, never empty the preview of anyone's PRs.
    const named = previewQueue(
      {
        ...snap(many.slice(0, 2), [issue(5)]),
        board: [{ number: 5, boardStatus: 'Todo' }] as Snapshot['board'],
        priorities: { focus: null, reviewsFirst: true, areas: {}, reviewers: { bob: [] } },
      },
      [REVIEW],
    );
    expect(named.up.map((u) => (u.kind === 'pr' ? `pr${u.pr.number}` : `#${u.issue.number}`))).toEqual([
      'pr1',
      'pr2',
      '#5',
    ]);
  });
});

describe('the priorities routes', () => {
  const NOW = new Date('2026-11-26T12:00:00Z');
  const PM = { id: 201, login: 'Planner', name: null, avatarUrl: null };
  const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
  const ORIGIN = 'https://hub.example.test';
  let db: Db;
  let close: () => Promise<void>;
  let app: FastifyInstance;
  let planner: string;
  let dev: string;
  let devToken: string;
  let plannerToken: string;
  beforeEach(async () => {
    ({ db, close } = await testDb());
    const bus = localBus();
    const widgets = new WidgetService({ db, bus, config: { repo: { owner: 'x', name: 'y' }, bots: [] } });
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      owners: ['planner'],
      teamMembers: async () => ['owner-a', 'bob', 'dev-c'].map((login) => ({ login, roles: ['dev'] })),
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
        isMember: async () => ({ state: 'active', roles: ['dev'] }),
        now: () => NOW,
      },
    });
    planner = await createSession(db, PM, NOW, ['dev']);
    // As their first sign-in through GitHub does: the owner's login pinned to their account.
    await ownersOf(db, ['planner']).pin(PM.login, PM.id);
    dev = await createSession(db, BOB, NOW, ['dev']);
    devToken = (await createApiToken(db, BOB.id, 'read', NOW))?.token as string;
    plannerToken = (await createApiToken(db, PM.id, 'read', NOW))?.token as string;
  });
  afterEach(async () => {
    await app.close();
    await close();
  });
  const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, session: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      payload: payload as object,
      cookies: { [SESSION_COOKIE]: session },
      headers: { origin: ORIGIN },
    });
  const read = (session: string) =>
    app.inject({ url: '/api/priorities', cookies: { [SESSION_COOKIE]: session } }).then((r) => r.json());

  it('let only a planner read and set the Focus, reviews first, devs’ offers and the Areas, each in the history', async () => {
    expect((await app.inject({ url: '/api/priorities', cookies: { [SESSION_COOKIE]: dev } })).statusCode).toBe(403);
    expect(
      (await send('PUT', '/api/priorities/focus', dev, { focus: { items: [{ label: 'bug' }], endsAt: '2026-12-10' } }))
        .statusCode,
    ).toBe(403);
    expect((await send('PUT', '/api/priorities/reviews', dev, { first: true })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/dev-offers', dev, { on: true })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/areas/bob', dev, { labels: ['ui'] })).statusCode).toBe(403);
    // Off until a planner turns it on, a database from before included.
    expect((await read(planner)).devOffers).toBe(false);
    expect((await loadTeamPriorities(db)).devOffers).toBe(false);

    const set = await send('PUT', '/api/priorities/focus', planner, {
      focus: { items: [{ label: 'crash' }, { label: 'render' }], only: true, endsAt: '2026-12-10T23:59:59Z' },
    });
    expect(set.statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/reviews', planner, { first: true })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/dev-offers', planner, { on: true })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/areas/Bob', planner, { labels: ['ui', 'render'] })).json()).toEqual({
      overlaps: [],
    });
    // Two people may share a label: answered, not refused.
    expect((await send('PUT', '/api/priorities/areas/dev-c', planner, { labels: ['UI'] })).json()).toEqual({
      overlaps: [{ label: 'ui', owner: 'bob' }],
    });
    const a = await read(planner);
    expect(a).toMatchObject({
      canEdit: true,
      planners: ['Planner'],
      focus: {
        items: [{ label: 'crash' }, { label: 'render' }],
        only: true,
        endsAt: '2026-12-10T23:59:59.000Z',
        setBy: 'Planner',
      },
      focusItems: [
        { label: 'crash', name: 'crash' },
        { label: 'render', name: 'render' },
      ],
      ended: null,
      reviewsFirst: true,
      devOffers: true,
      maxFocus: 3,
    });
    expect(a.people.map((p: { login: string; areas: string[] }) => `${p.login}: ${p.areas.join(', ')}`)).toEqual([
      'bob: ui, render',
      'dev-c: UI',
      'owner-a: ',
      // The roster: the owner too.
      'Planner: ',
    ]);
    expect(a.people.find((p: { login: string }) => p.login === 'bob').overlaps).toEqual([
      { label: 'UI', owner: 'dev-c' },
    ]);
    expect(await loadTeamPriorities(db)).toMatchObject({
      reviewsFirst: true,
      devOffers: true,
      areas: { bob: ['ui', 'render'], 'dev-c': ['UI'] },
    });
    // Reviews first keeps the switch, and the switch keeps reviews first.
    expect((await send('PUT', '/api/priorities/dev-offers', planner, { on: false })).statusCode).toBe(204);
    expect(await loadTeamPriorities(db)).toMatchObject({ reviewsFirst: true, devOffers: false });

    // Empty Areas remove them; none to remove is a 404.
    expect((await send('PUT', '/api/priorities/areas/dev-c', planner, { labels: [] })).statusCode).toBe(200);
    // None for someone with none: nothing to do, no line in the history.
    expect((await send('PUT', '/api/priorities/areas/dev-c', planner, { labels: [] })).statusCode).toBe(200);
    expect((await send('PUT', '/api/priorities/focus', planner, { focus: null })).statusCode).toBe(204);
    expect((await read(planner)).log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'Planner cleared the Team Focus',
      "Planner removed dev-c's assigned labels and epics",
      'Planner stopped offering devs the open issues of their assigned labels and epics',
      "Planner set dev-c's assigned labels and epics: UI",
      "Planner set bob's assigned labels and epics: ui, render",
      'Planner offered devs the open issues of their assigned labels and epics',
      'Planner put the reviews before new work',
      'Planner set the Team Focus: crash, render until 2026-12-10 23:59 UTC (Team Focus only)',
    ]);
  });

  it('keep the epics of an Areas, and keep them when a page sends only labels', async () => {
    // As the store has them, from a page that set them.
    await setAreas(db, 'bob', ['ui'], 'Planner', [40, 41]);
    expect((await loadTeamPriorities(db)).areaEpics).toEqual({ bob: [40, 41] });
    // Labels only: the epics stay.
    expect((await send('PUT', '/api/priorities/areas/bob', planner, { labels: ['render'] })).json()).toEqual({
      overlaps: [],
      epicOverlaps: [],
    });
    expect(await loadTeamPriorities(db)).toMatchObject({ areas: { bob: ['render'] }, areaEpics: { bob: [40, 41] } });
    const bob = (await read(planner)).people.find((p: { login: string }) => p.login === 'bob');
    expect(bob).toMatchObject({ areas: ['render'], epics: [40, 41], epicOverlaps: [] });
    // An epic that isn't an open epic on the board is refused, named.
    expect((await send('PUT', '/api/priorities/areas/bob', planner, { labels: [], epics: [9] })).json().error).toBe(
      'epics: #9 is not an open epic on the board',
    );
    // One of theirs that has closed since (#9 here) doesn't block an edit; a new one still must be open.
    await setAreas(db, 'bob', ['render'], 'Planner', [40, 41, 9]);
    expect(
      (await send('PUT', '/api/priorities/areas/bob', planner, { labels: ['ui'], epics: [40, 41, 9] })).statusCode,
    ).toBe(200);
    expect((await loadTeamPriorities(db)).areaEpics).toMatchObject({ bob: [40, 41, 9] });
    expect(
      (await send('PUT', '/api/priorities/areas/bob', planner, { labels: ['ui'], epics: [40, 9, 8] })).json().error,
    ).toBe('epics: #8 is not an open epic on the board');
    // Removed, it stays gone.
    expect(
      (await send('PUT', '/api/priorities/areas/bob', planner, { labels: ['render'], epics: [40, 41] })).statusCode,
    ).toBe(200);
    expect((await send('PUT', '/api/priorities/areas/bob', planner, { labels: [], epics: 'x' })).statusCode).toBe(400);
    // Epics only are Areas too; no label and no epic removes them.
    await setAreas(db, 'dev-c', [], 'Planner', [40]);
    expect((await loadTeamPriorities(db)).areaEpics).toMatchObject({ 'dev-c': [40] });
    expect((await send('PUT', '/api/priorities/areas/bob', planner, { labels: [], epics: [] })).statusCode).toBe(200);
    expect(await loadTeamPriorities(db)).toMatchObject({ areas: { 'dev-c': [] }, areaEpics: { 'dev-c': [40] } });
    expect((await read(planner)).log.map((l: { text: string }) => l.text)).toEqual([
      "removed bob's assigned labels and epics",
      "set dev-c's assigned labels and epics: #40",
      "set bob's assigned labels and epics: render, #40, #41",
      "set bob's assigned labels and epics: ui, #40, #41, #9",
      "set bob's assigned labels and epics: render, #40, #41, #9",
      "set bob's assigned labels and epics: render, #40, #41",
      "set bob's assigned labels and epics: ui, #40, #41",
    ]);
  });

  it('let only a planner name reviewers and their contributors, each in the history', async () => {
    expect((await send('PUT', '/api/priorities/reviewers/bob', dev, { reviews: true })).statusCode).toBe(403);
    // Nobody named, as before.
    expect((await read(planner)).reviewers).toEqual([]);
    expect((await loadTeamPriorities(db)).reviewers).toEqual({});

    const name = (login: string, body: unknown) => send('PUT', `/api/priorities/reviewers/${login}`, planner, body);
    expect((await name('Bob', { reviews: true, contributors: ['Visitor', 'visitor', 'erin'] })).statusCode).toBe(204);
    expect((await name('dev-c', { reviews: true })).statusCode).toBe(204);
    expect((await read(planner)).reviewers).toEqual([
      { login: 'bob', contributors: ['visitor', 'erin'], duty: null, week: 0 },
      { login: 'dev-c', contributors: [], duty: null, week: 0 },
    ]);
    // One reviewer of record each: never taken from someone silently.
    const taken = await name('dev-c', { reviews: true, contributors: ['erin'] });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe("erin's reviewer of record is bob");
    // No `contributors`: those they have stay.
    expect((await name('bob', { reviews: true })).statusCode).toBe(204);
    expect((await loadTeamPriorities(db)).reviewers?.bob).toEqual(['visitor', 'erin']);
    // Bad input.
    expect((await name('bob', {})).statusCode).toBe(400);
    expect((await name('bob', { reviews: true, contributors: ['not a login'] })).statusCode).toBe(400);
    expect((await name('bob', { reviews: true, contributors: ['bob'] })).statusCode).toBe(400);
    expect((await name('bob', { reviews: true, contributors: 'erin' })).statusCode).toBe(400);
    expect(
      (await name('bob', { reviews: true, contributors: Array.from({ length: 51 }, (_, k) => `c${k}`) })).statusCode,
    ).toBe(400);
    expect((await name('bad login', { reviews: true })).statusCode).toBe(400);
    // Taken off; none to take off is a 404.
    expect((await name('dev-c', { reviews: false })).statusCode).toBe(204);
    expect((await name('dev-c', { reviews: false })).statusCode).toBe(404);
    expect((await loadTeamPriorities(db)).reviewers).toEqual({ bob: ['visitor', 'erin'] });
    // Two planners giving one contributor two reviewers at once: one of them is refused.
    const both = await Promise.all([
      name('dev-d', { reviews: true, contributors: ['frank'] }),
      name('dev-e', { reviews: true, contributors: ['frank'] }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    const holder = Object.entries((await loadTeamPriorities(db)).reviewers ?? {}).filter(([, cs]) =>
      cs.includes('frank'),
    );
    expect(holder).toHaveLength(1);
    // Taken off: the contributors freed are named. The one refused was never named.
    for (const r of ['dev-d', 'dev-e']) await name(r, { reviews: false });
    expect((await name('bob', { reviews: false })).statusCode).toBe(204);
    expect((await read(planner)).log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'Planner took bob off the reviewers, no longer of record for visitor, erin',
      `Planner took ${holder[0]?.[0]} off the reviewers, no longer of record for frank`,
      `Planner named ${holder[0]?.[0]} a reviewer, of record for frank`,
      'Planner took dev-c off the reviewers',
      'Planner named bob a reviewer, of record for visitor, erin',
      'Planner named dev-c a reviewer',
      'Planner named bob a reviewer, of record for visitor, erin',
    ]);
  });

  it("let only a planner set a reviewer's weekly review duty, kept until changed, each change in the history", async () => {
    const name = (login: string, body: unknown, who = planner) =>
      send('PUT', `/api/priorities/reviewers/${login}`, who, body);
    expect((await name('bob', { reviews: true, duty: { kind: 'most' } }, dev)).statusCode).toBe(403);
    expect((await name('bob', { reviews: true, contributors: ['erin'], duty: { kind: 'most' } })).statusCode).toBe(204);
    expect((await name('dev-c', { reviews: true, duty: { kind: 'atLeast', count: 20 } })).statusCode).toBe(204);
    expect((await name('dev-c', { reviews: true, duty: { kind: 'upTo', count: 5 } })).statusCode).toBe(204);
    expect((await loadTeamPriorities(db)).reviewDuty).toEqual({
      bob: { kind: 'most' },
      'dev-c': { kind: 'upTo', count: 5 },
    });
    expect((await read(planner)).reviewers).toEqual([
      { login: 'bob', contributors: ['erin'], duty: { kind: 'most' }, week: 0 },
      { login: 'dev-c', contributors: [], duty: { kind: 'upTo', count: 5 }, week: 0 },
    ]);
    // No `duty`: theirs stays, as the contributors do; null clears it.
    expect((await name('dev-c', { reviews: true, contributors: ['visitor'] })).statusCode).toBe(204);
    expect((await loadTeamPriorities(db)).reviewDuty?.['dev-c']).toEqual({ kind: 'upTo', count: 5 });
    expect((await name('bob', { reviews: true, duty: null })).statusCode).toBe(204);
    expect((await loadTeamPriorities(db)).reviewDuty).toEqual({ 'dev-c': { kind: 'upTo', count: 5 } });
    // Bad duties.
    for (const duty of [
      { kind: 'atLeast' },
      { kind: 'atLeast', count: 0 },
      { kind: 'upTo', count: 101 },
      { kind: 'upTo', count: 2.5 },
      { kind: 'upTo', count: '5' },
      { kind: 'most', count: 3 },
      { kind: 'lots' },
      'most',
    ])
      expect((await name('bob', { reviews: true, duty })).statusCode).toBe(400);
    // Cleared with a change of contributors: both said. The same ones in another order are no change.
    expect((await name('bob', { reviews: true, duty: { kind: 'most' } })).statusCode).toBe(204);
    expect((await name('bob', { reviews: true, contributors: ['zoe', 'erin'], duty: null })).statusCode).toBe(204);
    expect(
      (await name('bob', { reviews: true, contributors: ['erin', 'zoe'], duty: { kind: 'most' } })).statusCode,
    ).toBe(204);
    // Taken off the reviewers, the duty goes with them.
    expect((await name('dev-c', { reviews: false })).statusCode).toBe(204);
    expect((await loadTeamPriorities(db)).reviewDuty).toEqual({ bob: { kind: 'most' } });
    expect((await read(planner)).log.map((l: { text: string }) => l.text)).toEqual([
      'took dev-c off the reviewers, no longer of record for visitor',
      "set bob's review duty: as many as they can",
      'named bob a reviewer, of record for zoe, erin, review duty cleared',
      "set bob's review duty: as many as they can",
      "cleared bob's review duty",
      'named dev-c a reviewer, of record for visitor, review duty: up to 5 a week',
      "set dev-c's review duty: up to 5 a week",
      'named dev-c a reviewer, review duty: at least 20 a week',
      'named bob a reviewer, of record for erin, review duty: as many as they can',
    ]);
  });

  it('say when the Focus ended, and preview an order', async () => {
    await send('PUT', '/api/priorities/focus', planner, {
      focus: { items: [{ label: 'crash' }], endsAt: '2026-11-27T00:00:00Z' },
    });
    // A day later.
    const later = await buildServer({
      db,
      bus: localBus(),
      widgets: new WidgetService({ db, bus: localBus(), config: { repo: { owner: 'x', name: 'y' }, bots: [] } }),
      webhookSecret: 'x',
      owners: ['planner'],
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
        isMember: async () => ({ state: 'active', roles: ['dev'] }),
        now: () => new Date('2026-11-28T12:00:00Z'),
      },
    });
    const r = await later.inject({ url: '/api/priorities', cookies: { [SESSION_COOKIE]: planner } });
    expect(r.json().ended).toEqual({ why: 'date', at: '2026-11-27T00:00:00.000Z' });
    await later.close();

    const previewOf = (payload: unknown) =>
      app.inject({
        method: 'POST',
        url: '/api/priorities/preview',
        payload: payload as object,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
    expect((await previewOf({ areas: ['bug'] })).json()).toEqual({ up: [], limited: 0 });
    expect((await previewOf({ focus: { items: [{ label: 'x' }], only: true }, reviewsFirst: true })).statusCode).toBe(
      200,
    );
    expect((await previewOf({ focus: { items: [] } })).json().error).toMatch(/^focus: items/);
    expect((await previewOf({ areas: 'bug' })).json().error).toMatch(/^areas: /);
    expect((await previewOf({ areas: [], areaEpics: [40] })).json()).toEqual({ up: [], limited: 0 });
    expect((await previewOf({ areaEpics: 'x' })).json().error).toMatch(/^areaEpics: /);
  });

  it('refuse other origins, API tokens for changes, and bad input', async () => {
    const cross = await app.inject({
      method: 'PUT',
      url: '/api/priorities/reviews',
      payload: { first: true },
      cookies: { [SESSION_COOKIE]: planner },
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.statusCode).toBe(403);
    const byToken = await app.inject({
      method: 'PUT',
      url: '/api/priorities/reviews',
      payload: { first: true },
      headers: { origin: ORIGIN, authorization: `Bearer ${plannerToken}` },
    });
    expect([401, 403]).toContain(byToken.statusCode);
    expect((await send('PUT', '/api/priorities/reviews', planner, { first: 'yes' })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/dev-offers', planner, { on: 1 })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/focus', planner, {})).statusCode).toBe(400);
    expect(
      (await send('PUT', '/api/priorities/focus', planner, { focus: { items: [{ label: 'bug' }] } })).json().error,
    ).toMatch(/^focus: a Team Focus ends/);
    // A milestone that isn't open would end it at once; an epic is an open epic.
    expect(
      (
        await send('PUT', '/api/priorities/focus', planner, { focus: { items: [{ label: 'bug' }], untilMilestone: 4 } })
      ).json().error,
    ).toMatch(/untilMilestone is an open milestone/);
    expect(
      (
        await send('PUT', '/api/priorities/focus', planner, { focus: { items: [{ epic: 9 }], endsAt: '2026-12-10' } })
      ).json().error,
    ).toMatch(/open epic/);
    expect((await send('PUT', '/api/priorities/areas/no%20spaces', planner, { labels: [] })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/areas/bob', planner, { labels: 'ui' })).statusCode).toBe(400);
    // Reading works with a planner's token too, like the rest of the read API; a dev's is refused.
    const r = await app.inject({ url: '/api/priorities', headers: { authorization: `Bearer ${plannerToken}` } });
    expect(r.statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/priorities', headers: { authorization: `Bearer ${devToken}` } })).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/priorities/preview',
          payload: { areas: ['bug'] },
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe('the Focus and Areas migration', () => {
  it("makes the team focus the Focus with no end, and each profile in use its person's Areas", async () => {
    const { client, migrateRest } = await testDbBefore('0031_focus-and-areas');
    const e = (x: object[]) => `'${JSON.stringify(x)}'`;
    await client.query(`INSERT INTO queue_profiles (id, name, entries, owner, updated_by) VALUES
      (1, 'Release', ${e([
        { review: true, hard: false },
        { label: 'crash', hard: true },
        { label: 'render', hard: false },
        { label: 'ui', hard: false },
        { label: 'web', hard: false },
      ])}, NULL, 'pm'),
      (2, 'Render', ${e([
        { label: 'render', hard: false },
        { label: 'shaders', hard: true },
      ])}, NULL, 'pm'),
      (3, '@carol', ${e([
        { label: 'web', hard: false },
        { review: true, hard: false },
      ])}, 'carol', 'pm'),
      (4, '@dan', ${e([{ label: 'unused', hard: false }])}, 'dan', 'pm'),
      (5, 'Reviews', ${e([{ review: true, hard: false }])}, NULL, 'pm')`);
    await client.query(`INSERT INTO queue_choices (scope, profile_id, set_by) VALUES
      ('*team', 1, 'pm'), ('bob', 2, 'pm'), ('carol', 3, 'pm'), ('erin', 5, 'pm')`);
    await migrateRest();
    const [team] = (await client.query<{ focus: Focus; reviews_first: boolean }>('SELECT * FROM team_priorities')).rows;
    expect(team?.reviews_first).toBe(true);
    expect(team?.focus).toMatchObject({
      items: [{ label: 'crash' }, { label: 'render' }, { label: 'ui' }],
      follow: false,
      only: true,
      endsAt: null,
      untilMilestone: null,
      setBy: 'pm',
    });
    // A profile in use becomes its person's Areas, a shared one too; own labels not in use, and no labels, none.
    expect((await client.query('SELECT login, labels FROM person_areas ORDER BY login')).rows).toEqual([
      { login: 'bob', labels: ['render', 'shaders'] },
      { login: 'carol', labels: ['web'] },
    ]);
    expect(
      (await client.query<{ text: string }>('SELECT text FROM queue_log ORDER BY id')).rows.map((r) => r.text),
    ).toEqual([
      'the team focus "Release" became the Focus (its first three labels: web left out), with no end yet: give it one',
      'bob\'s profile "Render" became their areas: render, shaders',
      "carol's own labels became their areas: web",
      'the team focus "Release" had PR review first: the reviews now come before new work, for everyone',
      "bob's limits now only order: shaders",
      'erin\'s profile "Reviews" has no label: no areas (PR review is the team\'s switch now)',
    ]);
    await client.close();
  });
});

describe('the profile entries migration', () => {
  it('makes each label a soft entry, in the same order', async () => {
    const { client, migrateRest } = await testDbBefore('0017_profile-entries');
    await client.query(
      `INSERT INTO queue_profiles (name, labels, updated_by) VALUES ('Release', '["bug","Render","ui"]', 'x'), ('Empty', '[]', 'x')`,
    );
    await migrateRest();
    const rows = await client.query<{ name: string; entries: unknown }>(
      'SELECT name, entries FROM queue_profiles ORDER BY name',
    );
    expect(rows.rows).toEqual([
      { name: 'Empty', entries: [] },
      { name: 'Release', entries: softLabels(['bug', 'Render', 'ui']) },
    ]);
    await client.close();
  });
});

describe('the area epics migration', () => {
  it('gives every Areas from before no epic, its labels kept', async () => {
    const { client, migrateRest } = await testDbBefore('0038_area-epics');
    await client.query(`INSERT INTO person_areas (login, labels, set_by) VALUES ('bob', '["ui","render"]', 'x')`);
    await migrateRest();
    const rows = await client.query<{ login: string; labels: unknown; epics: unknown }>(
      'SELECT login, labels, epics FROM person_areas',
    );
    expect(rows.rows).toEqual([{ login: 'bob', labels: ['ui', 'render'], epics: [] }]);
    await client.close();
  });
});

describe('the People list', () => {
  it('reads the team in pages and keeps the last list when GitHub fails', async () => {
    const { teamMembers, cachedTeamMembers } = await import('../../src/auth/team.js');
    const pages = [Array.from({ length: 100 }, (_, i) => ({ login: `dev${i}` })), [{ login: 'owner-a' }]];
    const asked: unknown[] = [];
    const gh = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        asked.push(params?.page);
        return pages[(params?.page as number) - 1] as T;
      },
    };
    const all = await teamMembers(gh, 'Aurora-Viewer', [{ team: 'Devs', role: 'dev' }]);
    expect(all).toHaveLength(101);
    expect(all.at(-1)).toEqual({ login: 'owner-a', roles: ['dev'], teams: ['Devs'] });
    expect(asked).toEqual([1, 2]);

    let t = 0;
    let fail = false;
    let reads = 0;
    const errors: unknown[] = [];
    const cached = cachedTeamMembers(
      async () => {
        reads++;
        if (fail) throw new Error('GitHub down');
        return ['owner-a', 'dev-c'];
      },
      600_000,
      () => t,
      (e) => errors.push(e),
    );
    expect(await cached()).toEqual(['owner-a', 'dev-c']);
    t = 300_000;
    expect(await cached()).toEqual(['owner-a', 'dev-c']);
    expect(reads).toBe(1);
    // A refresh happens in the background: the last list answers at once.
    fail = true;
    t = 700_000;
    expect(await cached()).toEqual(['owner-a', 'dev-c']);
    expect(reads).toBe(2);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toHaveLength(1);
    // After a failure, the next try waits a minute, not every request…
    t = 730_000;
    await cached();
    expect(reads).toBe(2);
    // …and then succeeds.
    fail = false;
    t = 760_001;
    await cached();
    await new Promise((r) => setTimeout(r, 0));
    expect(reads).toBe(3);
  });

  it('wait for GitHub only on the first read, shared by callers at the same time', async () => {
    const { cachedTeamMembers } = await import('../../src/auth/team.js');
    let reads = 0;
    const cached = cachedTeamMembers(async () => {
      reads++;
      throw new Error('down');
    });
    expect(await Promise.all([cached(), cached()])).toEqual([[], []]);
    expect(reads).toBe(1);
  });
});
