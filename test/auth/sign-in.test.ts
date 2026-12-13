import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitHubOAuth, GitHubUser } from '../../src/auth/github-oauth.js';
import { RECHECK_MS, SESSION_COOKIE, safeNext } from '../../src/auth/routes.js';
import { loadHubPeople, recheckPersonSoon, removeHubPerson, setHubPerson } from '../../src/auth/sign-in-people.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { sessions, users } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { testDb } from '../helpers/db.js';

const SECRET = 'a-session-secret-of-at-least-32-characters';
const PUBLIC = 'https://hub.example.test';
const ALICE: GitHubUser = { id: 101, login: 'alice', name: 'Alice', avatarUrl: null };
const MALLORY: GitHubUser = { id: 202, login: 'mallory', name: null, avatarUrl: null };
const PAT: GitHubUser = { id: 303, login: 'pat', name: null, avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let clock: Date;
/** Team members as GitHub would answer; `throw` simulates an outage. */
let team: Record<string, Membership['state'] | 'throw'>;
let membershipCalls: string[];
/** The roles of the teams an active member is on: dev unless set. */
let roles: Record<string, string[]>;
let exchanges: { code: string; codeVerifier: string; redirectUri: string }[];
/** The sign-in teams, read again on every page, as the planners can add some. */
let teamNames: string[];
const byCode: Record<string, GitHubUser> = { 'code-alice': ALICE, 'code-mallory': MALLORY, 'code-pat': PAT };

const oauth: GitHubOAuth = {
  authorizeUrl: ({ state, codeChallenge, redirectUri }) =>
    `https://github.test/authorize?state=${state}&challenge=${codeChallenge}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  async userFromCode(o) {
    exchanges.push(o);
    const u = byCode[o.code];
    if (!u) throw new Error('bad code');
    return u;
  },
};

async function build(withAuth = true) {
  app = await buildServer({
    db,
    webhookSecret: 'x',
    auth: withAuth
      ? {
          publicUrl: PUBLIC,
          org: 'Aurora-Viewer',
          teams: async () => teamNames,
          sessionSecret: SECRET,
          oauth,
          isMember: async (login) => {
            membershipCalls.push(login);
            const m = team[login] ?? 'none';
            if (m === 'throw') throw Object.assign(new Error('GitHub is down'), { status: 502 });
            return m === 'active' ? { state: 'active', roles: roles[login] ?? ['dev'] } : { state: m };
          },
          now: () => clock,
        }
      : undefined,
  });
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  clock = new Date('2026-11-22T10:00:00Z');
  team = { alice: 'active', pat: 'pending' };
  membershipCalls = [];
  roles = {};
  exchanges = [];
  teamNames = ['Devs'];
  await build();
});
afterEach(async () => {
  await app.close();
  await close();
});

/** Every cookie the response sets, by name, with its attributes. */
function setCookies(res: { headers: Record<string, unknown> }) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw as string] : [];
  return Object.fromEntries(list.map((c: string) => [c.slice(0, c.indexOf('=')), c]));
}
const cookieValue = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1, cookie.indexOf(';'));

/** Runs the OAuth dance as `code`'s user; returns the callback response. */
async function signIn(code: string, next = '/') {
  const login = await app.inject({ method: 'GET', url: `/auth/login?next=${encodeURIComponent(next)}` });
  expect(login.statusCode).toBe(302);
  const state = new URL(login.headers.location as string).searchParams.get('state') as string;
  const stateCookie = setCookies(login)['__Host-hub_oauth'];
  return app.inject({
    method: 'GET',
    url: `/auth/callback?code=${code}&state=${state}`,
    cookies: { '__Host-hub_oauth': cookieValue(stateCookie) },
  });
}

function me(token?: string) {
  return app.inject({ method: 'GET', url: '/api/me', cookies: token ? { [SESSION_COOKIE]: token } : {} });
}

describe('sign-in', () => {
  it('sends the browser to GitHub with state, PKCE and the public callback URL', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/login' });
    expect(res.statusCode).toBe(302);
    const url = new URL(res.headers.location as string);
    expect(url.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('challenge')).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('redirect_uri')).toBe(`${PUBLIC}/auth/callback`);
    const c = setCookies(res)['__Host-hub_oauth'];
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Lax/);
    expect(c).toMatch(/Path=\//);
  });

  it('lets a team member in with a secure session cookie', async () => {
    const res = await signIn('code-alice', '/widgets?x=1');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/widgets?x=1');
    const c = setCookies(res)[SESSION_COOKIE];
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Lax/);
    expect(c).toMatch(/Max-Age=2592000/);
    expect(exchanges[0].redirectUri).toBe(`${PUBLIC}/auth/callback`);

    const r = await me(cookieValue(c));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 101, login: 'alice', name: 'Alice' });
    // Only the token's hash is stored.
    const [row] = await db.select().from(sessions);
    expect(row.tokenHash).not.toBe(cookieValue(c));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives a member their teams' roles, and follows a move to another team at the recheck", async () => {
    roles.alice = ['qa'];
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    expect((await me(token)).json()).toMatchObject({ login: 'alice', roles: ['qa'] });
    expect((await db.select({ roles: users.roles }).from(users))[0]?.roles).toEqual(['qa']);

    roles.alice = ['dev', 'qa'];
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await me(token)).json()).toMatchObject({ roles: ['dev', 'qa'] });
    expect((await db.select({ roles: users.roles }).from(users))[0]?.roles).toEqual(['dev', 'qa']);
  });

  it('refuses someone who is not on the team', async () => {
    const res = await signIn('code-mallory');
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('mallory');
    expect(res.body).toContain('Aurora-Viewer/Devs');
    expect(setCookies(res)[SESSION_COOKIE]).toBeUndefined();
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect(await db.select().from(users)).toHaveLength(0);
    expect(membershipCalls).toEqual(['mallory']);
  });

  it('lets in someone the planners listed, by their GitHub account, with the role they gave', async () => {
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'contributor' }, 'pm');
    const res = await signIn('code-mallory');
    expect(res.statusCode).toBe(302);
    const token = cookieValue(setCookies(res)[SESSION_COOKIE]);
    expect((await me(token)).json()).toMatchObject({ login: 'mallory', roles: ['contributor'] });
    // On a team as well: both roles.
    team.mallory = 'active';
    roles.mallory = ['qa'];
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await me(token)).json()).toMatchObject({ roles: ['qa', 'contributor'] });
  });

  it('refuses whoever took up a login the listed person gave up, and follows their rename', async () => {
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'contributor' }, 'pm');
    byCode['code-taker'] = { id: 909, login: 'mallory', name: null, avatarUrl: null };
    expect((await signIn('code-taker')).statusCode).toBe(403);
    // The listed person, under the name they took.
    byCode['code-renamed'] = { ...MALLORY, login: 'mal' };
    expect((await signIn('code-renamed')).statusCode).toBe(302);
    expect((await loadHubPeople(db)).map((p) => p.login)).toEqual(['mal']);
  });

  it('signs out someone taken off the list at once, even while GitHub cannot answer', async () => {
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'contributor' }, 'pm');
    const token = cookieValue(setCookies(await signIn('code-mallory'))[SESSION_COOKIE]);
    expect((await me(token)).statusCode).toBe(200);
    team.mallory = 'throw';
    await removeHubPerson(db, 'Mallory', 'pm');
    expect((await me(token)).statusCode).toBe(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('gives a listed person a new role at their next check', async () => {
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'contributor' }, 'pm');
    const token = cookieValue(setCookies(await signIn('code-mallory'))[SESSION_COOKIE]);
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'docs' }, 'pm');
    await recheckPersonSoon(db, MALLORY.id, clock, RECHECK_MS);
    expect((await me(token)).json()).toMatchObject({ roles: ['docs'] });
  });

  it('says the planners list people, without naming them', async () => {
    expect((await app.inject({ url: '/signin' })).body).not.toContain('listed');
    await setHubPerson(db, { id: MALLORY.id, login: 'mallory', role: 'contributor' }, 'pm');
    const page = (await app.inject({ url: '/signin' })).body;
    expect(page).toContain('team <b>Aurora-Viewer/Devs</b>, or listed by the planners.');
    expect(page).not.toContain('mallory');
    expect((await signIn('code-pat')).body).toContain(', nor listed by the planners.');
  });

  it('names the sign-in teams as they are now', async () => {
    expect((await app.inject({ url: '/signin' })).body).toContain('team <b>Aurora-Viewer/Devs</b>');
    teamNames = ['Devs', 'qa-mac'];
    expect((await app.inject({ url: '/signin' })).body).toContain(
      'teams <b>Aurora-Viewer/Devs</b> or <b>Aurora-Viewer/qa-mac</b>',
    );
  });

  it('refuses a pending invitation', async () => {
    const res = await signIn('code-pat');
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain('Accept the invitation');
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('refuses when GitHub cannot say whether the user is a member', async () => {
    team.alice = 'throw';
    const res = await signIn('code-alice');
    expect(res.statusCode).toBe(503);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('refuses a callback whose state does not match, or comes without the state cookie', async () => {
    const login = await app.inject({ method: 'GET', url: '/auth/login' });
    const stateCookie = cookieValue(setCookies(login)['__Host-hub_oauth']);
    const wrong = await app.inject({
      method: 'GET',
      url: '/auth/callback?code=code-alice&state=forged',
      cookies: { '__Host-hub_oauth': stateCookie },
    });
    expect(wrong.statusCode).toBe(400);
    const state = new URL(login.headers.location as string).searchParams.get('state');
    const noCookie = await app.inject({ method: 'GET', url: `/auth/callback?code=code-alice&state=${state}` });
    expect(noCookie.statusCode).toBe(400);
    // A state cookie not signed by the Hub.
    const unsigned = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=code-alice&state=${state}`,
      cookies: { '__Host-hub_oauth': JSON.stringify({ s: state, v: 'v', n: '/' }) },
    });
    expect(unsigned.statusCode).toBe(400);
    expect(exchanges).toHaveLength(0);
  });

  it('shows the cancellation when the user declines on GitHub', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/callback?error=access_denied&state=x' });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Sign-in cancelled');
  });

  it('refuses the API without a session, or with an unknown one', async () => {
    expect((await me()).statusCode).toBe(401);
    expect((await me('made-up-token')).statusCode).toBe(401);
  });

  it('ends the session when it expires', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    clock = new Date(clock.getTime() + 31 * 86_400_000);
    team.alice = 'active';
    expect((await me(token)).statusCode).toBe(401);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('rechecks membership after an hour and signs out someone removed from the team', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    clock = new Date(clock.getTime() + 30 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    expect(membershipCalls).toEqual(['alice']); // only at sign-in

    clock = new Date(clock.getTime() + 31 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    expect(membershipCalls).toEqual(['alice', 'alice']);

    delete team.alice;
    clock = new Date(clock.getTime() + 61 * 60_000);
    const r = await me(token);
    expect(r.statusCode).toBe(403);
    expect(await db.select().from(sessions).where(eq(sessions.userId, 101))).toHaveLength(0);
    expect((await me(token)).statusCode).toBe(401);
  });

  it('keeps the session through a GitHub outage and retries in 5 minutes', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    expect((await me(token)).statusCode).toBe(200);
    expect(membershipCalls).toHaveLength(2); // sign-in, then one failed recheck
    clock = new Date(clock.getTime() + 5 * 60_000);
    team.alice = 'none';
    expect((await me(token)).statusCode).toBe(403);
  });

  it('stops after a day without an answer from GitHub, and opens again once it answers', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    const signedInAt = clock.getTime();
    team.alice = 'throw';
    // Retried every 5 minutes, valid all along, for a day from the last answer.
    for (const minutes of [61, 23 * 60 + 59]) {
      clock = new Date(signedInAt + minutes * 60_000);
      expect((await me(token)).statusCode).toBe(200);
    }
    clock = new Date(signedInAt + 24 * 60 * 60_000 + 60_000);
    const r = await me(token);
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatch(/not confirmed membership of team Aurora-Viewer\/Devs/);
    expect(setCookies(r)[SESSION_COOKIE]).toBeUndefined(); // the cookie is kept
    const home = await app.inject({ method: 'GET', url: '/', cookies: { [SESSION_COOKIE]: token } });
    expect(home.statusCode).toBe(503);
    expect(home.body).toContain('Could not check team membership');
    expect(setCookies(home)[SESSION_COOKIE]).toBeUndefined();
    expect(await db.select().from(sessions)).toHaveLength(1);
    // Refused while waiting for the next try, without asking GitHub on every request.
    const calls = membershipCalls.length;
    expect((await me(token)).statusCode).toBe(503);
    expect(membershipCalls).toHaveLength(calls);

    team.alice = 'active';
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    const [s] = await db.select().from(sessions);
    expect(Date.parse(s?.checkedAt ?? '')).toBe(clock.getTime());
  });

  it('keeps someone back from days away through a GitHub error', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 3 * 24 * 60 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    team.alice = 'active';
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
  });

  it('still signs out someone GitHub says left the team, after a day without answers', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    team.alice = 'throw';
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await me(token)).statusCode).toBe(200);
    clock = new Date(clock.getTime() + 24 * 60 * 60_000);
    expect((await me(token)).statusCode).toBe(503);
    delete team.alice;
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await me(token)).statusCode).toBe(403);
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it('signs out', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    const res = await app.inject({ method: 'POST', url: '/auth/logout', cookies: { [SESSION_COOKIE]: token } });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/signin');
    expect(setCookies(res)[SESSION_COOKIE]).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/);
    expect((await me(token)).statusCode).toBe(401);
  });

  it('signs out from the page, whose Sign out button posts a form', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    // As a browser posts a form with no field: a form content type, an empty body, its origin.
    const post = (origin: string) =>
      app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
        cookies: { [SESSION_COOKIE]: token },
        payload: '',
      });
    // Another site's form clears nothing: it can't sign people out.
    const other = await post('https://evil.test');
    expect(other.statusCode).toBe(403);
    expect(setCookies(other)[SESSION_COOKIE]).toBeUndefined();
    expect((await me(token)).statusCode).toBe(200);

    const res = await post(PUBLIC);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/signin');
    expect((await me(token)).statusCode).toBe(401);
  });

  it('takes form posts on sign-out alone: the other routes still refuse them', async () => {
    const token = cookieValue(setCookies(await signIn('code-alice'))[SESSION_COOKIE]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC },
      cookies: { [SESSION_COOKIE]: token },
      payload: 'name=x',
    });
    expect(res.statusCode).toBe(415);
  });

  it('sends a visitor without a session from / to the sign-in page', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/signin');
    const page = await app.inject({ method: 'GET', url: '/signin' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('serves a PR page to a member, and brings a visitor back to it after sign-in', async () => {
    const res = await app.inject({ method: 'GET', url: '/pr/4732' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/signin?next=%2Fpr%2F4732');
    const page = await app.inject({ method: 'GET', url: '/signin?next=%2Fpr%2F4732' });
    expect(page.body).toContain('/auth/login?next=%2Fpr%2F4732');
    const back = await signIn('code-alice', '/pr/4732');
    expect(back.headers.location).toBe('/pr/4732');
    const token = cookieValue(setCookies(back)[SESSION_COOKIE]);
    expect(
      (await app.inject({ method: 'GET', url: '/pr/4732', cookies: { [SESSION_COOKIE]: token } })).statusCode,
    ).toBe(200);
    for (const url of [
      '/ship',
      '/pulls',
      '/today',
      '/qa',
      '/people',
      '/builds',
      '/board',
      '/epics',
      '/crashes',
      '/tasks',
      '/activity',
      '/person/some-one',
      '/epic/20',
      '/milestone/3',
      '/issue/930',
    ])
      expect((await app.inject({ method: 'GET', url, cookies: { [SESSION_COOKIE]: token } })).statusCode).toBe(200);
    for (const url of [
      '/pr/abc',
      '/pr/0',
      '/pr/42/x',
      '/person/a%20b',
      '/epic/0',
      '/milestone/x',
      '/issue/0',
      '/issue/x',
    ])
      expect((await app.inject({ method: 'GET', url, cookies: { [SESSION_COOKIE]: token } })).statusCode).toBe(404);
  });

  it('answers an unknown address with a page for a browser, and JSON for the rest', async () => {
    const html = await app.inject({ method: 'GET', url: '/team', headers: { accept: 'text/html,*/*' } });
    expect(html.statusCode).toBe(404);
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.body).toContain('Page not found');
    expect(html.body).toContain('<code>/team</code>');
    expect(html.body).toContain('href="/"');
    // The address is escaped, never markup.
    const odd = await app.inject({ method: 'GET', url: '/a%3Cb%3E', headers: { accept: 'text/html' } });
    expect(odd.body).not.toContain('<b>');
    // An API or a script keeps Fastify's JSON.
    for (const [url, accept] of [
      ['/api/nothing', 'text/html'],
      ['/team', 'application/json'],
    ] as const) {
      const res = await app.inject({ method: 'GET', url, headers: { accept } });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ statusCode: 404 });
    }
    expect((await app.inject({ method: 'POST', url: '/team', headers: { accept: 'text/html' } })).json()).toMatchObject(
      {
        statusCode: 404,
      },
    );
  });

  it('refuses everything while sign-in is not configured', async () => {
    await app.close();
    await build(false);
    expect((await app.inject({ method: 'GET', url: '/auth/login' })).statusCode).toBe(503);
    expect((await me('anything')).statusCode).toBe(401);
    // Health and the webhook stay open.
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });

  it('only follows local paths after sign-in', () => {
    expect(safeNext('/prs?x=1')).toBe('/prs?x=1');
    for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', 'evil', '/a\nb', undefined, ['/']]) {
      expect(safeNext(bad)).toBe('/');
    }
  });

  it('refuses a short session secret', async () => {
    await expect(
      buildServer({
        db,
        webhookSecret: 'x',
        auth: {
          publicUrl: PUBLIC,
          org: 'o',
          teams: ['t'],
          sessionSecret: 'short',
          oauth,
          isMember: async () => ({ state: 'active', roles: ['dev'] }),
        },
      }),
    ).rejects.toThrow(/32 characters/);
  });
});
