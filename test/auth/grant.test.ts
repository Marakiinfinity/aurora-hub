// Letting the Hub comment as you (src/auth/routes.ts, Settings): GitHub's
// authorize page from a session, back through the sign-in's callback, the
// tokens kept for the account signed in alone; Stop ends them on GitHub;
// someone who leaves the team loses theirs; /api/me says where it stands,
// and nothing is offered without a key.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import type { GitHubOAuth, GitHubUser, UserTokens } from '../../src/auth/github-oauth.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import { UserGrants, unseal } from '../../src/auth/user-grants.js';
import type { Db } from '../../src/db/client.js';
import { userGrants } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { testDb } from '../helpers/db.js';

const SECRET = 'a-session-secret-of-at-least-32-characters';
const PUBLIC = 'https://hub.example.test';
const KEY = randomBytes(32);
const CLEO: GitHubUser = { id: 50, login: 'Cleo', name: null, avatarUrl: null };
const DANA: GitHubUser = { id: 60, login: 'Dana', name: null, avatarUrl: null };
const TOKENS: UserTokens = {
  access: 'ghu_cleo',
  accessExpiresAt: '2030-01-01T00:00:00.000Z',
  refresh: 'ghr_cleo',
  refreshExpiresAt: '2030-06-01T00:00:00.000Z',
};

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
/** Who is on the team, as GitHub answers. */
let members: Set<string>;
let revoked: [string, string][];
let granted: string[];
/** GitHub's authorize page signs in whoever is signed in to GitHub: the code says who. */
const byCode: Record<string, GitHubUser> = { 'code-cleo': CLEO, 'code-dana': DANA };

const oauth: GitHubOAuth = {
  authorizeUrl: ({ state }) => `https://github.test/authorize?state=${state}`,
  userFromCode: async ({ code }) => byCode[code] as GitHubUser,
  grantFromCode: async ({ code }) => ({ user: byCode[code] as GitHubUser, tokens: TOKENS }),
  refresh: async () => TOKENS,
  revoke: async (token, what) => {
    revoked.push([token, what]);
  },
};

async function build(
  withKey = true,
  offered = true,
  signInLimit?: { max: number; timeWindow: number },
  trustProxy?: string[],
) {
  app = await buildServer({
    db,
    webhookSecret: 'x',
    trustProxy,
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Contributors'],
      sessionSecret: SECRET,
      oauth,
      isMember: async (login) => (members.has(login) ? { state: 'active', roles: ['contributor'] } : { state: 'none' }),
      grants: withKey ? new UserGrants(db, oauth as Required<GitHubOAuth>, KEY) : null,
      grantsOffered: offered,
      signInLimit,
      onGranted: async (u) => {
        granted.push(u.login);
      },
      // Every request checks membership with GitHub again.
      recheckMs: 0,
    },
  });
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  members = new Set(['Cleo', 'Dana']);
  revoked = [];
  granted = [];
  await build();
});
afterEach(async () => {
  await app.close();
  await close();
});

const cookieOf = (res: { headers: Record<string, unknown> }, name: string) => {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw as string] : [];
  const c = list.find((x: string) => x.startsWith(`${name}=`)) as string;
  return c.slice(c.indexOf('=') + 1, c.indexOf(';'));
};

/** Cleo's session. */
const session = () => createSession(db, CLEO, new Date(), ['contributor']);

/** Settings' Allow on GitHub: the page's own request, from the Hub's origin. */
const start = (token: string, origin = PUBLIC) =>
  app.inject({ method: 'POST', url: '/auth/grant', cookies: { [SESSION_COOKIE]: token }, headers: { origin } });

/** Allow on GitHub from Settings, coming back as `code`'s GitHub account. */
async function allow(token: string, code = 'code-cleo') {
  const go = await start(token);
  expect(go.statusCode).toBe(200);
  // The page goes there itself: a form's redirect would meet its `form-action 'self'`.
  const state = new URL(go.json().url).searchParams.get('state') as string;
  return app.inject({
    method: 'GET',
    url: `/auth/callback?code=${code}&state=${state}`,
    cookies: { [SESSION_COOKIE]: token, '__Host-hub_oauth': cookieOf(go, '__Host-hub_oauth') },
  });
}
const me = (token: string) =>
  app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: token } }).then((r) => r.json());

describe('letting the Hub comment as you', () => {
  it('keeps the tokens, sealed, for the account signed in, and leads back to Settings', async () => {
    const token = await session();
    expect((await me(token)).grant).toEqual({ given: null });
    const back = await allow(token);
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe('/?settings=github');
    const [row] = await db.select().from(userGrants);
    expect(row?.userId).toBe(CLEO.id);
    expect(unseal(KEY, CLEO.id, row?.access as string)).toBe('ghu_cleo');
    expect((await me(token)).grant).toEqual({
      given: { since: expect.any(String), renewBy: TOKENS.refreshExpiresAt },
    });
    // Their claims held on the Hub are tried again.
    expect(granted).toEqual(['Cleo']);
    // Its state is used once.
    expect(cookieOf(back, '__Host-hub_oauth')).toBe('');
  });

  it("refuses another GitHub account's authorization", async () => {
    const token = await session();
    const back = await allow(token, 'code-dana');
    expect(back.statusCode).toBe(403);
    expect(back.body).toContain('GitHub authorized <b>Dana</b>, but you are signed in here as <b>Cleo</b>');
    // The token the exchange made for Dana, ended at once.
    expect(revoked).toEqual([['ghu_cleo', 'token']]);
    expect(await db.select().from(userGrants)).toEqual([]);
    expect(granted).toEqual([]);
  });

  it("starts only from the Hub's page, with a session: never a link, another site or a token", async () => {
    const token = await session();
    // A link (GET) from anywhere starts nothing.
    const link = await app.inject({ method: 'GET', url: '/auth/grant', cookies: { [SESSION_COOKIE]: token } });
    expect(link.statusCode).toBe(404);
    expect((await start(token, 'https://elsewhere.example.test')).statusCode).toBe(403);
    const none = await app.inject({ method: 'POST', url: '/auth/grant', headers: { origin: PUBLIC } });
    expect(none.statusCode).toBe(401);
    const api = await createApiToken(db, CLEO.id, 'agent', new Date());
    const byToken = await app.inject({
      method: 'POST',
      url: '/auth/grant',
      headers: { origin: PUBLIC, authorization: `Bearer ${api?.token}` },
    });
    expect(byToken.statusCode).toBe(403);
    expect(await db.select().from(userGrants)).toEqual([]);
  });

  it('stops: forgotten here, the token ended on GitHub', async () => {
    const token = await session();
    await allow(token);
    const other = await app.inject({
      method: 'DELETE',
      url: '/api/me/grant',
      cookies: { [SESSION_COOKIE]: token },
      headers: { origin: 'https://elsewhere.example.test' },
    });
    expect(other.statusCode).toBe(403);
    const stop = await app.inject({
      method: 'DELETE',
      url: '/api/me/grant',
      cookies: { [SESSION_COOKIE]: token },
      headers: { origin: PUBLIC },
    });
    expect(stop.statusCode).toBe(200);
    expect(revoked).toEqual([['ghu_cleo', 'token']]);
    expect((await me(token)).grant).toEqual({ given: null });
  });

  it('ends with their membership: the whole authorization revoked on GitHub', async () => {
    const token = await session();
    await allow(token);
    members.delete('Cleo');
    expect((await app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: token } })).statusCode).toBe(
      403,
    );
    expect(revoked).toEqual([['ghu_cleo', 'grant']]);
    expect(await db.select().from(userGrants)).toEqual([]);
  });

  it('is not offered without a key', async () => {
    await app.close();
    await build(false);
    const token = await session();
    expect((await me(token)).grant).toBeNull();
    expect((await start(token)).statusCode).toBe(503);
  });

  it('with no write using it, is not offered, but one given before can still be stopped', async () => {
    await app.close();
    await build(true, false);
    const token = await session();
    expect((await me(token)).grant).toBeNull();
    expect((await start(token)).statusCode).toBe(503);
    await new UserGrants(db, oauth as Required<GitHubOAuth>, KEY).save(CLEO.id, TOKENS);
    expect((await me(token)).grant).toEqual({ given: expect.objectContaining({ renewBy: TOKENS.refreshExpiresAt }) });
    const stop = await app.inject({
      method: 'DELETE',
      url: '/api/me/grant',
      cookies: { [SESSION_COOKIE]: token },
      headers: { origin: PUBLIC },
    });
    expect(stop.statusCode).toBe(200);
    expect(revoked).toEqual([['ghu_cleo', 'token']]);
    expect((await me(token)).grant).toBeNull();
  });

  it('limits the starts of a sign-in or a grant per client address', async () => {
    await app.close();
    await build(true, true, { max: 2, timeWindow: 60_000 });
    const token = await session();
    const from = (ip: string) => ({ 'x-forwarded-for': ip });
    const login = (ip: string) => app.inject({ method: 'GET', url: '/auth/login', headers: from(ip) });
    expect((await login('203.0.113.1')).statusCode).toBe(302);
    expect((await login('203.0.113.1')).statusCode).toBe(302);
    const over = await login('203.0.113.1');
    expect(over.statusCode).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // Another address has its own.
    expect((await login('203.0.113.2')).statusCode).toBe(302);
    const grant = () =>
      app.inject({
        method: 'POST',
        url: '/auth/grant',
        cookies: { [SESSION_COOKIE]: token },
        headers: { origin: PUBLIC, ...from('203.0.113.3') },
      });
    expect((await grant()).statusCode).toBe(200);
    expect((await grant()).statusCode).toBe(200);
    expect((await grant()).statusCode).toBe(429);
  });

  // The proxy appends the address it saw to whatever X-Forwarded-For the client sent.
  const loginVia = (xff: string, remoteAddress?: string) =>
    app.inject({ method: 'GET', url: '/auth/login', headers: { 'x-forwarded-for': xff }, remoteAddress });

  it('by default, keys the limit on the address a private proxy appended, not on one the client wrote before it', async () => {
    await app.close();
    await build(true, true, { max: 2, timeWindow: 60_000 });
    // From the proxy on the private network (inject's 127.0.0.1, or 10.0.0.5).
    expect((await loginVia('198.51.100.1, 203.0.113.9')).statusCode).toBe(302);
    expect((await loginVia('198.51.100.2, 203.0.113.9', '10.0.0.5')).statusCode).toBe(302);
    // A third forged left-most entry, the same client: still its limit.
    expect((await loginVia('198.51.100.3, 203.0.113.9')).statusCode).toBe(429);
    expect((await loginVia('198.51.100.3, 203.0.113.10')).statusCode).toBe(302);
    // Straight from the internet: its own X-Forwarded-For is not believed.
    expect((await loginVia('203.0.113.30', '192.0.2.7')).statusCode).toBe(302);
    expect((await loginVia('203.0.113.31', '192.0.2.7')).statusCode).toBe(302);
    expect((await loginVia('203.0.113.32', '192.0.2.7')).statusCode).toBe(429);
  });

  it("with the proxy's address named, believes X-Forwarded-For only from it", async () => {
    await app.close();
    await build(true, true, { max: 2, timeWindow: 60_000 }, ['10.0.0.5']);
    // From the proxy: the address it appended.
    expect((await loginVia('198.51.100.1, 203.0.113.9', '10.0.0.5')).statusCode).toBe(302);
    expect((await loginVia('198.51.100.2, 203.0.113.9', '10.0.0.5')).statusCode).toBe(302);
    expect((await loginVia('203.0.113.9', '10.0.0.5')).statusCode).toBe(429);
    // Straight to the port, around the proxy: the header is ignored, the connection's address counts.
    expect((await loginVia('203.0.113.20', '192.0.2.7')).statusCode).toBe(302);
    expect((await loginVia('203.0.113.21', '192.0.2.7')).statusCode).toBe(302);
    expect((await loginVia('203.0.113.22', '192.0.2.7')).statusCode).toBe(429);
  });
});
