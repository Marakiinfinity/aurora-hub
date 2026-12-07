// GitHub sign-in: the App's user authorization (OAuth web flow, with PKCE).
// At sign-in the user token only serves to learn who signed in; it is not
// stored. Someone who lets the Hub comment as them goes through the same
// flow from Settings, and that grant's tokens are kept, encrypted
// (./user-grants.ts), refreshed and revoked here.
// Team membership is asked with the App's installation token (./team.ts).

import { createHash, randomBytes } from 'node:crypto';

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

/** A user token and what renews it, as GitHub gave them: null times never expire (expiring tokens off). */
export interface UserTokens {
  access: string;
  accessExpiresAt: string | null;
  refresh: string | null;
  refreshExpiresAt: string | null;
}

export interface GitHubOAuth {
  authorizeUrl(o: { state: string; codeChallenge: string; redirectUri: string }): string;
  /** Trades the callback's code for a user token, then asks GitHub who that is. */
  userFromCode(o: { code: string; codeVerifier: string; redirectUri: string }): Promise<GitHubUser>;
  /** The same, keeping the tokens: someone letting the Hub comment as them. */
  grantFromCode?(o: { code: string; codeVerifier: string; redirectUri: string }): Promise<{
    user: GitHubUser;
    tokens: UserTokens;
  }>;
  /** New tokens for a refresh token; GitHub ends the old ones. Throws OAuthError `bad_refresh_token` once it no longer holds. */
  refresh?(refreshToken: string): Promise<UserTokens>;
  /** Ends one token (`token`), or the whole authorization (`grant`): GitHub's authorize page asks again at the next sign-in. */
  revoke?(accessToken: string, what: 'token' | 'grant'): Promise<void>;
}

export class OAuthError extends Error {
  /** GitHub's error code, when it gave one (`bad_refresh_token`). */
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** A random URL-safe token: OAuth state, PKCE verifier, session token. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

const API_HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'aurora-hub',
  'x-github-api-version': '2022-11-28',
};

interface TokenAnswer {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

/** The tokens of an answer, their lifetimes counted from `at`, when it was asked. */
function tokensOf(t: TokenAnswer, at: number): UserTokens {
  const when = (s: number | undefined) => (s ? new Date(at + s * 1000).toISOString() : null);
  return {
    access: t.access_token as string,
    accessExpiresAt: when(t.expires_in),
    refresh: t.refresh_token ?? null,
    refreshExpiresAt: t.refresh_token ? when(t.refresh_token_expires_in) : null,
  };
}

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  /** Overridable for GitHub Enterprise and tests. */
  webBase?: string;
  apiBase?: string;
  fetch?: typeof fetch;
  /** Where what can't stop a sign-in is said: the sign-in token's revoke failing. */
  log?: (msg: string, err?: unknown) => void;
}

export function githubOAuth(o: OAuthOptions): GitHubOAuth {
  const web = o.webBase ?? 'https://github.com';
  const api = o.apiBase ?? 'https://api.github.com';
  // Never waiting long on GitHub: a renewal runs holding its person's lock (./user-grants.ts).
  const f: typeof fetch = (url, init) => (o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000), ...init });
  /** GitHub's token endpoint: a code or a refresh token traded for tokens. */
  async function tokenRequest(params: Record<string, string>): Promise<TokenAnswer> {
    const res = await f(`${web}/login/oauth/access_token`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: o.clientId, client_secret: o.clientSecret, ...params }),
    });
    // GitHub answers 200 with an `error` field for a bad or used code.
    const token = (await res.json().catch(() => ({}))) as TokenAnswer;
    if (!res.ok || !token.access_token)
      throw new OAuthError(
        `token exchange failed: ${token.error ?? res.status} ${token.error_description ?? ''}`.trim(),
        token.error ?? null,
      );
    return token;
  }
  async function exchange({
    code,
    codeVerifier,
    redirectUri,
  }: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }) {
    const at = Date.now();
    const token = await tokenRequest({ code, redirect_uri: redirectUri, code_verifier: codeVerifier });
    const userRes = await f(`${api}/user`, {
      headers: { ...API_HEADERS, authorization: `Bearer ${token.access_token}` },
    });
    if (!userRes.ok) throw new OAuthError(`GET /user failed: ${userRes.status}`);
    const u = (await userRes.json()) as {
      id: number;
      login: string;
      name?: string | null;
      avatar_url?: string | null;
    };
    return {
      user: { id: u.id, login: u.login, name: u.name ?? null, avatarUrl: u.avatar_url ?? null },
      tokens: tokensOf(token, at),
    };
  }
  async function revoke(accessToken: string, what: 'token' | 'grant') {
    // The App's own credentials: these end the Hub's authorization, nothing in a repository.
    const res = await f(`${api}/applications/${encodeURIComponent(o.clientId)}/${what}`, {
      method: 'DELETE',
      headers: {
        ...API_HEADERS,
        authorization: `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString('base64')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
    // 404: already gone, which is what was asked.
    if (!res.ok && res.status !== 404) throw new OAuthError(`revoking the ${what} failed: ${res.status}`);
  }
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
    async userFromCode(c) {
      const { user, tokens } = await exchange(c);
      // Only to learn who signed in: ended at once, so it never counts among their live tokens.
      // Not waited for: the sign-in goes on whatever GitHub answers.
      void revoke(tokens.access, 'token').catch((err) => o.log?.('revoking the sign-in token failed', err));
      return user;
    },
    grantFromCode: exchange,
    async refresh(refreshToken) {
      return tokensOf(await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }), Date.now());
    },
    revoke,
  };
}
