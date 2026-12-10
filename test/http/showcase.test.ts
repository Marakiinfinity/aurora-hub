// The Showcase's routes (#146): everyone signed in reads it; the planners
// and the community managers write entries and mark PRs, from the Hub's own
// page; an entry tells only of merged PRs, each in one entry.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { pullRequests, releases } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { ShowcaseModel } from '../../src/widgets/showcase.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const PEOPLE = {
  pm: { id: 1, login: 'pm', roles: ['planner'] },
  sky: { id: 2, login: 'Sky', roles: ['community'] },
  bob: { id: 3, login: 'bob', roles: ['dev'] },
};

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
const cookies: Record<string, string> = {};

const pr = (number: number, title: string, state: 'open' | 'merged', mergedAt: string | null) => ({
  repoId: REPO.id,
  number,
  title,
  url: `https://github.com/x/pull/${number}`,
  state,
  authorLogin: 'dana',
  mergedAt,
  updatedAt: '2026-11-30T00:00:00.000Z',
});

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  await db.insert(releases).values({
    id: 1,
    repoId: REPO.id,
    tag: 'v1.0',
    name: 'Aurora Viewer v1.0',
    url: 'https://github.com/x/releases/tag/v1.0',
    publishedAt: '2026-11-20T00:00:00.000Z',
  });
  await db
    .insert(pullRequests)
    .values([
      pr(1, 'feat(ui): a dark theme', 'merged', '2026-11-10T00:00:00.000Z'),
      pr(2, 'fix(net): a crash on teleport', 'merged', '2026-11-25T00:00:00.000Z'),
      pr(3, 'ci: cache the build', 'merged', '2026-11-26T00:00:00.000Z'),
      pr(4, 'feat(ui): not merged yet', 'open', null),
    ]);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  await ownersOf(db, ['pm']).pin('pm', 1);
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    owners: ['pm'],
    repo: { owner: REPO.owner, name: REPO.name },
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ({ ...PEOPLE.pm, name: null, avatarUrl: null }) },
      isMember: async (login) => ({
        state: 'active',
        roles: Object.values(PEOPLE).find((p) => p.login === login)?.roles ?? ['dev'],
      }),
    },
  });
  for (const [k, p] of Object.entries(PEOPLE))
    cookies[k] = await createSession(
      db,
      { id: p.id, login: p.login, name: null, avatarUrl: null },
      new Date(),
      p.roles,
    );
});
afterEach(async () => {
  widgets?.stop();
  await app?.close();
  await close();
});

const send = (
  who: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
  origin = ORIGIN,
) => app.inject({ method, url, payload, headers: { origin }, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const read = async (who: string) =>
  (
    await app.inject({ url: '/api/showcase', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
  ).json() as ShowcaseModel;
const ENTRY = { kind: 'fixed', title: 'No more crash on teleport', blurb: 'Teleporting home is safe again.', prs: [2] };

describe('the Showcase routes', () => {
  it('let a community manager write an entry everyone reads, and a dev only read', async () => {
    const made = await send('sky', 'POST', '/api/showcase/entries', ENTRY);
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: number };
    expect((await send('bob', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1] })).statusCode).toBe(403);
    expect((await send('bob', 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(403);

    const bob = await read('bob');
    expect(bob.canEdit).toBe(false);
    expect(bob.next.entries).toEqual([
      expect.objectContaining({
        id,
        kind: 'fixed',
        title: ENTRY.title,
        updatedBy: 'sky',
        prs: [expect.objectContaining({ number: 2 })],
      }),
    ]);
    // A dev gets no list to write; #3 is internal.
    expect(bob.next.toWrite).toEqual([]);
    expect(bob.next.untold).toBe(0);
    expect(bob.releases.map((g) => [g.tag, g.untold])).toEqual([['v1.0', 1]]);

    const pm = await read('pm');
    expect(pm.canEdit).toBe(true);
    expect(pm.releases[0].toWrite.map((p) => p.number)).toEqual([1]);
    expect(pm.next.leftOut.map((p) => [p.number, p.why])).toEqual([[3, 'internal']]);
  });

  it('refuse an open PR, one another entry tells of, a bad draft and another origin', async () => {
    expect((await send('sky', 'POST', '/api/showcase/entries', ENTRY)).statusCode).toBe(201);
    const taken = await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1, 2] });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ taken: [2] });
    const open = await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [4] });
    expect(open.statusCode).toBe(400);
    expect(open.json().error).toMatch(/#4/);
    expect((await send('pm', 'POST', '/api/showcase/entries', { ...ENTRY, title: '' })).statusCode).toBe(400);
    expect((await send('pm', 'POST', '/api/showcase/entries', ENTRY, 'https://evil.example')).statusCode).toBe(403);
  });

  it('edit an entry, its PRs taken out going back to To write, and delete it', async () => {
    const { id } = (await send('sky', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1, 2] })).json() as {
      id: number;
    };
    expect(
      (await send('pm', 'PATCH', `/api/showcase/entries/${id}`, { ...ENTRY, held: true, prs: [2] })).statusCode,
    ).toBe(204);
    let pm = await read('pm');
    expect(pm.next.entries).toEqual([expect.objectContaining({ id, held: true, updatedBy: 'pm' })]);
    expect(pm.releases[0].toWrite.map((p) => p.number)).toEqual([1]);
    // Held: the readers don't see it before its release is out.
    expect((await read('bob')).next.entries).toEqual([]);
    expect((await send('pm', 'PATCH', '/api/showcase/entries/999', ENTRY)).statusCode).toBe(404);

    expect((await send('sky', 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(204);
    pm = await read('pm');
    expect(pm.next.entries).toEqual([]);
    expect(pm.next.toWrite.map((p) => p.number)).toEqual([2]);
    expect((await send('sky', 'DELETE', `/api/showcase/entries/${id}`)).statusCode).toBe(404);
  });

  it('hide a PR, show an internal one, and let its type decide again', async () => {
    expect((await send('sky', 'PUT', '/api/showcase/prs/2', { mark: 'hidden' })).statusCode).toBe(204);
    expect((await send('sky', 'PUT', '/api/showcase/prs/3', { mark: 'shown' })).statusCode).toBe(204);
    let pm = await read('pm');
    expect(pm.next.toWrite.map((p) => p.number)).toEqual([3]);
    expect(pm.next.leftOut.map((p) => [p.number, p.why])).toEqual([[2, 'hidden']]);
    expect((await send('sky', 'PUT', '/api/showcase/prs/3', { mark: null })).statusCode).toBe(204);
    pm = await read('pm');
    expect(pm.next.toWrite).toEqual([]);

    expect((await send('sky', 'PUT', '/api/showcase/prs/4', { mark: 'hidden' })).statusCode).toBe(404);
    expect((await send('sky', 'PUT', '/api/showcase/prs/2', { mark: 'maybe' })).statusCode).toBe(400);
    expect((await send('bob', 'PUT', '/api/showcase/prs/2', { mark: 'shown' })).statusCode).toBe(403);
    // Told of by an entry: no mark until it is taken out.
    expect((await send('sky', 'POST', '/api/showcase/entries', { ...ENTRY, prs: [1] })).statusCode).toBe(201);
    expect((await send('sky', 'PUT', '/api/showcase/prs/1', { mark: 'hidden' })).statusCode).toBe(409);
  });
});
