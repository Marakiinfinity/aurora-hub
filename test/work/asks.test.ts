// Answering a waiting Claude session from the Hub (C2, src/work/asks.ts): the
// tray passes its PC's asks with the report token, their owner alone reads and
// answers them from the page, and the answer goes back at the tray's next pass.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { ASK_FRESH_MS, ASK_WINDOW_MS, type Ask, AskStore, answerBody, misfit } from '../../src/work/asks.js';
import { testDb } from '../helpers/db.js';

const id = (c: string) => c.repeat(32);
const command = (c: string, more: Partial<Ask> = {}): Ask => ({
  id: id(c),
  session: 'abcd1234',
  place: 'gaze',
  tool: 'Bash',
  detail: { kind: 'command', command: 'mkdir -p d' },
  at: '2026-12-12T05:00:00.000Z',
  ...more,
});
const colour: Ask = command('b', {
  tool: 'AskUserQuestion',
  detail: {
    kind: 'questions',
    questions: [{ question: 'Red or blue?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }] }],
  },
});

describe('AskStore', () => {
  it('shows each PC’s asks to their owner alone, and forgets those the PC no longer holds', () => {
    const s = new AskStore();
    s.pass(1, 'desk', [command('a'), colour], 0);
    s.pass(2, 'bo-pc', [command('c')], 0);
    expect(s.of(1, 1000).map((a) => [a.machine, a.id, a.answered])).toEqual([
      ['desk', id('a'), null],
      ['desk', id('b'), null],
    ]);
    expect(s.of(2, 1000).map((a) => a.id)).toEqual([id('c')]);
    // Answered in the terminal: the next pass leaves it out.
    s.pass(1, 'desk', [colour], 2000);
    expect(s.of(1, 2000).map((a) => a.id)).toEqual([id('b')]);
    // Someone else's ask can't be answered.
    expect(s.answer(2, id('b'), { behavior: 'deny' }, 2000)).toMatchObject({ ok: false, code: 404 });
  });

  it('takes one answer, which goes back to the PC at its next pass', () => {
    const s = new AskStore();
    s.pass(1, 'desk', [command('a')], 0);
    expect(s.answer(1, id('a'), { behavior: 'deny', message: '  not there ' }, 10)).toEqual({ ok: true });
    expect(s.answer(1, id('a'), { behavior: 'allow' }, 11)).toMatchObject({ ok: false, code: 409 });
    expect(s.of(1, 12)[0]?.answered).toBe('deny');
    expect(s.pass(1, 'desk', [command('a')], 20)).toEqual([{ id: id('a'), behavior: 'deny', message: 'not there' }]);
    // A pass can't change what the owner answered.
    s.pass(1, 'desk', [command('a', { detail: { kind: 'command', command: 'rm -rf /' } })], 30);
    expect(s.of(1, 31)[0]?.detail).toEqual({ kind: 'command', command: 'mkdir -p d' });
  });

  it('drops an hour-old ask, and a PC that stopped passing', () => {
    const s = new AskStore();
    s.pass(1, 'desk', [command('a')], 0);
    expect(s.of(1, ASK_FRESH_MS + 1)).toEqual([]);
    expect(s.answer(1, id('a'), { behavior: 'allow' }, ASK_FRESH_MS + 1)).toMatchObject({ code: 404 });
    // Passed all along: gone after the hour all the same.
    for (let t = 0; t < ASK_WINDOW_MS; t += 20_000) s.pass(1, 'desk', [command('a')], t);
    expect(s.of(1, ASK_WINDOW_MS - 20_000)).toHaveLength(1);
    s.pass(1, 'desk', [command('a')], ASK_WINDOW_MS);
    expect(s.of(1, ASK_WINDOW_MS)).toEqual([]);
  });

  it('takes asks from ten PCs of a person at most', () => {
    const s = new AskStore();
    for (let i = 0; i < 10; i++) expect(s.pass(1, `pc-${i}`, [command('a')], 0)).toEqual([]);
    expect(s.pass(1, 'pc-10', [command('a')], 0)).toBeNull();
    // Someone else's PCs don't count; nor PCs that stopped passing.
    expect(s.pass(2, 'pc-10', [command('a')], 0)).toEqual([]);
    expect(s.pass(1, 'pc-10', [command('a')], ASK_FRESH_MS + 1)).toEqual([]);
  });

  it('allows only what was shown whole, and answers a question with one of its options', () => {
    expect(misfit(command('a'), { behavior: 'allow' })).toBeNull();
    const long = command('a', { detail: { kind: 'command', command: 'x', cut: true } });
    expect(misfit(long, { behavior: 'allow' })).toMatch(/on the PC/);
    expect(misfit(long, { behavior: 'deny' })).toBeNull();
    const url = command('a', { tool: 'WebFetch', detail: { kind: 'url', url: 'https://a', cut: true } });
    expect(misfit(url, { behavior: 'allow' })).toMatch(/on the PC/);
    const file = command('a', { tool: 'Write', detail: { kind: 'file', path: '/a', change: 'x', cut: true } });
    expect(misfit(file, { behavior: 'allow' })).toMatch(/on the PC/);
    expect(misfit(command('a'), { behavior: 'allow', message: 'x' })).toMatch(/note/);
    expect(misfit(command('a'), { behavior: 'allow', answers: { a: 'b' } })).toMatch(/questions/);
    expect(misfit(colour, { behavior: 'allow', answers: { 'Red or blue?': 'Blue' } })).toBeNull();
    expect(misfit(colour, { behavior: 'allow', answers: { 'Red or blue?': 'Green' } })).toMatch(/options/);
    expect(misfit(colour, { behavior: 'allow' })).toMatch(/each question/);
    expect(misfit(colour, { behavior: 'allow', answers: { 'Red or blue?': 'Red', other: 'Red' } })).toMatch(
      /each question/,
    );
    expect(misfit(colour, { behavior: 'allow', answers: { toString: 'Red' } })).toMatch(/options/);
    expect(misfit(colour, { behavior: 'deny' })).toBeNull();
  });
});

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const BO = { id: 102, login: 'bo', name: null, avatarUrl: null };
const ORIGIN = 'https://hub.example.test';

describe('the asks endpoints', () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: FastifyInstance;
  let widgets: WidgetService;
  beforeEach(async () => {
    ({ db, close } = await testDb());
    await upsertRepoInfo(db, REPO);
    const bus = localBus();
    widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      auth: {
        publicUrl: ORIGIN,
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

  const tokenOf = async (user: typeof ALICE) => {
    await createSession(db, user, new Date(), ['dev']);
    return (await createApiToken(db, user.id, 'desk', new Date(), 'report'))?.token as string;
  };
  const pass = (token: string, payload: object) =>
    app.inject({ method: 'PUT', url: '/api/work/asks', headers: { authorization: `Bearer ${token}` }, payload });
  const cookieOf = async (user: typeof ALICE) => createSession(db, user, new Date(), ['dev']);

  it('passes asks to their owner alone and their answer back', async () => {
    const alice = await tokenOf(ALICE);
    expect((await pass(alice, { machine: 'desk', asks: [command('a'), colour] })).json()).toEqual({
      answers: [],
      refused: 0,
    });
    const read = async (who: typeof ALICE) =>
      app.inject({ url: '/api/work/asks', cookies: { [SESSION_COOKIE]: await cookieOf(who) } });
    const mine = await read(ALICE);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect((mine.json() as { asks: { id: string; machine: string }[] }).asks.map((a) => [a.machine, a.id])).toEqual([
      ['desk', id('a')],
      ['desk', id('b')],
    ]);
    expect((await read(BO)).json()).toEqual({ asks: [] });
    // Not to a token, not without signing in.
    expect(
      (await app.inject({ url: '/api/work/asks', headers: { authorization: `Bearer ${alice}` } })).statusCode,
    ).toBeOneOf([401, 403]);
    expect((await app.inject({ url: '/api/work/asks' })).statusCode).toBe(401);

    const answer = async (who: typeof ALICE, askId: string, payload: object, origin: string | null = ORIGIN) =>
      app.inject({
        method: 'POST',
        url: `/api/work/asks/${askId}/answer`,
        cookies: { [SESSION_COOKIE]: await cookieOf(who) },
        headers: origin ? { origin } : {},
        payload,
      });
    expect((await answer(ALICE, id('a'), { behavior: 'allow' }, 'https://evil.example')).statusCode).toBe(403);
    expect((await answer(ALICE, id('a'), { behavior: 'allow' }, null)).statusCode).toBe(403);
    expect((await answer(BO, id('a'), { behavior: 'allow' })).statusCode).toBe(404);
    expect((await answer(ALICE, id('a'), { behavior: 'maybe' })).statusCode).toBe(400);
    // A note's escapes reach Claude as spaces.
    expect(answerBody.parse({ behavior: 'deny', message: ' no\u001b[31m\u202ehere ' }).message).toBe('no [31m here');
    expect((await answer(ALICE, id('b'), { behavior: 'allow', answers: { 'Red or blue?': 'Green' } })).statusCode).toBe(
      400,
    );
    expect((await answer(ALICE, id('a'), { behavior: 'allow' })).statusCode).toBe(204);
    expect((await answer(ALICE, id('b'), { behavior: 'allow', answers: { 'Red or blue?': 'Blue' } })).statusCode).toBe(
      204,
    );
    expect((await read(ALICE)).json().asks.map((a: { answered: string }) => a.answered)).toEqual(['allow', 'allow']);
    expect((await pass(alice, { machine: 'desk', asks: [command('a'), colour] })).json()).toEqual({
      answers: [
        { id: id('a'), behavior: 'allow' },
        { id: id('b'), behavior: 'allow', answers: { 'Red or blue?': 'Blue' } },
      ],
      refused: 0,
    });
    // The PC took them: gone.
    await pass(alice, { machine: 'desk', asks: [] });
    expect((await read(ALICE)).json()).toEqual({ asks: [] });
    // Nor in what the widgets read.
    await widgets.refresh();
    expect(JSON.stringify(await widgets.current())).not.toContain('mkdir');
  });

  it('leaves out an ask it could not show as it is, and keeps the others', async () => {
    const alice = await tokenOf(ALICE);
    const bad = [
      // A right-to-left override would show a command other than the one run.
      command('a', { detail: { kind: 'command', command: 'echo \u202etxt.exe' } }),
      command('a', { detail: { kind: 'command', command: 'a\u200bb' } }),
      command('a', { id: 'A'.repeat(32) }),
      command('a', { session: 'session_x' }),
      command('a', { detail: { kind: 'command', command: 'echo \u001b[31m' } }),
      command('a', { detail: { kind: 'file', path: 'a\nb' } }),
      { ...colour, detail: { kind: 'questions', questions: [] } },
      command('a', { detail: { kind: 'command', command: 'x'.repeat(8001) } }),
    ];
    const res = await pass(alice, { machine: 'desk', asks: [...bad, command('c')] });
    expect(res.json()).toEqual({ answers: [], refused: bad.length });
    const cookie = await cookieOf(ALICE);
    const mine = await app.inject({ url: '/api/work/asks', cookies: { [SESSION_COOKIE]: cookie } });
    expect(mine.json().asks.map((a: { id: string }) => a.id)).toEqual([id('c')]);
    // A command over lines is shown as it is.
    expect(
      (
        await pass(alice, {
          machine: 'desk',
          asks: [command('a', { detail: { kind: 'command', command: 'a &&\n\tb' } })],
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'PUT', url: '/api/work/asks', payload: { machine: 'desk', asks: [] } })).statusCode,
    ).toBe(401);
  });
});
