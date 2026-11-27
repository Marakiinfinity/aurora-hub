import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { crashReports } from '../../src/db/schema.js';
import type { GitHubApi } from '../../src/github/client.js';
import { operationName } from '../../src/github/queries.js';
import { type GqlCrashIssue, storeCrashRest } from '../../src/sync/repo-store.js';
import { syncCrashes } from '../../src/sync/repo-sync.js';
import { getMeta, type SyncContext } from '../../src/sync/sync.js';
import { report, triaged } from '../fixtures/crash-reports/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = 1000001;
let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

const node = (number: number, o: Partial<GqlCrashIssue> = {}): GqlCrashIssue => ({
  number,
  title: `Crash ${number}`,
  url: `https://github.com/x/issues/${number}`,
  state: 'OPEN',
  stateReason: null,
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: `2026-11-2${number % 10}T00:00:00Z`,
  closedAt: null,
  body: triaged(report()),
  ...o,
});

type Page = { nodes: GqlCrashIssue[]; hasNextPage: boolean };

/** GitHub answering CrashIssues with these pages in turn. */
function github(pages: Page[]) {
  const calls: Record<string, unknown>[] = [];
  const gh: GitHubApi = {
    async graphql<T>(q: string, v: Record<string, unknown>) {
      if (operationName(q) !== 'CrashIssues') throw new Error(`unexpected ${operationName(q)}`);
      calls.push(v);
      const page = pages[calls.length - 1] ?? { nodes: [], hasNextPage: false };
      const endCursor = page.hasNextPage ? `c${calls.length}` : null;
      return {
        repository: { crashes: { pageInfo: { hasNextPage: page.hasNextPage, endCursor }, nodes: page.nodes } },
      } as T;
    },
    async get() {
      throw new Error('no REST');
    },
    async getFile() {
      return '';
    },
  };
  const ctx: SyncContext = { db, gh, owner: 'x', name: 'y', hiddenLabels: [], projectName: 'Board' };
  return { ctx, calls };
}

const rows = async () =>
  db.select().from(crashReports).where(eq(crashReports.repoId, REPO)).orderBy(crashReports.number);
const since = async () => ((await getMeta(db, 'crashes')) as { since: string | null } | null)?.since;

describe('crash reports read from GitHub', () => {
  it('reads all of them the first time, page after page, then what changed since, with an overlap', async () => {
    const { ctx, calls } = github([
      {
        nodes: [node(1), node(2, { state: 'CLOSED', stateReason: 'DUPLICATE', closedAt: '2026-11-22T00:00:00Z' })],
        hasNextPage: true,
      },
      // Its body is no report: kept, unread; it carries the label (the query's filter).
      { nodes: [node(3, { body: 'Not a report' })], hasNextPage: false },
    ]);
    const before = Date.now();
    expect(await syncCrashes(ctx, REPO)).toBe(3);
    expect(calls.map((c) => [c.crashesSince, c.endCursor])).toEqual([
      [null, null],
      [null, 'c1'],
    ]);
    expect(
      (await rows()).map((r) => [r.number, r.state, r.stateReason, r.triaged, r.signature, r.version, r.os]),
    ).toEqual([
      [1, 'open', null, true, '0123456789abcdef', '0.8.0', 'Windows'],
      [2, 'closed', 'duplicate', true, '0123456789abcdef', '0.8.0', 'Windows'],
      [3, 'open', null, true, null, null, null],
    ]);
    // The next read starts 5 minutes before this one: the clocks differ.
    const next = Date.parse(String(await since()));
    expect(next).toBeGreaterThanOrEqual(before - 5 * 60_000 - 1000);
    expect(next).toBeLessThanOrEqual(Date.now() - 5 * 60_000 + 1000);
    await syncCrashes(ctx, REPO);
    expect(calls[2]?.crashesSince).toBe(await since().then(() => new Date(next).toISOString()));
  });

  it('goes on from the last change read past 30 pages', async () => {
    const pages = Array.from({ length: 31 }, (_, i) => ({
      nodes: [node(i + 1, { updatedAt: `2026-11-20T00:00:${String(i).padStart(2, '0')}Z` })],
      hasNextPage: true,
    }));
    const { ctx, calls } = github(pages);
    await syncCrashes(ctx, REPO);
    expect(calls).toHaveLength(30);
    expect(await since()).toBe('2026-11-20T00:00:29Z');
  });

  it('keeps where it started from when a page fails', async () => {
    const { ctx } = github([{ nodes: [node(1)], hasNextPage: false }]);
    await syncCrashes(ctx, REPO);
    const first = await since();
    ctx.gh.graphql = async () => {
      throw new Error('GitHub is down');
    };
    await expect(syncCrashes(ctx, REPO)).rejects.toThrow('GitHub is down');
    expect(await since()).toBe(first);
  });
});

describe('crash reports from issues webhooks', () => {
  const issue = (o: Record<string, unknown> = {}) => ({
    number: 7,
    title: 'Crash',
    html_url: 'https://github.com/x/issues/7',
    state: 'open',
    state_reason: null,
    created_at: '2026-11-20T00:00:00Z',
    updated_at: '2026-11-20T00:00:00Z',
    body: report(),
    labels: [],
    ...o,
  });

  it('keeps a report before its triage, its signature once labelled, never older news', async () => {
    await storeCrashRest(db, REPO, issue());
    expect((await rows()).map((r) => [r.triaged, r.signature, r.version])).toEqual([[false, null, '0.8.0']]);
    // A signature in a body nobody labelled is not read.
    await storeCrashRest(db, REPO, issue({ body: triaged(report()), updated_at: '2026-11-20T00:01:00Z' }));
    expect((await rows())[0]?.signature).toBeNull();
    await storeCrashRest(
      db,
      REPO,
      issue({
        body: triaged(report()),
        labels: [{ name: 'Crash-Triaged' }],
        state: 'closed',
        state_reason: 'duplicate',
        updated_at: '2026-11-20T00:02:00Z',
      }),
    );
    expect((await rows()).map((r) => [r.triaged, r.signature, r.state, r.stateReason])).toEqual([
      [true, '0123456789abcdef', 'closed', 'duplicate'],
    ]);
    // A delivery that arrives late doesn't undo it.
    await storeCrashRest(db, REPO, issue({ updated_at: '2026-11-20T00:01:30Z' }));
    expect((await rows())[0]?.triaged).toBe(true);
  });

  it('forgets an issue that is no crash report any more, and keeps none that never was', async () => {
    await storeCrashRest(db, REPO, issue({ number: 8, body: 'A feature request' }));
    expect(await rows()).toEqual([]);
    await storeCrashRest(db, REPO, issue());
    await storeCrashRest(db, REPO, issue({ body: 'Edited away', updated_at: '2026-11-21T00:00:00Z' }));
    expect(await rows()).toEqual([]);
  });
});
