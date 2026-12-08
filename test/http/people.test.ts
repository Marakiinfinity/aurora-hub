// Nicknames and custom roles through their routes: someone sets their own
// nickname, a planner anyone's and their custom role; nobody passes for
// someone else; each change in the Team page's history.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { issues, pullRequests } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { recentLog } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-12-08T12:00:00Z');
const PM = { id: 1, login: 'pm', name: null, avatarUrl: null };
const BOB = { id: 2, login: 'Bob', name: null, avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
const cookies: Record<string, string> = {};

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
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
      { login: 'Bob', roles: ['dev'] },
      { login: 'carla', roles: ['contributor'] },
    ],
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
  cookies.pm = await createSession(db, PM, NOW, ['dev']);
  await ownersOf(db, ['pm']).pin(PM.login, PM.id);
  cookies.bob = await createSession(db, BOB, NOW, ['dev']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const put = (who: string, url: string, payload: unknown, origin = ORIGIN) =>
  app.inject({
    method: 'PUT',
    url,
    headers: { origin },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    payload: payload as object,
  });
const names = async (who: string) =>
  (await app.inject({ url: '/api/profiles', cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json().people;

describe('the people routes', () => {
  it('let someone set their own nickname, and a planner anyone’s; everyone reads them', async () => {
    expect((await app.inject({ url: '/api/profiles' })).statusCode).toBe(401);
    expect(await names('bob')).toEqual([]);

    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: '  Builder  Bob ' })).statusCode).toBe(204);
    // Not someone else's.
    expect((await put('bob', '/api/profiles/carla/nickname', { nickname: 'Carla C' })).statusCode).toBe(403);
    expect((await put('pm', '/api/profiles/carla/nickname', { nickname: 'Carla C' })).statusCode).toBe(204);
    expect(await names('bob')).toEqual([
      { login: 'bob', nickname: 'Builder Bob', customRole: null },
      { login: 'carla', nickname: 'Carla C', customRole: null },
    ]);

    // An empty name clears it; the row goes with it.
    expect((await put('bob', '/api/profiles/Bob/nickname', { nickname: '' })).statusCode).toBe(204);
    expect(await names('pm')).toEqual([{ login: 'carla', nickname: 'Carla C', customRole: null }]);

    expect((await recentLog(db)).map((l) => `${l.by} ${l.text}`)).toEqual([
      'Bob cleared their nickname',
      "pm set carla's nickname: Carla C",
      'Bob set their nickname: Builder Bob',
    ]);
  });

  it('let nobody pass for someone else, nor set a name off the team', async () => {
    const taken = await put('bob', '/api/profiles/bob/nickname', { nickname: 'PM' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toBe('nickname: pm goes by that name already');
    await put('pm', '/api/profiles/pm/nickname', { nickname: 'Starling' });
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: 'star ling' })).statusCode).toBe(409);
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: '@pm' })).statusCode).toBe(409);
    // Nor someone the dashboard names without their signing in: an outside contributor's PR, an issue's assignee.
    await db.insert(pullRequests).values({
      repoId: REPO.id,
      number: 1,
      title: 'A fix',
      url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/pull/1',
      state: 'open',
      authorLogin: 'Outsider',
      updatedAt: NOW.toISOString(),
    });
    await db.insert(issues).values({
      repoId: REPO.id,
      number: 2,
      title: 'A bug',
      url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/2',
      state: 'open',
      authorLogin: 'pm',
      assignees: ['helper'],
      updatedAt: NOW.toISOString(),
    });
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: 'outsider' })).json().error).toBe(
      'nickname: Outsider goes by that name already',
    );
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: 'Helper' })).statusCode).toBe(409);
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: 'Outsider Fan' })).statusCode).toBe(204);
    expect((await put('pm', '/api/profiles/stranger/nickname', { nickname: 'Who' })).statusCode).toBe(400);
    expect((await put('bob', '/api/profiles/bob/nickname', { nickname: 'x'.repeat(33) })).statusCode).toBe(400);
    expect((await put('bob', '/api/profiles/bob/nickname', {})).statusCode).toBe(400);
    expect(
      (await put('bob', '/api/profiles/bob/nickname', { nickname: 'Bobby' }, 'https://evil.test')).statusCode,
    ).toBe(403);
  });

  it('let only a planner give a custom role, one of the picker’s icons', async () => {
    const role = { text: 'Project Manager', icon: 'briefcase' };
    expect((await put('bob', '/api/profiles/bob/custom-role', { customRole: role })).statusCode).toBe(403);
    expect(
      (await put('pm', '/api/profiles/pm/custom-role', { customRole: { ...role, icon: 'nope' } })).statusCode,
    ).toBe(400);
    expect((await put('pm', '/api/profiles/stranger/custom-role', { customRole: role })).statusCode).toBe(400);
    expect((await put('pm', '/api/profiles/pm/custom-role', { customRole: role })).statusCode).toBe(204);
    await put('pm', '/api/profiles/pm/nickname', { nickname: 'Starling' });
    expect(await names('bob')).toEqual([{ login: 'pm', nickname: 'Starling', customRole: role }]);
    // The custom role cleared, the nickname stays.
    expect((await put('pm', '/api/profiles/pm/custom-role', { customRole: null })).statusCode).toBe(204);
    expect(await names('bob')).toEqual([{ login: 'pm', nickname: 'Starling', customRole: null }]);
    expect((await recentLog(db)).map((l) => l.text)).toEqual([
      'removed their custom role',
      'set their nickname: Starling',
      'gave pm the custom role Project Manager',
    ]);
  });
});
