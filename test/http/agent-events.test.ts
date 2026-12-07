// The agents' stream of their Today (src/http/agent.ts): told at the start
// and on a change only, its ETag the one /api/v1/today answers; not told
// again on a reconnect that saw it; ended once its token no longer holds or
// its role is no longer theirs; refused to another site's page, past five
// at once, and for what /api/v1/today refuses.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken, revokeApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { apiTokens } from '../../src/db/schema.js';
import { MAX_STREAMS, sse } from '../../src/http/agent.js';
import { buildServer } from '../../src/http/server.js';
import { type Bus, localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode } from '../../src/sync/store.js';
import { SCOPE_CHANNEL, WidgetService } from '../../src/widgets/service.js';
import { HIDDEN, REPO, seedFixtures } from '../e2e/fixtures.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const TESTER = { id: 1, login: 'tester', name: null, avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let bus: Bus;
let base: string;
let token: { token: string; id: number };
/** The roles of the teams GitHub says they are on. */
let roles: string[];
let session: string;
const streams: AbortController[] = [];

beforeEach(async () => {
  roles = ['dev', 'planner'];
  ({ db, close } = await testDb());
  await seedFixtures(db);
  bus = localBus();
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
      // No team at all: not a member.
      isMember: async () => (roles.length ? { state: 'active', roles } : { state: 'none' }),
      // GitHub asked at each check: a change of team is seen at once.
      recheckMs: 0,
    },
    sessionCheckMs: 20,
  });
  base = await app.listen({ port: 0, host: '127.0.0.1' });
  // Their user, which a token belongs to.
  session = await createSession(db, TESTER, new Date(), roles);
  token = (await createApiToken(db, TESTER.id, 'agent', new Date(), 'read', new Date().toISOString())) as {
    token: string;
    id: number;
  };
});
afterEach(async () => {
  for (const s of streams.splice(0)) s.abort();
  widgets.stop();
  await app.close();
  await close();
});

interface Event {
  event: string;
  id?: string;
  // biome-ignore lint/suspicious/noExplicitAny: an event's JSON
  data: any;
}

/** Opens the stream; `next()` gives its next event, `closed` settles once the Hub ends it. */
async function open(query = '', headers: Record<string, string> = {}) {
  const abort = new AbortController();
  streams.push(abort);
  const res = await fetch(`${base}/api/v1/today/events${query}`, {
    headers: { authorization: `Bearer ${token.token}`, ...headers },
    signal: abort.signal,
  });
  const events: Event[] = [];
  const waiting: ((e: Event) => void)[] = [];
  let raw = '';
  let done!: () => void;
  const closed = new Promise<void>((r) => {
    done = r;
  });
  if (res.ok && res.body) {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    void (async () => {
      try {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          raw += value;
          let cut = raw.indexOf('\n\n');
          while (cut >= 0) {
            const block = raw.slice(0, cut);
            raw = raw.slice(cut + 2);
            cut = raw.indexOf('\n\n');
            const field = (name: string) =>
              block
                .split('\n')
                .find((l) => l.startsWith(`${name}: `))
                ?.slice(name.length + 2);
            const event = field('event');
            if (!event) continue;
            const e = { event, id: field('id'), data: JSON.parse(field('data') ?? 'null') };
            const w = waiting.shift();
            if (w) w(e);
            else events.push(e);
          }
        }
      } catch {
        // Aborted by the test.
      }
      done();
    })();
  }
  const next = (ms = 2000) =>
    new Promise<Event | null>((resolve) => {
      const e = events.shift();
      if (e) return resolve(e);
      const t = setTimeout(() => {
        waiting.splice(waiting.indexOf(got), 1);
        resolve(null);
      }, ms);
      const got = (ev: Event) => {
        clearTimeout(t);
        resolve(ev);
      };
      waiting.push(got);
    });
  return { res, next, closed, abort };
}

const today = (query = '') =>
  app.inject({ method: 'GET', url: `/api/v1/today${query}`, headers: { authorization: `Bearer ${token.token}` } });

/** A PR of theirs with failing checks: a new item in their Today. */
async function failingPrOfTheirs() {
  await db.transaction(async (tx) => {
    await storePrNode(
      tx,
      REPO.id,
      { ...pr(990, { rollup: 'FAILURE' }), author: { login: 'tester' }, authorAssociation: 'MEMBER' },
      new Date().toISOString(),
    );
  });
  await recomputePrStates(db, REPO.id, HIDDEN);
  await widgets.refresh();
}

describe('GET /api/v1/today/events', () => {
  it('tells their Today at the start, with the ETag /api/v1/today answers', async () => {
    const s = await open();
    expect(s.res.status).toBe(200);
    expect(s.res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(s.res.headers.get('cache-control')).toBe('no-store');
    expect(s.res.headers.get('x-accel-buffering')).toBe('no');
    const first = await s.next();
    const t = await today();
    expect(first).toMatchObject({ event: 'today', id: t.headers.etag, data: { etag: t.headers.etag } });
    expect(first?.data.counts).toEqual(t.json().counts);
    expect(first?.data.computedAt).toBe(t.json().computedAt);
  });

  it('tells a change, and nothing while their Today holds still', async () => {
    const s = await open();
    const first = await s.next();
    // Told something changed that changed nothing of theirs.
    await bus.publish('widget:today', new Date().toISOString());
    await bus.publish(SCOPE_CHANNEL, new Date().toISOString());
    expect(await s.next(200)).toBeNull();
    await failingPrOfTheirs();
    const changed = await s.next();
    expect(changed?.event).toBe('today');
    expect(changed?.data.etag).not.toBe(first?.data.etag);
    expect(changed?.data.etag).toBe((await today()).headers.etag);
    expect(changed?.data.counts.act).toBeGreaterThan(first?.data.counts.act);
  });

  it('tells the Today of the role and stages asked, each its own ETag', async () => {
    const s = await open('?role=planner&stage=act');
    const first = await s.next();
    expect(first?.data.etag).toBe((await today('?role=planner&stage=act')).headers.etag);
    expect(first?.data.etag).not.toBe((await today()).headers.etag);
  });

  it('does not tell again what the agent saw before reconnecting', async () => {
    const etag = (await today()).headers.etag as string;
    const s = await open('', { 'last-event-id': etag });
    expect(await s.next(200)).toBeNull();
    // Seen something older: told at once.
    const old = await open('', { 'last-event-id': 'W/"json-old"' });
    expect((await old.next())?.data.etag).toBe(etag);
  });

  it('ends once the token expires', async () => {
    const s = await open();
    await s.next();
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await s.next())?.event).toBe('end');
    await s.closed;
  });

  it('checks the role against the hats Today sorts by: a maintainer is a dev too', async () => {
    roles = ['maintainer'];
    await db.update(apiTokens).set({ checkedAt: new Date(0).toISOString() });
    // Seen by the membership check on opening, as /api/v1/today sees it.
    expect((await today('?role=dev')).statusCode).toBe(200);
    const s = await open('?role=dev');
    expect(s.res.status).toBe(200);
    expect((await s.next())?.event).toBe('today');
    // Still a dev after the recheck: not ended.
    expect(await s.next(200)).toBeNull();
    expect((await open('?role=qa')).res.status).toBe(400);
  });

  it('ends once the token is deleted', async () => {
    const s = await open();
    await s.next();
    await revokeApiToken(db, TESTER.id, token.id);
    const end = await s.next();
    expect(end?.event).toBe('end');
    expect(end?.data.error).toMatch(/no longer holds/);
    await s.closed;
  });

  it('ends once off the team, and once the role asked is no longer theirs', async () => {
    const planner = await open('?role=planner');
    const all = await open();
    await planner.next();
    await all.next();
    roles = ['dev'];
    expect((await planner.next())?.data.error).toBe('planner is no longer one of your roles: dev');
    await planner.closed;
    // The whole Today follows their roles: told what it holds now.
    const now = await all.next();
    expect(now?.event).toBe('today');
    expect(now?.data.etag).toBe((await today()).headers.etag);
    roles = [];
    // No sign-in team at all.
    expect((await all.next())?.event).toBe('end');
    await all.closed;
  });

  it('refuses what /api/v1/today refuses, a report token, and another site with a session', async () => {
    expect((await open('?role=boss')).res.status).toBe(400);
    expect((await open('?stage=later')).res.status).toBe(400);
    expect((await open('?role=qa')).res.status).toBe(400);
    expect((await open('', { authorization: '' })).res.status).toBe(401);
    const report = await createApiToken(db, TESTER.id, 'reporter', new Date(), 'report');
    expect((await open('', { authorization: `Bearer ${report?.token}` })).res.status).toBe(403);

    const cookie = `${SESSION_COOKIE}=${session}`;
    const elsewhere = await open('', { authorization: '', cookie, origin: 'https://elsewhere.example.test' });
    expect(elsewhere.res.status).toBe(403);
    const ours = await open('', { authorization: '', cookie, origin: PUBLIC });
    expect(ours.res.status).toBe(200);
    expect((await ours.next())?.event).toBe('today');
  });

  it(`holds at most ${MAX_STREAMS} streams each`, async () => {
    const held = [];
    for (let i = 0; i < MAX_STREAMS; i++) held.push(await open());
    expect(held.every((s) => s.res.status === 200)).toBe(true);
    const over = await open();
    expect(over.res.status).toBe(429);
    // One closed: a place again, once the Hub has seen it go.
    held[0]?.abort.abort();
    let status = 429;
    for (let i = 0; i < 100 && status === 429; i++) {
      await new Promise((r) => setTimeout(r, 20));
      const again = await open();
      status = again.res.status;
    }
    expect(status).toBe(200);
  });

  it('opens no stream on HEAD', async () => {
    const res = await fetch(`${base}/api/v1/today/events`, {
      method: 'HEAD',
      headers: { authorization: `Bearer ${token.token}` },
      signal: AbortSignal.timeout(2000),
    });
    expect(res.status).toBe(404);
  });

  it('ends its streams when the Hub stops', async () => {
    const s = await open();
    await s.next();
    const stopping = app.close();
    expect((await s.next())?.data.error).toBe('the Hub is stopping');
    await s.closed;
    await stopping;
  });
});

describe('sse', () => {
  it('writes one event, its data on one line', () => {
    expect(sse('today', { a: 'x\ny' }, 'W/"json-1"')).toBe('event: today\nid: W/"json-1"\ndata: {"a":"x\\ny"}\n\n');
    expect(sse('end', { error: 'gone' })).toBe('event: end\ndata: {"error":"gone"}\n\n');
  });
});
