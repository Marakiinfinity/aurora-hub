// OAuth sign-in for agents (OAuth 2.1, as MCP's authorization asks): an
// app such as Claude Code, claude.ai or Cursor connects to `/mcp`, is told
// where to sign in, and the person allows it on the Hub's own page, signed
// in as they are. The app then holds a read token of its own that lasts an
// hour and renews itself, until 90 days go by unused (./api-tokens.ts); it
// reads what a read token made in Settings reads, and is listed there.
//
//   GET  /.well-known/oauth-protected-resource[/mcp]  where to sign in (RFC 9728)
//   GET  /.well-known/oauth-authorization-server      how (RFC 8414)
//   POST /oauth/register                              an app registers (RFC 7591)
//   GET  /oauth/authorize                             the Allow page
//   POST /oauth/authorize                             Allow or Deny, back to the app with a code
//   POST /oauth/token                                 code or refresh token → tokens (PKCE S256)
//   POST /oauth/revoke                                ends the connection (RFC 7009)
//
// Public clients only (no secret: an app on someone's machine can't keep
// one), PKCE required, the Allow page every time (the owner's choice): an
// app registers with any name it likes, so nothing is given without the
// person seeing it.

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { oauthCodes } from '../db/schema.js';
import { connectApp, disconnectApp, MAX_TOKENS_PER_USER, renewApp } from './api-tokens.js';
import { randomToken } from './github-oauth.js';
import {
  type ClientDirectory,
  type OAuthClient,
  redirectMatches,
  registerClient,
  registration,
} from './oauth-clients.js';
import { page } from './pages.js';
import { hashToken, type SessionUser } from './sessions.js';

/** An authorization code lasts this long, and is used once. */
const CODE_MS = 5 * 60_000;
const SCOPE = 'read';
const PKCE = /^[A-Za-z0-9._~-]{43,128}$/;

export interface OAuthOptions {
  db: Db;
  publicUrl: string;
  now: () => Date;
  clients: ClientDirectory;
  /** The person signed in on the page, and when GitHub last confirmed them; null when signed out. */
  signedIn: (req: FastifyRequest, reply: FastifyReply) => Promise<{ user: SessionUser; confirmedAt: string } | null>;
  /** Registrations and authorizations allowed per client address. */
  limit: { max: number; timeWindow: number };
  escape: (s: string) => string;
}

/** Where the MCP server's metadata is, for its 401s. */
export const resourceMetadataUrl = (publicUrl: string) => `${publicUrl}/.well-known/oauth-protected-resource/mcp`;

interface Ask {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  challenge: string;
}

export async function registerOAuth(app: FastifyInstance, o: OAuthOptions) {
  const issuer = o.publicUrl;
  const origin = new URL(o.publicUrl).origin;
  const resource = `${o.publicUrl}/mcp`;
  const e = o.escape;

  // Read by apps from anywhere, the browser-based ones included (no cookie is used by these).
  const open = (reply: FastifyReply) =>
    reply
      .header('access-control-allow-origin', '*')
      .header('access-control-allow-headers', 'content-type, authorization, mcp-protocol-version')
      .header('access-control-allow-methods', 'GET, POST, OPTIONS');
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store').header('pragma', 'no-cache');

  const protectedResource = () => ({
    resource,
    authorization_servers: [issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Aurora Hub',
  });
  for (const url of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])
    app.get(url, async (_req, reply) => open(reply).send(protectedResource()));
  const serverMetadata = {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  app.get('/.well-known/oauth-authorization-server', async (_req, reply) => open(reply).send(serverMetadata));

  for (const url of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/oauth/register',
    '/oauth/token',
    '/oauth/revoke',
  ])
    app.options(url, async (_req, reply) => open(reply).header('access-control-max-age', '600').code(204).send());

  app.post('/oauth/register', { config: { rateLimit: o.limit } }, async (req, reply) => {
    open(reply);
    noStore(reply);
    const r = registration(req.body);
    if ('error' in r) return reply.code(400).send({ error: r.code, error_description: r.error });
    const c = await registerClient(o.db, r.name, r.redirectUris, o.now());
    req.log.info({ clientId: c.id, name: c.name }, 'OAuth app registered');
    return reply.code(201).send({
      client_id: c.id,
      client_id_issued_at: Math.floor(o.now().getTime() / 1000),
      client_name: c.name,
      redirect_uris: c.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: SCOPE,
    });
  });

  /** Back to the app, with `params` and the issuer (RFC 9207). */
  const back = (
    reply: FastifyReply,
    a: { redirectUri: string; state: string | null },
    params: Record<string, string>,
  ) => {
    const u = new URL(a.redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (a.state !== null) u.searchParams.set('state', a.state);
    u.searchParams.set('iss', issuer);
    return reply.redirect(u.href, 303);
  };
  const problem = (reply: FastifyReply, status: number, message: string) =>
    page(reply, status, 'This app can’t sign in', `<p>${e(message)}</p>`);

  /**
   * What the app asks, checked: `page` while the app or its address back
   * can't be trusted (never sent back there), then `refuse` back to it as
   * OAuth says.
   */
  type Checked =
    | { ok: Ask }
    | { page: string }
    | { refuse: Pick<Ask, 'redirectUri' | 'state'>; error: string; description: string };
  async function ask(q: Record<string, unknown>): Promise<Checked> {
    const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : undefined);
    const clientId = str('client_id');
    if (!clientId) return { page: 'The app sent no client_id.' };
    const client = await o.clients.find(clientId);
    if ('error' in client) return { page: `The Hub doesn't know this app: ${client.error}.` };
    const asked = str('redirect_uri');
    const redirectUri = asked ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (!redirectUri || !redirectMatches(client.redirectUris, redirectUri))
      return { page: 'The app asked to be sent back to an address it did not register.' };
    const a = { client, redirectUri, state: str('state') ?? null, challenge: str('code_challenge') ?? '' };
    const refuse = (error: string, description: string) => ({ refuse: a, error, description });
    if (str('response_type') !== 'code') return refuse('unsupported_response_type', 'response_type is code');
    if (str('code_challenge_method') !== 'S256' || !PKCE.test(a.challenge))
      return refuse('invalid_request', 'PKCE is required: code_challenge with code_challenge_method S256');
    const target = str('resource');
    if (target !== undefined && ![resource, `${resource}/`, o.publicUrl, `${o.publicUrl}/`].includes(target))
      return refuse('invalid_target', `this server signs in for ${resource}`);
    return { ok: a };
  }
  /** The answer for a request `ask` didn't let through. */
  const turnedAway = (reply: FastifyReply, c: Exclude<Checked, { ok: Ask }>) =>
    'page' in c
      ? problem(reply, 400, c.page)
      : back(reply, c.refuse, { error: c.error, error_description: c.description });

  /** The app's address back, said plainly: its host, or "an app on this computer". */
  const where = (uri: string) => {
    const u = new URL(uri);
    if (u.protocol === 'http:') return 'an app on this computer';
    if (u.protocol === 'https:') return u.host;
    return `the app that opens ${u.protocol}// links`;
  };
  /** The page's form may lead there: the browser checks the redirect after the post against form-action. */
  const formAction = (uri: string) => {
    const u = new URL(uri);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : u.protocol;
  };

  app.get('/oauth/authorize', { config: { rateLimit: o.limit } }, async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const c = await ask(q);
    if (!('ok' in c)) return turnedAway(reply, c);
    const a = c.ok;
    const me = await o.signedIn(req, reply);
    if (!me) return reply.redirect(`/signin?next=${encodeURIComponent(req.url)}`);
    await o.clients.used(a.client);
    const hidden = (
      ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'resource'] as const
    )
      .map((k) => {
        const v = k === 'redirect_uri' ? a.redirectUri : q[k];
        return typeof v === 'string' ? `<input type="hidden" name="${k}" value="${e(v)}">` : '';
      })
      .join('');
    return page(
      reply,
      200,
      'Allow this app?',
      `<p><b>${e(a.client.name)}</b> asks to read the Hub as you, <b>${e(me.user.login)}</b>: your Today, issues,
       pull requests, search and the issues offered to you, and to propose feature ideas in your name. It can't
       write on GitHub, and it ends after 90 days unused, or when you revoke it in Settings › API tokens.</p>
       <p>It sends you back to <b>${e(where(a.redirectUri))}</b>${
         a.client.document ? ` and is published by <b>${e(new URL(a.client.id).host)}</b>` : ''
       }. The name is the app's own: allow it only if you just asked it to connect.</p>
       <form class="choice" method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="response_type" value="code">
       <button name="decision" value="allow">Allow</button>
       <button class="secondary" name="decision" value="deny">Deny</button></form>`,
      formAction(a.redirectUri),
    );
  });

  await app.register(async (scoped) => {
    // Form posts on these routes only: app-wide, every route would take cross-site form posts.
    scoped.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 8 * 1024 },
      (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
    );

    scoped.post('/oauth/authorize', { config: { rateLimit: o.limit } }, async (req, reply) => {
      // A browser names the origin of every form post: only the Hub's own Allow page may answer.
      if (req.headers.origin !== origin) return problem(reply, 403, 'The answer did not come from the Hub’s page.');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const c = await ask(body);
      if (!('ok' in c)) return turnedAway(reply, c);
      const a = c.ok;
      const me = await o.signedIn(req, reply);
      if (!me) return problem(reply, 401, 'You were signed out: start again from the app.');
      if (body.decision !== 'allow')
        return back(reply, a, { error: 'access_denied', error_description: 'not allowed' });
      const code = randomToken();
      await o.db.insert(oauthCodes).values({
        codeHash: hashToken(code),
        clientId: a.client.id,
        clientName: a.client.name,
        userId: me.user.id,
        redirectUri: a.redirectUri,
        codeChallenge: a.challenge,
        checkedAt: me.confirmedAt,
        expiresAt: new Date(o.now().getTime() + CODE_MS).toISOString(),
      });
      req.log.info({ login: me.user.login, clientId: a.client.id }, 'OAuth app allowed');
      return back(reply, a, { code });
    });

    /** The client id a request names, in its body or HTTP Basic (a public client's has no secret). */
    const clientIdOf = (req: FastifyRequest, body: Record<string, unknown>) => {
      const basic = /^Basic (\S+)$/i.exec(req.headers.authorization ?? '');
      if (basic) {
        const id = Buffer.from(basic[1] as string, 'base64')
          .toString()
          .split(':')[0];
        return id ? decodeURIComponent(id) : undefined;
      }
      return typeof body.client_id === 'string' ? body.client_id : undefined;
    };

    scoped.post('/oauth/token', { config: { rateLimit: { max: 60, timeWindow: 60_000 } } }, async (req, reply) => {
      open(reply);
      noStore(reply);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const fail = (error: string, description: string, status = 400) =>
        reply.code(status).send({ error, error_description: description });
      const clientId = clientIdOf(req, body);
      if (!clientId) return fail('invalid_client', 'client_id is needed', 401);
      const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
      const issued = (t: { access: string; refresh: string; expiresIn: number }) => ({
        access_token: t.access,
        token_type: 'Bearer',
        expires_in: t.expiresIn,
        refresh_token: t.refresh,
        scope: SCOPE,
      });

      if (body.grant_type === 'authorization_code') {
        // One use: taken before it is checked, so a second try finds nothing.
        const [c] = await o.db
          .delete(oauthCodes)
          .where(eq(oauthCodes.codeHash, hashToken(str('code'))))
          .returning();
        if (!c || Date.parse(c.expiresAt) <= o.now().getTime() || c.clientId !== clientId)
          return fail('invalid_grant', 'the code is unknown, used or expired');
        if (c.redirectUri !== str('redirect_uri'))
          return fail('invalid_grant', 'redirect_uri differs from the authorization');
        const verifier = str('code_verifier');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!PKCE.test(verifier) || challenge !== c.codeChallenge)
          return fail('invalid_grant', 'code_verifier does not match');
        const tokens = await connectApp(o.db, c.userId, { clientId, name: c.clientName }, o.now(), c.checkedAt);
        if (!tokens)
          return fail('invalid_grant', `at most ${MAX_TOKENS_PER_USER} tokens: revoke one in the Hub's Settings first`);
        req.log.info({ userId: c.userId, clientId }, 'OAuth app connected');
        return issued(tokens);
      }
      if (body.grant_type === 'refresh_token') {
        const tokens = await renewApp(o.db, str('refresh_token'), clientId, o.now());
        if (!tokens) return fail('invalid_grant', 'the refresh token is unknown, revoked or expired: sign in again');
        return issued(tokens);
      }
      return fail('unsupported_grant_type', 'authorization_code or refresh_token');
    });

    scoped.post('/oauth/revoke', { config: { rateLimit: { max: 60, timeWindow: 60_000 } } }, async (req, reply) => {
      open(reply);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const clientId = clientIdOf(req, body);
      if (!clientId) return reply.code(401).send({ error: 'invalid_client', error_description: 'client_id is needed' });
      // 200 whatever it was (RFC 7009): an unknown token is already as good as revoked.
      if (typeof body.token === 'string' && (await disconnectApp(o.db, body.token, clientId)))
        req.log.info({ clientId }, 'OAuth app disconnected');
      return reply.code(200).send();
    });
  });
}
