import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import {
  compareRanked,
  focusOf,
  overlapsOf,
  prRankInput,
  type QueueProfile,
  rank,
  rankingLabels,
} from '../../src/domain/priorities.js';
import { buildServer } from '../../src/http/server.js';
import { cleanProfile, loadQueueChoice } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import { buildMe, type MeModel, type Snapshot, type SnapshotIssue, type SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const profile = (id: number, name: string, labels: string[]): QueueProfile => ({ id, name, description: '', labels });

describe("people's own labels", () => {
  it("finds the labels someone else's own labels have, without regard to case", () => {
    const others = [
      { owner: 'bob', labels: ['Render', 'ui'] },
      { owner: null, labels: ['audio'] },
      { owner: 'carol', labels: ['web'] },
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
    const labels = ['render', 'avatar'];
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
    expect(rank(items.urgentAvatar, labels).why).toEqual({ priority: 'Urgent', label: 'avatar', since: '2026-11-25' });
  });

  it('places a Priority the option list no longer knows after the known ones, before none', () => {
    const labels: string[] = [];
    const low = rank(item({ priority: 'Low', rank: 3, since: '2026-11-25' }), labels);
    const renamed = rank(item({ priority: 'Critical', since: '2026-01-01' }), labels);
    const none = rank(item({ since: '2025-01-01' }), labels);
    expect([none, renamed, low].sort(compareRanked).map((r) => r.why.priority)).toEqual(['Low', 'Critical', null]);
  });

  it('takes your own profile first, then the team focus, each label once', () => {
    const team = profile(1, '1.0', ['bug', 'render']);
    const mine = profile(2, 'Avatar dev', ['avatar', 'Bug']);
    expect(rankingLabels(team, mine)).toEqual(['avatar', 'Bug', 'render']);
    expect(rankingLabels(team, null)).toEqual(['bug', 'render']);
    expect(rankingLabels(null, null)).toEqual([]);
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
      since: '2026-11-01',
    });
    expect(
      prRankInput({ labels: [], closesIssues: [], createdAt: null, updatedAt: '2026-11-20' }, issues),
    ).toMatchObject({ priority: null, since: '2026-11-20' });
  });

  it('checks a profile from the page', () => {
    expect(cleanProfile({ name: '  1.0   push ', description: ' x ', labels: ['bug', 'Bug', ' render '] })).toEqual({
      name: '1.0 push',
      description: 'x',
      labels: ['bug', 'render'],
    });
    expect(cleanProfile({ name: '', labels: [] })).toMatch(/name/);
    expect(cleanProfile({ name: 'x', labels: 'bug' })).toMatch(/list/);
    expect(cleanProfile({ name: 'x', labels: [''] })).toMatch(/label/);
    expect(cleanProfile({ name: 'x', labels: Array.from({ length: 31 }, (_, i) => `l${i}`) })).toMatch(/at most/);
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
    createdAt: `2026-11-${String(10 + n).padStart(2, '0')}T00:00:00Z`,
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
    computedAt: '2026-11-26T12:00:00Z',
    agents: [],
    staleDays: 7,
    queue: {
      profiles: [profile(1, 'Release', ['bug']), profile(2, 'Render', ['render'])],
      teamProfileId: 1,
      picks,
    },
  });

  it('orders next to review and my issues, and says why', () => {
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
    expect(team.next.map((p) => p.number)).toEqual([3, 2, 1]);
    expect(team.next[0]?.why).toEqual({ priority: 'High', label: null, since: '2026-11-13T00:00:00Z' });
    expect(team.issues.map((i) => i.number)).toEqual([6, 5, 7]);

    // A PR closing a bot-filed issue takes that issue's Priority too.
    const fromBot = buildMe('alice', {
      ...s,
      prs: [snapPr(1), snapPr(8, { closesIssues: [30] })],
      linkedIssues: [{ number: 30, priority: 'Urgent', priorityRank: 0, labels: [] }],
    }) as MeModel;
    expect(fromBot.next.map((p) => p.number)).toEqual([8, 1]);

    const own = buildMe('alice', {
      ...s,
      queue: {
        profiles: [...(s.queue?.profiles ?? []), { ...profile(3, '@alice', ['render']), owner: 'alice' }],
        teamProfileId: 1,
        picks: { alice: 3 },
      },
    }) as MeModel;
    expect(own.focus).toEqual({ team: 'Release', mine: null, mineIsOwn: true });
    expect(own.next.map((p) => p.number)).toEqual([3, 4, 2]);

    const mine = buildMe('alice', { ...s, queue: { ...(s.queue as Snapshot['queue'] & object), picks: { alice: 2 } } });
    const me = mine as MeModel;
    expect(me.focus).toEqual({ team: 'Release', mine: 'Render', mineIsOwn: false });
    expect(me.next.map((p) => p.number)).toEqual([3, 4, 2]);
    expect(me.issues.map((i) => i.number)).toEqual([7, 6, 5]);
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
  beforeEach(async () => {
    ({ db, close } = await testDb());
    const bus = localBus();
    const widgets = new WidgetService({ db, bus, config: { repo: { owner: 'x', name: 'y' }, bots: [] } });
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      planners: ['planner'],
      teamMembers: async () => ['owner-a', 'bob', 'dev-c'],
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        team: 'Devs',
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
        isMember: async () => 'active',
        now: () => NOW,
      },
    });
    planner = await createSession(db, PM, NOW);
    dev = await createSession(db, BOB, NOW);
    devToken = (await createApiToken(db, BOB.id, 'read', NOW))?.token as string;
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
      labels: ['bug', 'render'],
    });
    expect(made.statusCode).toBe(201);
    const id = made.json().id as number;
    expect((await send('POST', '/api/priorities/profiles', planner, { name: '1.0 push', labels: [] })).statusCode).toBe(
      409,
    );
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: id })).statusCode).toBe(204);
    const other = (await send('POST', '/api/priorities/profiles', planner, { name: 'Other', labels: [] })).json().id;
    expect(
      (await send('PUT', `/api/priorities/profiles/${other}`, planner, { name: '1.0 push', labels: [] })).statusCode,
    ).toBe(409);
    expect((await send('DELETE', `/api/priorities/profiles/${other}`, planner)).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: '*team' })).statusCode).toBe(
      400,
    );

    // A developer can't edit profiles, the team focus, or anyone's profile, their own included.
    expect((await send('POST', '/api/priorities/profiles', dev, { name: 'Mine', labels: [] })).statusCode).toBe(403);
    expect((await send('PUT', `/api/priorities/profiles/${id}`, dev, { name: 'x', labels: [] })).statusCode).toBe(403);
    expect((await send('DELETE', `/api/priorities/profiles/${id}`, dev)).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/team', dev, { profileId: null })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/pick', dev, { profileId: id, login: 'planner' })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/pick', dev, { profileId: id })).statusCode).toBe(403);
    // A planner sets each person's.
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: 'bob' })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: id, login: 'Carol' })).statusCode).toBe(
      204,
    );

    const mine = await read(dev);
    expect(mine).toMatchObject({ canEdit: false, teamProfileId: id, myProfileId: id });
    expect(mine.profiles).toMatchObject([{ id, name: '1.0 push', labels: ['bug', 'render'], updatedBy: 'Planner' }]);
    expect(mine.log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'Planner set carol\'s profile to "1.0 push"',
      'Planner set bob\'s profile to "1.0 push"',
      'Planner deleted the profile "Other"',
      'Planner created the profile "Other"',
      'Planner set the team focus to "1.0 push"',
      'Planner created the profile "1.0 push"',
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
      await send('POST', '/api/priorities/profiles', planner, { name: 'Release', labels: ['bug'] })
    ).json().id as number;
    // A shared profile can't take the name of someone's own labels.
    expect((await send('POST', '/api/priorities/profiles', planner, { name: '@bob', labels: [] })).statusCode).toBe(
      400,
    );
    // A developer can't set their own, nor anyone's.
    expect((await send('PUT', '/api/priorities/mine', dev, { labels: ['avatar'] })).statusCode).toBe(403);
    expect((await send('PUT', '/api/priorities/mine', dev, { labels: [], login: 'carol' })).statusCode).toBe(403);
    expect((await send('DELETE', '/api/priorities/mine', dev)).statusCode).toBe(403);

    const set = await send('PUT', '/api/priorities/mine', planner, {
      labels: ['avatar', 'Bug', 'avatar'],
      login: 'Bob',
    });
    expect(set.statusCode).toBe(200);
    const own = set.json().id as number;
    expect(await loadQueueChoice(db)).toMatchObject({ picks: { bob: own } });
    const seen = await read(dev);
    expect(seen.myProfileId).toBe(own);
    expect(seen.profiles.find((p: { id: number }) => p.id === own)).toMatchObject({
      name: '@bob',
      owner: 'bob',
      labels: ['avatar', 'Bug'],
    });
    // Saving again changes the same profile.
    expect((await send('PUT', '/api/priorities/mine', planner, { labels: ['render'], login: 'bob' })).json().id).toBe(
      own,
    );

    // Not the team focus, nobody else's profile, not editable or deletable as a shared profile.
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: own })).statusCode).toBe(400);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: own, login: 'carol' })).statusCode).toBe(
      400,
    );
    expect((await send('PUT', `/api/priorities/profiles/${own}`, planner, { name: 'x', labels: [] })).statusCode).toBe(
      404,
    );
    expect((await send('DELETE', `/api/priorities/profiles/${own}`, planner)).statusCode).toBe(404);

    // A shared profile for bob, his own labels back, then removing them keeps a shared pick…
    for (const profileId of [shared, own, shared])
      expect((await send('PUT', '/api/priorities/pick', planner, { profileId, login: 'bob' })).statusCode).toBe(204);
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(204);
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(404);
    expect(await loadQueueChoice(db)).toMatchObject({ picks: { bob: shared } });
    // …and clears one that was them; a planner's own labels go without `login`.
    await send('PUT', '/api/priorities/mine', planner, { labels: ['ui'], login: 'carol' });
    expect((await send('DELETE', '/api/priorities/mine?login=carol', planner)).statusCode).toBe(204);
    expect((await loadQueueChoice(db)).picks.carol).toBeUndefined();
    expect((await send('PUT', '/api/priorities/mine', planner, { labels: ['web'] })).statusCode).toBe(200);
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
      'Planner created the profile "Release"',
    ]);
  });

  it("keep each person's own labels apart: a label is in one person's own labels at most", async () => {
    const shared = (
      await send('POST', '/api/priorities/profiles', planner, { name: 'Release', labels: ['render', 'ui'] })
    ).json().id as number;
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { labels: ['render', 'UI'], login: 'bob' })).statusCode,
    ).toBe(200);
    // Carol can't have bob's areas, whatever their case; nothing of hers is saved.
    const clash = await send('PUT', '/api/priorities/mine', planner, {
      labels: ['audio', 'ui', 'Render'],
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
      (await send('PUT', '/api/priorities/mine', planner, { labels: ['ui', 'render'], login: 'bob' })).statusCode,
    ).toBe(200);
    expect((await send('PUT', '/api/priorities/team', planner, { profileId: shared })).statusCode).toBe(204);
    expect((await send('PUT', '/api/priorities/pick', planner, { profileId: shared, login: 'carol' })).statusCode).toBe(
      204,
    );
    // Once bob lets go of a label, carol can have it.
    expect((await send('PUT', '/api/priorities/mine', planner, { labels: ['render'], login: 'bob' })).statusCode).toBe(
      200,
    );
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { labels: ['audio', 'ui'], login: 'carol' })).statusCode,
    ).toBe(200);
    // Someone outside the team and never signed in who holds labels is listed, so a planner can free them.
    await send('PUT', '/api/priorities/mine', planner, { labels: ['web'], login: 'gone-dev' });
    expect((await read(planner)).members).toContainEqual({
      login: 'gone-dev',
      signedIn: false,
      profileId: expect.any(Number),
    });
    // And when his own labels go, all of them are free.
    expect((await send('DELETE', '/api/priorities/mine?login=bob', planner)).statusCode).toBe(204);
    expect(
      (await send('PUT', '/api/priorities/mine', planner, { labels: ['ui', 'render'], login: 'carol' })).statusCode,
    ).toBe(200);
  });

  it('never touch a shared profile when someone saves their own labels', async () => {
    // A shared profile called @bob from before own labels existed (the migration renames such names).
    const { queueProfiles } = await import('../../src/db/schema.js');
    await db.insert(queueProfiles).values({ name: '@bob', labels: ['keep'], updatedBy: 'Planner' });
    expect((await send('PUT', '/api/priorities/mine', planner, { labels: ['mine'], login: 'bob' })).statusCode).toBe(
      409,
    );
    expect((await loadQueueChoice(db)).profiles).toMatchObject([{ name: '@bob', labels: ['keep'], owner: null }]);
    expect((await loadQueueChoice(db)).picks.bob).toBeUndefined();
    // Own labels need a session from the Hub's page, like every change.
    const cross = await app.inject({
      method: 'PUT',
      url: '/api/priorities/mine',
      payload: { labels: [] },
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
    expect((await send('PUT', '/api/priorities/profiles/99', planner, { name: 'x', labels: [] })).statusCode).toBe(404);
    // Reading works with a token too, like the rest of the read API.
    const r = await app.inject({ url: '/api/priorities', headers: { authorization: `Bearer ${devToken}` } });
    expect(r.statusCode).toBe(200);
    const preview = await app.inject({
      method: 'POST',
      url: '/api/priorities/preview',
      payload: { labels: ['bug'] },
      headers: { authorization: `Bearer ${devToken}` },
    });
    expect(preview.json()).toEqual({ prs: [], issues: [] });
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
    const all = await teamMembers(gh, 'Aurora-Viewer', 'Devs');
    expect(all).toHaveLength(101);
    expect(all.at(-1)).toBe('owner-a');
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
