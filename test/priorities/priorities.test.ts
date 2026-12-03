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
  compareRanked,
  focusOf,
  overlapsOf,
  type ProfileEntry,
  prRankInput,
  type QueueProfile,
  rank,
  rankingEntries,
  sortRanked,
  withinLimits,
} from '../../src/domain/priorities.js';
import { buildServer } from '../../src/http/server.js';
import { cleanEntries, cleanProfile, loadQueueChoice } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import {
  buildMe,
  type MeModel,
  NEXT_COUNT,
  nextToReview,
  previewQueue,
  type Snapshot,
  type SnapshotIssue,
  type SnapshotPr,
} from '../../src/widgets/model.js';
import { buildMyWork } from '../../src/widgets/my-work.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb, testDbBefore } from '../helpers/db.js';

const profile = (id: number, name: string, labels: string[] | ProfileEntry[]): QueueProfile => ({
  id,
  name,
  description: '',
  entries: labels.map((l) => (typeof l === 'string' ? { label: l, hard: false } : l)),
});
/** Soft label entries, as stored. */
const softLabels = (labels: string[]): ProfileEntry[] => labels.map((label) => ({ label, hard: false }));
/** Entries as the page sends them: a label, hard left out. */
const soft = (labels: string[]) => labels.map((label) => ({ label }));
const hard = (label: string): ProfileEntry => ({ label, hard: true });
const REVIEW: ProfileEntry = { review: true, hard: false };

describe("people's own labels", () => {
  it("finds the labels someone else's own labels have, without regard to case", () => {
    const others = [
      { owner: 'bob', entries: [...softLabels(['Render']), REVIEW, ...softLabels(['ui'])] },
      { owner: null, entries: softLabels(['audio']) },
      { owner: 'carol', entries: [REVIEW, ...softLabels(['web'])] },
    ];
    expect(overlapsOf(['render', 'audio', 'WEB', 'avatar'], 'carol', others)).toEqual([
      { label: 'Render', owner: 'bob' },
    ]);
    expect(overlapsOf(['render'], 'bob', others)).toEqual([]);
  });
});

describe('the queue order', () => {
  const item = (o: { priority?: string; rank?: number; labels?: string[]; since: string }) => ({
    priority: o.priority ?? null,
    priorityRank: o.rank ?? null,
    labels: o.labels ?? [],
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

  it('takes your own profile first, then the team focus, each entry once', () => {
    const team = profile(1, '1.0', [hard('bug'), REVIEW, ...softLabels(['render'])]);
    const mine = profile(2, 'Avatar dev', [...softLabels(['avatar', 'Bug']), { review: true, hard: true }]);
    // Where it first comes; a limit in either profile is a limit.
    expect(rankingEntries(team, mine)).toEqual([
      { label: 'avatar', hard: false },
      { label: 'Bug', hard: true },
      { review: true, hard: true },
      { label: 'render', hard: false },
    ]);
    expect(rankingEntries(team, null)).toEqual(team.entries);
    expect(rankingEntries(null, null)).toEqual([]);
    // The profiles themselves are left as they were.
    expect(mine.entries[1]).toEqual({ label: 'Bug', hard: false });
    const choice = { profiles: [team, mine], teamProfileId: 1, picks: { carol: 2, dave: 99 } };
    expect(focusOf(choice, 'Carol')).toEqual({ team, mine });
    // A pick of a profile that no longer exists counts as none.
    expect(focusOf(choice, 'dave').mine).toBeNull();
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

  it('checks a profile from the page', () => {
    expect(
      cleanProfile({
        name: '  1.0   push ',
        description: ' x ',
        entries: [{ label: 'bug' }, { label: 'Bug', hard: true }, { review: true, hard: true }, { label: ' render ' }],
      }),
    ).toEqual({
      name: '1.0 push',
      description: 'x',
      entries: [
        { label: 'bug', hard: true },
        { review: true, hard: true },
        { label: 'render', hard: false },
      ],
    });
    expect(cleanEntries([{ review: true }, { review: true, hard: true }])).toEqual([{ review: true, hard: true }]);
    expect(cleanProfile({ name: '', entries: [] })).toMatch(/name/);
    expect(cleanProfile({ name: 'x', entries: 'bug' })).toMatch(/list/);
    expect(cleanProfile({ name: 'x', labels: ['bug'] })).toMatch(/list/);
    expect(cleanProfile({ name: 'x', entries: [{ label: '' }] })).toMatch(/label/);
    expect(cleanProfile({ name: 'x', entries: ['bug'] })).toMatch(/entry/);
    expect(cleanProfile({ name: 'x', entries: [{ label: 'bug', review: true }] })).toMatch(/entry/);
    expect(cleanProfile({ name: 'x', entries: [{ label: 'bug', hard: 'yes' }] })).toMatch(/hard/);
    expect(cleanProfile({ name: 'x', entries: Array.from({ length: 31 }, (_, i) => ({ label: `l${i}` })) })).toMatch(
      /at most/,
    );
    // The review entry comes on top of the labels.
    const full = [...Array.from({ length: 30 }, (_, i) => ({ label: `l${i}` })), { review: true }];
    expect(cleanEntries(full)).toHaveLength(31);
  });
});

describe('My queue with profiles', () => {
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
  const snap = (prs: SnapshotPr[], issues: SnapshotIssue[], picks: Record<string, number> = {}): Snapshot => ({
    ...EMPTY_PHASE2,
    prs,
    issues,
    // My queue takes only the board's Todo.
    board: issues.map((i) => ({ number: i.number, boardStatus: 'Todo' })) as Snapshot['board'],
    computedAt: '2026-11-26T12:00:00Z',
    agents: [],
    staleDays: 7,
    queue: {
      profiles: [profile(1, 'Release', ['bug']), profile(2, 'Render', ['render'])],
      teamProfileId: 1,
      picks,
    },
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
    expect(team.focus).toEqual({ team: 'Release', mine: null, mineIsOwn: false });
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

    const ownLabels: Snapshot = {
      ...s,
      queue: {
        profiles: [...(s.queue?.profiles ?? []), { ...profile(3, '@alice', ['render']), owner: 'alice' }],
        teamProfileId: 1,
        picks: { alice: 3 },
      },
    };
    expect((buildMe('alice', ownLabels) as MeModel).focus).toEqual({ team: 'Release', mine: null, mineIsOwn: true });
    expect(prsOf(ownLabels)).toEqual([3, 4, 2, 1]);

    const mine: Snapshot = { ...s, queue: { ...(s.queue as Snapshot['queue'] & object), picks: { alice: 2 } } };
    expect((buildMe('alice', mine) as MeModel).focus).toEqual({ team: 'Release', mine: 'Render', mineIsOwn: false });
    expect(prsOf(mine)).toEqual([3, 4, 2, 1]);
    expect(issuesOf(mine)).toEqual([7, 6, 5]);
  });

  it('gives the places for PRs to review by rank, not by age alone', () => {
    // One PR more than the places: the newest has the team focus's label, so it takes a place.
    const prs = Array.from({ length: NEXT_COUNT + 1 }, (_, i) =>
      snapPr(i + 1, { labels: i === NEXT_COUNT ? ['bug'] : [] }),
    );
    expect(prsOf(snap(prs, []))).toEqual([NEXT_COUNT + 1, ...Array.from({ length: NEXT_COUNT - 1 }, (_, i) => i + 1)]);
    expect(limitedOf(snap(prs, []))).toBe(0);
  });

  it('puts the PRs to review where the review entry is, and keeps only what the limits allow', () => {
    const s = snap(
      [snapPr(1), snapPr(2, { labels: ['bug'] }), snapPr(4, { labels: ['render'] })],
      [issue(5), issue(6, { labels: ['bug'] }), issue(7, { labels: ['render'] })],
    );
    const withQueue = (profiles: QueueProfile[], picks: Record<string, number> = {}): Snapshot => ({
      ...s,
      queue: { profiles, teamProfileId: 1, picks },
    });
    // Reviews first for the team: every PR ready for a review comes before the bugs.
    const reviewsFirst = withQueue([profile(1, 'Reviews', [REVIEW, ...softLabels(['bug'])])]);
    expect(up(reviewsFirst)).toEqual(['pr1', 'pr2', 'pr4', '#6', '#5', '#7']);
    expect(nextOf(reviewsFirst)[0]?.rank).toMatchObject({ label: 'PR review', review: true });

    // Render only, as a limit of alice's own labels: the rest is counted, not shown.
    const renderOnly = withQueue(
      [profile(1, 'Release', ['bug']), { ...profile(3, '@alice', [hard('render')]), owner: 'alice' }],
      { alice: 3 },
    );
    expect(up(renderOnly)).toEqual(['#7', 'pr4']);
    expect(limitedOf(renderOnly)).toBe(4);
    expect((buildMe('alice', renderOnly) as MeModel).limited).toBe(4);

    // A limit on reviews keeps the PRs to review, the issues go.
    const reviewsOnly = withQueue([
      profile(1, 'Reviews only', [{ review: true, hard: true }, ...softLabels(['render'])]),
    ]);
    // Each matches the review entry first, ahead of render: the longest waiting first.
    expect(up(reviewsOnly)).toEqual(['pr1', 'pr2', 'pr4']);
    expect(limitedOf(reviewsOnly)).toBe(3);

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
      queue: { profiles: [profile(1, 'Render', [hard('render')])], teamProfileId: 1, picks: {} },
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

  it("let only a planner make profiles, set the team focus and set each person's profile", async () => {
    const made = await send('POST', '/api/priorities/profiles', planner, {
      name: '1.0 push',
      description: 'Bugs first',
      entries: soft(['bug', 'render']),
    });
    expect(made.statusCode).toBe(201);
    const id = made.json().id as number;
    expect(
      (await send('POST', '/api/priorities/profiles', planner, { name: '1.0 push', entries: soft([]) })).statusCode,
    ).toBe(409);
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: id })).statusCode).toBe(204);
    const other = (await send('POST', '/api/priorities/profiles', planner, { name: 'Other', entries: soft([]) })).json()
      .id;
    expect(
      (await send('PUT', `/api/priorities/profiles/${other}`, planner, { name: '1.0 push', entries: soft([]) }))
        .statusCode,
    ).toBe(409);
    expect((await send('DELETE', `/api/priorities/profiles/${other}`, planner)).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: '*team' })).statusCode).toBe(
      400,
    );

    // A developer can't edit profiles, the team focus, or anyone's profile, their own included.
    expect((await send('POST', '/api/priorities/profiles', dev, { name: 'Mine', entries: soft([]) })).statusCode).toBe(
      403,
    );
    expect(
      (await send('PUT', `/api/priorities/profiles/${id}`, dev, { name: 'x', entries: soft([]) })).statusCode,
    ).toBe(403);
    expect((await send('DELETE', `/api/priorities/profiles/${id}`, dev)).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/team', dev, { profileId: null })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/pick', dev, { profileId: id, login: 'planner' })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/pick', dev, { profileId: id })).statusCode).toBe(403);
    // A planner sets each person's.
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: 'bob' })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: 'Carol' })).statusCode).toBe(
      204,
    );

    // The Priorities are the planners' alone: a dev is refused, and reads none of it.
    const refused = await app.inject({ url: '/api/priorities', cookies: { [SESSION_COOKIE]: dev } });
    expect([refused.statusCode, refused.json()]).toEqual([403, { error: 'the Priorities are for the planners' }]);
    const mine = await read(planner);
    expect(mine).toMatchObject({ canEdit: true, teamProfileId: id });
    expect(mine.members).toContainEqual(expect.objectContaining({ login: 'bob', profileId: id }));
    expect(mine.profiles).toMatchObject([
      { id, name: '1.0 push', entries: soft(['bug', 'render']), updatedBy: 'Planner' },
    ]);
    expect(mine.log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'Planner set carol\'s profile to "1.0 push"',
      'Planner set bob\'s profile to "1.0 push"',
      'Planner deleted the profile "Other"',
      'Planner created the profile "Other": none',
      'Planner set the team focus to "1.0 push"',
      'Planner created the profile "1.0 push": bug, render',
    ]);
    expect((await read(planner)).canEdit).toBe(true);
    // People: the sign-in team and whoever signed in, each once.
    expect(
      (await read(planner)).members.map((m: { login: string; signedIn: boolean }) => [m.login, m.signedIn]),
    ).toEqual([
      ['bob', true],
      ['dev-c', false],
      ['owner-a', false],
      ['Planner', true],
    ]);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: 'owner-a' })).statusCode).toBe(
      204,
    );
    expect(await loadQueueChoice(db)).toMatchObject({ teamProfileId: id, picks: { bob: id, carol: id } });

    // Deleting a profile clears the choices that used it.
    expect((await send('DELETE', `/api/priorities/profiles/${id}`, planner)).statusCode).toBe(204);
    expect(await loadQueueChoice(db)).toEqual({ profiles: [], teamProfileId: null, picks: {} });
  });

  it("let a planner set each person's own labels, used in that person's queue only", async () => {
    const shared = (
      await send('POST', '/api/priorities/profiles', planner, { name: 'Release', entries: soft(['bug']) })
    ).json().id as number;
    // A shared profile can't take the name of someone's own labels.
    expect(
      (await send('POST', '/api/priorities/profiles', planner, { name: '@bob', entries: soft([]) })).statusCode,
    ).toBe(400);
    // A developer can't set their own, nor anyone's.
    expect((await send('PUT', '/api/priorities/mine', dev, { entries: soft(['avatar']) })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/mine', dev, { entries: soft([]), login: 'carol' })).statusCode).toBe(
      403,
    );
    expect((await send('DELETE', '/api/priorities/mine', dev)).statusCode).toBe(403);

    const set = await send('PUT', '/api/priorities/mine', planner, {
      entries: soft(['avatar', 'Bug', 'avatar']),
      login: 'Bob',
    });
    expect(set.statusCode).toBe(200);
    const own = set.json().id as number;
    expect(await loadQueueChoice(db)).toMatchObject({ picks: { bob: own } });
    const seen = await read(planner);
    expect(seen.members).toContainEqual(expect.objectContaining({ login: 'bob', profileId: own }));
    expect(seen.profiles.find((p: { id: number }) => p.id === own)).toMatchObject({
      name: '@bob',
      owner: 'bob',
      entries: soft(['avatar', 'Bug']),
    });
    // Saving again changes the same profile.
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['render']), login: 'bob' })).json().id,
    ).toBe(own);

    // Not the team focus, nobody else's profile, not editable or deletable as a shared profile.
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: own })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: own, login: 'carol' })).statusCode).toBe(
      400,
    );
    expect(
      (await send('PUT', `/api/priorities/profiles/${own}`, planner, { name: 'x', entries: soft([]) })).statusCode,
    ).toBe(404);
    expect((await send('DELETE', `/api/priorities/profiles/${own}`, planner)).statusCode).toBe(404);

    // A shared profile for bob, his own labels back, then removing them keeps a shared pick…
    for (const profileId of [shared, own, shared])
      expect((await send('PUT', '/api/priorities/pick', planner, { profileId, login: 'bob' })).statusCode).toBe(204);
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(204);
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(404);
    expect(await loadQueueChoice(db)).toMatchObject({ picks: { bob: shared } });
    // …and clears one that was them; a planner's own labels go without `login`.
    await send('PUT', '/api/priorities/mine', planner, { entries: soft(['ui']), login: 'carol' });
    expect((await send('DELETE', '/api/priorities/mine?login=carol', planner)).statusCode).toBe(204);
    expect((await loadQueueChoice(db)).picks.carol).toBeUndefined();
    expect((await send('PUT', '/api/priorities/mine', planner, { entries: soft(['web']) })).statusCode).toBe(200);
    expect((await loadQueueChoice(db)).picks.planner).toBeDefined();

    expect((await read(planner)).log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'Planner set their own labels: web',
      "Planner removed carol's own labels",
      "Planner set carol's own labels: ui",
      "Planner removed bob's own labels",
      'Planner set bob\'s profile to "Release"',
      "Planner set bob's profile to bob's own labels",
      'Planner set bob\'s profile to "Release"',
      "Planner set bob's own labels: render",
      "Planner set bob's own labels: avatar, Bug",
      'Planner created the profile "Release": bug',
    ]);
  });

  it("keep each person's own labels apart: a label is in one person's own labels at most", async () => {
    const shared = (
      await send('POST', '/api/priorities/profiles', planner, { name: 'Release', entries: soft(['render', 'ui']) })
    ).json().id as number;
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['render', 'UI']), login: 'bob' }))
        .statusCode,
    ).toBe(200);
    // Carol can't have bob's areas, whatever their case; nothing of hers is saved.
    const clash = await send('PUT', '/api/priorities/mine', planner, {
      entries: soft(['audio', 'ui', 'Render']),
      login: 'carol',
    });
    expect(clash.statusCode).toBe(409);
    expect(clash.json()).toMatchObject({
      overlaps: [
        { label: 'UI', owner: 'bob' },
        { label: 'render', owner: 'bob' },
      ],
    });
    expect(clash.json().error).toContain('UI (bob), render (bob)');
    expect((await loadQueueChoice(db)).profiles.some((p) => p.owner === 'carol')).toBe(false);
    expect((await loadQueueChoice(db)).picks.carol).toBeUndefined();

    // Bob keeps his own labels when saved again; a shared profile and the team focus share labels freely.
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['ui', 'render']), login: 'bob' }))
        .statusCode,
    ).toBe(200);
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: shared })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: shared, login: 'carol' })).statusCode).toBe(
      204,
    );
    // The review entry is not a label: anyone's own labels may have it.
    expect(
      (
        await send('PUT', '/api/priorities/mine', planner, {
          entries: [{ review: true, hard: true }, { label: 'render' }],
          login: 'bob',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: [{ review: true }], login: 'dave' })).statusCode,
    ).toBe(200);
    expect((await loadQueueChoice(db)).profiles.find((p) => p.owner === 'bob')?.entries).toEqual([
      { review: true, hard: true },
      { label: 'render', hard: false },
    ]);
    expect((await read(planner)).log[1].text).toBe("set bob's own labels: PR review (limit), render");
    const { queueProfiles } = await import('../../src/db/schema.js');
    const rows = await db.select().from(queueProfiles);
    // The image before entries reads `labels`: kept in step for a rollback.
    expect(rows.find((r) => r.owner === 'bob')?.labels).toEqual(['render']);
    expect(rows.find((r) => r.owner === 'dave')?.labels).toEqual([]);
    expect(rows.find((r) => r.name === 'Release')?.labels).toEqual(['render', 'ui']);
    // Once bob lets go of a label, carol can have it.
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['render']), login: 'bob' })).statusCode,
    ).toBe(200);
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['audio', 'ui']), login: 'carol' }))
        .statusCode,
    ).toBe(200);
    // Someone outside the team and never signed in who holds labels is listed, so a planner can free them.
    await send('PUT', '/api/priorities/mine', planner, { entries: soft(['web']), login: 'gone-dev' });
    expect((await read(planner)).members).toContainEqual({
      login: 'gone-dev',
      signedIn: false,
      profileId: expect.any(Number),
    });
    // And when his own labels go, all of them are free.
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(204);
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['ui', 'render']), login: 'carol' }))
        .statusCode,
    ).toBe(200);
  });

  it('never touch a shared profile when someone saves their own labels', async () => {
    // A shared profile called @bob from before own labels existed (the migration renames such names).
    const { queueProfiles } = await import('../../src/db/schema.js');
    await db.insert(queueProfiles).values({ name: '@bob', entries: softLabels(['keep']), updatedBy: 'Planner' });
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { entries: soft(['mine']), login: 'bob' })).statusCode,
    ).toBe(409);
    expect((await loadQueueChoice(db)).profiles).toMatchObject([
      { name: '@bob', entries: soft(['keep']), owner: null },
    ]);
    expect((await loadQueueChoice(db)).picks.bob).toBeUndefined();
    // Own labels need a session from the Hub's page, like every change.
    const cross = await app.inject({
      method: 'PUT',
      url: '/api/priorities/mine',
      payload: { entries: soft([]) },
      cookies: { [SESSION_COOKIE]: dev },
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.statusCode).toBe(403);
    const byToken = await app.inject({
      method: 'DELETE',
      url: '/api/priorities/mine',
      headers: { origin: ORIGIN, authorization: `Bearer ${devToken}` },
    });
    expect([401, 403]).toContain(byToken.statusCode);
  });

  it('refuse other origins, API tokens for changes, bad input and unknown profiles', async () => {
    const cross = await app.inject({
      method: 'PUT',
      url: '/api/priorities/pick',
      payload: { profileId: null },
      cookies: { [SESSION_COOKIE]: dev },
      headers: { origin: 'https://evil.example' },
    });
    expect(cross.statusCode).toBe(403);
    const byToken = await app.inject({
      method: 'PUT',
      url: '/api/priorities/pick',
      payload: { profileId: null },
      headers: { origin: ORIGIN, authorization: `Bearer ${devToken}` },
    });
    expect([401, 403]).toContain(byToken.statusCode);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: 'x' })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: 99 })).statusCode).toBe(404);
    expect(
      (await send('PUT', '/api/priorities/pick', planner, { profileId: null, login: 'no spaces' })).statusCode,
    ).toBe(400);
    expect(
      (await send('PUT', '/api/priorities/profiles/99', planner, { name: 'x', entries: soft([]) })).statusCode,
    ).toBe(404);
    // Reading works with a planner's token too, like the rest of the read API; a dev's is refused.
    const r = await app.inject({ url: '/api/priorities', headers: { authorization: `Bearer ${plannerToken}` } });
    expect(r.statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/priorities', headers: { authorization: `Bearer ${devToken}` } })).statusCode,
    ).toBe(403);
    const preview = await app.inject({
      method: 'POST',
      url: '/api/priorities/preview',
      payload: { entries: soft(['bug']) },
      headers: { authorization: `Bearer ${plannerToken}` },
    });
    expect(preview.json()).toEqual({ up: [], limited: 0 });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/priorities/preview',
          payload: { entries: soft(['bug']) },
          headers: { authorization: `Bearer ${devToken}` },
        })
      ).statusCode,
    ).toBe(403);
    const previewOf = (payload: unknown) =>
      app.inject({
        method: 'POST',
        url: '/api/priorities/preview',
        payload: payload as object,
        headers: { authorization: `Bearer ${plannerToken}` },
      });
    const team = await previewOf({ entries: soft(['bug']), teamEntries: [{ label: 'render', hard: true }] });
    expect(team.statusCode).toBe(200);
    expect((await previewOf({ entries: [], teamEntries: 'x' })).json().error).toMatch(/^teamEntries: /);
    expect((await previewOf({ entries: [{ label: 'x', hard: 1 }] })).json().error).toMatch(/^entries: hard/);
    // The shape before entries is refused, not read as no entries.
    expect((await previewOf({ labels: ['bug'] })).statusCode).toBe(400);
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
