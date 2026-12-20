// OAuth sign-in for agents (src/auth/oauth.ts): the metadata an MCP client
// reads, registration, the Allow page, the code for tokens with PKCE, the
// hourly renewal, revocation, and what is refused.

import { createHash } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { type AddressInfo, createServer as createNetServer } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken, MAX_TOKENS_PER_USER } from '../../src/auth/api-tokens.js';
import {
  allowedRedirect,
  documentFetcher,
  fetchDocument,
  isPublicAddress,
  publicLookup,
  redirectMatches,
} from '../../src/auth/oauth-clients.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const ALICE = { id: 101, login: 'alice', name: 'Alice', avatarUrl: null };
const BACK = 'http://127.0.0.1:33418/callback';
const DOC_ID = 'https://agent.example.com/oauth/client.json';
const VERIFIER = 'a-code-verifier-of-at-least-forty-three-characters-long';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let clock: Date;
let team: Record<string, Membership['state']>;
let cookie: string;
let documents: Record<string, unknown>;
let fetched: string[];

beforeEach(async () => {
  ({ db, close } = await testDb());
  clock = new Date('2026-12-07T10:00:00Z');
  team = { alice: 'active' };
  documents = {};
  fetched = [];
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
        return m === 'active' ? { state: 'active', roles: ['dev'] } : { state: m };
      },
      now: () => clock,
      // The test signs in more often than a person would in a minute.
      signInLimit: { max: 1000, timeWindow: MINUTE },
      fetchClientDocument: async (url) => {
        fetched.push(url.href);
        if (!(url.href in documents)) throw new Error('answered 404');
        return documents[url.href];
      },
    },
  });
  cookie = `${SESSION_COOKIE}=${await createSession(db, ALICE, clock, ['dev'])}`;
});
afterEach(async () => {
  await app.close();
  await close();
});

const form = (fields: Record<string, string>) => ({
  'content-type': 'application/x-www-form-urlencoded',
  payload: new URLSearchParams(fields).toString(),
});

async function register(more: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/oauth/register',
    payload: { client_name: 'Claude Code (aurora-hub)', redirect_uris: [BACK], ...more },
  });
}

const authorizeQuery = (clientId: string, more: Record<string, string> = {}) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: BACK,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${PUBLIC}/mcp`,
    ...more,
  });

/** The person's answer on the Allow page: where the app is sent back. */
async function answer(clientId: string, decision: 'allow' | 'deny', more: Record<string, string> = {}) {
  const fields = Object.fromEntries(authorizeQuery(clientId, more));
  const { payload } = form({ ...fields, decision });
  const res = await app.inject({
    method: 'POST',
    url: '/oauth/authorize',
    headers: { cookie, origin: PUBLIC, 'content-type': 'application/x-www-form-urlencoded' },
    payload,
  });
  return res;
}

async function exchange(fields: Record<string, string>) {
  const { payload } = form(fields);
  return app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload,
  });
}

/** Registers, allows, and trades the code: the app's tokens. */
async function connect(redirect = BACK) {
  const clientId = (await register({ redirect_uris: [redirect] })).json().client_id as string;
  const res = await answer(clientId, 'allow', { redirect_uri: redirect });
  const code = new URL(res.headers.location as string).searchParams.get('code') as string;
  const tokens = await exchange({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirect,
    code_verifier: VERIFIER,
  });
  return { clientId, ...(tokens.json() as { access_token: string; refresh_token: string; expires_in: number }) };
}

const me = (token: string) => app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token}` } });

describe('what an MCP client reads first', () => {
  it('finds the authorization server from the protected resource, and how to sign in there', async () => {
    const pr = await app.inject({ url: '/.well-known/oauth-protected-resource/mcp' });
    expect(pr.statusCode).toBe(200);
    expect(pr.headers['access-control-allow-origin']).toBe('*');
    expect(pr.json()).toMatchObject({ resource: `${PUBLIC}/mcp`, authorization_servers: [PUBLIC] });
    expect((await app.inject({ url: '/.well-known/oauth-protected-resource' })).json()).toEqual(pr.json());

    const as = (await app.inject({ url: '/.well-known/oauth-authorization-server' })).json();
    expect(as).toMatchObject({
      issuer: PUBLIC,
      authorization_endpoint: `${PUBLIC}/oauth/authorize`,
      token_endpoint: `${PUBLIC}/oauth/token`,
      registration_endpoint: `${PUBLIC}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    });
    const pre = await app.inject({ method: 'OPTIONS', url: '/oauth/register' });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-headers']).toContain('content-type');
  });
});

describe('registration', () => {
  it('gives a public client its id', async () => {
    const res = await register();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      client_id: expect.stringMatching(/^hubc_/),
      client_name: 'Claude Code (aurora-hub)',
      redirect_uris: [BACK],
      token_endpoint_auth_method: 'none',
    });
  });

  it('refuses addresses back that a browser would run or that leave this machine in the clear', async () => {
    for (const uri of ['http://evil.example/cb', 'javascript:alert(1)', 'data:text/html,x', 'https://a.example/cb#x'])
      expect((await register({ redirect_uris: [uri] })).json().error).toBe('invalid_redirect_uri');
    expect((await register({ redirect_uris: [] })).statusCode).toBe(400);
    expect((await register({ grant_types: ['client_credentials'] })).json().error).toBe('invalid_client_metadata');
  });

  it('takes https, a loopback and an app scheme, and a loopback on another port', () => {
    expect(allowedRedirect('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(allowedRedirect('http://localhost:5555/cb')).toBe(true);
    expect(allowedRedirect('cursor://anysphere.cursor-retrieval/oauth/callback')).toBe(true);
    expect(redirectMatches(['http://127.0.0.1:1/callback'], 'http://127.0.0.1:44123/callback')).toBe(true);
    expect(redirectMatches(['http://127.0.0.1:1/callback'], 'http://127.0.0.1:44123/other')).toBe(false);
    expect(redirectMatches(['https://a.example/cb'], 'https://a.example:444/cb')).toBe(false);
  });
});

describe('the Allow page', () => {
  it('sends a signed-out person to sign in first, and back here after', async () => {
    const clientId = (await register()).json().client_id;
    const url = `/oauth/authorize?${authorizeQuery(clientId)}`;
    const res = await app.inject({ url });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`/signin?next=${encodeURIComponent(url)}`);
  });

  it('names the app, the person and where it goes back, and lets the form lead there', async () => {
    const clientId = (await register({ client_name: '<b>Claude</b>' })).json().client_id;
    const res = await app.inject({ url: `/oauth/authorize?${authorizeQuery(clientId)}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('&#60;b&#62;Claude&#60;/b&#62;');
    expect(res.body).toContain('<b>alice</b>');
    expect(res.body).toContain('an app on this computer');
    expect(res.headers['content-security-policy']).toContain("form-action 'self' http://127.0.0.1:33418;");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('never sends anyone to an address the app did not register', async () => {
    const clientId = (await register()).json().client_id;
    for (const q of [
      authorizeQuery(clientId, { redirect_uri: 'https://evil.example/cb' }),
      authorizeQuery('hubc_unknown'),
    ]) {
      const res = await app.inject({ url: `/oauth/authorize?${q}`, headers: { cookie } });
      expect(res.statusCode).toBe(400);
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('shows a page, never a redirect, when PKCE is missing or the resource is another', async () => {
    // Anyone can register an address: a malformed request must not make the Hub's link lead there.
    const clientId = (await register({ redirect_uris: ['https://evil.example/x'] })).json().client_id;
    for (const more of <Record<string, string>[]>[
      { code_challenge_method: 'plain' },
      { resource: 'https://other.example/mcp' },
      { response_type: 'token' },
    ]) {
      const q = authorizeQuery(clientId, { redirect_uri: 'https://evil.example/x', ...more });
      for (const headers of [{ cookie }, {}]) {
        const res = await app.inject({ url: `/oauth/authorize?${q}`, headers });
        // Signed out: to the Hub's own sign-in, the request kept in `next`; signed in: a page.
        expect(res.headers.location ?? '/').toMatch(/^\/(?!\/)/);
      }
      const res = await app.inject({ url: `/oauth/authorize?${q}`, headers: { cookie } });
      expect(res.statusCode).toBe(400);
    }
  });

  it('reads no metadata document for someone signed out', async () => {
    documents[DOC_ID] = { client_id: DOC_ID, client_name: 'Agent', redirect_uris: [BACK] };
    const res = await app.inject({ url: `/oauth/authorize?${authorizeQuery(DOC_ID)}` });
    expect(res.statusCode).toBe(302);
    expect(fetched).toEqual([]);
  });

  it('lets an IPv6 loopback address back through the page’s form-action', async () => {
    const clientId = (await register({ redirect_uris: ['http://[::1]:33418/callback'] })).json().client_id;
    const q = authorizeQuery(clientId, { redirect_uri: 'http://[::1]:33418/callback' });
    const res = await app.inject({ url: `/oauth/authorize?${q}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-security-policy']).toContain("form-action 'self' http:;");
  });

  it('tells the person before Allow when their tokens are all made in Settings', async () => {
    for (let i = 0; i < MAX_TOKENS_PER_USER; i++) await createApiToken(db, ALICE.id, `t${i}`, clock);
    const clientId = (await register()).json().client_id;
    const res = await app.inject({ url: `/oauth/authorize?${authorizeQuery(clientId)}`, headers: { cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('revoke one in Settings');
  });

  it('takes the answer only from its own page', async () => {
    const clientId = (await register()).json().client_id;
    const fields = Object.fromEntries(authorizeQuery(clientId));
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ ...fields, decision: 'allow' }).toString(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers.location).toBeUndefined();
  });

  it('Deny sends the app back with access_denied, Allow with a code and the issuer', async () => {
    const clientId = (await register()).json().client_id;
    const denied = new URL((await answer(clientId, 'deny')).headers.location as string);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    const allowed = await answer(clientId, 'allow');
    expect(allowed.statusCode).toBe(303);
    const back = new URL(allowed.headers.location as string);
    expect(`${back.origin}${back.pathname}`).toBe(BACK);
    expect(back.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(PUBLIC);
  });
});

describe('tokens', () => {
  it('trades the code once, with the right verifier, for a read token that renews itself', async () => {
    const clientId = (await register()).json().client_id;
    const code = new URL((await answer(clientId, 'allow')).headers.location as string).searchParams.get(
      'code',
    ) as string;
    const base = { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: BACK };
    expect((await exchange({ ...base, code_verifier: `${VERIFIER}x` })).json().error).toBe('invalid_grant');
    // The failed try spent it: a code is used once, whatever came of it.
    expect((await exchange({ ...base, code_verifier: VERIFIER })).json().error).toBe('invalid_grant');
    // A form type with its charset is read as well.
    const charset = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      payload: new URLSearchParams({ grant_type: 'nothing', client_id: clientId }).toString(),
    });
    expect(charset.json().error).toBe('unsupported_grant_type');
    // A Basic header that doesn't decode is an unknown client, not a crash.
    const basic = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from('%zz:').toString('base64')}`,
      },
      payload: 'grant_type=refresh_token',
    });
    expect(basic.statusCode).toBe(401);

    const t = await connect();
    expect(t).toMatchObject({ expires_in: 3600, access_token: expect.stringMatching(/^hub_/) });
    expect(t.refresh_token).toMatch(/^hubr_/);
    expect((await me(t.access_token)).json()).toMatchObject({ login: 'alice', token: { scope: 'read' } });
  });

  it('ends the token of a code shown a second time: it was copied on its way', async () => {
    const clientId = (await register()).json().client_id;
    const code = new URL((await answer(clientId, 'allow')).headers.location as string).searchParams.get(
      'code',
    ) as string;
    const trade = () =>
      exchange({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: BACK,
        code_verifier: VERIFIER,
      });
    const first = (await trade()).json();
    expect((await me(first.access_token)).statusCode).toBe(200);
    expect((await trade()).json().error).toBe('invalid_grant');
    expect((await me(first.access_token)).statusCode).toBe(401);
  });

  it('lets the token request leave out a redirect_uri the authorization left out', async () => {
    const clientId = (await register()).json().client_id;
    const q = Object.fromEntries(authorizeQuery(clientId));
    delete q.redirect_uri;
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { cookie, origin: PUBLIC, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ ...q, decision: 'allow' }).toString(),
    });
    const code = new URL(res.headers.location as string).searchParams.get('code') as string;
    const t = await exchange({ grant_type: 'authorization_code', code, client_id: clientId, code_verifier: VERIFIER });
    expect(t.json().token_type).toBe('Bearer');
  });

  it('refuses an expired code and one given to another app', async () => {
    const a = (await register()).json().client_id;
    const b = (await register()).json().client_id;
    const code = () =>
      answer(a, 'allow').then((r) => new URL(r.headers.location as string).searchParams.get('code') as string);
    const base = { grant_type: 'authorization_code', redirect_uri: BACK, code_verifier: VERIFIER };
    expect((await exchange({ ...base, code: await code(), client_id: b })).json().error).toBe('invalid_grant');
    const late = await code();
    clock = new Date(clock.getTime() + 6 * MINUTE);
    expect((await exchange({ ...base, code: late, client_id: a })).json().error).toBe('invalid_grant');
  });

  it('expires the access token after an hour, which the refresh token renews; the old pair stops', async () => {
    const t = await connect();
    clock = new Date(clock.getTime() + 61 * MINUTE);
    const expired = await me(t.access_token);
    expect(expired.statusCode).toBe(401);
    expect(expired.headers['www-authenticate']).toContain('invalid_token');
    expect(expired.json().error).toContain('renew it');

    const renewed = (
      await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.clientId })
    ).json();
    expect(renewed.access_token).not.toBe(t.access_token);
    expect((await me(renewed.access_token)).statusCode).toBe(200);
    // Another app can't use it.
    const other = (await register()).json().client_id;
    const stolen = await exchange({
      grant_type: 'refresh_token',
      refresh_token: renewed.refresh_token,
      client_id: other,
    });
    expect(stolen.json().error).toBe('invalid_grant');
    expect((await me(renewed.access_token)).statusCode).toBe(200);
    // The replaced one shown again was copied: the connection ends, the renewed pair with it.
    const again = await exchange({
      grant_type: 'refresh_token',
      refresh_token: t.refresh_token,
      client_id: t.clientId,
    });
    expect(again.json().error).toBe('invalid_grant');
    expect((await me(renewed.access_token)).statusCode).toBe(401);
  });

  it('ends the connection after 90 days unused', async () => {
    const t = await connect();
    clock = new Date(clock.getTime() + 91 * DAY);
    const r = await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.clientId });
    expect(r.json().error).toBe('invalid_grant');
  });

  it('is listed in Settings as the app, revocable there or by the app', async () => {
    const t = await connect();
    const list = (await app.inject({ url: '/api/tokens', headers: { cookie } })).json();
    expect(list).toEqual([
      expect.objectContaining({
        name: 'Claude Code (aurora-hub)',
        scope: 'read',
        app: t.clientId,
        expiresAt: new Date(clock.getTime() + 90 * DAY).toISOString(),
      }),
    ]);
    const { payload } = form({ token: t.refresh_token, client_id: t.clientId });
    const revoked = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload,
    });
    expect(revoked.statusCode).toBe(200);
    expect((await me(t.access_token)).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/tokens', headers: { cookie } })).json()).toEqual([]);
  });

  it('replaces a registered app’s earlier connection; at the limit the least used app gives way', async () => {
    const clientId = (await register()).json().client_id;
    const allowAndTrade = async () => {
      const code = new URL((await answer(clientId, 'allow')).headers.location as string).searchParams.get(
        'code',
      ) as string;
      return exchange({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: BACK,
        code_verifier: VERIFIER,
      });
    };
    const first = (await allowAndTrade()).json();
    const second = (await allowAndTrade()).json();
    expect((await me(first.access_token)).statusCode).toBe(401);
    expect((await me(second.access_token)).statusCode).toBe(200);

    // 19 more, all used after `second`: the 21st takes `second`'s place, never a token made in Settings.
    clock = new Date(clock.getTime() + 2 * MINUTE);
    const more = [];
    for (let i = 1; i < MAX_TOKENS_PER_USER; i++) {
      const t = await connect();
      await me(t.access_token);
      more.push(t);
    }
    const last = await connect();
    expect((await me(last.access_token)).statusCode).toBe(200);
    expect((await me(second.access_token)).statusCode).toBe(401);
    expect((await me(more[0]?.access_token as string)).statusCode).toBe(200);
  });

  it('stops working for someone who left the team', async () => {
    const t = await connect();
    team.alice = 'none';
    clock = new Date(clock.getTime() + 59 * MINUTE + 61 * MINUTE);
    const r = await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.clientId });
    expect((await me(r.json().access_token)).statusCode).toBe(403);
  });
});

describe('an app known by its metadata document', () => {
  it('signs in with the document’s name and redirect URIs, and shows who publishes it', async () => {
    documents[DOC_ID] = { client_id: DOC_ID, client_name: 'Agent', redirect_uris: [BACK] };
    const page = await app.inject({ url: `/oauth/authorize?${authorizeQuery(DOC_ID)}`, headers: { cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<b>Agent</b>');
    expect(page.body).toContain('published by <b>agent.example.com</b>');
    const code = new URL((await answer(DOC_ID, 'allow')).headers.location as string).searchParams.get('code') as string;
    const t = await exchange({
      grant_type: 'authorization_code',
      code,
      client_id: DOC_ID,
      redirect_uri: BACK,
      code_verifier: VERIFIER,
    });
    expect((await me(t.json().access_token)).statusCode).toBe(200);
  });

  it('keeps one connection per install: every install shares the document’s id', async () => {
    documents[DOC_ID] = { client_id: DOC_ID, client_name: 'Agent', redirect_uris: [BACK] };
    const install = async () => {
      const code = new URL((await answer(DOC_ID, 'allow')).headers.location as string).searchParams.get(
        'code',
      ) as string;
      const t = await exchange({
        grant_type: 'authorization_code',
        code,
        client_id: DOC_ID,
        redirect_uri: BACK,
        code_verifier: VERIFIER,
      });
      return t.json().access_token as string;
    };
    const laptop = await install();
    const desktop = await install();
    expect((await me(laptop)).statusCode).toBe(200);
    expect((await me(desktop)).statusCode).toBe(200);
  });

  it('refuses a document naming another client, or none to be read', async () => {
    documents[DOC_ID] = { client_id: 'https://other.example/c.json', redirect_uris: [BACK] };
    const wrong = await app.inject({ url: `/oauth/authorize?${authorizeQuery(DOC_ID)}`, headers: { cookie } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toContain('another client_id');
    const missing = 'https://agent.example.com/none.json';
    const none = await app.inject({ url: `/oauth/authorize?${authorizeQuery(missing)}`, headers: { cookie } });
    expect(none.statusCode).toBe(400);
  });
});

describe('reading a metadata document', () => {
  it('never reaches the Hub’s own network, nor another port', async () => {
    for (const url of [
      'https://127.0.0.1/c.json',
      'https://10.1.2.3/c.json',
      'https://169.254.169.254/latest',
      'https://[::1]/c.json',
      'https://[::ffff:10.0.0.1]/c.json',
      'https://[64:ff9b::a00:1]/c.json',
      'https://[fd00::1]/c.json',
    ])
      await expect(fetchDocument(new URL(url)), url).rejects.toThrow('not a public address');
    await expect(fetchDocument(new URL('https://8.8.8.8:8443/c.json'))).rejects.toThrow('port 443');
    await expect(fetchDocument(new URL('http://8.8.8.8/c.json'))).rejects.toThrow('https');
  });

  describe('over a connection of its own lookup', () => {
    // A plain-http stand-in for the app's host, on this machine: the address check is told
    // 127.0.0.1 is public, and every other address isn't.
    const seen: { ua?: string; encoding?: string }[] = [];
    const server = createServer((req, res) => {
      seen.push({ ua: req.headers['user-agent'], encoding: req.headers['accept-encoding'] });
      if (req.url === '/c.json') return res.end(JSON.stringify({ client_id: 'x' }));
      if (req.url === '/moved') return res.writeHead(302, { location: '/c.json' }).end();
      if (req.url === '/long') return res.writeHead(200, { 'content-length': String(70 * 1024) }).end();
      if (req.url === '/stream') {
        // No length said: cut once past 64 KB.
        res.write('['.padEnd(40 * 1024, ' '));
        return res.end(' '.repeat(40 * 1024));
      }
      res.end('not json');
    });
    let port = 0;
    beforeAll(async () => {
      await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((closed) => server.close(() => closed())));

    const fetcher = (answers: string[][]) => {
      let calls = 0;
      const fetchDoc = documentFetcher({
        resolve: async () => answers[Math.min(calls++, answers.length - 1)].map((address) => ({ address, family: 4 })),
        isPublic: (address) => address === '127.0.0.1',
        transport: { request: httpRequest, port },
      });
      return { fetchDoc, calls: () => calls };
    };

    it('connects to the answer it checked, never looking the name up again', async () => {
      // A rebinding name: public the first time, the Hub's own network after.
      const { fetchDoc, calls } = fetcher([['127.0.0.1'], ['10.0.0.9']]);
      expect(await fetchDoc(new URL('https://agent.test/c.json'))).toEqual({ client_id: 'x' });
      expect(calls()).toBe(1);
      // The next document is looked up afresh, and refused.
      await expect(fetchDoc(new URL('https://agent.test/c.json'))).rejects.toThrow('not a public address');
      expect(calls()).toBe(2);
    });

    it('asks for the document as it is, with a user agent', async () => {
      seen.length = 0;
      await fetcher([['127.0.0.1']]).fetchDoc(new URL('https://agent.test/c.json'));
      expect(seen).toEqual([{ ua: 'aurora-hub', encoding: 'identity' }]);
    });

    it('refuses a redirect, a document past 64 KB, said or streamed, and one that isn’t JSON', async () => {
      const { fetchDoc } = fetcher([['127.0.0.1']]);
      await expect(fetchDoc(new URL('https://agent.test/moved'))).rejects.toThrow('answered 302');
      await expect(fetchDoc(new URL('https://agent.test/long'))).rejects.toThrow('too large');
      await expect(fetchDoc(new URL('https://agent.test/stream'))).rejects.toThrow('too large');
      await expect(fetchDoc(new URL('https://agent.test/other'))).rejects.toThrow(SyntaxError);
    });

    it('refuses a switch of protocol, never left waiting', async () => {
      // Node hands a 101 to an `upgrade` listener only, never to the answer's callback.
      // The answer is written and the connection kept open: only the Hub's side can close it.
      let closedByHub!: Promise<void>;
      const switching = createNetServer((socket) => {
        closedByHub = new Promise((closed) => socket.on('close', () => closed()));
        // Read, so the Hub's end of the connection is seen.
        socket.resume();
        socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      });
      await new Promise<void>((ready) => switching.listen(0, '127.0.0.1', ready));
      try {
        const fetchDoc = documentFetcher({
          resolve: async () => [{ address: '127.0.0.1', family: 4 }],
          isPublic: (address) => address === '127.0.0.1',
          transport: { request: httpRequest, port: (switching.address() as AddressInfo).port },
        });
        await expect(fetchDoc(new URL('https://agent.test/c.json'))).rejects.toThrow('answered 101');
        // The switched socket is the Hub's to close: left open, it would hold the connection.
        await closedByHub;
      } finally {
        await new Promise<void>((closed) => switching.close(() => closed()));
      }
    });
  });

  it('lets the connection reach only the public addresses it checked', async () => {
    const answer = (addresses: { address: string; family: number }[]) => publicLookup(async () => addresses);
    const ask = (lookup: ReturnType<typeof publicLookup>, all: boolean) =>
      new Promise<{ err: Error | null; address: unknown; family?: number }>((done) =>
        lookup('agent.example.com', { all }, (err, address, family) => done({ err, address, family })),
      );
    const both = [
      { address: '8.8.8.8', family: 4 },
      { address: '2001:4860:4860::8888', family: 6 },
    ];
    expect(await ask(answer(both), true)).toMatchObject({ err: null, address: both });
    expect(await ask(answer(both), false)).toMatchObject({ err: null, address: '8.8.8.8', family: 4 });
    // One private address among public ones is enough to refuse.
    for (const all of [true, false]) {
      const mixed = await ask(answer([...both, { address: '127.0.0.1', family: 4 }]), all);
      expect(mixed.err?.message).toBe('not a public address');
      expect((await ask(answer([]), all)).err?.message).toBe('not a public address');
    }
    const failing = publicLookup(async () => {
      throw new Error('the name did not resolve in time');
    });
    expect((await ask(failing, true)).err?.message).toBe('the name did not resolve in time');
  });

  it('reaches public addresses of both families', () => {
    for (const [address, family] of [
      ['160.79.104.10', 4],
      ['140.82.112.3', 4],
      ['8.8.8.8', 4],
      ['2607:6bc0::10', 6],
      ['2001:4860:4860::8888', 6],
    ] as const)
      expect(isPublicAddress(address, family), address).toBe(true);
    for (const [address, family] of [
      ['10.0.0.1', 4],
      ['192.168.1.20', 4],
      ['100.64.0.1', 4],
      ['::1', 6],
      ['::ffff:a00:1', 6],
      ['::ffff:808:808', 6],
      ['fe80::1', 6],
    ] as const)
      expect(isPublicAddress(address, family), address).toBe(false);
  });
});
