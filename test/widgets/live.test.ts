// The read API and the websocket, end to end in one process: a review
// comment webhook moves a PR from "To review" to "Needs a decision" on an
// open websocket (the step 6 acceptance, minus GitHub's own delivery time).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { sessions } from '../../src/db/schema.js';
import { SIGNED_OUT } from '../../src/http/api.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { sign } from '../../src/webhooks/signature.js';
import type { WidgetModel } from '../../src/widgets/model.js';
import { WidgetService } from '../../src/widgets/service.js';
import { processOne } from '../../src/worker/queue.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const SECRET = 'webhook-secret';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const HIDDEN = ['on-hold', 'waiting-for-slot'];
const fixture = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'webhooks', 'issue_comment.created.review.json'),
  'utf8',
);

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let token: string;
/** What the team membership check answers; `down` throws, as when GitHub doesn't answer. */
let membership: 'active' | 'none' | 'down';
let membershipCalls: number;
/** The roles of the teams GitHub says they are on. */
let memberRoles: string[];
/** How far the sign-in checks' clock runs ahead of the real one. */
let ahead: number;

beforeEach(async () => {
  membership = 'active';
  membershipCalls = 0;
  memberRoles = ['dev'];
  ahead = 0;
  ({ db, close } = await testDb());
  // Read as a dev who sees every PR and issue and no QA work, as a planner can set the role: the rule itself is tested in test/access.
  await setAccessRule(db, { role: 'dev' }, { ...EVERYTHING, qa: 'none' }, 'pm');
  await upsertRepoInfo(db, REPO);
  const at = '2026-11-20T09:00:00Z';
  await db.transaction(async (tx) => {
    await storePrNode(tx, REPO.id, { ...pr(42, { rollup: 'SUCCESS' }), author: { login: 'alice' } }, at);
    await storePrNode(tx, REPO.id, { ...pr(43, { rollup: 'FAILURE' }), author: { login: 'bob' } }, at);
  });
  await recomputePrStates(db, REPO.id, HIDDEN);

  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: SECRET,
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: {
        authorizeUrl: () => '',
        userFromCode: async () => ({ id: 1, login: 'alice', name: null, avatarUrl: null }),
      },
      isMember: async () => {
        membershipCalls++;
        if (membership === 'down') throw new Error('GitHub did not answer');
        return membership === 'active' ? { state: 'active', roles: memberRoles } : { state: membership };
      },
      now: () => new Date(Date.now() + ahead),
    },
    sessionCheckMs: 20,
  });
  await app.ready();
  token = await createSession(db, { id: 1, login: 'alice', name: null, avatarUrl: null }, new Date(), ['dev']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const cookie = () => `${SESSION_COOKIE}=${token}`;
const get = (url: string, withCookie = true) =>
  app.inject({ method: 'GET', url, headers: withCookie ? { cookie: cookie() } : {} });

describe('read API', () => {
  it('needs a session', async () => {
    for (const url of ['/api/widgets/review', '/api/prs', '/api/me/queue']) {
      expect((await get(url, false)).statusCode).toBe(401);
    }
  });

  it('serves each widget, every PR, and my queue', async () => {
    const review = (await get('/api/widgets/review')).json();
    expect(review.items.map((p: { number: number }) => p.number)).toEqual([42]);
    const waiting = (await get('/api/widgets/waiting')).json();
    expect(waiting.items.map((p: { number: number; waiting: string }) => [p.number, p.waiting])).toEqual([
      [43, 'CI FAIL'],
    ]);
    const prs = (await get('/api/prs')).json();
    expect(prs.items).toHaveLength(2);
    const me = (await get('/api/me/queue')).json();
    expect(me).toMatchObject({ id: 'me', login: 'alice' });
    // Her PR in review waits on others.
    expect(me.counts).toMatchObject({ others: 1 });
    // Her work, for the Hub's pages and scripts: the same engine, as JSON.
    const work = (await get('/api/me/work')).json();
    expect(work).toMatchObject({ login: 'alice', counts: me.counts });
    expect(work.items.find((i: { key: string }) => i.key === 'pr-42')).toMatchObject({ stage: 'others' });
    expect((await get('/api/widgets/nope')).statusCode).toBe(404);
  });
});

/** Collects the websocket's widget messages, by widget id. */
async function openSocket(origin = PUBLIC, withCookie = cookie()) {
  const ws = await app.injectWS('/api/ws', { headers: { origin, cookie: withCookie } });
  const seen: { id: string; data: WidgetModel; at: number }[] = [];
  ws.on('message', (raw: Buffer) => {
    const m = JSON.parse(String(raw));
    if (m.type === 'widget') seen.push({ id: m.id, data: m.data, at: Date.now() });
  });
  return { ws, seen };
}

async function until<T>(f: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('websocket', () => {
  it('refuses another site and a visitor without a session', async () => {
    await expect(
      app.injectWS('/api/ws', { headers: { origin: 'https://evil.test', cookie: cookie() } }),
    ).rejects.toThrow();
    await expect(app.injectWS('/api/ws', { headers: { origin: PUBLIC } })).rejects.toThrow();
  });

  it('sends each subscribed widget at once', async () => {
    const { ws, seen } = await openSocket();
    ws.send(JSON.stringify({ type: 'subscribe', widgets: ['review', 'me', 'bogus'] }));
    await until(() => (seen.length >= 2 ? true : undefined));
    expect(seen.map((s) => s.id).sort()).toEqual(['me', 'review']);
    ws.terminate();
  });

  it('pushes a review comment to the open page in well under 5 seconds', async () => {
    const { ws, seen } = await openSocket();
    ws.send(JSON.stringify({ type: 'subscribe', widgets: ['decisions', 'review', 'me'] }));
    await until(() => (seen.length >= 3 ? true : undefined));
    seen.length = 0;

    // As index.ts does: webhook in, worker stores it, PR state, widgets.
    const posted = Date.now();
    const res = await app.inject({
      method: 'POST',
      url: '/api/github/webhook',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-github-delivery': 'live-1',
        'x-hub-signature-256': sign(SECRET, fixture),
      },
      payload: fixture,
    });
    expect(res.statusCode).toBe(202);
    const done = await processOne(db);
    await recomputePrStates(db, REPO.id, HIDDEN, done?.prs);
    widgets.schedule();

    const decisions = await until(() => seen.find((s) => s.id === 'decisions'));
    expect(decisions.at - posted).toBeLessThan(5000);
    if (decisions.data.id !== 'decisions') throw new Error();
    expect(decisions.data.items.map((i) => i.pr.number)).toEqual([42]);
    expect(decisions.data.items[0].decisions[0]).toMatch(/^For the human to decide/);
    const review = await until(() => seen.find((s) => s.id === 'review'));
    if (review.data.id !== 'review') throw new Error();
    expect(review.data.items).toEqual([]);
    const me = await until(() => seen.find((s) => s.id === 'me'));
    if (me.data.id !== 'me') throw new Error();
    // Her PR now waits for a decision: in flight.
    expect(me.data.counts.flight).toBe(1);
    ws.terminate();
  });

  describe('closes once the session no longer holds', () => {
    const closed = (ws: Awaited<ReturnType<typeof openSocket>>['ws']) =>
      new Promise<number>((resolve) => ws.on('close', (code: number) => resolve(code)));
    const timeout = (ms: number) => new Promise<'open'>((r) => setTimeout(() => r('open'), ms));

    it('stays open while it holds, and while GitHub cannot say', async () => {
      const { ws } = await openSocket();
      expect(await Promise.race([closed(ws), timeout(150)])).toBe('open');

      // The hourly recheck is due and GitHub is down: the session goes on.
      membership = 'down';
      await db.update(sessions).set({ checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
      expect(await Promise.race([closed(ws), timeout(150)])).toBe('open');
      expect(membershipCalls).toBe(1); // the socket's recheck ran once, and waits 5 minutes
      ws.terminate();
    });

    it('while GitHub has not answered for a day and its checks have failed for an hour', async () => {
      const { ws } = await openSocket();
      const code = closed(ws);
      membership = 'down';
      await db.update(sessions).set({ checkedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() });
      await until(() => (membershipCalls === 1 ? true : undefined)); // the first failure: still open
      expect(await Promise.race([code, timeout(100)])).toBe('open');
      ahead = 61 * 60_000;
      expect(await code).toBe(SIGNED_OUT);
      expect(await db.select().from(sessions)).toHaveLength(1); // kept for when GitHub answers
    });

    it('after signing out in another tab', async () => {
      const { ws } = await openSocket();
      const code = closed(ws);
      const out = await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie: cookie() } });
      expect(out.statusCode).toBe(303);
      expect(await code).toBe(SIGNED_OUT);
    });

    it('when it expires', async () => {
      const { ws } = await openSocket();
      const code = closed(ws);
      await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000).toISOString() });
      expect(await code).toBe(SIGNED_OUT);
    });

    it('when the hourly recheck finds them off the team, though only the socket is used', async () => {
      const { ws } = await openSocket();
      const code = closed(ws);
      membership = 'none';
      await db.update(sessions).set({ checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
      expect(await code).toBe(SIGNED_OUT);
      expect(await db.select().from(sessions)).toEqual([]);
    });
  });

  it('pushes nothing when nothing changed', async () => {
    const { ws, seen } = await openSocket();
    ws.send(JSON.stringify({ type: 'subscribe', widgets: ['decisions', 'review'] }));
    await until(() => (seen.length >= 2 ? true : undefined));
    seen.length = 0;
    await widgets.refresh();
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([]);
    ws.terminate();
  });

  describe('follows what each person sees', () => {
    const waitingOf = (seen: { id: string; data: WidgetModel }[]) => {
      const w = seen.filter((s) => s.id === 'waiting').at(-1)?.data;
      return w?.id === 'waiting' ? w.items.map((p) => p.number) : undefined;
    };

    it('sends their own models, and new ones once a planner changes the rules', async () => {
      const carol = await createSession(db, { id: 3, login: 'carol', name: null, avatarUrl: null }, new Date(), ['qa']);
      const dev = await openSocket();
      const qa = await openSocket(PUBLIC, `${SESSION_COOKIE}=${carol}`);
      for (const s of [dev, qa]) s.ws.send(JSON.stringify({ type: 'subscribe', widgets: ['waiting'] }));
      // A role without a rule: only her own PRs, and #43 is bob's.
      expect(await until(() => waitingOf(qa.seen))).toEqual([]);
      expect(await until(() => waitingOf(dev.seen))).toEqual([43]);
      dev.seen.length = 0;

      const all = { level: 'all' as const, labels: [] };
      await setAccessRule(db, { role: 'qa' }, { prs: all, issues: all, qa: 'mine' }, 'pm');
      widgets.schedule();
      expect(await until(() => (waitingOf(qa.seen)?.length ? waitingOf(qa.seen) : undefined))).toEqual([43]);
      // The rules changed, not what the devs see: nothing new is sent them.
      expect(waitingOf(dev.seen)).toBeUndefined();
      dev.ws.terminate();
      qa.ws.terminate();
    });

    it('sends them their cards again when what their rule reads changes, the shared ones unchanged', async () => {
      const issue10 = (labels: string[], updatedAt: string) => ({
        id: 'I_10',
        number: 10,
        title: 'Issue 10',
        url: 'https://github.com/x/issues/10',
        state: 'OPEN' as const,
        stateReason: null,
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt,
        closedAt: null,
        author: { login: 'someone', __typename: 'User' },
        assignees: { nodes: [] },
        labels: { nodes: labels.map((name) => ({ name })) },
        milestone: null,
        issueType: null,
        parent: null,
        subIssuesSummary: { total: 0, completed: 0 },
        issueFieldValues: { nodes: [] },
        projectItems: { nodes: [] },
      });
      const at = '2026-11-20T09:00:00Z';
      await db.transaction((tx) =>
        storePrNode(
          tx,
          REPO.id,
          {
            ...pr(43, { rollup: 'FAILURE' }),
            author: { login: 'bob' },
            closingIssuesReferences: { nodes: [{ number: 10 }] },
          },
          at,
        ),
      );
      await recomputePrStates(db, REPO.id, HIDDEN);
      await storeIssueNode(db, REPO.id, issue10(['mac'], '2026-11-20T00:00:00Z'), 'Aurora Team Planning');
      const mac = { level: 'none' as const, labels: ['mac'] };
      await setAccessRule(db, { role: 'qa' }, { prs: mac, issues: mac, qa: 'none' }, 'pm');
      await widgets.refresh();
      const carol = await createSession(db, { id: 3, login: 'carol', name: null, avatarUrl: null }, new Date(), ['qa']);
      const qa = await openSocket(PUBLIC, `${SESSION_COOKIE}=${carol}`);
      qa.ws.send(JSON.stringify({ type: 'subscribe', widgets: ['waiting'] }));
      // #43 closes #10, labelled mac.
      expect(await until(() => waitingOf(qa.seen))).toEqual([43]);

      await storeIssueNode(db, REPO.id, issue10([], '2026-11-21T00:00:00Z'), 'Aurora Team Planning');
      widgets.schedule();
      expect(await until(() => (waitingOf(qa.seen)?.length === 0 ? [] : undefined))).toEqual([]);
      qa.ws.terminate();
    });

    it('follows a move to another team at the recheck', async () => {
      const { ws, seen } = await openSocket();
      ws.send(JSON.stringify({ type: 'subscribe', widgets: ['waiting'] }));
      expect(await until(() => waitingOf(seen))).toEqual([43]);
      memberRoles = ['qa'];
      await db.update(sessions).set({ checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
      expect(await until(() => (waitingOf(seen)?.length === 0 ? [] : undefined))).toEqual([]);
      expect((await get('/api/me')).json()).toMatchObject({ roles: ['qa'] });
      ws.terminate();
    });
  });
});
