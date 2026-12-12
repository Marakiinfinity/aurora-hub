import { createPublicKey, verify } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { agentReporters, pushSubscriptions, users } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { dueWaits, Pusher } from '../../src/push/pusher.js';
import { addDevice, MAX_DEVICES } from '../../src/push/routes.js';
import { allowedEndpoint, loadVapid, type Vapid, vapidHeader } from '../../src/push/vapid.js';
import type { Snapshot } from '../../src/widgets/model.js';
import type { MyWork } from '../../src/widgets/my-work.js';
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
    await createSession(db, { id, login, name: null, avatarUrl: null }, NOW, ['dev']);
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

  it('pushes once when an item enters Act now for a reason they picked, on each device, and again only when it comes back anew', async () => {
    await subscribe('alice', 101);
    await db.insert(pushSubscriptions).values({ userId: 101, endpoint: `${FCM}-laptop` });
    await subscribe('bob', 102, `${FCM}-bob`);
    await db
      .update(users)
      .set({ pushReasons: ['ci-failed'] })
      .where(eq(users.githubId, 101));
    const { f, calls } = fakeFetch();
    let clock = NOW;
    let items: { key: string; stage: string; reason: string; since: string }[] = [
      // Red before she chose the reason: not news.
      { key: 'pr-1', stage: 'act', reason: 'ci-failed', since: '2026-11-26T11:00:00Z' },
    ];
    const asked: string[] = [];
    const workOf = async (v: { login: string }) => {
      asked.push(v.login);
      return { items } as unknown as MyWork;
    };
    const pusher = new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => clock, workOf });
    await pusher.onSnapshot(snap([]));
    expect(calls).toHaveLength(0);
    // Bob chose nothing but sessions: his work isn't even built.
    expect(asked).toEqual(['alice']);

    // A conflict (not her reason) arrives: nothing. Then her PR #2 goes red: on both her devices.
    items = [...items, { key: 'pr-2', stage: 'act', reason: 'conflict', since: '2026-11-26T11:30:00Z' }];
    await pusher.onSnapshot(snap([]));
    expect(calls).toHaveLength(0);
    items = [...items, { key: 'pr-3', stage: 'act', reason: 'ci-failed', since: '2026-11-26T11:45:00Z' }];
    await pusher.onSnapshot(snap([]));
    expect(calls.map((c) => c.url).sort()).toEqual([FCM, `${FCM}-laptop`]);

    // Still red the next days, the Hub down for three of them: never announced again.
    for (const days of [1, 4]) {
      clock = new Date(NOW.getTime() + days * 86_400_000);
      await pusher.onSnapshot(snap([]));
    }
    expect(calls).toHaveLength(2);
    // Fixed, then red again after a new commit: news again.
    items = items.map((i) => (i.key === 'pr-3' ? { ...i, since: '2026-11-30T13:00:00Z' } : i));
    await pusher.onSnapshot(snap([]));
    expect(calls).toHaveLength(4);
  });

  it('tells nothing when the work cannot be built, and tries again next time', async () => {
    await subscribe('alice', 101);
    await db
      .update(users)
      .set({ pushReasons: ['session', 'ci-failed'] })
      .where(eq(users.githubId, 101));
    const { f, calls } = fakeFetch();
    const workOf = async () => {
      throw new Error('no snapshot');
    };
    await new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => NOW, workOf }).onSnapshot(
      snap([row('alice', 'waiting', ago(10))]),
    );
    // The wait still counts.
    expect(calls).toHaveLength(1);
  });

  it('leaves out waiting sessions for someone who turned them off', async () => {
    await subscribe('alice', 101);
    await db.update(users).set({ pushReasons: [] }).where(eq(users.githubId, 101));
    const { f, calls } = fakeFetch();
    await new Pusher({ db, vapid, publicUrl: PUBLIC, fetch: f, now: () => NOW }).onSnapshot(
      snap([row('alice', 'waiting', ago(10))]),
    );
    expect(calls).toHaveLength(0);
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
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
        isMember: async () => ({ state: 'active', roles: ['dev'] }),
        now: () => NOW,
      },
    });
    cookie = `${SESSION_COOKIE}=${await createSession(db, ALICE, NOW, ['dev'])}`;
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
    expect(added.filter((a) => a === 'added')).toHaveLength(MAX_DEVICES);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(MAX_DEVICES);
  });

  it("refuse a device past the limit, take one again that is on, and never move someone else's", async () => {
    for (let i = 0; i < MAX_DEVICES; i++) expect(await addDevice(db, ALICE.id, `${FCM}-${i}`)).toBe('added');
    const subscribe = (endpoint: string, as = cookie) =>
      app.inject({
        method: 'POST',
        url: '/api/push/subscribe',
        headers: { cookie: as, ...page },
        payload: { endpoint },
      });
    const full = await subscribe(`${FCM}-one-too-many`);
    expect(full.statusCode).toBe(409);
    expect(full.json().code).toBe('limit');
    expect((await subscribe(`${FCM}-0`)).statusCode).toBe(204); // already hers: fine at the limit

    // Bob's device: Alice (with room) knowing its address is not enough to make it hers.
    const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
    await createSession(db, BOB, NOW, ['dev']);
    expect(await addDevice(db, BOB.id, `${FCM}-bobs`)).toBe('added');
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, `${FCM}-9`));
    const taken = await subscribe(`${FCM}-bobs`);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('taken');
    // Nor another spelling of it.
    const variant = `${FCM.replace('fcm.googleapis.com', 'FCM.GoogleAPIs.com')}-bobs#again`;
    expect((await subscribe(variant)).json().code).toBe('taken');
    const [bobs] = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, `${FCM}-bobs`));
    expect(bobs?.userId).toBe(BOB.id);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(MAX_DEVICES); // nothing added for Alice
    // The same browser, signed in as Alice, makes a fresh subscription instead: a new address, hers.
    expect((await subscribe(`${FCM}-fresh`)).statusCode).toBe(204);
  });

  it("answer the limit before someone else's endpoint, so the page doesn't end it for nothing", async () => {
    const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
    await createSession(db, BOB, NOW, ['dev']);
    for (let i = 0; i < MAX_DEVICES; i++) await addDevice(db, ALICE.id, `${FCM}-${i}`);
    await addDevice(db, BOB.id, `${FCM}-bobs`);
    expect(await addDevice(db, ALICE.id, `${FCM}-bobs`)).toBe('limit');
  });

  // PGlite runs transactions one at a time: the second finds the first's row
  // and answers `taken` before its insert. On Postgres, the insert's
  // ON CONFLICT DO NOTHING gives the same answer when both pass that check.
  it('give a new endpoint asked for by two people at once to one of them', async () => {
    const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
    await createSession(db, BOB, NOW, ['dev']);
    const both = await Promise.all([addDevice(db, ALICE.id, `${FCM}-race`), addDevice(db, BOB.id, `${FCM}-race`)]);
    expect(both.sort()).toEqual(['added', 'taken']);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
  });

  it('tell the service worker what is waiting, without a session nothing', async () => {
    expect((await app.inject({ url: '/api/push/waiting' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/push/waiting', headers: { cookie } })).json()).toEqual({
      items: [],
      act: [],
    });
  });

  it("give a waiting session its Remote Control link, for its owner's notification to open", async () => {
    const BOB = { id: 202, login: 'bob', name: null, avatarUrl: null };
    await createSession(db, BOB, NOW, ['dev']);
    const at = NOW.toISOString();
    const waiting = (id: string, remote?: string) => ({
      id,
      state: 'waiting' as const,
      waitingFor: 'question' as const,
      startedAt: at,
      lastAt: at,
      ...(remote ? { remote } : {}),
    });
    await db.insert(agentReporters).values([
      {
        userId: ALICE.id,
        machine: 'desk',
        sessions: [waiting('aaaa', 'session_01alice'), waiting('bbbb')],
        firstSeenAt: at,
        reportedAt: at,
      },
      { userId: BOB.id, machine: 'pc', sessions: [waiting('cccc', 'session_01bob')], firstSeenAt: at, reportedAt: at },
    ]);
    const { items } = (await app.inject({ url: '/api/push/waiting', headers: { cookie } })).json() as {
      items: { id: string; url: string | null }[];
    };
    expect(items.map((i) => [i.id, i.url]).sort()).toEqual([
      ['aaaa', 'https://claude.ai/code/session_01alice'],
      ['bbbb', null],
    ]);
  });

  it('keep what each person is told of: a waiting session until they choose, from the page only', async () => {
    const get = async () => (await app.inject({ url: '/api/push/reasons', headers: { cookie } })).json();
    expect((await get()).reasons).toEqual(['session']);
    expect((await get()).choices.map((c: { id: string }) => c.id)).toEqual([
      'session',
      'ci-failed',
      'changes-asked',
      'conflict',
      'to-test',
      'qa-failed',
      'decision',
      'collision',
    ]);
    const put = (reasons: unknown, headers: Record<string, string> = page) =>
      app.inject({ method: 'PUT', url: '/api/push/reasons', headers: { cookie, ...headers }, payload: { reasons } });
    expect((await put(['decision', 'session'])).statusCode).toBe(204);
    expect((await get()).reasons).toEqual(['session', 'decision']);
    expect((await put([])).statusCode).toBe(204);
    expect((await get()).reasons).toEqual([]);
    expect((await put(['everything'])).statusCode).toBe(400);
    expect((await put('session')).statusCode).toBe(400);
    expect((await put(['session'], {})).statusCode).toBe(403);
    expect((await get()).reasons).toEqual([]);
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

  it('tell what each waits for and its PR, null from an older reporter', () => {
    const r = row('bob', 'waiting', ago(2));
    const s = r.task?.sessions?.[0];
    if (!r.task || !s) throw new Error('fixture');
    r.task.sessions = [{ ...s, waitingFor: 'permission', pr: 12 }];
    expect(waitingSessions([r, row('alice', 'waiting', ago(3))]).map((w) => [w.login, w.waitingFor, w.pr])).toEqual([
      ['alice', null, null],
      ['bob', 'permission', 12],
    ]);
  });
});
