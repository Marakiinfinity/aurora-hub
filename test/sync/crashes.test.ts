import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { crashReports } from '../../src/db/schema.js';
import type { GitHubApi } from '../../src/github/client.js';
import { operationName } from '../../src/github/queries.js';
import { type GqlCrashIssue, storeCrashRest } from '../../src/sync/repo-store.js';
import { syncRepoState } from '../../src/sync/repo-sync.js';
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
  labels: { nodes: [{ name: 'crash-triaged' }] },
  ...o,
});

type Page = { nodes: GqlCrashIssue[]; hasNextPage: boolean };

/** GitHub answering RepoState, then CrashIssues, with these pages in turn. */
function github(pages: Page[]) {
  const calls: { op: string; since: unknown }[] = [];
  const gh: GitHubApi = {
    async graphql<T>(q: string, v: Record<string, unknown>) {
      const op = operationName(q);
      calls.push({ op, since: v.crashesSince });
      const page = pages[calls.length - 1] ?? { nodes: [], hasNextPage: false };
      const crashes = { pageInfo: { hasNextPage: page.hasNextPage }, nodes: page.nodes };
      if (op === 'CrashIssues') return { repository: { crashes } } as T;
      return {
        repository: {
          databaseId: REPO,
          defaultBranchRef: null,
          tasks: null,
          milestones: { nodes: [] },
          releases: { nodes: [] },
          crashes,
        },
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

describe('crash reports from the repository state', () => {
  it('keeps what the triage wrote, all of them first, then only what changed', async () => {
    const { ctx, calls } = github([
      {
        nodes: [node(1), node(2, { state: 'CLOSED', stateReason: 'DUPLICATE', closedAt: '2026-11-22T00:00:00Z' })],
        hasNextPage: true,
      },
      // Labelled, but its body is no report: kept, unread.
      { nodes: [node(3, { body: 'Not a report' })], hasNextPage: false },
      { nodes: [], hasNextPage: false },
    ]);
    const before = new Date().toISOString();
    await syncRepoState(ctx, REPO);
    // All of them the first time: past the first page, the next ones from the last change read.
    expect(calls).toEqual([
      { op: 'RepoState', since: null },
      { op: 'CrashIssues', since: '2026-11-22T00:00:00Z' },
    ]);
    expect((await rows()).map((r) => [r.number, r.state, r.stateReason, r.signature, r.version, r.kind, r.os])).toEqual(
      [
        [1, 'open', null, '0123456789abcdef', '0.8.0', 'Native exception 0xC0000005', 'Windows'],
        [2, 'closed', 'duplicate', '0123456789abcdef', '0.8.0', 'Native exception 0xC0000005', 'Windows'],
        [3, 'open', null, null, null, null, null],
      ],
    );
    // Then only what changed since that read.
    const since = ((await getMeta(db, 'crashes')) as { since: string }).since;
    expect(since >= before).toBe(true);
    await syncRepoState(ctx, REPO);
    expect(calls[2]).toEqual({ op: 'RepoState', since });
  });

  it('goes on from the last change read when a page cannot move past it', async () => {
    const same = '2026-11-23T00:00:00Z';
    const { ctx, calls } = github([
      { nodes: [node(1, { updatedAt: same })], hasNextPage: true },
      { nodes: [node(2, { updatedAt: same })], hasNextPage: true },
    ]);
    await syncRepoState(ctx, REPO);
    expect(calls.map((c) => c.op)).toEqual(['RepoState', 'CrashIssues']);
    expect(((await getMeta(db, 'crashes')) as { since: string }).since).toBe(same);
  });

  it('reads no crash from an older recording, and keeps no cursor', async () => {
    const { ctx } = github([]);
    ctx.gh.graphql = async <T>() =>
      ({
        repository: {
          databaseId: REPO,
          defaultBranchRef: null,
          tasks: null,
          milestones: { nodes: [] },
          releases: { nodes: [] },
        },
      }) as T;
    await syncRepoState(ctx, REPO);
    expect(await rows()).toEqual([]);
    expect(await getMeta(db, 'crashes')).toBeNull();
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
