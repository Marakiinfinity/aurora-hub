// Sign-in routes and the session gate. Only the people on the roster
// (src/auth/roster.ts: the sign-in teams' members, the sign-in logins and
// the owners) get a session, with the roles
// those teams give; membership is checked at sign-in and again every hour
// while the session (or one of their personal API tokens) is used, so
// someone removed from every team loses access within the hour, and someone
// moved to another team gets its role. The people the planners list by
// login (./sign-in-people.ts) are let in the same way, through the same
// check. While GitHub can't answer, access goes on (GRACE_MS, OUTAGE_MS),
// then stops until it answers again.

import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Access } from '../access/access.js';
import type { Db } from '../db/client.js';
import { pushSubscriptions } from '../db/schema.js';
import {
  deleteUserTokens,
  findApiToken,
  hasExpired,
  markTokenChecked,
  type TokenScope,
  touchApiToken,
} from './api-tokens.js';
import { type GitHubOAuth, pkceChallenge, randomToken } from './github-oauth.js';
import { registerOAuth } from './oauth.js';
import { clientDirectory, type FetchDocument } from './oauth-clients.js';
import { page } from './pages.js';
import { NO_OWNERS, type Owners, ownerRoles } from './roster.js';
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  findSession,
  hashToken,
  markChecked,
  SESSION_DAYS,
  type SessionUser,
  sameRoles,
  setUserRoles,
} from './sessions.js';
import type { MembershipCheck } from './team.js';
import { registerTokenRoutes } from './token-routes.js';
import type { UserGrants } from './user-grants.js';

// __Host-: the browser only accepts it Secure, on Path=/ and without Domain.
export const SESSION_COOKIE = '__Host-hub_session';
const STATE_COOKIE = '__Host-hub_oauth';
const STATE_MINUTES = 10;
/** How long GitHub's answer on someone's teams holds before it is asked again. */
export const RECHECK_MS = 60 * 60_000;
/** After a failed recheck (GitHub down), try again in 5 minutes, not on every request. */
const RETRY_MS = 5 * 60_000;
/**
 * While the recheck can't get an answer, a session or token stays valid
 * for this long from the last check GitHub answered for it. An outage
 * doesn't lock the team out, but a check that can never succeed (the App
 * lost Members: Read, a revoked token) doesn't keep someone removed from
 * the team in for good either.
 */
const GRACE_MS = 24 * 60 * 60_000;
/**
 * ...and only once its own checks have been failing for this long with
 * none answered: one error from GitHub doesn't lock out someone whose last
 * answer is old because they were away for a few days.
 */
const OUTAGE_MS = 60 * 60_000;
/** A failure record not touched for this long is forgotten (the session or token is gone or unused). */
const FORGET_MS = 7 * 24 * 60 * 60_000;

declare module 'fastify' {
  interface FastifyInstance {
    /**
     * preHandler for the read API: a session or a personal API token; 401
     * without, 403 once off the team, 503 while GitHub can't confirm it.
     */
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** The same for what only the signed-in page may do (token management, the websocket). */
    requireSession: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** A `report` token only: the reporter sending its owner's agent tasks. */
    requireReporter: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /**
     * The user of the session cookie `req` came with, while it holds: not
     * signed out, not expired, still on a sign-in team (the hourly recheck
     * included, and its limit while GitHub can't answer), with their roles
     * now; null once it doesn't. For what outlives its request, the
     * websocket.
     */
    sessionHolds: (req: FastifyRequest) => Promise<SessionUser | null>;
    /**
     * The same for what `requireUser` let in, a session or a read token: the
     * token not deleted nor expired, its owner still on a sign-in team. For a
     * stream an agent holds open (`/api/v1/today/events`). Throws when the
     * database doesn't answer: the next check decides.
     */
    userHolds: (req: FastifyRequest) => Promise<SessionUser | null>;
  }
  interface FastifyRequest {
    user: SessionUser | null;
    /** How `user` was signed in. */
    authVia: 'session' | 'token' | null;
    /** When GitHub last confirmed `user`'s membership for this session or token. */
    confirmedAt: string | null;
    /** The API token `user` came with: its kind and when it expires (null: never). */
    apiToken: { scope: TokenScope; expiresAt: string | null } | null;
  }
}

export interface AuthOptions {
  db: Db;
  publicUrl: string;
  org: string;
  /** The sign-in teams' names, for the pages that say who may sign in (read again each time: the planners can add some). */
  teams: string[] | (() => Promise<string[]>);
  /** Sign-in is off (every protected route refuses) until all three are set. */
  sessionSecret: string | null;
  oauth: GitHubOAuth | null;
  isMember: MembershipCheck | null;
  /**
   * hub.config.yaml `owners`: planners whatever their session says, so a
   * session from before they were made owners needs no recheck to be one.
   */
  owners?: Owners;
  /** Whether the planners listed anyone by login: the pages then say so, without naming them. */
  peopleListed?: () => Promise<boolean>;
  recheckMs?: number;
  now?: () => Date;
  /** Sends the web app's page to a signed-in user at `/`. */
  serveApp?: (reply: FastifyReply) => Promise<unknown> | unknown;
  /** What a user sees (src/access/), for `/api/me`: the page leaves out the views it hides. */
  accessOf?: (user: SessionUser) => Promise<Access>;
  /**
   * People's leave for the Hub to comment as them (./user-grants.ts): null
   * without USER_TOKEN_KEY, and Settings doesn't offer it then.
   */
  grants?: UserGrants | null;
  /** Whether a write uses it (`writes.claims`): otherwise Settings only lets those who gave it stop it. */
  grantsOffered?: boolean;
  /** How the OAuth sign-in reads an app's metadata document (tests give their own). */
  fetchClientDocument?: FetchDocument;
  /** Starts of a sign-in or a grant allowed per client address (SIGN_IN_LIMIT): raised by the browser tests. */
  signInLimit?: { max: number; timeWindow: number };
  /** Someone just gave their leave: their claims held on the Hub only are tried again. */
  onGranted?: (user: SessionUser) => Promise<void>;
}

const cookieBase = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;

/** Starts of a sign-in or of a grant, per client address: 429 past it, with Retry-After. */
export const SIGN_IN_LIMIT = { max: 20, timeWindow: 60_000 };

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

type Resolved =
  | { user: SessionUser; confirmedAt: string }
  | { refused: SessionUser }
  | { unconfirmed: SessionUser }
  | { tokenRefused: string }
  | { expired: string; app: boolean }
  | null;
/**
 * The hourly recheck: still on the team (as GitHub confirmed at
 * `confirmedAt`), off it, or not known for longer than the grace period.
 */
type Recheck = { state: 'member'; confirmedAt: string; roles: string[] } | { state: 'left' } | { state: 'unconfirmed' };
/** What a route lets in: a session, and a token of this scope (none: sessions only). */
type Allow = { session: boolean; token: TokenScope | null };

export async function registerAuth(app: FastifyInstance, o: AuthOptions) {
  const now = o.now ?? (() => new Date());
  const recheckMs = o.recheckMs ?? RECHECK_MS;
  if (o.sessionSecret && o.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  const enabled = !!(o.sessionSecret && o.oauth && o.isMember);
  const redirectUri = `${o.publicUrl}/auth/callback`;
  const names = async () => (typeof o.teams === 'function' ? await o.teams() : o.teams).map((t) => `${o.org}/${t}`);
  // "team Org/Devs", "teams Org/Devs or Org/QA".
  // With no sign-in team (only owners and listed logins get in), the pages say so plainly.
  const NO_TEAM = "the Hub's sign-in teams";
  const teamName = async () => {
    const n = await names();
    return n.length ? `${n.length > 1 ? 'teams' : 'team'} ${n.join(' or ')}` : NO_TEAM;
  };
  const teamHtml = async () => {
    const n = await names();
    return n.length
      ? `${n.length > 1 ? 'teams' : 'team'} ${n.map((x) => `<b>${escapeHtml(x)}</b>`).join(' or ')}`
      : NO_TEAM;
  };
  /** Who else may sign in, after the teams: the planners' list, when it has anyone. */
  const listedToo = async () => ((await o.peopleListed?.()) ? ', or listed by the planners' : '');
  /** The same, for who is refused. */
  const norListed = async () => ((await o.peopleListed?.()) ? ', nor listed by the planners' : '');

  await app.register(cookie, o.sessionSecret ? { secret: o.sessionSecret } : {});
  // Only the routes that name a limit (SIGN_IN_LIMIT), by client address (the one a trusted
  // proxy saw: TRUST_PROXY, src/http/server.ts), kept in this process: each start of a sign-in
  // or a grant sets a cookie and sends someone to GitHub, and nobody needs dozens a minute.
  await app.register(rateLimit, { global: false });
  const signInLimit = o.signInLimit ?? SIGN_IN_LIMIT;
  const owners = o.owners ?? NO_OWNERS;
  app.decorateRequest('user', null);
  app.decorateRequest('authVia', null);
  app.decorateRequest('confirmedAt', null);
  app.decorateRequest('apiToken', null);

  /**
   * Sessions and tokens (by `key`) whose last recheck GitHub didn't answer:
   * since when their checks have failed, and when to try again. Kept here,
   * not in `checked_at`, which stays the last check GitHub answered. Lost on
   * a restart: one more try then, and another OUTAGE_MS.
   */
  const failing = new Map<string, { since: number; retryAt: number }>();

  /**
   * The hourly membership recheck for a session or a token GitHub last
   * confirmed at `checkedAt`. Off every team: everything of theirs is
   * deleted. Their roles follow the teams they are on now.
   */
  async function recheckMembership(
    req: FastifyRequest,
    key: string,
    user: SessionUser,
    checkedAt: string,
    mark: (at: Date) => Promise<void>,
    t: Date,
  ): Promise<Recheck> {
    if (t.getTime() - Date.parse(checkedAt) < recheckMs)
      return { state: 'member', confirmedAt: checkedAt, roles: user.roles };
    const unanswered = (f: { since: number }, at: number): Recheck =>
      at - Date.parse(checkedAt) >= GRACE_MS && at - f.since >= OUTAGE_MS
        ? { state: 'unconfirmed' }
        : { state: 'member', confirmedAt: checkedAt, roles: user.roles };
    const known = failing.get(key);
    if (known && known.retryAt > t.getTime()) return unanswered(known, t.getTime());

    let m: Awaited<ReturnType<MembershipCheck>>;
    try {
      m = await (o.isMember as MembershipCheck)(user.login, user.id);
    } catch (err) {
      // The time of the failure, not of the request: GitHub may have taken minutes.
      const at = now().getTime();
      for (const [k, f] of failing) if (f.retryAt < at - FORGET_MS) failing.delete(k);
      const f = { since: failing.get(key)?.since ?? at, retryAt: at + RETRY_MS };
      failing.set(key, f);
      const r = unanswered(f, at);
      if (r.state === 'member')
        req.log.warn({ err, login: user.login }, 'membership recheck failed; retrying in 5 minutes');
      else
        req.log.error(
          { err, login: user.login, checkedAt, failingSince: new Date(f.since).toISOString() },
          'membership not confirmed by GitHub for a day: refused until it answers',
        );
      return r;
    }
    // Answered: a database error from here on is not GitHub failing.
    failing.delete(key);
    if (m.state !== 'active') {
      req.log.info(
        { login: user.login, membership: m.state },
        'left the sign-in teams: sessions, API tokens and notifications ended',
      );
      await deleteUserSessions(o.db, user.id);
      await deleteUserTokens(o.db, user.id);
      // Their leave to comment as them too, ended on GitHub: the whole authorization.
      await o.grants?.drop(user.id, 'grant');
      // Their devices too: nothing of the team's reaches them any more, not even a ping.
      await o.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
      return { state: 'left' };
    }
    if (!sameRoles(m.roles, user.roles)) {
      req.log.info({ login: user.login, roles: m.roles, was: user.roles }, 'sign-in teams changed: roles updated');
      await setUserRoles(o.db, user.id, m.roles);
    }
    await mark(t);
    return { state: 'member', confirmedAt: t.toISOString(), roles: m.roles };
  }

  /** A session cookie's user: null when unknown or expired, refused once off the team, unconfirmed past the grace. */
  async function sessionUser(req: FastifyRequest, token: string, t: Date): Promise<Resolved> {
    const session = await findSession(o.db, token, t);
    if (!session) return null;
    const mark = (at: Date) => markChecked(o.db, session.tokenHash, at);
    const m = await recheckMembership(req, `s:${session.tokenHash}`, session.user, session.checkedAt, mark, t);
    if (m.state === 'left') return { refused: session.user };
    if (m.state === 'unconfirmed') return { unconfirmed: session.user };
    return {
      user: { ...session.user, roles: await ownerRoles(owners, session.user, m.roles) },
      confirmedAt: m.confirmedAt,
    };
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
      // Before its kind: an expired token is told so whatever it was asked for.
      if (hasExpired(found, t)) return { expired: found.expiresAt as string, app: !!found.app };
      if (found.scope !== allow.token)
        return {
          tokenRefused:
            found.scope === 'report'
              ? 'this token only reports agent tasks: make a read token for the API'
              : 'this needs a token made to report agent tasks',
        };
      const mark = (at: Date) => markTokenChecked(o.db, found.id, at);
      const m = await recheckMembership(req, `t:${found.id}`, found.user, found.checkedAt, mark, t);
      if (m.state === 'left') return { refused: found.user };
      if (m.state === 'unconfirmed') return { unconfirmed: found.user };
      await touchApiToken(o.db, found, t, `${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`);
      const user = { ...found.user, roles: await ownerRoles(owners, found.user, m.roles) };
      req.user = user;
      req.authVia = 'token';
      req.confirmedAt = m.confirmedAt;
      req.apiToken = { scope: found.scope, expiresAt: found.expiresAt };
      return { user, confirmedAt: m.confirmedAt };
    }
    const token = req.cookies[SESSION_COOKIE];
    if (!token || !allow.session) return null;
    const r = await sessionUser(req, token, t);
    // Kept while unconfirmed: the same session works again once GitHub answers.
    if (!r || 'refused' in r) reply.clearCookie(SESSION_COOKIE, cookieBase);
    if (!r || !('user' in r)) return r;
    req.user = r.user;
    req.authVia = 'session';
    req.confirmedAt = r.confirmedAt;
    return r;
  }

  const gate = (allow: Allow) => async (req: FastifyRequest, reply: FastifyReply) => {
    const r = await resolve(req, reply, allow);
    if (!r) {
      if (req.headers.authorization) reply.header('www-authenticate', 'Bearer');
      return reply.code(401).send({ error: 'sign-in required', signIn: '/signin' });
    }
    if ('tokenRefused' in r) return reply.code(403).send({ error: r.tokenRefused });
    if ('expired' in r)
      return reply
        .code(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .send({
          // A signed-in app's hour is up: it renews it with its refresh token.
          error: r.app
            ? 'this access token expired: renew it with the refresh token'
            : `this token expired on ${r.expired.slice(0, 10)}: make a new one in Settings`,
          expired: r.expired,
        });
    if ('refused' in r)
      return reply.code(403).send({
        error: `not a member of ${await teamName()}${await norListed()}`,
      });
    if ('unconfirmed' in r)
      return reply
        .code(503)
        .header('retry-after', String(RETRY_MS / 1000))
        .send({ error: `GitHub has not confirmed membership of ${await teamName()} for a day; try again later` });
  };
  app.decorate('requireUser', gate({ session: true, token: 'read' }));
  app.decorate('requireSession', gate({ session: true, token: null }));
  app.decorate('requireReporter', gate({ session: false, token: 'report' }));
  app.decorate('sessionHolds', async (req: FastifyRequest) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!enabled || !token) return null;
    const r = await sessionUser(req, token, now());
    return r && 'user' in r ? r.user : null;
  });
  app.decorate('userHolds', async (req: FastifyRequest) => {
    if (!enabled) return null;
    const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
    if (!bearer) return app.sessionHolds(req);
    const t = now();
    const found = await findApiToken(o.db, bearer[1] as string);
    if (!found || hasExpired(found, t) || found.scope !== 'read') return null;
    const mark = (at: Date) => markTokenChecked(o.db, found.id, at);
    const m = await recheckMembership(req, `t:${found.id}`, found.user, found.checkedAt, mark, t);
    if (m.state !== 'member') return null;
    // Last used: now, while a stream is open, not when it was opened.
    await touchApiToken(o.db, found, t, 'GET /api/v1/today/events');
    return { ...found.user, roles: await ownerRoles(owners, found.user, m.roles) };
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
      `<p>For members of ${await teamHtml()}${await listedToo()}.</p>
       <p><a class="button" href="/auth/login?next=${encodeURIComponent(next)}">Sign in with GitHub</a></p>`,
    );
  });

  /** To GitHub's authorize page, with this flow's state, PKCE verifier and way back in a signed cookie. */
  /** GitHub's authorize page for a new flow: its state, PKCE verifier and way back go in a signed cookie. */
  const authorizeUrl = (reply: FastifyReply, next: string, grant: boolean) => {
    const state = randomToken();
    const verifier = randomToken();
    // base64url: the cookie value stays plain, with no encoding to round-trip.
    const value = Buffer.from(JSON.stringify({ s: state, v: verifier, n: next, ...(grant ? { g: 1 } : {}) })).toString(
      'base64url',
    );
    reply.setCookie(STATE_COOKIE, value, {
      ...cookieBase,
      signed: true,
      maxAge: STATE_MINUTES * 60,
    });
    return (o.oauth as GitHubOAuth).authorizeUrl({ state, codeChallenge: pkceChallenge(verifier), redirectUri });
  };

  app.get('/auth/login', { config: { rateLimit: signInLimit } }, async (req, reply) => {
    if (!enabled) return page(reply, 503, 'Sign-in is not configured', NOT_CONFIGURED);
    return reply.redirect(authorizeUrl(reply, safeNext((req.query as { next?: string }).next), false));
  });

  // Letting the Hub comment as you (Settings): the same authorization as the sign-in, its tokens kept this time.
  const granting = () => !!(o.grants && o.oauth?.grantFromCode && (o.grantsOffered ?? true));
  async function grantCallback(
    req: FastifyRequest,
    reply: FastifyReply,
    code: string,
    verifier: string,
    next?: string,
  ) {
    const back = '<p><a class="button" href="/?settings=github">Back to Settings</a></p>';
    if (!granting()) return page(reply, 503, 'Not set up here', back);
    // Given by the person signed in here, for themselves alone.
    const r = await resolve(req, reply);
    if (!r || !('user' in r))
      return page(reply, 401, 'Signed out', '<p><a class="button" href="/signin">Sign in</a></p>');
    let granted: Awaited<ReturnType<NonNullable<GitHubOAuth['grantFromCode']>>>;
    try {
      granted = await (o.oauth as Required<GitHubOAuth>).grantFromCode({ code, codeVerifier: verifier, redirectUri });
    } catch (err) {
      req.log.warn({ err }, 'OAuth exchange for a grant failed');
      return page(reply, 502, 'GitHub did not answer', back);
    }
    if (granted.user.id !== r.user.id) {
      // Not kept, and ended: the tokens are someone else's. Their authorization stays theirs on GitHub.
      req.log.warn({ login: r.user.login, as: granted.user.login }, 'grant refused: another GitHub account');
      await o.oauth?.revoke?.(granted.tokens.access, 'token').catch(() => undefined);
      return page(
        reply,
        403,
        'Another GitHub account',
        `<p>GitHub authorized <b>${escapeHtml(granted.user.login)}</b>, but you are signed in here as <b>${escapeHtml(
          r.user.login,
        )}</b>. Sign in to GitHub as ${escapeHtml(r.user.login)}, then try again.</p>${back}`,
      );
    }
    await (o.grants as UserGrants).save(r.user.id, granted.tokens);
    req.log.info({ login: r.user.login }, 'let the Hub comment as them');
    await o.onGranted?.(r.user).catch((err) => req.log.warn({ err }, 'retrying held claims failed'));
    return reply.redirect(safeNext(next));
  }

  app.get('/auth/callback', async (req, reply) => {
    if (!enabled) return page(reply, 503, 'Sign-in is not configured', '');
    const q = req.query as { code?: string; state?: string; error?: string };
    const again = '<p><a class="button" href="/signin">Try again</a></p>';
    const raw = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, cookieBase);
    if (q.error) return page(reply, 400, 'Sign-in cancelled', again);

    let saved: { s?: string; v?: string; n?: string; g?: 1 } | null = null;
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

    if (saved.g) return grantCallback(req, reply, q.code, saved.v, saved.n);

    let user: Awaited<ReturnType<GitHubOAuth['userFromCode']>>;
    try {
      user = await (o.oauth as GitHubOAuth).userFromCode({ code: q.code, codeVerifier: saved.v, redirectUri });
    } catch (err) {
      req.log.warn({ err }, 'OAuth exchange failed');
      return page(reply, 502, 'GitHub sign-in failed', again);
    }

    let membership: Awaited<ReturnType<MembershipCheck>>;
    try {
      // The login is GitHub's answer now: the one place an owner's login is pinned to their account.
      await owners.pin(user.login, user.id);
      membership = await (o.isMember as MembershipCheck)(user.login, user.id);
    } catch (err) {
      // Fail closed: no answer is not a yes.
      req.log.error({ err, login: user.login }, 'team membership check failed');
      return page(reply, 503, 'Could not check team membership', `<p>GitHub did not answer. ${again}</p>`);
    }
    if (membership.state !== 'active') {
      const pending = membership.state === 'pending';
      req.log.info({ login: user.login, membership: membership.state }, 'sign-in refused: not on a sign-in team');
      return page(
        reply,
        403,
        'Not a team member',
        `<p>You are signed in to GitHub as <b>${escapeHtml(user.login)}</b>, who is not ${
          pending ? 'yet an active' : 'a'
        } member of ${await teamHtml()}${await norListed()}.</p>${pending ? '<p>Accept the invitation on GitHub, then sign in again.</p>' : ''}`,
      );
    }

    const token = await createSession(o.db, user, now(), membership.roles);
    req.log.info({ login: user.login, roles: membership.roles }, 'signed in');
    reply.setCookie(SESSION_COOKIE, token, { ...cookieBase, maxAge: SESSION_DAYS * 86_400 });
    return reply.redirect(safeNext(saved.n));
  });

  // The Hub's own pages: the one origin that may sign out or change a setting.
  const origin = new URL(o.publicUrl).origin;
  // The page's Sign out button posts a form, which Fastify refuses (415)
  // without a parser for its type. The parser is scoped to this route and
  // drops the body: added app-wide, every other route would take cross-site
  // form posts that the 415 now turns away.
  await app.register(async (scoped) => {
    scoped.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 1024 },
      (_req, _body, done) => done(null, undefined),
    );
    scoped.post('/auth/logout', async (req, reply) => {
      // Another site's form carries no session cookie (SameSite=Lax), but the
      // browser would still apply the cookie cleared below: anyone could sign
      // people out. A browser names the origin of every form post; a client
      // with no Origin (a script) can only end its own session.
      if (req.headers.origin !== undefined && req.headers.origin !== origin)
        return reply.code(403).send({ error: 'cross-origin request refused' });
      const token = req.cookies[SESSION_COOKIE];
      if (token) await deleteSession(o.db, hashToken(token));
      reply.clearCookie(SESSION_COOKIE, cookieBase);
      return reply.redirect('/signin', 303);
    });
  });

  app.get('/api/me', { preHandler: app.requireUser }, async (req) => {
    const user = req.user as SessionUser;
    // An owner is shown their planner switch, on or off; anyone else gets null.
    const owner = (await owners.has(user.login, user.id))
      ? { planner: await owners.planner(user.login, user.id) }
      : null;
    // A token is told what it is: its kind and when it expires.
    return {
      ...user,
      owner,
      access: (await o.accessOf?.(user)) ?? null,
      token: req.apiToken,
      // Their leave for the Hub to comment as them: null where the Hub keeps none, or doesn't offer it
      // and they gave none (one given before stays theirs to stop).
      grant: await grantOf(user.id),
    };
  });
  async function grantOf(userId: number) {
    if (!o.grants) return null;
    const given = await o.grants.info(userId);
    return given || granting() ? { given } : null;
  }
  // Settings' Allow on GitHub: the page's own request, never a link or another site's form (the exact
  // Origin), which then goes to the address it gets. A redirect from a form would meet the page's
  // `form-action 'self'` (src/http/web.ts), which Chrome applies to the redirect too.
  app.post(
    '/auth/grant',
    { preHandler: app.requireSession, config: { rateLimit: signInLimit } },
    async (req, reply) => {
      if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
      if (!enabled || !granting())
        return reply.code(503).send({ error: 'this Hub keeps no GitHub authorization (no USER_TOKEN_KEY)' });
      return { url: authorizeUrl(reply, '/?settings=github', true) };
    },
  );
  // Settings' Stop: forgotten here, and the token ended on GitHub.
  app.delete('/api/me/grant', { preHandler: app.requireSession }, async (req, reply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
    const user = req.user as SessionUser;
    const was = (await o.grants?.drop(user.id, 'token')) ?? false;
    if (was) req.log.info({ login: user.login }, 'stopped the Hub commenting as them');
    return { given: null };
  });
  // An owner turns the planner role their owning gives on or off, for
  // themselves only: on the page, never with a token. It holds at their next
  // request, and on an open page's socket at its 30-second check.
  app.put('/api/me/owner/planner', { preHandler: app.requireSession }, async (req, reply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
    const on = (req.body as { on?: unknown } | null)?.on;
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be true or false' });
    const user = req.user as SessionUser;
    if (!(await owners.setPlanner(user.login, user.id, on)))
      return reply.code(403).send({ error: 'only the owners in hub.config.yaml have this switch' });
    req.log.info({ login: user.login, planner: on }, `owner turned their planner role ${on ? 'on' : 'off'}`);
    return { planner: on };
  });
  await registerTokenRoutes(app, { db: o.db, publicUrl: o.publicUrl, now });
  // Agents signing in through the browser rather than with a pasted token.
  if (enabled)
    await registerOAuth(app, {
      db: o.db,
      publicUrl: o.publicUrl,
      now,
      clients: clientDirectory(o.db, now, o.fetchClientDocument),
      signedIn: async (req, reply) => {
        if (req.headers.authorization) return null;
        const r = await resolve(req, reply);
        return r && 'user' in r ? r : null;
      },
      limit: signInLimit,
      escape: escapeHtml,
    });

  // The dashboard and the web app's other pages (web/src/route.ts), for a
  // signed-in member; a bare page when the web app isn't built (tests, dev).
  const appPage = async (req: FastifyRequest, reply: FastifyReply) => {
    const r = await resolve(req, reply);
    // Back to the same page once signed in: a link to a PR survives the sign-in.
    if (!r || 'tokenRefused' in r || 'expired' in r)
      return reply.redirect(req.url === '/' ? '/signin' : `/signin?next=${encodeURIComponent(req.url)}`);
    if ('refused' in r)
      return page(
        reply,
        403,
        'Not a team member',
        `<p>You are no longer on ${await teamHtml()}${await norListed()}.</p>`,
      );
    if ('unconfirmed' in r)
      return page(
        reply,
        503,
        'Could not check team membership',
        `<p>GitHub has not confirmed for a day that you are on ${await teamHtml()}. ` +
          'The Hub opens again once it does. Its log says why (<code>docker compose logs hub | grep membership</code>).</p>',
      );
    if (o.serveApp) return o.serveApp(reply);
    return page(
      reply,
      200,
      'Aurora Hub',
      `<p>Signed in as <b>${escapeHtml(r.user.login)}</b>.</p>
       <form method="post" action="/auth/logout"><button type="submit">Sign out</button></form>`,
    );
  };
  for (const path of APP_PAGES) app.get(path, appPage);

  // An address that is no page: a browser gets a page that says so and leads home; an API call,
  // a script or a form post keeps Fastify's JSON. The address alone is shown, escaped, to anyone:
  // it says nothing of the Hub.
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    const browser =
      (req.method === 'GET' || req.method === 'HEAD') &&
      !path.startsWith('/api/') &&
      !path.startsWith('/auth/') &&
      (req.headers.accept ?? '').includes('text/html');
    if (!browser)
      return reply
        .code(404)
        .send({ message: `Route ${req.method}:${req.url} not found`, error: 'Not Found', statusCode: 404 });
    let shown = path;
    try {
      shown = decodeURIComponent(path);
    } catch {}
    return page(
      reply,
      404,
      'Page not found',
      `<p>Nothing lives at <code>${escapeHtml(shown)}</code>: an old link, or a typo.</p>
       <p><a class="button" href="/">Go to your start page</a></p>`,
    );
  });
}

/** The web app's pages, served like `/`; anything else stays a 404. */
export const APP_PAGES = [
  '/',
  // Ship's old address: the web app sends it on to Pull requests.
  '/ship',
  '/pulls',
  '/pulse',
  '/machines',
  '/agents',
  '/releases',
  '/showcase',
  '/reviews',
  '/my-prs',
  '/ideas',
  '/plan',
  // The Control room's steering pages: the Team page and its tabs, Offers.
  '/plan/team',
  '/plan/team/access',
  '/plan/team/sources',
  '/plan/team/history',
  // The Team page's two pages before it: the web app sends them on to it.
  '/plan/priorities',
  '/plan/access',
  '/plan/offers',
  // The closing queue: the QAs' Passes for a planner to close (#183).
  '/plan/closing',
  '/today',
  '/qa',
  // A QA's test of an issue (web/src/TestRun.tsx).
  '/qa/test/:number(^[1-9]\\d{0,8}$)',
  '/contribute',
  // The pages of the dashboard's cards (web/src/nav.ts, CARD_PAGES).
  '/people',
  '/builds',
  '/board',
  '/epics',
  '/crashes',
  '/tasks',
  '/activity',
  '/pr/:number(^[1-9]\\d{0,8}$)',
  '/issue/:number(^[1-9]\\d{0,8}$)',
  '/epic/:number(^[1-9]\\d{0,8}$)',
  '/milestone/:number(^[1-9]\\d{0,8}$)',
  // A GitHub login (src/http/pages.ts LOGIN checks it in full).
  '/person/:login(^[A-Za-z0-9-]{1,39}$)',
  // A planner's View as: someone's home, read only.
  '/plan/as/:login(^[A-Za-z0-9-]{1,39}$)',
];

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
