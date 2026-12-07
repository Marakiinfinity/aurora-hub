import { describe, expect, it } from 'vitest';
import { githubOAuth, OAuthError, pkceChallenge } from '../../src/auth/github-oauth.js';
import { teamMembership } from '../../src/auth/team.js';

type Call = { url: string; init?: RequestInit };

function fakeFetch(answers: Record<string, { status?: number; body: unknown }>, calls: Call[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const a = answers[url];
    if (!a) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  }) as typeof fetch;
}

describe('GitHub OAuth client', () => {
  const base = { clientId: 'Iv1.client', clientSecret: 'client-secret' };

  it('builds the authorize URL with S256 PKCE and no sign-up', () => {
    const url = new URL(
      githubOAuth(base).authorizeUrl({ state: 's', codeChallenge: 'c', redirectUri: 'https://h/cb' }),
    );
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'Iv1.client',
      redirect_uri: 'https://h/cb',
      state: 's',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      allow_signup: 'false',
    });
  });

  it('trades the code for a token and asks who the user is', async () => {
    const calls: Call[] = [];
    const oauth = githubOAuth({
      ...base,
      fetch: fakeFetch(
        {
          'https://github.com/login/oauth/access_token': { body: { access_token: 'ghu_token' } },
          'https://api.github.com/user': { body: { id: 7, login: 'alice', name: 'Alice', avatar_url: 'https://a/7' } },
        },
        calls,
      ),
    });
    const user = await oauth.userFromCode({ code: 'c0de', codeVerifier: 'ver', redirectUri: 'https://h/cb' });
    expect(user).toEqual({ id: 7, login: 'alice', name: 'Alice', avatarUrl: 'https://a/7' });
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({
      client_id: 'Iv1.client',
      client_secret: 'client-secret',
      code: 'c0de',
      redirect_uri: 'https://h/cb',
      code_verifier: 'ver',
    });
    expect((calls[1].init?.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer ghu_token');
    // Its token only said who it is: revoked with the App's own credentials, not waited for.
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[2]?.url).toBe('https://api.github.com/applications/Iv1.client/token');
    expect(calls[2]?.init?.method).toBe('DELETE');
    expect(JSON.parse(calls[2]?.init?.body as string)).toEqual({ access_token: 'ghu_token' });
    expect((calls[2]?.init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Basic ${Buffer.from('Iv1.client:client-secret').toString('base64')}`,
    );
  });

  it('signs in whatever the revoke of its token does, and says when it fails', async () => {
    const logged: string[] = [];
    let release!: () => void;
    const hanging = new Promise<void>((r) => {
      release = r;
    });
    const oauth = githubOAuth({
      ...base,
      log: (msg) => logged.push(msg),
      fetch: (async (url: string, init?: RequestInit) => {
        if (url.endsWith('/access_token')) return new Response(JSON.stringify({ access_token: 'ghu_token' }));
        if (url.endsWith('/user')) return new Response(JSON.stringify({ id: 7, login: 'alice' }));
        // GitHub not answering the revoke, then failing it.
        await hanging;
        return new Response('nope', { status: 500 });
      }) as typeof fetch,
    });
    expect(await oauth.userFromCode({ code: 'c', codeVerifier: 'v', redirectUri: 'r' })).toMatchObject({ id: 7 });
    expect(logged).toEqual([]);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(logged).toEqual(['revoking the sign-in token failed']);
  });

  it('fails on the error GitHub returns with status 200', async () => {
    const oauth = githubOAuth({
      ...base,
      fetch: fakeFetch(
        { 'https://github.com/login/oauth/access_token': { body: { error: 'bad_verification_code' } } },
        [],
      ),
    });
    await expect(oauth.userFromCode({ code: 'x', codeVerifier: 'v', redirectUri: 'r' })).rejects.toThrow(OAuthError);
  });

  it('computes the RFC 7636 S256 challenge', () => {
    // RFC 7636, appendix B.
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('team membership', () => {
  const gh = (answer: () => unknown) => ({
    get: async <T>(route: string, params?: Record<string, unknown>) => {
      expect(route).toBe('/orgs/{org}/teams/{team_slug}/memberships/{username}');
      expect(params).toEqual({ org: 'Aurora-Viewer', team_slug: 'Devs', username: 'alice' });
      return answer() as T;
    },
  });

  it('reads active, pending and not found', async () => {
    expect(
      await teamMembership(
        gh(() => ({ state: 'active' })),
        'Aurora-Viewer',
        [{ team: 'Devs', role: 'dev' }],
      )('alice'),
    ).toEqual({ state: 'active', roles: ['dev'] });
    expect(
      await teamMembership(
        gh(() => ({ state: 'pending' })),
        'Aurora-Viewer',
        [{ team: 'Devs', role: 'dev' }],
      )('alice'),
    ).toEqual({ state: 'pending' });
    const notFound = gh(() => {
      throw Object.assign(new Error('Not Found'), { status: 404 });
    });
    expect(await teamMembership(notFound, 'Aurora-Viewer', [{ team: 'Devs', role: 'dev' }])('alice')).toEqual({
      state: 'none',
    });
  });

  it('passes on other errors instead of guessing', async () => {
    const forbidden = gh(() => {
      throw Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    });
    await expect(teamMembership(forbidden, 'Aurora-Viewer', [{ team: 'Devs', role: 'dev' }])('alice')).rejects.toThrow(
      /not accessible/,
    );
  });

  it('gives the roles of every team the login is on', async () => {
    const states: Record<string, string> = { Devs: 'active', QA: 'active', Docs: 'pending' };
    const multi = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        const state = states[params?.team_slug as string];
        if (!state) throw Object.assign(new Error('Not Found'), { status: 404 });
        return { state } as T;
      },
    };
    const teams = [
      { team: 'Devs', role: 'dev' },
      { team: 'QA', role: 'qa' },
      { team: 'Docs', role: 'docs' },
      { team: 'Leads', role: 'dev' },
    ];
    expect(await teamMembership(multi, 'Aurora-Viewer', teams)('alice')).toEqual({
      state: 'active',
      roles: ['dev', 'qa'],
    });
    states.Devs = 'pending';
    states.QA = 'pending';
    expect(await teamMembership(multi, 'Aurora-Viewer', teams)('alice')).toEqual({ state: 'pending' });
  });
});
