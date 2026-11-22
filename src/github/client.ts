// Access to GitHub, read-only. In production: the App's installation token
// (its own rate limit, not the agents' shared quota). In tests and for the
// offline acceptance check: replayed responses recorded by
// scripts/record-github.sh.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '@octokit/app';
import { operationName } from './queries.js';

export interface GitHubApi {
  graphql<T>(query: string, variables: Record<string, unknown>): Promise<T>;
  /** GET only: the Hub never writes to GitHub. */
  get<T>(route: string, params?: Record<string, unknown>): Promise<T>;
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
}

export interface AppClient extends GitHubApi {
  /** App-level (JWT) GET, for the webhook deliveries API. */
  appGet<T>(route: string, params?: Record<string, unknown>): Promise<T>;
  /** App-level POST to request a redelivery: not a write to the repository. */
  redeliver(deliveryId: number): Promise<void>;
}

export async function createAppClient(o: AppClientOptions): Promise<AppClient> {
  const app = new App({ appId: o.appId, privateKey: o.privateKey });
  const { data: installation } = await app.octokit.request('GET /repos/{owner}/{repo}/installation', {
    owner: o.owner,
    repo: o.repo,
  });
  const octokit = await app.getInstallationOctokit(installation.id);
  return {
    graphql: <T>(query: string, variables: Record<string, unknown>) =>
      octokit.graphql<T>(query, variables as Record<string, never>),
    get: async <T>(route: string, params?: Record<string, unknown>) =>
      (await octokit.request(`GET ${route}`, params)).data as T,
    appGet: async <T>(route: string, params?: Record<string, unknown>) =>
      (await app.octokit.request(`GET ${route}`, params)).data as T,
    redeliver: async (id: number) => {
      await app.octokit.request('POST /app/hook/deliveries/{delivery_id}/attempts', { delivery_id: id });
    },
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
    async get() {
      throw new Error('replay client: REST not recorded');
    },
  };
}
