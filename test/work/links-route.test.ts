// "Open this session" (C1, src/work/links.ts): a session's Remote Control id
// comes with the report, goes back to its owner alone (GET /api/work/links),
// and never reaches the snapshot every widget, page and MCP answer reads.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { agentReporters, agentTasks } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { loadAgentRows } from '../../src/widgets/snapshot.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const BO = { id: 102, login: 'bo', name: null, avatarUrl: null };
let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    auth: {
      publicUrl: 'https://hub.example.test',
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
    },
  });
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const at = () => new Date().toISOString();
const session = (id: string, remote?: unknown) => ({
  id,
  state: 'waiting',
  waitingFor: 'question',
  startedAt: at(),
  lastAt: at(),
  ...(remote === undefined ? {} : { remote }),
});

async function report(user: typeof ALICE, machine: string, payload: object) {
  await createSession(db, user, new Date(), ['dev']);
  const token = (await createApiToken(db, user.id, machine, new Date(), 'report'))?.token as string;
  const res = await app.inject({
    method: 'PUT',
    url: '/api/work/report',
    headers: { authorization: `Bearer ${token}` },
    payload: { machine, ...payload },
  });
  expect(res.statusCode).toBe(200);
}

describe('GET /api/work/links', () => {
  it('gives a person their own sessions connected to Remote Control, nobody else’s; never in the snapshot', async () => {
    await report(ALICE, 'desk', {
      tasks: [
        {
          name: 'gaze',
          branch: 'feat/gaze',
          sessions: [
            session('aaaa', 'session_01AbCd'),
            session('bbbb', 'https://evil.example/x'),
            session('cccc'),
            session('ffff', `session_${'a'.repeat(101)}`),
            session('abab', ' session_01pad'),
          ],
        },
      ],
      sessions: [session('dddd', 'session_02main')],
    });
    await report(BO, 'bo-pc', {
      tasks: [{ name: 'hud', branch: null, sessions: [session('eeee', 'session_03bo')] }],
    });

    const read = async (who: typeof ALICE) => {
      const cookie = await createSession(db, who, new Date(), ['dev']);
      return app.inject({ url: '/api/work/links', cookies: { [SESSION_COOKIE]: cookie } });
    };
    const res = await read(ALICE);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const links = (res.json() as { links: { machine: string; session: string; url: string }[] }).links;
    expect(links.sort((a, b) => a.session.localeCompare(b.session))).toEqual([
      { machine: 'desk', session: 'aaaa', url: 'https://claude.ai/code/session_01AbCd' },
      { machine: 'desk', session: 'dddd', url: 'https://claude.ai/code/session_02main' },
    ]);
    expect((await read(BO)).json()).toEqual({
      links: [{ machine: 'bo-pc', session: 'eeee', url: 'https://claude.ai/code/session_03bo' }],
    });
    expect((await app.inject({ url: '/api/work/links' })).statusCode).toBe(401);

    // Kept with the session, a bad one dropped without costing the report…
    const stored = [
      ...(await db.select({ s: agentTasks.sessions }).from(agentTasks)),
      ...(await db.select({ s: agentReporters.sessions }).from(agentReporters)),
    ].flatMap((r) => r.s.map((x) => [x.id, x.remote ?? null]));
    expect(Object.fromEntries(stored)).toEqual({
      aaaa: 'session_01AbCd',
      bbbb: null,
      cccc: null,
      ffff: null,
      abab: null,
      dddd: 'session_02main',
      eeee: 'session_03bo',
    });
    // …and out of what every widget reads.
    const rows = await loadAgentRows(db);
    expect(
      rows
        .flatMap((r) => [...(r.sessions ?? []), ...(r.task?.sessions ?? [])])
        .map((s) => s.id)
        .sort(),
    ).toEqual(['aaaa', 'abab', 'bbbb', 'cccc', 'dddd', 'eeee', 'ffff']);
    expect(JSON.stringify(rows)).not.toContain('session_');
    await widgets.refresh();
    expect(JSON.stringify(await widgets.current())).not.toContain('session_');
    // Their Today's waiting sessions carry the short id their links match, not the link.
    const work = await widgets.work({ login: 'alice', roles: ['dev'] });
    const items = work.items.filter((i) => i.reason === 'session');
    expect(items.map((i) => i.session?.id).sort()).toEqual(['aaaa', 'abab', 'bbbb', 'cccc', 'dddd', 'ffff']);
    expect(JSON.stringify(work)).not.toContain('session_');
  });
});
