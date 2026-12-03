// The planners' Control room's route (src/http/plan.ts): planners only,
// the team's load from the full snapshot.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import type { ControlRoomModel } from '../../src/widgets/control-room.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-11-27T12:00:00Z');
const PM = { id: 1, login: 'pm', name: null, avatarUrl: null };
const CARLA = { id: 7, login: 'Carla', name: null, avatarUrl: null };
const BOB = { id: 2, login: 'bob', name: null, avatarUrl: null };
const DANA = { id: 8, login: 'Dana', name: null, avatarUrl: null };

function issue(
  n: number,
  o: { status?: string; assignees?: string[]; labels?: string[]; type?: string; priority?: string } = {},
) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: 'OPEN' as const,
    stateReason: null,
    createdAt: `2026-11-${String(n % 28 || 1).padStart(2, '0')}T00:00:00Z`,
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: null,
    issueType: o.type ? { name: o.type } : null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: [
        {
          createdAt: '2026-11-01T00:00:00Z',
          project: { title: 'Aurora Team Planning' },
          status: { name: o.status ?? 'Todo' },
          priority: o.priority ? { name: o.priority } : null,
          qa: null,
        },
      ],
    },
  };
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
const cookies: Record<string, string> = {};

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  for (const i of [
    issue(10),
    issue(11, { labels: ['good first issue'] }),
    issue(12, { labels: ['good first issue'], assignees: ['bob'] }),
    issue(13, { assignees: ['Carla'], status: 'In progress' }),
    issue(14, { type: 'Epic' }),
    issue(15, { labels: ['secret'] }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    owners: ['pm'],
    teamMembers: async () => [
      { login: 'pm', roles: ['dev'] },
      { login: 'bob', roles: ['dev'] },
      { login: 'Dana', roles: ['contributor'] },
      { login: 'Carla', roles: ['contributor'] },
    ],
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
      isMember: async (login) => ({
        state: 'active',
        roles: login === 'Carla' || login === 'Dana' ? ['contributor'] : ['dev'],
      }),
      now: () => NOW,
    },
  });
  cookies.pm = await createSession(db, PM, NOW, ['dev']);
  // As their first sign-in through GitHub does: the owner's login pinned to their account.
  await ownersOf(db, ['pm']).pin(PM.login, PM.id);
  cookies.carla = await createSession(db, CARLA, NOW, ['contributor']);
  cookies.bob = await createSession(db, BOB, NOW, ['dev']);
  cookies.dana = await createSession(db, DANA, NOW, ['contributor']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const get = (who: string) => app.inject({ url: '/api/plan', cookies: { [SESSION_COOKIE]: cookies[who] as string } });

describe('the Control room', () => {
  it("gives a planner the project manager's items, Triage and the team's load", async () => {
    await storeIssueNode(db, REPO.id, issue(16, { status: 'Triage' }), 'Aurora Team Planning');
    await widgets.refresh();
    const r = await get('pm');
    expect(r.statusCode).toBe(200);
    const m = r.json() as ControlRoomModel;
    expect(m.triage.map((i) => i.number)).toEqual([16]);
    expect(m.act.map((i) => i.key)).toContain('issue-16');
    expect(m.act.every((i) => i.relation === 'planner')).toBe(true);
    // Every sign-in person once; Carla's issue In progress counted, Dana idle and left out of the list.
    expect(m.people.map((l) => l.login).sort()).toEqual(['Carla', 'Dana', 'bob', 'pm']);
    expect(m.team.devs.map((r) => r.login).sort()).toEqual(['bob', 'pm']);
    expect(m.team.contributors).toEqual([{ login: 'Carla', issues: 1, prs: 0, toTest: 0, also: null }]);
    expect(m.team.contributorCount).toBe(2);
  });

  it('is for the planners only', async () => {
    expect((await get('bob')).statusCode).toBe(403);
    expect((await get('carla')).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/plan' })).statusCode).toBe(401);
  });

  describe('View as', () => {
    const as = (who: string, url: string) =>
      app.inject({ url, cookies: { [SESSION_COOKIE]: cookies[who] as string } }).then((r) => r);

    it("gives a planner exactly what the person's own reads give them", async () => {
      await storeIssueNode(db, REPO.id, issue(16, { status: 'Triage' }), 'Aurora Team Planning');
      await widgets.refresh();
      // Carla, a contributor: her Contribute and her Today.
      for (const [own, viewed] of [
        ['/api/contribute', '/api/plan/as/carla/contribute'],
        ['/api/widgets/today', '/api/plan/as/Carla/widgets/today'],
        // A shared widget, scoped by her access (her own PRs and issues), not the planner's.
        ['/api/widgets/pulls', '/api/plan/as/carla/widgets/pulls'],
        ['/api/widgets/board', '/api/plan/as/carla/widgets/board'],
        // The releases, with her own merges only.
        ['/api/releases?count=3', '/api/plan/as/carla/releases?count=3'],
      ] as const) {
        const mine = (await as('carla', own)).json();
        const theirs = await as('pm', viewed);
        expect(theirs.statusCode).toBe(200);
        expect(theirs.json()).toEqual(mine);
      }
      // bob, a dev: his Today, scoped by his access, not the planner's.
      expect((await as('pm', '/api/plan/as/bob/widgets/today')).json()).toEqual(
        (await as('bob', '/api/widgets/today')).json(),
      );
      // Who they are: their roles and access, for the web app to draw their home.
      expect((await as('pm', '/api/plan/as/carla')).json()).toMatchObject({
        login: 'Carla',
        roles: ['contributor'],
        access: { from: 'roles' },
      });
    });

    it('is for the planners, and for people who sign in', async () => {
      expect((await as('bob', '/api/plan/as/carla')).statusCode).toBe(403);
      expect((await as('carla', '/api/plan/as/bob/widgets/today')).statusCode).toBe(403);
      expect((await as('pm', '/api/plan/as/nobody-here')).statusCode).toBe(404);
      // Someone who signed in once but no list names now: not someone who signs in.
      await createSession(db, { id: 9, login: 'Erin', name: null, avatarUrl: null }, NOW, ['qa']);
      expect((await as('pm', '/api/plan/as/erin')).statusCode).toBe(404);
      expect((await app.inject({ url: '/api/plan/as/carla' })).statusCode).toBe(401);
      // The Control room is a planner's alone.
      expect((await as('pm', '/api/plan/as/bob/plan')).statusCode).toBe(404);
      expect((await as('pm', '/api/plan/as/pm/plan')).statusCode).toBe(200);
    });
  });
});
