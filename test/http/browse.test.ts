import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { storePlanTasks } from '../../src/plan/sync.js';
import { localBus } from '../../src/redis.js';
import { priorityOf, storeIssueNode } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';
import { PLAN, planTasksOf } from '../helpers/plan.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let token: string;

const PRIORITY = ['Urgent', 'High', 'Medium', 'Low'];
function issue(
  n: number,
  o: {
    status?: string;
    type?: string;
    priority?: string;
    assignees?: string[];
    title?: string;
    created?: string;
    updated?: string;
    sub?: [number, number];
    labels?: string[];
    bot?: boolean;
  },
) {
  return {
    id: `I_${n}`,
    number: n,
    title: o.title ?? `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: 'OPEN' as const,
    createdAt: o.created ?? '2026-11-01T00:00:00Z',
    updatedAt: o.updated ?? '2026-11-20T00:00:00Z',
    author: o.bot ? { login: 'renovate[bot]', __typename: 'Bot' } : { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    issueType: o.type ? { name: o.type } : null,
    parent: null,
    subIssuesSummary: o.sub ? { total: o.sub[0], completed: o.sub[1] } : { total: 0, completed: 0 },
    issueFieldValues: {
      nodes: o.priority
        ? [{ name: o.priority, field: { name: 'Priority', options: PRIORITY.map((name) => ({ name })) } }]
        : [],
    },
    projectItems: {
      nodes: o.status
        ? [
            {
              createdAt: '2026-11-01T00:00:00Z',
              project: { title: 'Aurora Team Planning' },
              status: { name: o.status },
            },
          ]
        : [],
    },
  };
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  // Read as a dev who sees every PR and issue and no QA work, as a planner can set the role: the rule itself is tested in test/access.
  await setAccessRule(db, { role: 'dev' }, { ...EVERYTHING, qa: 'none' }, 'pm');
  const bus = localBus();
  app = await buildServer({
    db,
    bus,
    widgets: new WidgetService({ db, bus, config: { repo: REPO, bots: [] } }),
    plan: PLAN,
    webhookSecret: 'x',
    auth: {
      publicUrl: 'https://hub.example.test',
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
    },
  });
  await createSession(db, ALICE, new Date(), ['dev']);
  token = (await createApiToken(db, ALICE.id, 'read', new Date()))?.token as string;
  await upsertRepoInfo(db, REPO);
  const rows = [
    issue(1, { status: 'Triage', created: '2026-11-10T00:00:00Z' }),
    issue(2, { status: 'Triage', created: '2026-10-01T00:00:00Z', title: 'Crash on login' }),
    issue(3, { status: 'Todo', priority: 'Low', updated: '2026-11-25T00:00:00Z' }),
    issue(4, { status: 'Todo', priority: 'Urgent', assignees: ['alice'], labels: ['render'] }),
    issue(5, { status: 'Todo', updated: '2026-11-26T00:00:00Z' }),
    issue(6, { type: 'Epic', title: '1.0 HUDs', sub: [27, 20], priority: 'High' }),
    issue(7, { status: 'Todo', bot: true }),
  ];
  for (const r of rows) await storeIssueNode(db, REPO.id, r, 'Aurora Team Planning');
});
afterEach(async () => {
  await app.close();
  await close();
});

const get = (url: string) => app.inject({ url, headers: { authorization: `Bearer ${token}` } });

describe('the board browser', () => {
  it('lists each Status with its count, plus Epics and all open issues, bots left out', async () => {
    const res = (await get('/api/board?list=Todo')).json();
    const count = (key: string) => res.lists.find((l: { key: string }) => l.key === key)?.count;
    expect([count('Triage'), count('Todo'), count('In progress'), count('epics'), count('all')]).toEqual([
      2, 3, 0, 1, 6,
    ]);
    // By priority (none last), then the latest update.
    expect(res.items.map((i: { number: number }) => i.number)).toEqual([4, 3, 5]);
    expect(res.items[0]).toMatchObject({ priority: 'Urgent', assignees: ['alice'], labels: ['render'] });
  });

  it('sorts Triage oldest first, and shows an epic with its progress', async () => {
    expect((await get('/api/board')).json().items.map((i: { number: number }) => i.number)).toEqual([2, 1]);
    const epics = (await get('/api/board?list=epics')).json();
    expect(epics.items).toMatchObject([{ number: 6, type: 'Epic', sub: { total: 27, done: 20 }, priority: 'High' }]);
  });

  it('searches number, title, labels and assignees, and narrows to mine', async () => {
    const titles = (await get('/api/board?list=all&q=crash')).json();
    expect(titles.items.map((i: { number: number }) => i.number)).toEqual([2]);
    expect((await get('/api/board?list=all&q=render alice')).json().total).toBe(1);
    expect((await get('/api/board?list=all&q=%234')).json().items.map((i: { number: number }) => i.number)).toEqual([
      4,
    ]);
    const mine = (await get('/api/board?list=Todo&mine=1')).json();
    expect(mine.items.map((i: { number: number }) => i.number)).toEqual([4]);
    expect(mine.lists.find((l: { key: string }) => l.key === 'Triage').count).toBe(0);
  });

  it('needs a sign-in', async () => {
    expect((await app.inject({ url: '/api/board' })).statusCode).toBe(401);
  });

  it('reads the Priority rank from the field options', () => {
    expect(priorityOf(issue(1, { priority: 'Medium' }))).toEqual({ name: 'Medium', rank: 2 });
    expect(priorityOf(issue(1, {}))).toEqual({ name: null, rank: null });
  });
});

describe('the tasks browser', () => {
  beforeEach(async () => {
    await storePlanTasks(
      db,
      planTasksOf([
        { title: 'Newest work', state: 'inProgress' },
        { title: 'Fog in busy regions', section: 'Priority', description: 'See [the region](https://x)' },
        { title: 'Fog density', section: 'Priority', state: 'gridCheck', parent: 2 },
        { title: 'Water', section: 'Rendering', state: 'done' },
        { title: 'Volumetric fog 100% done_soon', section: 'Rendering', backlog: true, priority: 'urgent' },
        { title: 'Old fog idea', section: 'Rendering', state: 'canceled' },
      ]),
    );
  });

  it('filters by state and section, searches titles and descriptions, and counts', async () => {
    const all = (await get('/api/tasks')).json();
    expect(all.total).toBe(6);
    expect(all.states).toEqual({ todo: 2, inProgress: 1, gridCheck: 1, done: 1, canceled: 1 });
    expect(all.sections).toEqual([
      { name: 'Priority', open: 2, total: 2 },
      { name: 'Rendering', open: 1, total: 3 },
      { name: 'No section', open: 1, total: 1 },
    ]);
    expect(all.source).toEqual({ project: 'team.AV', url: 'https://plan.example.org/projects/team.AV' });
    // The board's order: Backlog, Todo, In Progress, Grid check, Done, Canceled.
    expect(all.items.map((i: { identifier: string }) => i.identifier)).toEqual([
      'AV-5',
      'AV-2',
      'AV-1',
      'AV-3',
      'AV-4',
      'AV-6',
    ]);
    expect(all.items[0]).toEqual({
      identifier: 'AV-5',
      title: 'Volumetric fog 100% done_soon',
      section: 'Rendering',
      state: 'todo',
      column: 'Backlog',
      priority: 'urgent',
      depth: 0,
      url: 'https://plan.example.org/projects/team.AV/issues/5',
    });

    const fog = (await get('/api/tasks?q=fog&state=open')).json();
    expect(fog.items.map((i: { identifier: string }) => i.identifier)).toEqual(['AV-5', 'AV-2', 'AV-3']);
    expect(fog.states.canceled).toBe(1);
    expect(fog.total).toBe(3);
    // The description, and the identifier.
    expect((await get('/api/tasks?q=region')).json().total).toBe(1);
    expect((await get('/api/tasks?q=av-4')).json().items[0].title).toBe('Water');

    const priority = (await get('/api/tasks?section=Priority&state=gridCheck')).json();
    expect(priority.items.map((i: { title: string; depth: number }) => [i.title, i.depth])).toEqual([
      ['Fog density', 1],
    ]);
    // % and _ are searched as themselves.
    expect((await get('/api/tasks?q=100%25')).json().total).toBe(1);
    expect((await get('/api/tasks?q=e_s')).json().total).toBe(1);
  });
});
