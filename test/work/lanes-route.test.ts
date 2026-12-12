// GET /api/agents/lanes (src/work/lanes.ts): the PCs' reports make the spans;
// the team reads everyone's lanes, anyone else their own.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { LanesModel } from '../../src/work/lanes.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const CY = { id: 103, login: 'cy', name: null, avatarUrl: null };
let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  // Alice's PR from her task's branch.
  const now = new Date().toISOString();
  await db.transaction((tx) =>
    storePrNode(tx, REPO.id, { ...pr(44), author: { login: 'alice' }, headRefName: 'feat/gaze', createdAt: now }, now),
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
      publicUrl: 'https://hub.example.test',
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

async function reportAs(user: typeof ALICE, roles: string[], machine: string, state: 'working' | 'waiting' | null) {
  await createSession(db, user, new Date(), roles);
  const token = (await createApiToken(db, user.id, machine, new Date(), 'report'))?.token as string;
  const res = await app.inject({
    method: 'PUT',
    url: '/api/work/report',
    headers: { authorization: `Bearer ${token}` },
    payload: {
      machine,
      tasks: [
        {
          name: 'gaze',
          branch: 'feat/gaze',
          sessions: state
            ? [{ id: 'abcd', state, startedAt: new Date().toISOString(), lastAt: new Date().toISOString() }]
            : [],
        },
      ],
    },
  });
  expect(res.statusCode).toBe(200);
}

describe('GET /api/agents/lanes', () => {
  it("the team reads everyone's lanes, with the PRs on them; a contributor their own; the span is checked", async () => {
    await reportAs(ALICE, ['dev'], 'desk', 'working');
    await reportAs(ALICE, ['dev'], 'desk', 'waiting');
    await reportAs(CY, ['contributor'], 'cy-pc', 'working');
    await widgets.refresh();
    const read = async (who: typeof ALICE, roles: string[], query = '') => {
      const cookie = await createSession(db, who, new Date(), roles);
      return app.inject({ url: `/api/agents/lanes${query}`, cookies: { [SESSION_COOKIE]: cookie } });
    };

    const team = (await read(ALICE, ['dev'])).json() as LanesModel;
    expect(team.team).toBe(true);
    expect(team.days).toBe(1);
    const lanes = Object.fromEntries(
      team.people.flatMap((p) => p.lanes.map((l) => [`${p.login}/${l.machine}`, l.segments.map((s) => s.state)])),
    );
    // Both of alice's reports fall in one slot of the day's 1,000: the wait shows.
    expect(lanes).toEqual({ 'alice/desk': ['waiting'], 'cy/cy-pc': ['working'] });
    const desk = team.people.find((p) => p.login === 'alice')?.lanes[0];
    expect(desk?.live).toBe(true);
    expect(desk?.prs.map((p) => [p.number, p.kind])).toEqual([[44, 'opened']]);
    expect(desk?.segments[0]?.places).toEqual([{ name: 'gaze', branch: 'feat/gaze', state: 'waiting', sessions: 1 }]);
    expect(desk?.current).toBe('waiting');

    const own = (await read(CY, ['contributor'], '?days=7')).json() as LanesModel;
    expect(own.team).toBe(false);
    expect(own.days).toBe(7);
    expect(own.people.map((p) => p.login)).toEqual(['cy']);

    // A QA or a community manager alone: their own, as a contributor.
    for (const roles of [['qa'], ['community']])
      expect(((await read(CY, roles)).json() as LanesModel).team).toBe(false);

    // A report with no session: the PC was on, with none.
    await reportAs(ALICE, ['dev'], 'desk', null);
    const after = (await read(ALICE, ['dev'])).json() as LanesModel;
    const lane = after.people.find((p) => p.login === 'alice')?.lanes[0];
    expect(lane?.current).toBe('none');

    expect((await read(ALICE, ['dev'], '?days=3')).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/agents/lanes' })).statusCode).toBe(401);
  });
});
