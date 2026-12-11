// Collisions end to end on the server (src/widgets/collisions.ts): two
// people's reports changing the same file, an open PR's files from GitHub,
// the Today item, and PUT /api/work/collisions/seen.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { pullRequests } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { TodayModel } from '../../src/widgets/today.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const BO = { id: 102, login: 'bo', name: null, avatarUrl: null };
let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  const now = new Date().toISOString();
  // Cy's open PR: GitHub lists its files; the one it adds is no collision.
  await db.transaction((tx) =>
    storePrNode(
      tx,
      REPO.id,
      {
        ...pr(44),
        author: { login: 'cy' },
        updatedAt: now,
        files: {
          nodes: [
            { path: 'src/net.rs', changeType: 'MODIFIED' },
            { path: 'src/new.rs', changeType: 'ADDED' },
          ],
        },
      },
      now,
    ),
  );
  await recomputePrStates(db, REPO.id, []);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
    },
  });
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

async function reportAs(user: typeof ALICE, machine: string, name: string, paths: string[]) {
  await createSession(db, user, new Date(), ['dev']);
  const token = (await createApiToken(db, user.id, machine, new Date(), 'report'))?.token as string;
  const res = await app.inject({
    method: 'PUT',
    url: '/api/work/report',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      machine,
      tasks: [
        { name, branch: `feat/${name}`, lastCommitAt: new Date().toISOString(), ahead: 1, changedFiles: 1, paths },
      ],
    },
  });
  expect(res.statusCode).toBe(200);
}

describe('collisions', () => {
  it('tells a task the files it shares with a teammate and a PR, and marks one seen from the page', async () => {
    const [stored] = await db.select({ files: pullRequests.files }).from(pullRequests);
    expect(stored?.files).toEqual(['src/net.rs']);

    await reportAs(ALICE, 'desk', 'gaze', ['src/hud.rs', 'src/net.rs', 'TASKS.md']);
    await reportAs(BO, 'pc', 'fog', ['src/hud.rs', 'TASKS.md']);
    await widgets.refresh();
    const cookie = await createSession(db, ALICE, new Date(), ['dev']);
    const today = async () =>
      (await app.inject({ url: '/api/widgets/today', cookies: { [SESSION_COOKIE]: cookie } })).json() as TodayModel;
    const items = (await today()).groups.flatMap((g) => g.items).filter((i) => i.reason === 'collision');
    expect(items.map((i) => [i.key, i.stage, i.why])).toEqual([
      ['collision-desk-gaze-bo', 'act', 'bo changes src/hud.rs too'],
      ['collision-desk-gaze-cy', 'act', 'cy changes src/net.rs too'],
    ]);

    const seen = (key: string, headers: Record<string, string> = { origin: PUBLIC }) =>
      app.inject({
        method: 'PUT',
        url: '/api/work/collisions/seen',
        headers,
        cookies: { [SESSION_COOKIE]: cookie },
        payload: { key },
      });
    expect((await seen('collision-desk-gaze-bo', {})).statusCode).toBe(403);
    expect((await seen('collision-desk-gaze-nobody')).statusCode).toBe(404);
    expect((await seen('collision-desk-gaze-bo')).statusCode).toBe(204);
    await widgets.refresh();
    const after = (await today()).groups.flatMap((g) => g.items).filter((i) => i.reason === 'collision');
    expect(after.map((i) => [i.key, i.stage, i.flags.seen ?? false])).toEqual([
      ['collision-desk-gaze-cy', 'act', false],
      ['collision-desk-gaze-bo', 'flight', true],
    ]);

    // Bo starts on another file alice changes: back in Act now.
    await reportAs(BO, 'pc', 'fog', ['src/hud.rs', 'src/net.rs']);
    await widgets.refresh();
    const grown = (await today()).groups.flatMap((g) => g.items).find((i) => i.key === 'collision-desk-gaze-bo');
    expect(grown?.stage).toBe('act');
    expect(grown?.why).toBe('bo changes src/hud.rs, src/net.rs too');
    // Nothing of it in the rows of the snapshot everyone's Work in progress reads.
    const work = await app.inject({ url: '/api/widgets/work', cookies: { [SESSION_COOKIE]: cookie } });
    expect(work.body).not.toContain('src/hud.rs');
  });
});
