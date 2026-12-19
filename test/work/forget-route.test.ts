// POST /api/work/machines/forget (src/work/report.ts forgetMachine): an
// offline PC goes at once with its tasks and its Agents lane; one's own, or
// anyone's for a maintainer or a planner; a PC still reporting stays.

import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { agentReporters, agentSpans, agentTasks } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { LanesModel } from '../../src/work/lanes.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ORIGIN = 'https://hub.example.test';
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const BO = { id: 102, login: 'Bo', name: null, avatarUrl: null };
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
      publicUrl: ORIGIN,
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

async function report(user: typeof ALICE, machine: string) {
  await createSession(db, user, new Date(), ['dev']);
  const token = (await createApiToken(db, user.id, machine, new Date(), 'report'))?.token as string;
  const res = await app.inject({
    method: 'PUT',
    url: '/api/work/report',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      machine,
      tasks: [{ name: 'gaze', branch: 'feat/gaze', sessions: [] }],
    },
  });
  expect(res.statusCode).toBe(200);
}

/** The PC last reported `minutes` ago, its lane too. */
async function silent(user: typeof ALICE, machine: string, minutes: number) {
  const at = new Date(Date.now() - minutes * 60_000).toISOString();
  await db
    .update(agentReporters)
    .set({ reportedAt: at })
    .where(and(eq(agentReporters.userId, user.id), eq(agentReporters.machine, machine)));
  await db
    .update(agentSpans)
    .set({ fromAt: at, untilAt: at })
    .where(and(eq(agentSpans.userId, user.id), eq(agentSpans.machine, machine)));
}

async function forget(as: typeof ALICE, roles: string[], payload: unknown, origin = ORIGIN) {
  const cookie = await createSession(db, as, new Date(), roles);
  return app.inject({
    method: 'POST',
    url: '/api/work/machines/forget',
    headers: { origin },
    cookies: { [SESSION_COOKIE]: cookie },
    payload: payload as Record<string, unknown>,
  });
}

/** What the Hub still holds of a person's PC: its row, its tasks, its lane's spans. */
async function held(user: typeof ALICE, machine: string) {
  const pc = (t: typeof agentReporters | typeof agentTasks | typeof agentSpans) =>
    and(eq(t.userId, user.id), eq(t.machine, machine));
  const [r, t, s] = await Promise.all([
    db.select().from(agentReporters).where(pc(agentReporters)),
    db.select().from(agentTasks).where(pc(agentTasks)),
    db.select().from(agentSpans).where(pc(agentSpans)),
  ]);
  return { reporters: r.length, tasks: t.length, spans: s.length };
}

describe('POST /api/work/machines/forget', () => {
  it('forgets your own offline PC with its tasks and lane, and leaves the same name on someone else', async () => {
    await report(ALICE, 'desk');
    await report(BO, 'desk');
    await silent(ALICE, 'desk', 21);
    await silent(BO, 'desk', 21);

    const res = await forget(ALICE, ['dev'], { machine: 'desk' });
    expect(res.statusCode).toBe(204);
    expect(await held(ALICE, 'desk')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
    expect(await held(BO, 'desk')).toEqual({ reporters: 1, tasks: 1, spans: 1 });

    // Gone from the Agents page too, and only once: a second time finds nothing.
    const cookie = await createSession(db, ALICE, new Date(), ['dev']);
    const lanes = (
      await app.inject({ url: '/api/agents/lanes', cookies: { [SESSION_COOKIE]: cookie } })
    ).json() as LanesModel;
    expect(lanes.people.map((p) => p.login)).toEqual(['Bo']);
    expect(lanes.forgetsAll).toBe(false);
    expect(lanes.offlineMs).toBe(20 * 60_000);
    expect((await forget(ALICE, ['dev'], { machine: 'desk' })).statusCode).toBe(404);
  });

  it('keeps a PC still reporting: it would come back at its next report', async () => {
    await report(ALICE, 'desk');
    await silent(ALICE, 'desk', 19);
    const res = await forget(ALICE, ['dev'], { machine: 'desk' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/still reporting/);
    expect(await held(ALICE, 'desk')).toEqual({ reporters: 1, tasks: 1, spans: 1 });
  });

  it("someone else's PC: a maintainer's or a planner's to forget, not a dev's", async () => {
    await report(BO, 'bo-pc');
    await report(BO, 'bo-laptop');
    await silent(BO, 'bo-pc', 60);
    await silent(BO, 'bo-laptop', 60);

    const dev = await forget(ALICE, ['dev'], { machine: 'bo-pc', login: 'bo' });
    expect(dev.statusCode).toBe(403);
    expect(await held(BO, 'bo-pc')).toEqual({ reporters: 1, tasks: 1, spans: 1 });

    // The login in any case, as GitHub's are.
    expect((await forget(ALICE, ['dev', 'maintainer'], { machine: 'bo-pc', login: 'bo' })).statusCode).toBe(204);
    expect(await held(BO, 'bo-pc')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
    expect((await forget(ALICE, ['planner'], { machine: 'bo-laptop', login: 'Bo' })).statusCode).toBe(204);
    expect(await held(BO, 'bo-laptop')).toEqual({ reporters: 0, tasks: 0, spans: 0 });

    expect((await forget(ALICE, ['planner'], { machine: 'x', login: 'nobody' })).statusCode).toBe(404);
    const cookie = await createSession(db, ALICE, new Date(), ['dev', 'maintainer']);
    const lanes = (
      await app.inject({ url: '/api/agents/lanes', cookies: { [SESSION_COOKIE]: cookie } })
    ).json() as LanesModel;
    expect(lanes.forgetsAll).toBe(true);
  });

  it('finds the PC of either account when two share a login: one renamed, its old name taken since', async () => {
    // Bo renamed their account and hasn't signed in since: their row keeps the login a newcomer now has.
    const OLD_BO = { id: 103, login: 'bo', name: null, avatarUrl: null };
    await report(BO, 'new-pc');
    await report(OLD_BO, 'old-pc');
    await silent(BO, 'new-pc', 60);
    await silent(OLD_BO, 'old-pc', 60);

    expect((await forget(ALICE, ['planner'], { machine: 'old-pc', login: 'bo' })).statusCode).toBe(204);
    expect(await held(OLD_BO, 'old-pc')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
    expect((await forget(ALICE, ['planner'], { machine: 'new-pc', login: 'bo' })).statusCode).toBe(204);
    expect(await held(BO, 'new-pc')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
    // A PC neither of them holds is still unknown.
    expect((await forget(ALICE, ['planner'], { machine: 'no-pc', login: 'bo' })).statusCode).toBe(404);
  });

  it('refuses the PC whole when one of two accounts sharing the login still reports it', async () => {
    const OLD_BO = { id: 103, login: 'bo', name: null, avatarUrl: null };
    await report(BO, 'desk');
    await report(OLD_BO, 'desk');
    await silent(OLD_BO, 'desk', 60);

    // One lane on the Agents page, still reporting: nothing of either account goes.
    const res = await forget(ALICE, ['planner'], { machine: 'desk', login: 'bo' });
    expect(res.statusCode).toBe(409);
    expect(await held(OLD_BO, 'desk')).toEqual({ reporters: 1, tasks: 1, spans: 1 });
    expect(await held(BO, 'desk')).toEqual({ reporters: 1, tasks: 1, spans: 1 });
  });

  it("a planner forgets another account's PC under their own login; a dev, their own account's alone", async () => {
    const OLD_ALICE = { id: 104, login: 'Alice', name: null, avatarUrl: null };
    await report(OLD_ALICE, 'spare');
    await silent(OLD_ALICE, 'spare', 60);

    expect((await forget(ALICE, ['dev'], { machine: 'spare' })).statusCode).toBe(404);
    expect(await held(OLD_ALICE, 'spare')).toEqual({ reporters: 1, tasks: 1, spans: 1 });
    expect((await forget(ALICE, ['planner'], { machine: 'spare' })).statusCode).toBe(204);
    expect(await held(OLD_ALICE, 'spare')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
  });

  it('forgets a PC that has only its lane left, or its row but no lane; your own login in any case', async () => {
    await report(ALICE, 'old');
    await report(ALICE, 'gone');
    await silent(ALICE, 'old', 60);
    await silent(ALICE, 'gone', 60);
    await db.delete(agentReporters).where(and(eq(agentReporters.userId, ALICE.id), eq(agentReporters.machine, 'old')));
    await db.delete(agentSpans).where(and(eq(agentSpans.userId, ALICE.id), eq(agentSpans.machine, 'gone')));

    expect((await forget(ALICE, ['dev'], { machine: 'old', login: 'ALICE' })).statusCode).toBe(204);
    expect(await held(ALICE, 'old')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
    expect((await forget(ALICE, ['dev'], { machine: 'gone' })).statusCode).toBe(204);
    expect(await held(ALICE, 'gone')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
  });

  it("keeps a sample newer than the PC's silence: a report landing during a forget", async () => {
    await report(ALICE, 'desk');
    await silent(ALICE, 'desk', 60);
    // Its row already gone, and a fresh span from a report in flight.
    await db.delete(agentReporters).where(and(eq(agentReporters.userId, ALICE.id), eq(agentReporters.machine, 'desk')));
    const at = new Date().toISOString();
    await db.insert(agentSpans).values({ userId: ALICE.id, machine: 'desk', state: 'none', fromAt: at, untilAt: at });
    expect((await forget(ALICE, ['dev'], { machine: 'desk' })).statusCode).toBe(204);
    expect(await held(ALICE, 'desk')).toEqual({ reporters: 0, tasks: 0, spans: 1 });
  });

  it('takes every span of a PC whose row it deletes, one after its last report (a clock gone back) included', async () => {
    await report(ALICE, 'desk');
    await silent(ALICE, 'desk', 60);
    const later = new Date(Date.now() - 5 * 60_000).toISOString();
    await db
      .insert(agentSpans)
      .values({ userId: ALICE.id, machine: 'desk', state: 'none', fromAt: later, untilAt: later });
    expect((await forget(ALICE, ['dev'], { machine: 'desk' })).statusCode).toBe(204);
    expect(await held(ALICE, 'desk')).toEqual({ reporters: 0, tasks: 0, spans: 0 });
  });

  it('refuses a page elsewhere, no session and a body with no PC', async () => {
    await report(ALICE, 'desk');
    await silent(ALICE, 'desk', 60);
    expect((await forget(ALICE, ['dev'], { machine: 'desk' }, 'https://elsewhere.example')).statusCode).toBe(403);
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/work/machines/forget',
      headers: { origin: ORIGIN },
      payload: { machine: 'desk' },
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await forget(ALICE, ['dev'], {})).statusCode).toBe(400);
    expect((await forget(ALICE, ['dev'], { machine: 'desk', login: 'not a login' })).statusCode).toBe(400);
    expect(await held(ALICE, 'desk')).toEqual({ reporters: 1, tasks: 1, spans: 1 });
  });
});
