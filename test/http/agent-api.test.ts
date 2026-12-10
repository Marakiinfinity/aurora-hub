// The agents' API, version 1 (src/http/agent.ts): Today with a read token,
// narrowed to a role and stages, as Markdown, answered 304 while nothing
// changed; the OpenAPI file, open to anyone, describing routes that exist.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { etagOf, notModified } from '../../src/http/agent.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { REASON_CODES } from '../../src/widgets/my-work.js';
import { WidgetService } from '../../src/widgets/service.js';
import { REPO, seedFixtures } from '../e2e/fixtures.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const TESTER = { id: 1, login: 'tester', name: null, avatarUrl: null };
const ROLES = ['dev', 'planner'];

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let token: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await seedFixtures(db);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => TESTER },
      isMember: async () => ({ state: 'active', roles: ROLES }),
    },
  });
  await app.ready();
  await createSession(db, TESTER, new Date(), ROLES);
  token = (await createApiToken(db, TESTER.id, 'agent', new Date()))?.token as string;
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, ...headers } });

describe('GET /api/v1/today', () => {
  it("gives the token's owner their Today, the same items as their work", async () => {
    const res = await get('/api/v1/today');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-cache');
    const t = res.json();
    expect(t).toMatchObject({ version: 1, login: 'tester', roles: ['dev', 'planner'], role: null });
    const work = (await get('/api/me/work')).json();
    expect(t.items.map((i: { key: string }) => i.key)).toEqual(
      work.items.filter((i: { stage: string }) => i.stage !== 'parked').map((i: { key: string }) => i.key),
    );
    expect(t.counts).toEqual(work.counts);
    expect(t.items.length).toBeGreaterThan(0);
  });

  it('narrows to one of their roles and to some stages', async () => {
    const planner = (await get('/api/v1/today?role=planner')).json();
    expect(planner.role).toBe('planner');
    expect(planner.items.every((i: { role: string }) => i.role === 'planner')).toBe(true);
    expect(planner.items.length).toBeGreaterThan(0);
    const act = (await get('/api/v1/today?stage=act')).json();
    expect(act.items.every((i: { stage: string }) => i.stage === 'act')).toBe(true);
    expect((await get('/api/v1/today?role=all')).json().role).toBeNull();
  });

  it('refuses a role, stage or format it does not know, or a role that is not theirs', async () => {
    for (const [q, error] of [
      ['role=boss', /role is one of dev, maintainer, qa, community, contributor, planner, or all/],
      ['role=qa', /not one of your roles: dev, planner/],
      ['stage=act,later', /stage is a list of act, next, flight, others/],
      ['stage=parked', /stage is a list/],
      ['format=xml', /format is md or json/],
    ] as const) {
      const res = await get(`/api/v1/today?${q}`);
      expect(res.statusCode, q).toBe(400);
      expect(res.json().error).toMatch(error);
    }
  });

  it('answers in Markdown when asked, by header or by query', async () => {
    for (const res of [await get('/api/v1/today', { accept: 'text/markdown' }), await get('/api/v1/today?format=md')]) {
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/markdown; charset=utf-8');
      expect(res.body).toMatch(/^# Today for tester\n/);
      expect(res.body).toContain('## Act now');
    }
    // format=json wins over the header.
    expect((await get('/api/v1/today?format=json', { accept: 'text/markdown' })).headers['content-type']).toMatch(
      /application\/json/,
    );
  });

  it('answers 304 with no body while nothing changed', async () => {
    const first = await get('/api/v1/today');
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^W\/"json-/);
    const again = await get('/api/v1/today', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    // Another representation, another tag.
    const md = await get('/api/v1/today?format=md', { 'if-none-match': etag });
    expect(md.statusCode).toBe(200);
    expect(md.headers.etag).toMatch(/^W\/"md-/);
    // Another question, another answer.
    expect((await get('/api/v1/today?stage=next', { 'if-none-match': etag })).statusCode).toBe(200);
  });

  it('needs a read token or a session: none, or a report token, is refused', async () => {
    expect((await app.inject({ url: '/api/v1/today' })).statusCode).toBe(401);
    const report = (await createApiToken(db, TESTER.id, 'tray', new Date(), 'report'))?.token as string;
    expect(
      (await app.inject({ url: '/api/v1/today', headers: { authorization: `Bearer ${report}` } })).statusCode,
    ).toBe(403);
  });
});

describe('the ETag', () => {
  const model = {
    version: 1 as const,
    login: 'a',
    roles: ['dev' as const],
    role: null,
    computedAt: '2026-11-28T10:00:00.000Z',
    counts: { act: 0, next: 0, flight: 0, others: 0, parked: 0 },
    items: [],
    note: '',
  };
  it("doesn't change with the time alone", () => {
    expect(etagOf(model, 'json')).toBe(etagOf({ ...model, computedAt: '2026-11-28T11:00:00.000Z' }, 'json'));
    expect(etagOf(model, 'json')).not.toBe(etagOf({ ...model, counts: { ...model.counts, act: 1 } }, 'json'));
  });
  it('is matched weakly, in a list, or by *', () => {
    const e = etagOf(model, 'json');
    expect(notModified(e, e)).toBe(true);
    expect(notModified(e.replace(/^W\//, ''), e)).toBe(true);
    expect(notModified(`W/"other", ${e}`, e)).toBe(true);
    expect(notModified('*', e)).toBe(true);
    expect(notModified('W/"other"', e)).toBe(false);
    expect(notModified(undefined, e)).toBe(false);
  });
});

describe('GET /api/v1/openapi.json', () => {
  it('needs no token, and describes routes that exist', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.components.schemas.AgentItem.properties.reason.enum).toEqual([...REASON_CODES]);
    for (const path of Object.keys(spec.paths)) {
      // The stream never ends: asked for what it refuses (test/http/agent-events.test.ts streams it).
      const stream = path === '/api/v1/today/events';
      const url = path
        .replace('{number}', '1')
        .concat(path === '/api/search' ? '?q=a' : '')
        .concat(stream ? '?role=boss' : '');
      const r = await get(url);
      // A route that exists answers for itself: never Fastify's own "Route … not found".
      expect(r.body, path).not.toMatch(/Route GET:.* not found/);
      expect(stream ? [400] : [200, 404], path).toContain(r.statusCode);
    }
  });
});
