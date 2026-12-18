import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileConfig, secret } from '../../src/config/config.js';
import type { Db } from '../../src/db/client.js';
import { planTasks, syncMeta } from '../../src/db/schema.js';
import { createPlanClient, type PlanApi } from '../../src/plan/client.js';
import {
  FULL_READ_MS,
  forgetOtherProject,
  forgetPlanTasks,
  storePlanTasks,
  syncPlanTasks,
} from '../../src/plan/sync.js';
import { setMeta } from '../../src/sync/sync.js';
import { testDb } from '../helpers/db.js';
import { AREAS, planProject, planTasksOf } from '../helpers/plan.js';

const KEY = 'test-key-not-a-real-one';

describe("It's a Plan's client", () => {
  it('sends the key in its header only, and reads the setup, the newest change and the board', async () => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const { issues, setup } = planProject([{ title: 'Fog', section: 'Rendering' }]);
    const answers: Record<string, unknown> = {
      '/projects/team.AV': { project: { key: 'AV' }, ...setup },
      '/projects/team.AV/issues?limit=1': [{ id: 1001, updatedAt: '2026-12-18T00:00:00Z' }],
      '/projects/team.AV/issues/board': { issues },
    };
    const client = createPlanClient({
      apiUrl: 'https://plan-api.example.org/',
      project: 'team.AV',
      key: KEY,
      fetch: (async (url: string, init: RequestInit) => {
        asked.push({ url, headers: init.headers as Record<string, string> });
        const route = url.replace('https://plan-api.example.org', '');
        return new Response(JSON.stringify(answers[route]), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect((await client.setup()).columns).toHaveLength(6);
    expect(await client.newest()).toEqual({ id: 1001, updatedAt: '2026-12-18T00:00:00Z' });
    expect((await client.board()).map((i) => i.identifier)).toEqual(['AV-1']);
    for (const a of asked) {
      expect(a.headers['x-api-key']).toBe(KEY);
      expect(a.url).not.toContain(KEY);
    }
  });

  it('says which route failed and why, never the key', async () => {
    const client = createPlanClient({
      apiUrl: 'https://plan-api.example.org',
      project: 'team.AV',
      key: KEY,
      fetch: (async () =>
        new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 })) as unknown as typeof fetch,
    });
    const err = await client.board().catch((e: Error) => e);
    expect(String(err)).toContain("It's a Plan GET /projects/team.AV/issues/board answered 401: Invalid API key");
    expect(String(err)).not.toContain(KEY);
  });
});

describe('the tasks sync', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
  });
  afterEach(async () => {
    await close();
  });

  /** A project whose newest change and board the test sets; counts the board reads. */
  function fakePlan(specs: Parameters<typeof planProject>[0]) {
    const state = { project: planProject(specs), newest: { id: 1001, updatedAt: '2026-12-18T00:00:00Z' }, boards: 0 };
    const plan: PlanApi = {
      setup: async () => state.project.setup,
      newest: async () => state.newest,
      board: async () => {
        state.boards++;
        return state.project.issues;
      },
    };
    return { plan, state };
  }

  it('reads the board when the newest change moved or an hour went by, and keeps the summary', async () => {
    const { plan, state } = fakePlan([
      { title: 'Fog', section: 'Priority', state: 'inProgress' },
      { title: 'Rain', section: 'Rendering', areas: ['render'], state: 'gridCheck' },
    ]);
    let changed = 0;
    const ctx = {
      db,
      plan,
      project: 'team.AV',
      rules: { areas: AREAS, gridCheckColumn: 'Grid check' },
      onChanged: () => void changed++,
    };
    const t0 = new Date('2026-12-18T10:00:00Z');

    expect(await syncPlanTasks(ctx, false, t0)).toBe(true);
    expect((await db.select().from(planTasks)).map((t) => [t.identifier, t.state, t.section])).toEqual([
      ['AV-1', 'inProgress', 'Priority'],
      ['AV-2', 'gridCheck', 'Rendering'],
    ]);
    const [meta] = await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks'));
    expect(meta?.value).toMatchObject({
      project: 'team.AV',
      fetchedAt: t0.toISOString(),
      count: 2,
      sections: [
        { name: 'Priority', todo: 0, inProgress: 1, gridCheck: 0, done: 0 },
        { name: 'Rendering', todo: 0, inProgress: 0, gridCheck: 1, done: 0 },
      ],
      priority: [{ identifier: 'AV-1', state: 'inProgress', title: 'Fog' }],
    });

    // Nothing changed: one small request, no board.
    expect(await syncPlanTasks(ctx, false, new Date(t0.getTime() + 5 * 60_000))).toBe(false);
    expect([state.boards, changed]).toEqual([1, 1]);

    // A task moved: read again, and replaced.
    state.project = planProject([{ title: 'Fog', section: 'Priority', state: 'done' }]);
    state.newest = { id: 1001, updatedAt: '2026-12-18T10:06:00Z' };
    expect(await syncPlanTasks(ctx, false, new Date(t0.getTime() + 10 * 60_000))).toBe(true);
    expect((await db.select().from(planTasks)).map((t) => [t.identifier, t.state])).toEqual([['AV-1', 'done']]);

    // An hour on, read again even with no change seen (a deleted issue changes nothing else).
    expect(await syncPlanTasks(ctx, false, new Date(t0.getTime() + 10 * 60_000 + FULL_READ_MS))).toBe(true);
    // Forced (at start): read.
    expect(await syncPlanTasks(ctx, true, new Date(t0.getTime() + 10 * 60_000 + FULL_READ_MS + 1))).toBe(true);
    expect(state.boards).toBe(4);
  });

  it('reads the board over the TASKS.md summary a Hub kept before', async () => {
    await setMeta(db, 'tasks', { oid: 'blob-1', fetchedAt: new Date().toISOString(), sections: [], priority: [] });
    const { plan, state } = fakePlan([{ title: 'Fog' }]);
    const ctx = { db, plan, project: 'team.AV', rules: { areas: AREAS, gridCheckColumn: 'Grid check' } };
    expect(await syncPlanTasks(ctx)).toBe(true);
    expect(state.boards).toBe(1);
  });

  it("drops another project's tasks at start, and reads the configured one even with nothing changed", async () => {
    const { plan, state } = fakePlan([{ title: 'Fog' }]);
    const rules = { areas: AREAS, gridCheckColumn: 'Grid check' };
    await syncPlanTasks({ db, plan, project: 'team.AV', rules });
    expect(await forgetOtherProject(db, 'team.AV')).toBe(false);
    expect(await db.select().from(planTasks)).toHaveLength(1);

    // The configuration names another project: its links must never meet AV's numbers.
    expect(await forgetOtherProject(db, 'team.XY')).toBe(true);
    expect(await db.select().from(planTasks)).toEqual([]);
    expect(await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks'))).toEqual([]);
    // A stored read of another project is never fresh.
    await syncPlanTasks({ db, plan, project: 'team.AV', rules });
    expect(await syncPlanTasks({ db, plan, project: 'team.XY', rules })).toBe(true);
    expect(state.boards).toBe(3);
  });

  it('drops the tasks and their summary with no project to read', async () => {
    const { plan } = fakePlan([{ title: 'Fog' }]);
    await syncPlanTasks({ db, plan, project: 'team.AV', rules: { areas: AREAS, gridCheckColumn: 'Grid check' } });
    await forgetPlanTasks(db);
    expect(await db.select().from(planTasks)).toEqual([]);
    expect(await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks'))).toEqual([]);
  });

  it('drops tasks stored without the summary that names their project', async () => {
    await storePlanTasks(db, planTasksOf([{ title: 'Fog' }]));
    expect(await forgetOtherProject(db, 'team.AV')).toBe(true);
    expect(await db.select().from(planTasks)).toEqual([]);
  });
});

describe("hub.config.yaml's plan", () => {
  const base = { repo: { owner: 'o', name: 'n' }, signIn: { org: 'o', teams: [] } };

  it('is optional, and takes the grid check column and the interval by default', () => {
    expect(FileConfig.parse(base).plan).toBeUndefined();
    expect(
      FileConfig.parse({
        ...base,
        plan: { apiUrl: 'https://plan-api.example.org', webUrl: 'https://plan.example.org', project: 'team.AV' },
      }).plan,
    ).toEqual({
      apiUrl: 'https://plan-api.example.org',
      webUrl: 'https://plan.example.org',
      project: 'team.AV',
      gridCheckColumn: 'Grid check',
      everyMinutes: 5,
    });
    for (const project of ['team/AV', 'team AV', ''])
      expect(() =>
        FileConfig.parse({
          ...base,
          plan: { apiUrl: 'https://a.example.org', webUrl: 'https://b.example.org', project },
        }),
      ).toThrow();
  });

  it('reads the key from PLAN_API_KEY, never from the file', () => {
    expect(secret({ PLAN_API_KEY: KEY }, 'PLAN_API_KEY')).toBe(KEY);
    expect(secret({}, 'PLAN_API_KEY')).toBeNull();
  });
});
