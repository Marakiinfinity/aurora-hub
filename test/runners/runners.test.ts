import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { runnerJobs } from '../../src/db/schema.js';
import { selfHosted, storeRunnerJob } from '../../src/sync/repo-store.js';
import { syncRunnerJobs } from '../../src/sync/repo-sync.js';
import type { SyncContext } from '../../src/sync/sync.js';
import { buildRunners, runnerLabels, type SnapshotRunnerJob } from '../../src/widgets/phase2.js';
import { testDb } from '../helpers/db.js';

const REPO = 1000001;
const NOW = new Date('2026-11-26T12:00:00Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

const job = (o: Partial<SnapshotRunnerJob>): SnapshotRunnerJob => ({
  id: 1,
  name: 'build',
  workflow: 'CI',
  labels: ['self-hosted', 'aurora-mini'],
  runnerName: null,
  status: 'queued',
  conclusion: null,
  url: 'u',
  createdAt: ago(5),
  startedAt: null,
  completedAt: null,
  ...o,
});

describe('runners from their jobs', () => {
  it('is null with no self-hosted job this week', () => {
    expect(buildRunners([], NOW)).toBeNull();
  });

  it('gives each runner its last job and whether it is busy', () => {
    const m = buildRunners(
      [
        job({
          id: 1,
          runnerName: 'mini',
          status: 'completed',
          conclusion: 'success',
          startedAt: ago(90),
          completedAt: ago(60),
        }),
        job({ id: 2, runnerName: 'mini', status: 'in_progress', name: 'tests', startedAt: ago(10) }),
        job({
          id: 3,
          runnerName: 'mac',
          labels: ['self-hosted', 'macOS', 'ARM64', 'aurora-mac'],
          status: 'completed',
          conclusion: 'failure',
          startedAt: ago(300),
          completedAt: ago(280),
        }),
      ],
      NOW,
    );
    expect(m?.runners).toEqual([
      expect.objectContaining({ name: 'mac', labels: ['aurora-mac'], busy: false, seenAt: ago(280) }),
      expect.objectContaining({ name: 'mini', busy: true, seenAt: ago(10) }),
    ]);
    expect(m?.runners[1]?.lastJob).toMatchObject({ name: 'tests', status: 'in_progress' });
    expect(m?.waiting).toEqual([]);
  });

  it('groups queued jobs by labels, oldest first, leaving out approvals and day-old leftovers', () => {
    const m = buildRunners(
      [
        job({ id: 1, createdAt: ago(20), url: 'oldest' }),
        job({ id: 2, createdAt: ago(3) }),
        job({ id: 3, labels: ['self-hosted', 'macOS', 'aurora-mac'], createdAt: ago(40), url: 'mac' }),
        job({ id: 4, status: 'waiting', createdAt: ago(100) }),
        job({ id: 5, createdAt: ago(25 * 60) }),
      ],
      NOW,
    );
    expect(m?.waiting).toEqual([
      { labels: ['aurora-mac'], count: 1, since: ago(40), url: 'mac' },
      { labels: ['aurora-mini'], count: 2, since: ago(20), url: 'oldest' },
    ]);
    expect(m?.runners).toEqual([]);
  });

  it('keeps the labels that tell runners apart', () => {
    expect(runnerLabels(['self-hosted', 'Linux', 'X64', 'aurora-mini'])).toEqual(['aurora-mini']);
    expect(runnerLabels(['self-hosted', 'linux'])).toEqual(['self-hosted']);
    expect(selfHosted(['Self-Hosted'])).toBe(true);
    expect(selfHosted(['ubuntu-latest'])).toBe(false);
    expect(selfHosted(undefined)).toBe(false);
  });
});

describe('runner job storage', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
  });
  afterEach(async () => close());

  const rest = (o: Record<string, unknown>) => ({
    id: 10,
    run_id: 7,
    name: 'build',
    workflow_name: 'CI',
    labels: ['self-hosted', 'aurora-mini'],
    status: 'queued',
    html_url: 'u',
    created_at: ago(30),
    ...o,
  });

  it('keeps self-hosted jobs only, and a late queued event never moves one back', async () => {
    await storeRunnerJob(db, REPO, rest({ id: 11, labels: ['ubuntu-latest'] }));
    await storeRunnerJob(
      db,
      REPO,
      rest({
        status: 'completed',
        conclusion: 'success',
        runner_name: 'mini',
        started_at: ago(20),
        completed_at: ago(10),
      }),
    );
    await storeRunnerJob(db, REPO, rest({}));
    const rows = await db.select().from(runnerJobs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 10, status: 'completed', conclusion: 'success', runnerName: 'mini' });
  });

  it('the reconcile reads stale open jobs again and drops those GitHub no longer has', async () => {
    // Created just now on the real clock: the reconcile first prunes jobs over a week old.
    const created_at = new Date().toISOString();
    await storeRunnerJob(db, REPO, rest({ id: 20, created_at }));
    await storeRunnerJob(db, REPO, rest({ id: 21, created_at }));
    await storeRunnerJob(db, REPO, rest({ id: 22, created_at }));
    // 20 and 21 were last touched 30 minutes ago; 22 just now.
    await db.update(runnerJobs).set({ updatedAt: new Date(Date.now() - 30 * 60_000).toISOString() });
    await db.update(runnerJobs).set({ updatedAt: new Date().toISOString() }).where(eq(runnerJobs.id, 22));
    const asked: unknown[] = [];
    const gh = {
      get: async (_route: string, params?: Record<string, unknown>) => {
        asked.push(params?.job_id);
        if (params?.job_id === 21) throw Object.assign(new Error('Not Found'), { status: 404 });
        return rest({ id: 20, status: 'completed', conclusion: 'cancelled', completed_at: ago(1) });
      },
    };
    await syncRunnerJobs({ db, gh, owner: 'Aurora-Viewer', name: 'Aurora-Viewer' } as unknown as SyncContext, REPO);
    expect(asked.sort()).toEqual([20, 21]);
    const rows = await db.select().from(runnerJobs).orderBy(runnerJobs.id);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [20, 'completed'],
      [22, 'queued'],
    ]);
  });
});
