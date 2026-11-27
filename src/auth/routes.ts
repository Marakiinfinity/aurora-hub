// Sign-in routes and the session gate. Only members of the configured team
// (Devs of Aurora-Viewer by default) get a session; membership is checked at
// sign-in and again every hour while the session (or one of their personal
// API tokens) is used, so someone removed from the team loses access within
// the hour.

import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { deleteUserTokens, findApiToken, markTokenChecked, type TokenScope, touchApiToken } from './api-tokens.js';
import { type GitHubOAuth, pkceChallenge, randomToken } from './github-oauth.js';
import { page } from './pages.js';
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  findSession,
  hashToken,
  markChecked,
  SESSION_DAYS,
  type SessionUser,
} from './sessions.js';
import type { MembershipCheck } from './team.js';
import { registerTokenRoutes } from './token-routes.js';

// __Host-: the browser only accepts it Secure, on Path=/ and without Domain.
export const SESSION_COOKIE = '__Host-hub_session';
const STATE_COOKIE = '__Host-hub_oauth';
const STATE_MINUTES = 10;
const RECHECK_MS = 60 * 60_000;
/** After a failed recheck (GitHub down), try again in 5 minutes, not on every request. */
const RETRY_MS = 5 * 60_000;

declare module 'fastify' {
  interface FastifyInstance {
    /** preHandler for the read API: a session or a personal API token; 401 without, 403 once off the team. */
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** The same for what only the signed-in page may do (token management, the websocket). */
    requireSession: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** A `report` token only: the reporter sending its owner's agent tasks. */
    requireReporter: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * Whether the session cookie `req` came with still holds: not signed
     * out, not expired, still on the team (the hourly recheck included).
     * For what outlives its request, the websocket.
     */
    sessionHolds: (req: FastifyRequest) => Promise<boolean>;
  }
  interface FastifyRequest {
    user: SessionUser | null;
    /** How `user` was signed in. */
    authVia: 'session' | 'token' | null;
  }
}

export interface AuthOptions {
  db: Db;
  publicUrl: string;
  org: string;
  team: string;
  /** Sign-in is off (every protected route refuses) until all three are set. */
  sessionSecret: string | null;
  oauth: GitHubOAuth | null;
  isMember: MembershipCheck | null;
  recheckMs?: number;
  now?: () => Date;
  /** Sends the web app's page to a signed-in user at `/`. */
  serveApp?: (reply: FastifyReply) => Promise<unknown> | unknown;
}

const cookieBase = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;

/** Only a local path: never `//host` or `/\host`, which browsers read as another site. */
export function safeNext(next: unknown): string {
  if (typeof next !== 'string' || !/^\/(?![/\\])/.test(next) || next.includes('\\')) return '/';
  // Control characters (a newline in a Location header) are refused too.
  for (const ch of next) if (ch.charCodeAt(0) < 0x20) return '/';
  return next;
}

/** For whoever set the Hub up: the server log names what is missing. */
const NOT_CONFIGURED =
  '<p>The Hub is missing a sign-in setting: the OAuth client ID or secret, the session secret, or its GitHub access. ' +
  'Its log says which (<code>docker compose logs hub | grep sign-in</code>).</p>';

type Resolved = { user: SessionUser } | { refused: SessionUser } | { tokenRefused: string } | null;
/** What a route lets in: a session, and a token of this scope (none: sessions only). */
type Allow = { session: boolean; token: TokenScope | null };

export async function registerAuth(app: FastifyInstance, o: AuthOptions) {
  const now = o.now ?? (() => new Date());
  const recheckMs = o.recheckMs ?? RECHECK_MS;
  if (o.sessionSecret && o.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  const enabled = !!(o.sessionSecret && o.oauth && o.isMember);
  const redirectUri = `${o.publicUrl}/auth/callback`;
  const teamName = `${o.org}/${o.team}`;
  const teamHtml = escapeHtml(teamName);

  await app.register(cookie, o.sessionSecret ? { secret: o.sessionSecret } : {});
  app.decorateRequest('user', null);
  app.decorateRequest('authVia', null);

  /**
   * The hourly membership recheck for a session or a token last confirmed at
   * `checkedAt`; false once the user is off the team (everything of theirs is
   * then deleted).
   */
  async function stillMember(
    req: FastifyRequest,
    user: SessionUser,
    checkedAt: string,
    mark: (at: Date) => Promise<void>,
    t: Date,
  ): Promise<boolean> {
    if (t.getTime() - Date.parse(checkedAt) < recheckMs) return true;
    try {
      const m = await (o.isMember as MembershipCheck)(user.login);
      if (m !== 'active') {
        req.log.info({ login: user.login, membership: m }, 'left the sign-in team: sessions and API tokens ended');
        await deleteUserSessions(o.db, user.id);
        await deleteUserTokens(o.db, user.id);
        return false;
      }
      await mark(t);
    } catch (err) {
      // Valid when last checked: a GitHub outage doesn't lock the team out.
      req.log.warn({ err, login: user.login }, 'membership recheck failed; retrying in 5 minutes');
      await mark(new Date(t.getTime() - recheckMs + RETRY_MS));
    }
    return true;
  }

  /** A session cookie's user: null when unknown or expired, refused once off the team. */
  async function sessionUser(req: FastifyRequest, token: string, t: Date): Promise<Resolved> {
    const session = await findSession(o.db, token, t);
    if (!session) return null;
    if (!(await stillMember(req, session.user, session.checkedAt, (at) => markChecked(o.db, session.tokenHash, at), t)))
      return { refused: session.user };
    return { user: session.user };
  }

  /** The signed-in user, by session cookie or API token, as `allow` lets in. */
  async function resolve(
    req: FastifyRequest,
    reply: FastifyReply,
    allow: Allow = { session: true, token: null },
  ): Promise<Resolved> {
    if (!enabled) return null;
    const t = now();
    const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
    if (bearer) {
      // An explicit token is the only credential looked at: no fallback to a cookie.
      if (!allow.token) return { tokenRefused: 'API tokens only read the API; sign in on the page for this' };
      const found = await findApiToken(o.db, bearer[1] as string);
      if (!found) return null;
      if (found.scope !== allow.token)
        return {
          tokenRefused:
            found.scope === 'report'
              ? 'this token only reports agent tasks: make a read token for the API'
              : 'this needs a token made to report agent tasks',
        };
      if (!(await stillMember(req, found.user, found.checkedAt, (at) => markTokenChecked(o.db, found.id, at), t)))
        return { refused: found.user };
      await touchApiToken(o.db, found, t);
      req.user = found.user;
      req.authVia = 'token';
      return { user: found.user };
    }
    const token = req.cookies[SESSION_COOKIE];
    if (!token || !allow.session) return null;
    const r = await sessionUser(req, token, t);
    if (!r || !('user' in r)) {
      reply.clearCookie(SESSION_COOKIE, cookieBase);
      return r;
    }
    req.user = r.user;
    req.authVia = 'session';
    return r;
  }

  const gate = (allow: Allow) => async (req: FastifyRequest, reply: FastifyReply) => {
    const r = await resolve(req, reply, allow);
    if (!r) {
      if (req.headers.authorization) reply.header('www-authenticate', 'Bearer');
      return reply.code(401).send({ error: 'sign-in required', signIn: '/signin' });
    }
    if ('tokenRefused' in r) return reply.code(403).send({ error: r.tokenRefused });
    if ('refused' in r) return reply.code(403).send({ error: `not a member of ${teamName}` });
  };
  app.decorate('requireUser', gate({ session: true, token: 'read' }));
  app.decorate('requireSession', gate({ session: true, token: null }));
  app.decorate('requireReporter', gate({ session: false, token: 'report' }));
  app.decorate('sessionHolds', async (req: FastifyRequest) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!enabled || !token) return false;
    const r = await sessionUser(req, token, now());
    return !!r && 'user' in r;
  });

  app.get('/signin', async (req, reply) => {
    const next = safeNext((req.query as { next?: string }).next);
    const r = await resolve(req, reply);
    if (r && 'user' in r) return reply.redirect(next);
    if (!enabled) return page(reply, 503, 'Sign-in is not configured', NOT_CONFIGURED);
    return page(
      reply,
      200,
      'Aurora Hub',
      `<p>For members of team <b>${teamHtml}</b>.</p>
       <p><a class="button" href="/auth/login?next=${encodeURIComponent(next)}">Sign in with GitHub</a></p>`,
    );
  });

  app.get('/auth/login', async (req, reply) => {
    if (!enabled) return page(reply, 503, 'Sign-in is not configured', NOT_CONFIGURED);
    const state = randomToken();
    const verifier = randomToken();
    const next = safeNext((req.query as { next?: string }).next);
    // base64url: the cookie value stays plain, with no encoding to round-trip.
    const value = Buffer.from(JSON.stringify({ s: state, v: verifier, n: next })).toString('base64url');
    reply.setCookie(STATE_COOKIE, value, {
      ...cookieBase,
      signed: true,
      maxAge: STATE_MINUTES * 60,
    });
    return reply.redirect(
      (o.oauth as GitHubOAuth).authorizeUrl({ state, codeChallenge: pkceChallenge(verifier), redirectUri }),
    );
  });

  app.get('/auth/callback', async (req, reply) => {
    if (!enabled) return page(reply, 503, 'Sign-in is not configured', '');
    const q = req.query as { code?: string; state?: string; error?: string };
    const again = '<p><a class="button" href="/signin">Try again</a></p>';
    const raw = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, cookieBase);
    if (q.error) return page(reply, 400, 'Sign-in cancelled', again);

    let saved: { s?: string; v?: string; n?: string } | null = null;
    if (raw) {
      const un = req.unsignCookie(raw);
      if (un.valid && un.value) {
        try {
          saved = JSON.parse(Buffer.from(un.value, 'base64url').toString('utf8'));
        } catch {
          saved = null;
        }
      }
    }
    if (!saved?.s || !saved.v || !q.code || q.state !== saved.s) {
      return page(reply, 400, 'Sign-in expired', `<p>The sign-in took too long or came from another tab.</p>${again}`);
    }

    let user: Awaited<ReturnType<GitHubOAuth['userFromCode']>>;
    try {
      user = await (o.oauth as GitHubOAuth).userFromCode({ code: q.code, codeVerifier: saved.v, redirectUri });
    } catch (err) {
      req.log.warn({ err }, 'OAuth exchange failed');
      return page(reply, 502, 'GitHub sign-in failed', again);
    }

    let membership: Awaited<ReturnType<MembershipCheck>>;
    try {
      membership = await (o.isMember as MembershipCheck)(user.login);
    } catch (err) {
      // Fail closed: no answer is not a yes.
      req.log.error({ err, login: user.login }, 'team membership check failed');
      return page(reply, 503, 'Could not check team membership', `<p>GitHub did not answer. ${again}</p>`);
    }
    if (membership !== 'active') {
      req.log.info({ login: user.login, membership }, 'sign-in refused: not on the team');
      return page(
        reply,
        403,
        'Not a team member',
        `<p>You are signed in to GitHub as <b>${escapeHtml(user.login)}</b>, who is not ${
          membership === 'pending' ? 'yet an active' : 'a'
        } member of team <b>${teamHtml}</b>.</p>${
          membership === 'pending' ? '<p>Accept the invitation on GitHub, then sign in again.</p>' : ''
        }`,
      );
    }

    const token = await createSession(o.db, user, now());
    req.log.info({ login: user.login }, 'signed in');
    reply.setCookie(SESSION_COOKIE, token, { ...cookieBase, maxAge: SESSION_DAYS * 86_400 });
    return reply.redirect(safeNext(saved.n));
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await deleteSession(o.db, hashToken(token));
    reply.clearCookie(SESSION_COOKIE, cookieBase);
    return reply.redirect('/signin', 303);
  });

  app.get('/api/me', { preHandler: app.requireUser }, async (req) => req.user);
  await registerTokenRoutes(app, { db: o.db, publicUrl: o.publicUrl, now });

  // The dashboard for a signed-in member; a bare page when the web app isn't built (tests, dev).
  app.get('/', async (req, reply) => {
    const r = await resolve(req, reply);
    if (!r || 'tokenRefused' in r) return reply.redirect('/signin');
    if ('refused' in r)
      return page(reply, 403, 'Not a team member', `<p>You are no longer on team <b>${teamHtml}</b>.</p>`);
    if (o.serveApp) return o.serveApp(reply);
    return page(
      reply,
      200,
      'Aurora Hub',
      `<p>Signed in as <b>${escapeHtml(r.user.login)}</b>.</p>
       <form method="post" action="/auth/logout"><button type="submit">Sign out</button></form>`,
    );
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
