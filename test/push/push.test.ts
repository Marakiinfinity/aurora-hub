import { createPublicKey, verify } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { pushSubscriptions } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { dueWaits, Pusher } from '../../src/push/pusher.js';
import { addDevice, MAX_DEVICES } from '../../src/push/routes.js';
import { allowedEndpoint, loadVapid, type Vapid, vapidHeader } from '../../src/push/vapid.js';
import type { Snapshot } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';
import { waitingSessions } from '../../src/widgets/work.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';
const NOW = new Date('2026-11-26T12:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

let db: Db;
let close: () => Promise<void>;
let vapid: Vapid;
beforeEach(async () => {
  ({ db, close } = await testDb());
  vapid = await loadVapid(db);
});
afterEach(async () => close());

const row = (login: string, state: 'waiting' | 'working', since: string, reportedAt = ago(0.5)): SnapshotAgentRow => ({
  login,
  machine: 'desk',
  reportedAt,
  sessions: [],
  task: {
    name: 'gaze',
    branch: 'feat/gaze',
    lastCommitAt: null,
    lastCommit: null,
    lastChangeAt: null,
    agentAt: null,
    changedFiles: 0,
    ahead: 0,
    firstSeenAt: ago(60),
    sessions: [{ id: 'aaaa1111', state, startedAt: ago(30), lastAt: since }],
  },
});
const snap = (agents: SnapshotAgentRow[]): Snapshot => ({
  ...EMPTY_PHASE2,
  prs: [],
  issues: [],
  computedAt: NOW.toISOString(),
  agents,
  staleDays: 7,
});

describe('VAPID', () => {
  it('keeps one key pair, and signs a header the push service can check', async () => {
    expect((await loadVapid(db)).publicKey).toBe(vapid.publicKey);
    const header = vapidHeader(vapid, FCM, PUBLIC, NOW);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(m).not.toBeNull();
    const [, head, body, sig, k] = m as unknown as string[];
    expect(k).toBe(vapid.publicKey);
    expect(JSON.parse(Buffer.from(body as string, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: NOW.getTime() / 1000 + 12 * 3600,
      sub: PUBLIC,
    });
    const raw = Buffer.from(vapid.publicKey, 'base64url');
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig as string, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('only takes the browsers own push services', () => {
    for (const ok of [
      FCM,
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
      'https://web.push.apple.com/QGx',
    ])
      expect(allowedEndpoint(ok), ok).toBe(true);
    for (const bad of [
      'http://fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://evil.example/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://169.254.169.254/',
      42,
    ])
      expect(allowedEndpoint(bad), String(bad)).toBe(false);
  });
});

describe('the pusher', () => {
  async function subscribe(login: string, id: number, endpoint = FCM) {
    await createSession(db, { id, login, name: null, avatarUrl: null }, NOW);
    await db.insert(pushSubscriptions).values({ userId: id, endpoint });
  }
  function fakeFetch(status = 201) {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response(null, { status });
    }) as unknown as typeof fetch;
    return { f, calls };
  }

  it('pushes once a wait passes 3 minutes, once per wait', async () => {
    await subscribe('alice', 101);
    const { f, calls } = fakeFetch();
    let clock = NOW;
    const pusher = new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => clock });
    await pusher.onSnapshot(snap([row('alice', 'waiting', ago(2))]));
    expect(calls).toHaveLength(0);
    await pusher.onSnapshot(snap([row('alice', 'waiting', ago(4))]));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(FCM);
    expect(calls[0]?.headers).toMatchObject({ ttl: '3600', urgency: 'high', 'content-length': '0' });
    expect(calls[0]?.headers.authorization).toMatch(/^vapid t=/);
    clock = new Date(NOW.getTime() + 60_000);
    await pusher.onSnapshot(snap([row('alice', 'waiting', ago(4))]));
    expect(calls).toHaveLength(1);
    // A new wait of the same session is announced again.
    await pusher.onSnapshot(snap([row('alice', 'waiting', ago(3.5))]));
    expect(calls).toHaveLength(2);
  });

  it("doesn't push for a working session, an offline reporter, or someone else's wait", async () => {
    await subscribe('alice', 101);
    const { f, calls } = fakeFetch();
    const pusher = new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => NOW });
    await pusher.onSnapshot(
      snap([
        row('alice', 'working', ago(10)),
        row('bob', 'waiting', ago(10)),
        { ...row('alice', 'waiting', ago(10)), machine: 'laptop', reportedAt: ago(30) },
      ]),
    );
    expect(calls).toHaveLength(0);
    expect(dueWaits(waitingSessions([row('bob', 'waiting', ago(10))]), NOW)).toHaveLength(1);
  });

  it('forgets a device the browser dropped (410)', async () => {
    await subscribe('alice', 101);
    const { f } = fakeFetch(410);
    await new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => NOW }).onSnapshot(
      snap([row('alice', 'waiting', ago(5))]),
    );
    expect(await db.select().from(pushSubscriptions)).toEqual([]);
  });
});

describe('the push routes', () => {
  let app: FastifyInstance;
  let cookie: string;
  let tested: number[];
  beforeEach(async () => {
    tested = [];
    app = await buildServer({
      db,
      webhookSecret: 'x',
      push: {
        vapid,
        test: async (id) => {
          tested.push(id);
          return 1;
        },
      },
      auth: {
        publicUrl: PUBLIC,
        org: 'Aurora-Viewer',
        team: 'Devs',
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
        isMember: async () => 'active',
        now: () => NOW,
      },
    });
    cookie = `${SESSION_COOKIE}=${await createSession(db, ALICE, NOW)}`;
  });
  afterEach(async () => app.close());
  const page = { origin: PUBLIC };

  it('turn a device on and off, from the page only', async () => {
    expect((await app.inject({ url: '/api/push/key', headers: { cookie } })).json()).toEqual({
      publicKey: vapid.publicKey,
    });
    const on = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie, ...page },
      payload: { endpoint: FCM },
    });
    expect(on.statusCode).toBe(204);
    expect((await app.inject({ url: '/api/push/status', headers: { cookie } })).json().devices).toBe(1);
    const elsewhere = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie, origin: 'https://evil.example' },
      payload: { endpoint: FCM },
    });
    expect(elsewhere.statusCode).toBe(403);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie, ...page },
      payload: { endpoint: 'https://evil.example/x' },
    });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/push/test', headers: { cookie, ...page } })).json()).toEqual({
      devices: 1,
    });
    expect(tested).toEqual([101]);
    await app.inject({
      method: 'DELETE',
      url: '/api/push/subscribe',
      headers: { cookie, ...page },
      payload: { endpoint: FCM },
    });
    expect(await db.select().from(pushSubscriptions)).toEqual([]);
  });

  // As for tokens: PGlite runs transactions one at a time, so the advisory
  // lock itself isn't tested here, only the one transaction.
  it('stop at the device limit when many devices turn on at once', async () => {
    const added = await Promise.all(
      Array.from({ length: MAX_DEVICES + 3 }, (_, i) => addDevice(db, ALICE.id, `${FCM}-${i}`)),
    );
    expect(added.filter(Boolean)).toHaveLength(MAX_DEVICES);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(MAX_DEVICES);
  });

  it('refuse a device past the limit, take one again that is on, and move one from someone else', async () => {
    for (let i = 0; i < MAX_DEVICES; i++) expect(await addDevice(db, ALICE.id, `${FCM}-${i}`)).toBe(true);
    const subscribe = (endpoint: string, as = cookie) =>
      app.inject({
        method: 'POST',
        url: '/api/push/subscribe',
        headers: { cookie: as, ...page },
        payload: { endpoint },
      });
    expect((await subscribe(`${FCM}-one-too-many`)).statusCode).toBe(409);
    expect((await subscribe(`${FCM}-0`)).statusCode).toBe(204); // already hers: fine at the limit

    // A browser Bob used before, now signed in as Alice (with room): it's hers.
    const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
    await createSession(db, BOB, NOW);
    await addDevice(db, BOB.id, `${FCM}-shared`);
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, `${FCM}-9`));
    expect((await subscribe(`${FCM}-shared`)).statusCode).toBe(204);
    const [shared] = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, `${FCM}-shared`));
    expect(shared?.userId).toBe(ALICE.id);
  });

  it('tell the service worker what is waiting, without a session nothing', async () => {
    expect((await app.inject({ url: '/api/push/waiting' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/push/waiting', headers: { cookie } })).json()).toEqual({ items: [] });
  });
});

describe('waiting sessions', () => {
  it('lists every waiting session, the longest first', () => {
    const list = waitingSessions([
      row('bob', 'waiting', ago(2)),
      row('alice', 'waiting', ago(9)),
      row('carol', 'working', ago(20)),
    ]);
    expect(list.map((w) => [w.login, w.task])).toEqual([
      ['alice', 'gaze'],
      ['bob', 'gaze'],
    ]);
  });
});
