// GitHub sign-in: the App's user authorization (OAuth web flow, with PKCE).
// The user token only serves to learn who signed in; it is not stored.
// Team membership is asked with the App's installation token (./team.ts).

import { createHash, randomBytes } from 'node:crypto';

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface GitHubOAuth {
  authorizeUrl(o: { state: string; codeChallenge: string; redirectUri: string }): string;
  /** Trades the callback's code for a user token, then asks GitHub who that is. */
  userFromCode(o: { code: string; codeVerifier: string; redirectUri: string }): Promise<GitHubUser>;
}

export class OAuthError extends Error {}

/** A random URL-safe token: OAuth state, PKCE verifier, session token. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Overridable for GitHub Enterprise and tests. */
  webBase?: string;
  apiBase?: string;
  fetch?: typeof fetch;
}

export function githubOAuth(o: OAuthOptions): GitHubOAuth {
  const web = o.webBase ?? 'https://github.com';
  const api = o.apiBase ?? 'https://api.github.com';
  const f = o.fetch ?? fetch;
  return {
    authorizeUrl({ state, codeChallenge, redirectUri }) {
      const q = new URLSearchParams({
        client_id: o.clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        allow_signup: 'false',
      });
      return `${web}/login/oauth/authorize?${q}`;
    },
    async userFromCode({ code, codeVerifier, redirectUri }) {
      const tokenRes = await f(`${web}/login/oauth/access_token`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: o.clientId,
          client_secret: o.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      });
      // GitHub answers 200 with an `error` field for a bad or used code.
      const token = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };
      if (!tokenRes.ok || !token.access_token) {
        throw new OAuthError(
          `token exchange failed: ${token.error ?? tokenRes.status} ${token.error_description ?? ''}`.trim(),
        );
      }
      const userRes = await f(`${api}/user`, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token.access_token}`,
          'user-agent': 'aurora-hub',
          'x-github-api-version': '2022-11-28',
        },
      });
      if (!userRes.ok) throw new OAuthError(`GET /user failed: ${userRes.status}`);
      const u = (await userRes.json()) as {
        id: number;
        login: string;
        name?: string | null;
        avatar_url?: string | null;
      };
      return { id: u.id, login: u.login, name: u.name ?? null, avatarUrl: u.avatar_url ?? null };
    },
  };
}
