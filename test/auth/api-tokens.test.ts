import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanName, createApiToken, looksLikeToken, MAX_TOKENS_PER_USER } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession, hashToken } from '../../src/auth/sessions.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { apiTokens, pushSubscriptions, sessions } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const ALICE = { id: 101, login: 'alice', name: 'Alice', avatarUrl: null };
const BOB = { id: 102, login: 'bob', name: null, avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let clock: Date;
let team: Record<string, Membership['state'] | 'throw'>;
let aliceCookie: string;
let bobCookie: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  clock = new Date('2026-11-23T10:00:00Z');
  team = { alice: 'active', bob: 'active' };
  app = await buildServer({
    db,
    webhookSecret: 'x',
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async (login) => {
        const m = team[login] ?? 'none';
        if (m === 'throw') throw new Error('GitHub is down');
        return m === 'active' ? { state: 'active', roles: ['dev'] } : { state: m };
      },
      now: () => clock,
    },
  });
  aliceCookie = `${SESSION_COOKIE}=${await createSession(db, ALICE, clock, ['dev'])}`;
  bobCookie = `${SESSION_COOKIE}=${await createSession(db, BOB, clock, ['dev'])}`;
});
afterEach(async () => {
  await app.close();
  await close();
});

const fromPage = (cookie: string) => ({ cookie, origin: PUBLIC });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function create(cookie: string, name: unknown = 'aurora-tools panel') {
  return app.inject({ method: 'POST', url: '/api/tokens', headers: fromPage(cookie), payload: { name } });
}

describe('personal API tokens', () => {
  it('are created from the page, shown once, and stored only as a hash', async () => {
    const res = await create(aliceCookie);
    expect(res.statusCode).toBe(201);
    const made = res.json();
    expect(looksLikeToken(made.token)).toBe(true);
    expect(made).toMatchObject({ name: 'aurora-tools panel', prefix: made.token.slice(0, 12), lastUsedAt: null });

    const [row] = await db.select().from(apiTokens);
    expect(row?.tokenHash).toBe(hashToken(made.token));
    expect(JSON.stringify(row)).not.toContain(made.token);

    expect(made.createdAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    const list = await app.inject({ url: '/api/tokens', headers: { cookie: aliceCookie } });
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json()).toEqual([
      {
        id: made.id,
        name: 'aurora-tools panel',
        scope: 'read',
        prefix: made.prefix,
        createdAt: made.createdAt,
        lastUsedAt: null,
      },
    ]);
  });

  it('read the API as their owner, and record when they were last used', async () => {
    const { token } = (await create(aliceCookie)).json();
    const me = await app.inject({ url: '/api/me', headers: bearer(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().login).toBe('alice');
    const [row] = await db.select().from(apiTokens);
    expect(Date.parse(row?.lastUsedAt ?? '')).toBe(clock.getTime());

    // Within a minute: no write.
    const first = clock;
    clock = new Date(first.getTime() + 30_000);
    await app.inject({ url: '/api/me', headers: bearer(token) });
    expect(Date.parse((await db.select().from(apiTokens))[0]?.lastUsedAt ?? '')).toBe(first.getTime());
  });

  it('refuse an unknown, malformed or revoked token, with no fallback to a cookie', async () => {
    const { id, token } = (await create(aliceCookie)).json();
    for (const t of ['hub_nope', `${token}x`, `ghp_${token.slice(4)}`]) {
      const res = await app.inject({ url: '/api/me', headers: { ...bearer(t), cookie: aliceCookie } });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
    }
    const del = await app.inject({ method: 'DELETE', url: `/api/tokens/${id}`, headers: fromPage(aliceCookie) });
    expect(del.statusCode).toBe(204);
    expect((await app.inject({ url: '/api/me', headers: bearer(token) })).statusCode).toBe(401);
  });

  it("can't manage tokens or open the page: a leaked token mints nothing", async () => {
    const { id, token } = (await create(aliceCookie)).json();
    const list = await app.inject({ url: '/api/tokens', headers: bearer(token) });
    expect(list.statusCode).toBe(403);
    const mint = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { ...bearer(token), origin: PUBLIC },
      payload: { name: 'more' },
    });
    expect(mint.statusCode).toBe(403);
    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${id}`,
      headers: { ...bearer(token), origin: PUBLIC },
    });
    expect(revoke.statusCode).toBe(403);
    const page = await app.inject({ url: '/', headers: bearer(token) });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('/signin');
  });

  it('refuse changes from another origin', async () => {
    for (const origin of [undefined, 'https://evil.example', 'https://hub.example.test.evil.example']) {
      const headers = origin ? { cookie: aliceCookie, origin } : { cookie: aliceCookie };
      const res = await app.inject({ method: 'POST', url: '/api/tokens', headers, payload: { name: 'x' } });
      expect(res.statusCode).toBe(403);
    }
    expect(await db.select().from(apiTokens)).toEqual([]);
  });

  it("are each user's own: one can't list or revoke another's", async () => {
    const { id, token } = (await create(aliceCookie)).json();
    expect((await app.inject({ url: '/api/tokens', headers: { cookie: bobCookie } })).json()).toEqual([]);
    const del = await app.inject({ method: 'DELETE', url: `/api/tokens/${id}`, headers: fromPage(bobCookie) });
    expect(del.statusCode).toBe(404);
    expect((await app.inject({ url: '/api/me', headers: bearer(token) })).statusCode).toBe(200);
  });

  it('need a sensible name, and stop at the limit', async () => {
    for (const bad of ['', '   ', 'x'.repeat(61), 'a\nb', 42, null])
      expect((await create(aliceCookie, bad)).statusCode).toBe(400);
    for (let i = 0; i < MAX_TOKENS_PER_USER; i++) expect((await create(aliceCookie, `t${i}`)).statusCode).toBe(201);
    expect((await create(aliceCookie, 'one too many')).statusCode).toBe(409);
    expect((await create(bobCookie, 'bob has room')).statusCode).toBe(201);
  });

  // PGlite runs transactions one at a time, so this covers the count and the
  // insert sharing one transaction; the advisory lock that does the same on
  // Postgres (READ COMMITTED) isn't tested here.
  it('stop at the limit when many are asked for at once', async () => {
    const made = await Promise.all(
      Array.from({ length: MAX_TOKENS_PER_USER + 5 }, (_, i) => createApiToken(db, ALICE.id, `t${i}`, clock)),
    );
    expect(made.filter(Boolean)).toHaveLength(MAX_TOKENS_PER_USER);
    expect(await db.select().from(apiTokens)).toHaveLength(MAX_TOKENS_PER_USER);
  });

  it('stop working, with the sessions and the notifications, once their owner leaves the team', async () => {
    const { token } = (await create(aliceCookie)).json();
    await db.insert(pushSubscriptions).values([
      { userId: ALICE.id, endpoint: 'https://fcm.googleapis.com/fcm/send/alice' },
      { userId: BOB.id, endpoint: 'https://fcm.googleapis.com/fcm/send/bob' },
    ]);
    team.alice = 'none';
    clock = new Date(clock.getTime() + 61 * 60_000);
    const res = await app.inject({ url: '/api/me', headers: bearer(token) });
    expect(res.statusCode).toBe(403);
    expect(await db.select().from(apiTokens)).toEqual([]);
    expect(await db.select().from(sessions).where(eq(sessions.userId, ALICE.id))).toEqual([]);
    expect((await db.select().from(pushSubscriptions)).map((p) => p.userId)).toEqual([BOB.id]);
    // Bob is untouched.
    expect((await app.inject({ url: '/api/me', headers: { cookie: bobCookie } })).statusCode).toBe(200);
  });

  it('keep working through a GitHub outage at the recheck', async () => {
    const { token } = (await create(aliceCookie)).json();
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await app.inject({ url: '/api/me', headers: bearer(token) })).statusCode).toBe(200);
  });

  it('stop once GitHub has failed for an hour and last answered over a day ago, and work again once it answers', async () => {
    const { token } = (await create(aliceCookie)).json();
    const meWith = () => app.inject({ url: '/api/me', headers: bearer(token) });
    team.alice = 'throw';
    // Last answered a day ago, but this is the first failure: one error locks nobody out.
    clock = new Date(clock.getTime() + 25 * 60 * 60_000);
    expect((await meWith()).statusCode).toBe(200);
    clock = new Date(clock.getTime() + 61 * 60_000);
    const r = await meWith();
    expect(r.statusCode).toBe(503);
    expect(r.headers['retry-after']).toBe('300');
    expect(await db.select().from(apiTokens)).toHaveLength(1);
    team.alice = 'active';
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await meWith()).statusCode).toBe(200);
  });

  it("don't count someone else's old failure against a person back from days away", async () => {
    const meAs = (cookie: string) => app.inject({ url: '/api/me', headers: { cookie } });
    // Friday: Bob's recheck fails once, and nothing is answered after it.
    team.bob = 'throw';
    clock = new Date(clock.getTime() + 2 * 60 * 60_000);
    expect((await meAs(bobCookie)).statusCode).toBe(200);
    // Monday: Alice's first check in days hits one error.
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 3 * 24 * 60 * 60_000);
    expect((await meAs(aliceCookie)).statusCode).toBe(200);
  });

  it('made from a session in its grace period, keep the last answer GitHub gave that session', async () => {
    const confirmed = clock.toISOString();
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 23 * 60 * 60_000);
    const made = await create(aliceCookie);
    expect(made.statusCode).toBe(201);
    const [row] = await db.select().from(apiTokens);
    expect(Date.parse(row?.checkedAt ?? '')).toBe(Date.parse(confirmed));
    // So the token runs out of grace with the session (after its own hour of failures), not a day later.
    const meWith = () => app.inject({ url: '/api/me', headers: bearer(made.json().token) });
    clock = new Date(clock.getTime() + 2 * 60 * 60_000);
    expect((await meWith()).statusCode).toBe(200);
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await meWith()).statusCode).toBe(503);
  });
});

describe('token helpers', () => {
  it('tell a Hub token from anything else', () => {
    expect(looksLikeToken(`hub_${'a'.repeat(43)}`)).toBe(true);
    expect(looksLikeToken(`hub_${'a'.repeat(10)}`)).toBe(false);
    expect(looksLikeToken(`ghp_${'a'.repeat(43)}`)).toBe(false);
    expect(looksLikeToken(`hub_${'a'.repeat(42)}!`)).toBe(false);
  });
  it('clean a name', () => {
    expect(cleanName('  panel  ')).toBe('panel');
    expect(cleanName('del\u007f')).toBeNull();
    expect(cleanName('é'.repeat(60))).toBe('é'.repeat(60));
  });
});
