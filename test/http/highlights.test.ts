// The planners' highlights through their routes: only a planner sets them,
// for everyone or the people named (each must see the item); someone named
// gets the issue in Up next, with Claim; a closed issue takes its highlight.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { recentLog, setAreas } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { TodayModel } from '../../src/widgets/today.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-11-27T12:00:00Z');
const PM = { id: 1, login: 'pm', name: null, avatarUrl: null };
const CARLA = { id: 7, login: 'Carla', name: null, avatarUrl: null };
const BOB = { id: 2, login: 'bob', name: null, avatarUrl: null };
const DANA = { id: 8, login: 'Dana', name: null, avatarUrl: null };

function issue(
  n: number,
  o: {
    status?: string;
    assignees?: string[];
    labels?: string[];
    type?: string;
    priority?: string;
    closed?: boolean;
  } = {},
) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: o.closed ? ('CLOSED' as const) : ('OPEN' as const),
    stateReason: null,
    createdAt: `2026-11-${String(n % 28 || 1).padStart(2, '0')}T00:00:00Z`,
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: null,
    issueType: o.type ? { name: o.type } : null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: [
        {
          createdAt: '2026-11-01T00:00:00Z',
          project: { title: 'Aurora Team Planning' },
          status: { name: o.status ?? 'Todo' },
          priority: o.priority ? { name: o.priority } : null,
          qa: null,
        },
      ],
    },
  };
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
const cookies: Record<string, string> = {};

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  for (const i of [
    issue(10),
    issue(11, { labels: ['good first issue'] }),
    issue(12, { labels: ['good first issue'], assignees: ['bob'] }),
    issue(13, { assignees: ['Carla'], status: 'In progress' }),
    issue(14, { type: 'Epic' }),
    issue(15, { labels: ['secret'] }),
    issue(16, { labels: ['good first issue'], assignees: ['Carla'] }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    owners: ['pm'],
    teamMembers: async () => [
      { login: 'pm', roles: ['dev'] },
      { login: 'bob', roles: ['dev'] },
      { login: 'Dana', roles: ['contributor'] },
      { login: 'Carla', roles: ['contributor'] },
    ],
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
      isMember: async (login) => ({
        state: 'active',
        roles: login === 'Carla' || login === 'Dana' ? ['contributor'] : ['dev'],
      }),
      now: () => NOW,
    },
  });
  cookies.pm = await createSession(db, PM, NOW, ['dev']);
  // As their first sign-in through GitHub does: the owner's login pinned to their account.
  await ownersOf(db, ['pm']).pin(PM.login, PM.id);
  cookies.carla = await createSession(db, CARLA, NOW, ['contributor']);
  cookies.bob = await createSession(db, BOB, NOW, ['dev']);
  cookies.dana = await createSession(db, DANA, NOW, ['contributor']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const send = (who: string, method: 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({
    method,
    url,
    headers: { origin: ORIGIN },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
const read = (who: string, url: string) => app.inject({ url, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
/** Their Today's issues: number, reason, whether they may claim it, its highlight. */
const today = async (login: string, roles = ['dev']) =>
  ((await widgets.get('today', { login, roles })) as unknown as TodayModel).groups
    .flatMap((g) => g.items)
    .filter((i) => i.kind === 'issue')
    .map((i) => [i.issue?.number, i.reason, !!i.flags.claimable, i.rank?.highlight ?? null]);

describe('the highlights routes', () => {
  it('let only a planner read and set them, for everyone or people who can see the item', async () => {
    expect((await read('bob', '/api/highlights')).statusCode).toBe(403);
    expect((await send('bob', 'PUT', '/api/highlights/10', {})).statusCode).toBe(403);
    expect((await send('bob', 'DELETE', '/api/highlights/10')).statusCode).toBe(403);
    expect((await read('pm', '/api/highlights')).json()).toEqual({ highlights: [] });

    expect((await send('pm', 'PUT', '/api/highlights/10', { note: '  Testers wait on it ' })).statusCode).toBe(204);
    expect((await read('pm', '/api/highlights')).json()).toMatchObject({
      highlights: [
        {
          number: 10,
          note: 'Testers wait on it',
          for: [],
          setBy: 'pm',
          item: { kind: 'issue', title: 'Issue 10', url: 'https://github.com/x/issues/10' },
        },
      ],
    });
    // The picker: who sees #11. No role has a rule here: each sees their own work, and bob his Areas'.
    await setAreas(db, 'bob', ['good first issue'], 'pm');
    await widgets.refresh();
    // Who sees it: bob would come across it through his Areas; pm sees it, a planner, but has it in no queue.
    expect((await read('pm', '/api/highlights/11/people')).json().people).toEqual([
      { login: 'bob', roles: ['dev'], sees: true, queue: null, area: 'good first issue' },
      { login: 'Carla', roles: ['contributor'], sees: false, queue: null, area: null },
      { login: 'Dana', roles: ['contributor'], sees: false, queue: null, area: null },
      { login: 'pm', roles: ['dev', 'planner'], sees: true, queue: null, area: null },
    ]);
    // Never a way round someone's access.
    expect((await send('pm', 'PUT', '/api/highlights/10', { for: ['carla'] })).json()).toEqual({
      error: "for: carla can't see #10",
    });
    expect((await send('pm', 'PUT', '/api/highlights/10', { for: ['Bob'] })).json()).toEqual({
      error: "for: bob can't see #10",
    });
    expect((await send('pm', 'PUT', '/api/highlights/10', { for: ['PM'] })).statusCode).toBe(204);
    // Bad input.
    expect((await send('pm', 'PUT', '/api/highlights/999', {})).json()).toEqual({
      error: '#999 is not an open issue or PR',
    });
    expect((await send('pm', 'PUT', '/api/highlights/10', { note: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/highlights/10', { note: 3 })).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/highlights/10', { for: 'bob' })).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/highlights/10', { for: ['erin'] })).json()).toEqual({
      error: 'for: erin is not on the team',
    });
    expect((await send('pm', 'PUT', '/api/highlights/abc', {})).statusCode).toBe(400);
    // Removed; none to remove is a 404.
    expect((await send('pm', 'DELETE', '/api/highlights/10')).statusCode).toBe(204);
    expect((await send('pm', 'DELETE', '/api/highlights/10')).statusCode).toBe(404);
    expect((await recentLog(db)).map((l) => `${l.by} ${l.text}`)).toEqual([
      'pm removed the highlight of #10',
      'pm changed the highlight of #10 for pm',
      "pm set bob's assigned labels and epics: good first issue",
      'pm highlighted #10',
    ]);
  });

  it('give someone named the issue in Up next, with Claim, and the others nothing', async () => {
    // His Areas let him see #11 and #16; with the devs' offers off, they only order his work.
    await setAreas(db, 'bob', ['good first issue'], 'pm');
    await widgets.refresh();
    expect(await today('bob')).toEqual([[12, 'todo', false, null]]);
    expect((await send('pm', 'PUT', '/api/highlights/11', { for: ['bob'], note: 'You know it' })).statusCode).toBe(204);
    await widgets.refresh();
    expect(await today('bob')).toEqual([
      [12, 'todo', false, null],
      [11, 'highlighted', true, { note: 'You know it', personal: true }],
    ]);
    // Not for pm: nothing, and pm can't claim it.
    expect((await today('pm')).map(([n]) => n)).not.toContain(11);
    expect((await send('pm', 'PUT', '/api/contribute/claims/11')).statusCode).toBe(404);
    // Bob claims it: it is his claim now.
    expect((await send('bob', 'PUT', '/api/contribute/claims/11')).statusCode).toBe(204);
    await widgets.refresh();
    expect(await today('bob')).toContainEqual([11, 'claimed', false, { note: 'You know it', personal: true }]);

    // Someone else's issue: in his Up next, without Claim, and not his to claim.
    expect((await send('pm', 'PUT', '/api/highlights/16', { for: ['bob'] })).statusCode).toBe(204);
    await widgets.refresh();
    expect(await today('bob')).toContainEqual([16, 'highlighted', false, { note: null, personal: true }]);
    expect((await send('bob', 'PUT', '/api/contribute/claims/16')).statusCode).toBe(404);
  });

  it('say who sees an item: where it stands in each queue, as Who sees it shows', async () => {
    await setAreas(db, 'bob', ['good first issue'], 'pm');
    expect((await send('pm', 'PUT', '/api/highlights/11', { for: ['bob'] })).statusCode).toBe(204);
    await widgets.refresh();
    const people = async (n: number) =>
      (await read('pm', `/api/highlights/${n}/people`)).json() as {
        people: { login: string; queue: unknown; area: string | null }[];
        author: unknown;
        priority: string | null;
      };
    // Highlighted for him, after his own #12: second of two, on his My queue card.
    const eleven = await people(11);
    expect(eleven.people.find((p) => p.login === 'bob')).toMatchObject({
      queue: { stage: 'next', place: 2, of: 2, top: true, highlighted: true },
      area: null,
    });
    expect(eleven).toMatchObject({ author: null, priority: null });
    // Carla's issue in progress: In flight, after her Todo #16, so off the card.
    expect((await people(13)).people.find((p) => p.login === 'Carla')).toMatchObject({
      queue: { stage: 'flight', place: 2, of: 2, top: false, highlighted: false },
    });
    // His own Todo issue comes first.
    expect((await people(12)).people.find((p) => p.login === 'bob')).toMatchObject({
      queue: { stage: 'next', place: 1, top: true },
    });
  });

  it('go by themselves when their issue closes, with a line in the history', async () => {
    expect((await send('pm', 'PUT', '/api/highlights/10', {})).statusCode).toBe(204);
    expect((await send('pm', 'PUT', '/api/highlights/11', {})).statusCode).toBe(204);
    await storeIssueNode(db, REPO.id, issue(10, { closed: true }), 'Aurora Team Planning');
    await widgets.refresh();
    expect((await read('pm', '/api/highlights')).json().highlights.map((h: { number: number }) => h.number)).toEqual([
      11,
    ]);
    expect((await recentLog(db))[0]).toMatchObject({ by: 'Hub', text: '#10 closed: its highlight went with it' });
  });
});
