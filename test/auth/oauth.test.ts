// OAuth sign-in for agents (src/auth/oauth.ts): the metadata an MCP client
// reads, registration, the Allow page, the code for tokens with PKCE, the
// hourly renewal, revocation, and what is refused.

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_TOKENS_PER_USER } from '../../src/auth/api-tokens.js';
import { allowedRedirect, redirectMatches } from '../../src/auth/oauth-clients.js';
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

beforeEach(async () => {
  ({ db, close } = await testDb());
  clock = new Date('2026-12-07T10:00:00Z');
  team = { alice: 'active' };
  documents = {};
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

  it('sends the app back an error when PKCE is missing or the resource is another', async () => {
    const clientId = (await register()).json().client_id;
    for (const [more, error] of [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
    ] as const) {
      const res = await app.inject({ url: `/oauth/authorize?${authorizeQuery(clientId, more)}`, headers: { cookie } });
      expect(res.statusCode).toBe(303);
      const back = new URL(res.headers.location as string);
      expect(back.searchParams.get('error')).toBe(error);
      expect(back.searchParams.get('state')).toBe('xyz');
    }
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

    const t = await connect();
    expect(t).toMatchObject({ expires_in: 3600, access_token: expect.stringMatching(/^hub_/) });
    expect(t.refresh_token).toMatch(/^hubr_/);
    expect((await me(t.access_token)).json()).toMatchObject({ login: 'alice', token: { scope: 'read' } });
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
    const again = await exchange({
      grant_type: 'refresh_token',
      refresh_token: t.refresh_token,
      client_id: t.clientId,
    });
    expect(again.json().error).toBe('invalid_grant');
    // Another app can't use it.
    const other = (await register()).json().client_id;
    const stolen = await exchange({
      grant_type: 'refresh_token',
      refresh_token: renewed.refresh_token,
      client_id: other,
    });
    expect(stolen.json().error).toBe('invalid_grant');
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

  it('replaces the same app’s earlier connection, and stops at the token limit', async () => {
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

    for (let i = 1; i < MAX_TOKENS_PER_USER; i++) await connect();
    const full = (await connect()) as { access_token?: string; error?: string; error_description?: string };
    expect(full.access_token).toBeUndefined();
    expect(full.error_description).toContain(`at most ${MAX_TOKENS_PER_USER} tokens`);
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
