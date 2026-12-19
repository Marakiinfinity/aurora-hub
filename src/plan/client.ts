// It's a Plan's REST API, read-only, for the Viewer's tasks: the project's
// setup, the newest change, and every issue of its board. The key goes in
// the `x-api-key` header and nowhere else: never in an address, a log line
// or an error message.

import type { PlanColumn, PlanIssue, PlanLabel } from '../domain/plan-tasks.js';

export interface PlanProjectSetup {
  columns: PlanColumn[];
  labels: PlanLabel[];
}

/** The issue changed last: a new one means a new read. */
export interface PlanNewest {
  id: number;
  updatedAt: string;
}

export interface PlanApi {
  setup(): Promise<PlanProjectSetup>;
  newest(): Promise<PlanNewest | null>;
  /** Every issue on the project's board, with its description and labels. */
  board(): Promise<PlanIssue[]>;
}

export class PlanApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'PlanApiError';
  }
}

export interface PlanClientOptions {
  apiUrl: string;
  /** The project's ref: `<team>.<KEY>`. */
  project: string;
  key: string;
  fetch?: typeof fetch;
  /** Per request; the board of thousands of issues takes seconds. */
  timeoutMs?: number;
}

export function createPlanClient(o: PlanClientOptions): PlanApi {
  const base = o.apiUrl.replace(/\/$/, '');
  const project = `/projects/${encodeURIComponent(o.project)}`;
  const doFetch = o.fetch ?? fetch;
  const get = async <T>(route: string): Promise<T> => {
    let res: Response;
    try {
      res = await doFetch(base + route, {
        headers: { 'x-api-key': o.key, accept: 'application/json' },
        signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
      });
    } catch (err) {
      // The route and the cause only: the request, which holds the key, stays out.
      throw new PlanApiError(`It's a Plan GET ${route}: ${(err as Error).message ?? err}`, null);
    }
    if (!res.ok) {
      let why = '';
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body?.error === 'string') why = `: ${body.error.slice(0, 200)}`;
      } catch {
        // Not JSON: the status says enough.
      }
      throw new PlanApiError(`It's a Plan GET ${route} answered ${res.status}${why}`, res.status);
    }
    return (await res.json()) as T;
  };
  return {
    async setup() {
      const r = await get<{ columns?: PlanColumn[]; labels?: PlanLabel[] }>(project);
      return { columns: r.columns ?? [], labels: r.labels ?? [] };
    },
    async newest() {
      // With no sort, the list is the most recently updated first.
      const r = await get<{ id: number; updatedAt: string }[]>(`${project}/issues?limit=1`);
      const first = Array.isArray(r) ? r[0] : undefined;
      return first ? { id: first.id, updatedAt: first.updatedAt } : null;
    },
    async board() {
      const r = await get<{ issues?: PlanIssue[] }>(`${project}/issues/board`);
      if (!Array.isArray(r?.issues))
        throw new PlanApiError(`It's a Plan GET ${project}/issues/board: no issues list`, 200);
      return r.issues;
    },
  };
}
