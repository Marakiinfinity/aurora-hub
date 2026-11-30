// The desktop app's read (src/work/act.ts, GET /api/work/act): the Act now
// count, and opaque ids for what the person's push reasons announce.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { users } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import type { MyWork } from '../../src/widgets/my-work.js';
import { WidgetService } from '../../src/widgets/service.js';
import { actAnswer } from '../../src/work/act.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const item = (key: string, reason: string, o: Partial<MyWork['items'][number]> = {}) =>
  ({ key, reason, stage: 'act', since: '2026-11-26T09:00:00Z', ...o }) as MyWork['items'][number];
const SECRET = 'a-secret';
const counts = { act: 3, next: 0, flight: 0, others: 0, parked: 0 };

describe("the tray's answer", () => {
  const work = {
    counts,
    items: [
      item('pr-43', 'ci-failed'),
      item('pr-46', 'conflict'),
      item('session-desk-1', 'session'),
      item('pr-50', 'ci-failed', { stage: 'others' }),
    ],
  };

  it('gives the count, and an id with its reason for each item the chosen reasons announce', () => {
    const a = actAnswer('alice', work, ['ci-failed', 'session'], SECRET);
    expect(a.act).toBe(3);
    expect(a.notices.map((n) => n.reason)).toEqual(['ci-failed']);
    // The reasons chosen, for the app to prime a new one; sessions are its own.
    expect(a.reasons).toEqual(['ci-failed']);
    // A waiting session is the app's own to announce; Up next is no notice.
    expect(actAnswer('alice', work, ['session'], SECRET).notices).toEqual([]);
  });

  it('names nothing: no key, title or number in what leaves the Hub; the same item, the same id', () => {
    const a = actAnswer('alice', work, ['ci-failed', 'conflict'], SECRET);
    expect(JSON.stringify(a)).not.toMatch(/pr-|#4|alice/);
    expect(a.notices[0]?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(actAnswer('alice', work, ['ci-failed', 'conflict'], SECRET).notices).toEqual(a.notices);
    // Back in Act now another time: another id, news again.
    const again = actAnswer(
      'alice',
      { counts, items: [item('pr-43', 'ci-failed', { since: '2026-11-27T00:00:00Z' })] },
      ['ci-failed'],
      SECRET,
    );
    expect(again.notices[0]?.id).not.toBe(a.notices[0]?.id);
    // Keyed: without the server's secret, the same item gives another id (it can't be worked out).
    expect(actAnswer('alice', work, ['ci-failed', 'conflict'], 'another').notices[0]?.id).not.toBe(a.notices[0]?.id);
  });
});

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const NOW = new Date('2026-11-27T12:00:00Z');
let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  // Her PR with red CI: in her Act now.
  await db.transaction((tx) =>
    storePrNode(tx, REPO.id, { ...pr(43, { rollup: 'FAILURE' }), author: { login: 'alice' } }, NOW.toISOString()),
  );
  await recomputePrStates(db, REPO.id, []);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [], planners: [] } });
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
      now: () => NOW,
    },
  });
  await widgets.refresh();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

describe('GET /api/work/act', () => {
  it('answers a report token: the badge count, and her red CI once she chose it', async () => {
    const cookie = await createSession(db, ALICE, NOW, ['dev']);
    const report = (await createApiToken(db, ALICE.id, 'desk', NOW, 'report'))?.token as string;
    const read = (await createApiToken(db, ALICE.id, 'script', NOW, 'read'))?.token as string;
    const get = (headers: Record<string, string>, cookies?: Record<string, string>) =>
      app.inject({ url: '/api/work/act', headers, cookies });

    const before = (await get({ authorization: `Bearer ${report}` })).json();
    const badge = (await app.inject({ url: '/api/widgets/me', cookies: { [SESSION_COOKIE]: cookie } })).json();
    expect(before.act).toBe(badge.counts.act);
    expect(before.act).toBeGreaterThan(0);
    // Never chose: a waiting session only, which the app announces itself.
    expect(before.notices).toEqual([]);

    await db
      .update(users)
      .set({ pushReasons: ['session', 'ci-failed'] })
      .where(eq(users.githubId, ALICE.id));
    const after = (await get({ authorization: `Bearer ${report}` })).json();
    expect(after.notices).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{16}$/), reason: 'ci-failed' }]);
    expect(after.reasons).toEqual(['ci-failed']);

    // A read token, a session: not this way in.
    expect((await get({ authorization: `Bearer ${read}` })).statusCode).toBe(403);
    expect((await get({}, { [SESSION_COOKIE]: cookie })).statusCode).toBe(401);
  });
});
