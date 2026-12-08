// Access to GitHub, for reading: in production the App's installation
// token (its own rate limit, not the agents' shared quota), or a personal
// access token when there is no App (docs/github-app.md, "Without the
// App"); in tests and for the offline acceptance check, replayed responses
// recorded by scripts/record-github.sh. The few writes the Hub makes are in
// ./writes.ts alone (docs/writes.md), with the App only.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '@octokit/app';
import { Octokit } from '@octokit/core';
import { operationName } from './queries.js';
import { createWriter, type GitHubWriter } from './writes.js';

export type GqlPath = (string | number)[];

export interface GraphqlOptions {
  /**
   * For a query that asks for items by number or node id: an item GitHub
   * doesn't have (a deleted PR) comes back null with a NOT_FOUND error at
   * its path, one level under the root field (`['repository', 'p12']`,
   * `['nodes', 3]`). Given this, such an answer is kept and each path
   * reported; without it, or for a NOT_FOUND anywhere else, the request fails.
   */
  onMissing?: (path: GqlPath) => void;
}

export interface GitHubApi {
  graphql<T>(query: string, variables: Record<string, unknown>, opts?: GraphqlOptions): Promise<T>;
  /** GET only: writes go through ./writes.ts. */
  get<T>(route: string, params?: Record<string, unknown>): Promise<T>;
  /** A file's raw text (the contents API's raw media type: files up to 100 MB). */
  getFile(owner: string, repo: string, path: string): Promise<string>;
}

const RAW = { accept: 'application/vnd.github.raw+json' };

/** Waits between tries of a failed GraphQL request (then gives up). */
const RETRY_MS = [2_000, 8_000, 20_000];

export class GitHubResponseError extends Error {
  constructor(
    message: string,
    /** Worth another try: a cut or non-JSON answer, a 5xx, a timeout, a dropped connection. */
    readonly transient: boolean,
  ) {
    super(message);
    this.name = 'GitHubResponseError';
  }
}

/** GitHub said to wait: the client's requests of that quota fail like this until `until`, without reaching GitHub. */
export class GitHubRateLimitError extends GitHubResponseError {
  constructor(
    readonly until: Date,
    why: string,
    /** GitHub's own answer, when this is it (its message and documentation link). */
    cause?: unknown,
  ) {
    super(`GitHub rate limit (${why}): paused until ${until.toISOString()}`, false);
    this.name = 'GitHubRateLimitError';
    if (cause !== undefined) this.cause = cause;
  }
}

type Requester = (
  route: string,
  options: Record<string, unknown>,
) => Promise<{
  status: number;
  headers: Record<string, unknown>;
  data: unknown;
}>;

/** A secondary limit that names no time: wait a minute, doubling while it lasts, as GitHub advises. */
const SECONDARY_MS = 60_000;
const SECONDARY_MAX_MS = 15 * 60_000;
/** A refused request waits at least this long: a reset already past by our clock may not be by GitHub's. */
const MIN_PAUSE_MS = 60_000;

const headerOf = (headers: Record<string, unknown> | undefined, name: string) => {
  const v = headers?.[name];
  return v === undefined || v === null ? undefined : String(v);
};

/** When the hour's quota comes back, from `x-ratelimit-reset` (epoch seconds). */
function resetAt(headers: Record<string, unknown> | undefined): number | null {
  const reset = Number(headerOf(headers, 'x-ratelimit-reset'));
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : null;
}

/**
 * One client's requests, held back while GitHub rate-limits it. GitHub asks
 * integrations to stop until a limit resets, and may block one that keeps
 * asking; the sync would otherwise try again every 2 seconds. So once GitHub
 * says so (a 403 or 429 with `retry-after` or an empty quota, a secondary
 * limit, or GraphQL's RATE_LIMITED), requests fail at once with
 * GitHubRateLimitError until then. An answer that used the hour's last
 * request (`x-ratelimit-remaining: 0`) pauses until the reset too.
 *
 * GraphQL and REST have quotas of their own (`x-ratelimit-resource`): an
 * empty one pauses only its requests, so the REST membership check behind
 * sign-in goes on when GraphQL's quota is used up. A secondary limit pauses
 * everything.
 */
export function rateLimitGate(request: Requester, now: () => number = Date.now): Requester {
  /** When each quota ('graphql', 'core', …) and the secondary limit ('*') may be asked again. */
  const until = new Map<string, number>();
  let strikes = 0;
  const resourceOf = (route: string) => (route === 'POST /graphql' ? 'graphql' : 'core');
  const pause = (key: string, at: number, why: string, cause?: unknown) => {
    const end = Math.max(until.get(key) ?? 0, at);
    until.set(key, end);
    return new GitHubRateLimitError(new Date(end), why, cause);
  };
  /** A secondary limit: one wait for every request already refused by it, doubling only after it. */
  const secondary = (t: number, why: string, cause?: unknown) => {
    const current = until.get('*') ?? 0;
    if (current > t) return pause('*', current, why, cause);
    return pause('*', t + Math.min(SECONDARY_MS * 2 ** strikes++, SECONDARY_MAX_MS), why, cause);
  };

  return async (route, options) => {
    const resource = resourceOf(route);
    const t = now();
    const waitUntil = Math.max(until.get(resource) ?? 0, until.get('*') ?? 0);
    if (t < waitUntil) throw new GitHubRateLimitError(new Date(waitUntil), 'waiting');
    let res: Awaited<ReturnType<Requester>>;
    try {
      res = await request(route, options);
    } catch (err) {
      const e = err as { status?: number; message?: string; response?: { headers?: Record<string, unknown> } };
      if (e.status !== 403 && e.status !== 429) throw err;
      const headers = e.response?.headers;
      const at = now();
      const retryAfter = Number(headerOf(headers, 'retry-after'));
      if (headerOf(headers, 'retry-after') !== undefined && Number.isFinite(retryAfter))
        throw pause('*', at + Math.max(retryAfter * 1000, 1000), `${e.status}, retry-after ${retryAfter}s`, err);
      const reset = resetAt(headers);
      if (headerOf(headers, 'x-ratelimit-remaining') === '0' && reset !== null) {
        const key = headerOf(headers, 'x-ratelimit-resource') ?? resource;
        throw pause(key, Math.max(reset, at + MIN_PAUSE_MS), `${e.status}, ${key} quota used up`, err);
      }
      if (e.status === 429 || /secondary rate limit|abuse/i.test(e.message ?? ''))
        throw secondary(at, `${e.status}, secondary limit`, err);
      // A 403 for anything else (a missing permission) is not a limit.
      throw err;
    }
    const at = now();
    const reset = resetAt(res.headers);
    const key = headerOf(res.headers, 'x-ratelimit-resource') ?? resource;
    // When the quota this answer used up comes back; null while some is left.
    const emptyUntil = headerOf(res.headers, 'x-ratelimit-remaining') === '0' ? reset : null;
    const errors = (res.data as { errors?: { type?: string; message?: string }[] } | undefined)?.errors;
    if (Array.isArray(errors) && errors.some((e) => e?.type === 'RATE_LIMITED')) {
      // The quota used up, or (quota left) a secondary limit reported in the body.
      if (emptyUntil !== null)
        throw pause(key, Math.max(emptyUntil, at + MIN_PAUSE_MS), `GraphQL RATE_LIMITED, ${key} quota used up`, errors);
      throw secondary(at, 'GraphQL RATE_LIMITED', errors);
    }
    strikes = 0;
    if (emptyUntil !== null) pause(key, emptyUntil, `${key} quota used up`);
    return res;
  };
}

/**
 * POST /graphql with checks Octokit's own `graphql()` lacks: when GitHub's
 * answer isn't JSON (cut off by a timeout, or an HTML error page), Octokit
 * returns `undefined` instead of failing. Here such an answer, a 5xx, a
 * dropped connection or a GraphQL timeout is retried, then reported with
 * what came back.
 */
export function checkedGraphql(request: Requester, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  return async <T>(query: string, variables: Record<string, unknown>, opts: GraphqlOptions = {}): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      let answer: { data: T; missing: GqlPath[] };
      try {
        answer = await graphqlOnce<T>(request, query, variables, !!opts.onMissing);
      } catch (err) {
        const transient = err instanceof GitHubResponseError ? err.transient : isTransient(err);
        const wait = RETRY_MS[attempt];
        if (!transient || wait === undefined) throw err;
        await sleep(wait);
        continue;
      }
      // Outside the retries: the caller's own error is not GitHub's to retry.
      for (const path of answer.missing) opts.onMissing?.(path);
      return answer.data;
    }
  };
}

async function graphqlOnce<T>(
  request: Requester,
  query: string,
  variables: Record<string, unknown>,
  takesMissing: boolean,
): Promise<{ data: T; missing: GqlPath[] }> {
  const res = await request('POST /graphql', { query, variables });
  const body = res.data as
    | { data?: T; errors?: { message?: string; type?: string; path?: GqlPath }[] }
    | string
    | undefined;
  if (!body || typeof body !== 'object') {
    const text = typeof body === 'string' ? body : '';
    throw new GitHubResponseError(
      `GitHub answered HTTP ${res.status} (${String(res.headers['content-type'] ?? 'no content type')}, ` +
        `${text.length} characters) that isn't JSON: ${JSON.stringify(text.slice(0, 160))}…${JSON.stringify(text.slice(-80))}`,
      true,
    );
  }
  if (body.errors?.length) {
    // A field the token may not see (a classic token and an organisation
    // field, say) comes back null with a FORBIDDEN error: the rest is good.
    // A NOT_FOUND is kept only where the caller can take an item missing:
    // anywhere else its null may have bubbled up and emptied a list or an
    // object, and storing that would lose data.
    const missing = (e: { type?: string; path?: GqlPath }): e is { path: GqlPath } =>
      takesMissing && e.type === 'NOT_FOUND' && e.path?.length === 2;
    if (body.data && body.errors.every((e) => e.type === 'FORBIDDEN' || missing(e)))
      return { data: body.data, missing: body.errors.filter(missing).map((e) => e.path) };
    const messages = body.errors.map((e) => e.message ?? e.type ?? 'unknown error');
    throw new GitHubResponseError(
      `GitHub GraphQL errors: ${messages.join('; ')}`,
      messages.some((m) => /timeout|timed out|something went wrong/i.test(m)),
    );
  }
  if (!body.data) throw new GitHubResponseError(`GitHub answered HTTP ${res.status} without data`, true);
  return { data: body.data, missing: [] };
}

/** A 5xx is worth another try, and a network error; a rate limit's 403/429 is not (it says when to come back). */
function isTransient(err: unknown): boolean {
  const status = (err as { status?: number }).status;
  if (typeof status === 'number') return status >= 500;
  return true;
}

type Gql = { pageInfo?: { hasNextPage: boolean; endCursor: string | null } };

/** Follows `pageInfo` through every page of a connection found by `pick`. */
export async function paginate<T, N>(
  gh: GitHubApi,
  query: string,
  variables: Record<string, unknown>,
  pick: (data: T) => (Gql & { nodes: N[] }) | null | undefined,
  onPage?: (data: T) => void,
): Promise<N[]> {
  const out: N[] = [];
  let endCursor: string | null = null;
  for (;;) {
    const data: T = await gh.graphql<T>(query, { ...variables, endCursor });
    onPage?.(data);
    const conn = pick(data);
    if (!conn) break;
    out.push(...conn.nodes);
    if (!conn.pageInfo?.hasNextPage) break;
    endCursor = conn.pageInfo.endCursor;
  }
  return out;
}

export interface AppClientOptions {
  appId: string;
  privateKey: string;
  owner: string;
  repo: string;
  /** The user token `login` let the Hub keep, to comment as them (src/auth/user-grants.ts). */
  personToken?: (login: string) => Promise<string | null>;
  /** GitHub refused that token (401: revoked on GitHub): false when the Hub keeps it, to try again. */
  personRefused?: (login: string, token: string) => Promise<boolean>;
}

export interface AppClient extends GitHubApi {
  /** App-level (JWT) GET, for the webhook deliveries API. */
  appGet<T>(route: string, params?: Record<string, unknown>): Promise<T>;
  /** App-level POST to request a redelivery: not a write to the repository. */
  redeliver(deliveryId: number): Promise<void>;
  /** The write path's calls, with the installation token behind the same rate-limit gate. */
  writer: GitHubWriter;
  /**
   * The permissions the organisation granted the installation, as GitHub
   * lists them (`issues: 'write'`…): what the App's settings ask for only
   * once an owner accepted it.
   */
  permissions: Record<string, string>;
}

export async function createAppClient(o: AppClientOptions): Promise<AppClient> {
  const app = new App({ appId: o.appId, privateKey: o.privateKey });
  const { data: installation } = await app.octokit.request('GET /repos/{owner}/{repo}/installation', {
    owner: o.owner,
    repo: o.repo,
  });
  const octokit = await app.getInstallationOctokit(installation.id);
  // The installation and the App itself have quotas of their own.
  const request = rateLimitGate(octokit.request as unknown as Requester);
  const appRequest = rateLimitGate(app.octokit.request as unknown as Requester);
  return {
    graphql: checkedGraphql(request),
    get: async <T>(route: string, params?: Record<string, unknown>) =>
      (await request(`GET ${route}`, params ?? {})).data as T,
    getFile: async (owner, repo, path) =>
      String((await request('GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path, headers: RAW })).data),
    appGet: async <T>(route: string, params?: Record<string, unknown>) =>
      (await appRequest(`GET ${route}`, params ?? {})).data as T,
    redeliver: async (id: number) => {
      await appRequest('POST /app/hook/deliveries/{delivery_id}/attempts', { delivery_id: id });
    },
    permissions: { ...((installation as { permissions?: Record<string, string> }).permissions ?? {}) },
    writer: createWriter(request, o.owner, o.repo, async (login) => {
      const token = await o.personToken?.(login);
      if (!token) return null;
      // Their own quota: a gate of its own, made for this one request.
      const send = rateLimitGate(new Octokit({ auth: token, userAgent: 'aurora-hub' }).request as unknown as Requester);
      const refused = o.personRefused;
      return refusedAsFinal(send, login, refused && ((l) => refused(l, token)));
    }),
  };
}

/**
 * A person's requests: GitHub refusing their token (401, revoked on GitHub
 * before it ran out) is told (`refused`: the Hub forgets it) and fails the
 * write for good (403), never tried again for an hour; unless the Hub keeps
 * it (`refused` false: just renewed), and the write is tried again.
 */
export function refusedAsFinal(
  send: Requester,
  login: string,
  refused?: (login: string) => Promise<boolean>,
): Requester {
  return async (route, options) => {
    try {
      return await send(route, options);
    } catch (err) {
      if ((err as { status?: number }).status !== 401) throw err;
      if (refused && !(await refused(login))) throw err;
      throw Object.assign(new Error(`GitHub refused ${login}'s authorization: they allow it again in Settings`), {
        status: 403,
      });
    }
  };
}

/**
 * Classic token scopes that allow writing: anything but the `read:` ones (and
 * `user:email`, which only reads). An empty list (no scope) reads public data.
 */
export function writeScopes(header: string): string[] {
  return header
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('read:') && x !== 'user:email');
}

export interface TokenClient extends GitHubApi {
  /** Whose token it is, for the start-up log. */
  login: string;
  /** Classic token scopes, or null for a fine-grained token (not readable). */
  scopes: string[] | null;
}

/**
 * A personal access token, when the team has no App. It must be read-only:
 * a classic token with any write scope is refused, so the Hub can't write to
 * GitHub even by mistake. A fine-grained token's permissions can't be read
 * back; docs/github-app.md says which to grant.
 */
export async function createTokenClient(token: string, o: { baseUrl?: string } = {}): Promise<TokenClient> {
  const octokit = new Octokit({ auth: token, userAgent: 'aurora-hub', ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}) });
  const res = await octokit.request('GET /user');
  const header = res.headers['x-oauth-scopes'];
  const scopes =
    typeof header === 'string'
      ? header
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
      : null;
  const writes = writeScopes(typeof header === 'string' ? header : '');
  if (writes.length) {
    throw new Error(
      `GITHUB_TOKEN has write scopes (${writes.join(', ')}): create one with only read:org and read:project`,
    );
  }
  const request = rateLimitGate(octokit.request as unknown as Requester);
  return {
    login: res.data.login,
    scopes,
    graphql: checkedGraphql(request),
    get: async <T>(route: string, params?: Record<string, unknown>) =>
      (await request(`GET ${route}`, params ?? {})).data as T,
    getFile: async (owner, repo, path) =>
      String((await request('GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path, headers: RAW })).data),
  };
}

/**
 * Replays recorded responses: <dir>/<OperationName>.json holds an array of
 * pages (each a GraphQL `data` object). A request with `endCursor` gets the
 * page after the one whose cursor it carries.
 */
export function replayClient(dir: string): GitHubApi {
  const cache = new Map<string, unknown[]>();
  const pages = (op: string) => {
    if (!cache.has(op)) cache.set(op, JSON.parse(readFileSync(join(dir, `${op}.json`), 'utf8')));
    return cache.get(op) as unknown[];
  };
  return {
    async graphql<T>(query: string, variables: Record<string, unknown>) {
      const list = pages(operationName(query));
      const cursor = variables.endCursor;
      if (!cursor) return list[0] as T;
      const i = list.findIndex((p) => JSON.stringify(p).includes(`"endCursor":${JSON.stringify(cursor)}`));
      if (i < 0 || i + 1 >= list.length) throw new Error(`no recorded page after cursor ${String(cursor)}`);
      return list[i + 1] as T;
    },
    async get<T>(route: string) {
      // The merge-queue runs, when recorded; no other REST request is.
      if (route === '/repos/{owner}/{repo}/actions/runs')
        return JSON.parse(readFileSync(join(dir, 'QueueRuns.json'), 'utf8')) as T;
      throw new Error(`replay client: ${route} not recorded`);
    },
    async getFile(_owner, _repo, path) {
      return readFileSync(join(dir, path), 'utf8');
    },
  };
}
