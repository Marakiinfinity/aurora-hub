// Sign-in routes and the session gate. Only members of the configured team
// (Devs of Aurora-Viewer by default) get a session; membership is checked at
// sign-in and again every hour while the session is used, so someone removed
// from the team loses access within the hour.

import cookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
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

// __Host-: the browser only accepts it Secure, on Path=/ and without Domain.
export const SESSION_COOKIE = '__Host-hub_session';
const STATE_COOKIE = '__Host-hub_oauth';
const STATE_MINUTES = 10;
const RECHECK_MS = 60 * 60_000;
/** After a failed recheck (GitHub down), try again in 5 minutes, not on every request. */
const RETRY_MS = 5 * 60_000;

declare module 'fastify' {
  interface FastifyInstance {
    /** preHandler for API routes: 401 without a session, 403 once off the team. */
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    user: SessionUser | null;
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

type Resolved = { user: SessionUser } | { refused: SessionUser } | null;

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

  /** The signed-in user, after the hourly membership recheck. */
  async function resolve(req: FastifyRequest, reply: FastifyReply): Promise<Resolved> {
    const token = req.cookies[SESSION_COOKIE];
    if (!enabled || !token) return null;
    const t = now();
    const session = await findSession(o.db, token, t);
    if (!session) {
      reply.clearCookie(SESSION_COOKIE, cookieBase);
      return null;
    }
    if (t.getTime() - Date.parse(session.checkedAt) >= recheckMs) {
      try {
        const m = await (o.isMember as MembershipCheck)(session.user.login);
        if (m !== 'active') {
          req.log.info({ login: session.user.login, membership: m }, 'left the sign-in team: sessions ended');
          await deleteUserSessions(o.db, session.user.id);
          reply.clearCookie(SESSION_COOKIE, cookieBase);
          return { refused: session.user };
        }
        await markChecked(o.db, session.tokenHash, t);
      } catch (err) {
        // The session was valid at sign-in: a GitHub outage doesn't lock the team out.
        req.log.warn({ err, login: session.user.login }, 'membership recheck failed; retrying in 5 minutes');
        await markChecked(o.db, session.tokenHash, new Date(t.getTime() - recheckMs + RETRY_MS));
      }
    }
    req.user = session.user;
    return { user: session.user };
  }

  app.decorate('requireUser', async (req: FastifyRequest, reply: FastifyReply) => {
    const r = await resolve(req, reply);
    if (!r) return reply.code(401).send({ error: 'sign-in required', signIn: '/signin' });
    if ('refused' in r) return reply.code(403).send({ error: `not a member of ${teamName}` });
  });

  app.get('/signin', async (req, reply) => {
    const next = safeNext((req.query as { next?: string }).next);
    const r = await resolve(req, reply);
    if (r && 'user' in r) return reply.redirect(next);
    if (!enabled)
      return page(reply, 503, 'Sign-in is not configured', '<p>The Hub has no GitHub App OAuth settings yet.</p>');
    return page(
      reply,
      200,
      'Aurora Hub',
      `<p>For members of team <b>${teamHtml}</b>.</p>
       <p><a class="button" href="/auth/login?next=${encodeURIComponent(next)}">Sign in with GitHub</a></p>`,
    );
  });

  app.get('/auth/login', async (req, reply) => {
    if (!enabled)
      return page(reply, 503, 'Sign-in is not configured', '<p>The Hub has no GitHub App OAuth settings yet.</p>');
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

  // The dashboard for a signed-in member; a bare page when the web app isn't built (tests, dev).
  app.get('/', async (req, reply) => {
    const r = await resolve(req, reply);
    if (!r) return reply.redirect('/signin');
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
