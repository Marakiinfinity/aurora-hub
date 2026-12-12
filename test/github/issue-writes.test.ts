// Comment, close and reopen from the issue panel (src/http/issue-writes.ts,
// src/issues/store.ts, the queue's reply, close and reopen), against a GitHub
// a test plays: a comment as the person; a planner's or maintainer's close
// after its summary, the board to Done; a reopen after why, back to Todo;
// what is refused, and what the panel is told it may do.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { githubWrites, issues } from '../../src/db/schema.js';
import { GitHubRateLimitError } from '../../src/github/client.js';
import { CANCELLED, commentMarker, loadWriteLog, processWrite } from '../../src/github/write-queue.js';
import type { BoardItem, CloseReason, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { storeIssueRest } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const PEOPLE = {
  pm: { id: 1, login: 'pm', roles: ['planner'] },
  mai: { id: 2, login: 'mai', roles: ['maintainer'] },
  dev: { id: 3, login: 'dev', roles: ['dev'] },
  cleo: { id: 4, login: 'cleo', roles: ['contributor'] },
} as const;
type Who = keyof typeof PEOPLE;

const rest = (n: number, state: 'open' | 'closed' = 'open'): RestIssue => ({
  id: n,
  node_id: `I_${n}`,
  number: n,
  title: `Issue ${n}`,
  html_url: `https://github.com/x/issues/${n}`,
  state,
  user: { login: 'someone', type: 'User' },
  assignees: [],
  labels: [],
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-20T00:00:00Z',
});

/** GitHub as a test sets it up: each issue's board Status, who it refuses to comment as. */
class FakeGitHub implements GitHubWriter {
  async setQa(): Promise<void> {
    throw new Error('not in these tests');
  }
  async addLabel(): Promise<string[]> {
    throw new Error('not in these tests');
  }
  async removeLabel(): Promise<string[] | null> {
    throw new Error('not in these tests');
  }
  calls: string[] = [];
  comments: { n: number; body: string; as: string | null }[] = [];
  board = new Map<number, string | null>();
  refuse = new Set<string>();
  /** The board's next answers fail with these, in turn. */
  boardFails: Error[] = [];
  async comment(n: number, body: string, as: string | null = null) {
    this.calls.push(`comment #${n} as ${as}`);
    if (as && this.refuse.has(as))
      throw Object.assign(new Error(`${as} doesn't let the Hub comment as them (Settings)`), { status: 403 });
    this.comments.push({ n, body, as });
    return `https://github.com/x/issues/${n}#issuecomment-${this.comments.length}`;
  }
  async findComment() {
    return null;
  }
  async closeIssue(n: number, reason: CloseReason, duplicateOf: number | null) {
    this.calls.push(`close #${n} ${reason}${duplicateOf ? ` of #${duplicateOf}` : ''}`);
  }
  async reopenIssue(n: number) {
    this.calls.push(`reopen #${n}`);
  }
  async boardItem(n: number): Promise<BoardItem | null> {
    if (!this.board.has(n)) return null;
    const names = ['Triage', 'Todo', 'In progress', 'Waiting Review', 'Done'];
    return {
      projectId: 'P',
      itemId: `PVTI_${n}`,
      fieldId: 'F',
      status: this.board.get(n) ?? null,
      options: Object.fromEntries(names.map((s) => [s, `O_${s}`])),
    };
  }
  async setStatus(item: BoardItem, status: string) {
    const fail = this.boardFails.shift();
    if (fail) throw fail;
    const n = Number(item.itemId.slice(5));
    this.calls.push(`status #${n} ${status}`);
    this.board.set(n, status);
  }
  async canAssign(): Promise<boolean> {
    throw new Error('not in these tests');
  }
  async assign(): Promise<RestIssue> {
    throw new Error('not in these tests');
  }
  async unassign(): Promise<RestIssue> {
    throw new Error('not in these tests');
  }
  async labelExists(): Promise<boolean> {
    throw new Error('not in these tests');
  }
  async openIssue(): Promise<RestIssue> {
    throw new Error('not in these tests');
  }
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let gh: FakeGitHub;
/** Who let the Hub comment as them. */
let granted: Set<number>;
let woken: number;
const cookies: Partial<Record<Who, string>> = {};

async function build(writes = { issues: true, status: true }) {
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    writes: { claims: false, ...writes, queued: () => woken++ },
    granted: async (id) => granted.has(id),
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ({ ...PEOPLE.pm, name: null, avatarUrl: null }) },
      isMember: async (login) => ({
        state: 'active',
        roles: [...(Object.values(PEOPLE).find((p) => p.login === login)?.roles ?? ['dev'])],
      }),
    },
  });
  for (const [who, p] of Object.entries(PEOPLE))
    cookies[who as Who] = await createSession(
      db,
      { id: p.id, login: p.login, name: null, avatarUrl: null },
      new Date(),
      [...p.roles],
    );
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  // A dev sees every issue, as a planner can set the role; a contributor only what is offered to them.
  await setAccessRule(db, { role: 'dev' }, EVERYTHING, 'pm');
  for (const n of [10, 12, 13]) await storeIssueRest(db, REPO.id, rest(n));
  await storeIssueRest(db, REPO.id, rest(11, 'closed'));
  await db.update(issues).set({ issueType: 'Epic' }).where(eq(issues.number, 12));
  gh = new FakeGitHub();
  gh.board.set(10, 'In progress');
  gh.board.set(11, 'Done');
  gh.board.set(13, 'Triage');
  granted = new Set([1, 2, 3, 4]);
  woken = 0;
  await build();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const post = (who: Who, path: string, body: unknown, origin = ORIGIN) =>
  app.inject({
    method: 'POST',
    url: path,
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    headers: { origin },
    payload: body as object,
  });
const detail = async (who: Who, n: number) =>
  (await app.inject({ url: `/api/issues/${n}`, cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json();
const rows = async () =>
  (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [w.kind, w.number, w.asLogin, w.state]);
/** The next due write, `ms` from now: a retry's backoff is past after a few minutes. */
const work = (ms = 1000) => processWrite(db, gh, REPO.id, new Date(Date.now() + ms));
const issue = async (n: number) => (await db.select().from(issues).where(eq(issues.number, n)))[0];

describe('a comment from the panel', () => {
  it('is posted as its writer, on an issue they see', async () => {
    expect((await detail('dev', 10)).github).toEqual({
      comment: true,
      close: false,
      reopen: false,
      needs: null,
      noClose: null,
      draft: null,
    });
    const res = await post('dev', '/api/issues/10/comments', { text: '  It still happens on 0.9.5.  ' });
    expect(res.statusCode).toBe(202);
    expect(woken).toBe(1);
    expect(await rows()).toEqual([['reply', 10, 'dev', 'queued']]);
    const done = await work();
    expect(done).toMatchObject({ kind: 'reply', state: 'done' });
    expect(gh.comments).toEqual([
      { n: 10, body: `It still happens on 0.9.5.\n\n${commentMarker(done?.id as number)}`, as: 'dev' },
    ]);
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text, !!l.url])).toEqual([
      ['dev', 'got a comment posted as themselves on #10 on GitHub', true],
    ]);
  });

  it('needs their leave, says what the draft check found, and is refused from elsewhere or on what they cannot see', async () => {
    granted.delete(3);
    expect((await detail('dev', 10)).github).toMatchObject({ comment: false, needs: 'grant' });
    expect((await post('dev', '/api/issues/10/comments', { text: 'Hi' })).json()).toMatchObject({ code: 'grant' });
    granted.add(3);

    const flagged = await post('dev', '/api/issues/10/comments', { text: 'Copilot found it.' });
    expect(flagged.statusCode).toBe(422);
    expect(flagged.json().problems).toEqual([{ found: 'Copilot', why: 'names an AI assistant' }]);
    expect((await post('dev', '/api/issues/10/comments', { text: '   ' })).statusCode).toBe(400);
    expect((await post('dev', '/api/issues/10/comments', { text: 'Hi' }, 'https://elsewhere.test')).statusCode).toBe(
      403,
    );
    // A contributor sees only what is offered to them.
    expect((await post('cleo', '/api/issues/10/comments', { text: 'Hi' })).statusCode).toBe(404);
    expect((await post('dev', '/api/issues/999/comments', { text: 'Hi' })).statusCode).toBe(404);
    expect(await rows()).toEqual([]);
  });

  it('is not offered to a token: the page alone writes', async () => {
    const { createApiToken } = await import('../../src/auth/api-tokens.js');
    const t = await createApiToken(db, PEOPLE.pm.id, 'agent', new Date());
    const read = await app.inject({ url: '/api/issues/10', headers: { authorization: `Bearer ${t?.token}` } });
    expect(read.json().github).toBeNull();
  });

  it('is not offered with the switch off', async () => {
    await app.close();
    widgets.stop();
    await build({ issues: false, status: true });
    expect((await detail('pm', 10)).github).toBeNull();
    expect((await post('pm', '/api/issues/10/comments', { text: 'Hi' })).statusCode).toBe(403);
  });
});

describe('closing from the panel', () => {
  it("is a planner's or a maintainer's: the summary first, then the close, then Done on the board", async () => {
    expect((await detail('pm', 10)).github).toMatchObject({ close: true, reopen: false });
    expect((await post('dev', '/api/issues/10/close', { text: 'Fixed by #5.', reason: 'completed' })).statusCode).toBe(
      403,
    );
    const res = await post('pm', '/api/issues/10/close', { text: 'Fixed by #5, in 0.9.5.', reason: 'completed' });
    expect(res.statusCode).toBe(202);
    expect(await rows()).toEqual([
      ['reply', 10, 'pm', 'queued'],
      ['close', 10, null, 'queued'],
    ]);
    await work();
    expect(await work()).toMatchObject({ kind: 'close', state: 'done' });
    expect(gh.calls).toEqual(['comment #10 as pm', 'close #10 completed', 'status #10 Done']);
    expect(await issue(10)).toMatchObject({ state: 'closed', stateReason: 'completed', boardStatus: 'Done' });
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text])).toEqual([
      ['pm', 'got #10 closed as completed on GitHub'],
      ['pm', 'got a comment posted as themselves on #10 on GitHub'],
    ]);
  });

  it('as a duplicate names the issue it repeats; as not planned', async () => {
    expect((await post('mai', '/api/issues/10/close', { text: 'Same as #13.', reason: 'duplicate' })).statusCode).toBe(
      400,
    );
    expect((await post('mai', '/api/issues/10/close', { text: 'x', reason: 'wontfix' })).statusCode).toBe(400);
    await post('mai', '/api/issues/10/close', { text: 'Same as #13.', reason: 'duplicate', duplicateOf: 13 });
    await work();
    await work();
    expect(gh.calls).toContain('close #10 duplicate of #13');
    expect((await loadWriteLog(db))[0]?.text).toBe('got #10 closed as a duplicate of #13 on GitHub');
  });

  it('is refused for an epic, and while an open PR names the issue', async () => {
    expect((await detail('pm', 12)).github).toMatchObject({
      close: false,
      noClose: 'an epic is closed by its sub-issues',
    });
    expect((await post('pm', '/api/issues/12/close', { text: 'Done.', reason: 'completed' })).statusCode).toBe(409);
    await db.transaction(async (tx) => {
      await storePrNode(
        tx,
        REPO.id,
        { ...pr(20), closingIssuesReferences: { nodes: [{ number: 10 }] } } as Parameters<typeof storePrNode>[2],
        new Date().toISOString(),
      );
    });
    expect((await detail('pm', 10)).github).toMatchObject({
      close: false,
      noClose: 'an open PR names it, and its merge closes it',
    });
    expect((await post('pm', '/api/issues/10/close', { text: 'Done.', reason: 'completed' })).statusCode).toBe(409);
    expect(await rows()).toEqual([]);
  });

  it('never closes without its summary posted, nor once a PR names it since', async () => {
    gh.refuse.add('pm');
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    expect(await work()).toMatchObject({ kind: 'reply', state: 'failed' });
    expect(await work()).toMatchObject({ kind: 'close', state: 'cancelled' });
    expect((await db.select().from(githubWrites).orderBy(githubWrites.id))[1]?.error).toBe(CANCELLED.noSummary);
    expect(gh.calls).not.toContain('close #10 completed');
    expect((await issue(10))?.state).toBe('open');

    gh.refuse.clear();
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    await db.transaction(async (tx) => {
      await storePrNode(
        tx,
        REPO.id,
        { ...pr(21), closingIssuesReferences: { nodes: [{ number: 10 }] } } as Parameters<typeof storePrNode>[2],
        new Date().toISOString(),
      );
    });
    expect(await work()).toMatchObject({ kind: 'close', state: 'cancelled' });
    expect(gh.calls.filter((c) => c.startsWith('close'))).toEqual([]);
  });

  it('leaves Triage to the QA, and moves nothing with the board switch off', async () => {
    await post('pm', '/api/issues/13/close', { text: 'Not ours.', reason: 'not_planned' });
    await work();
    await work();
    expect(gh.calls).toEqual(['comment #13 as pm', 'close #13 not_planned']);

    await app.close();
    widgets.stop();
    await build({ issues: true, status: false });
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    await work();
    expect(gh.board.get(10)).toBe('In progress');
  });
});

describe('a close cut short', () => {
  it('moves only the board on its retry once GitHub took the close, and says it in the history', async () => {
    gh.boardFails.push(Object.assign(new Error('Bad gateway'), { status: 502 }));
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    expect(await work()).toMatchObject({ kind: 'close', state: 'queued' });
    expect((await issue(10))?.state).toBe('closed');
    expect(await work(120_000)).toMatchObject({ kind: 'close', state: 'done' });
    // Closed once, the board moved on the retry.
    expect(gh.calls.filter((c) => c.startsWith('close'))).toEqual(['close #10 completed']);
    expect(gh.board.get(10)).toBe('Done');
    expect((await loadWriteLog(db))[0]?.text).toBe('got #10 closed as completed on GitHub');
  });

  it('moves only the board after a rate limit on it, the close kept as made', async () => {
    gh.boardFails.push(new GitHubRateLimitError(new Date(Date.now() + 60_000), 'GraphQL'));
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    expect(await work()).toMatchObject({ kind: 'close', state: 'queued' });
    expect(await work(120_000)).toMatchObject({ kind: 'close', state: 'done' });
    expect(gh.calls.filter((c) => c.startsWith('close'))).toEqual(['close #10 completed']);
    expect(gh.board.get(10)).toBe('Done');
  });

  it('is not made when someone closed the issue first, which the history says', async () => {
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    await db.update(issues).set({ state: 'closed' }).where(eq(issues.number, 10));
    expect(await work()).toMatchObject({ kind: 'close', state: 'cancelled' });
    expect(gh.calls.filter((c) => c.startsWith('close'))).toEqual([]);
    expect((await loadWriteLog(db))[0]).toMatchObject({
      text: `couldn't get #10 closed as completed on GitHub: ${CANCELLED.alreadyClosed}`,
      state: 'skipped',
    });
  });

  it('is done when the board refuses for good, which the history says, as the issue is closed', async () => {
    gh.boardFails.push(Object.assign(new Error('Resource not accessible by integration'), { status: 403 }));
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    expect(await work()).toMatchObject({ kind: 'close', state: 'done' });
    expect((await loadWriteLog(db))[0]).toMatchObject({
      text: "got #10 closed as completed on GitHub (the board's Status not moved: 403: Resource not accessible by integration)",
      state: 'done',
      warn: true,
    });
  });

  it('is in the history when it was not made after its comment', async () => {
    await post('pm', '/api/issues/10/close', { text: 'Fixed.', reason: 'completed' });
    await work();
    await db.update(issues).set({ issueType: 'Epic' }).where(eq(issues.number, 10));
    await work();
    expect((await loadWriteLog(db)).map((l) => [l.text, l.state])).toEqual([
      [`couldn't get #10 closed as completed on GitHub: ${CANCELLED.epic}`, 'skipped'],
      ['got a comment posted as themselves on #10 on GitHub', 'done'],
    ]);
  });

  it('names a duplicate only of an issue the Hub has', async () => {
    const res = await post('pm', '/api/issues/10/close', { text: 'Same.', reason: 'duplicate', duplicateOf: 9999 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('no issue #9999 here to be a duplicate of');
    expect(await rows()).toEqual([]);
  });
});

describe('reopening from the panel', () => {
  it("is a planner's or a maintainer's: why first, then the reopen, then back to Todo from Done", async () => {
    expect((await detail('mai', 11)).github).toMatchObject({ close: false, reopen: true });
    expect((await post('dev', '/api/issues/11/reopen', { text: 'Back on 0.9.6.' })).statusCode).toBe(403);
    expect((await post('mai', '/api/issues/10/reopen', { text: 'x' })).statusCode).toBe(403);
    expect((await post('mai', '/api/issues/11/reopen', { text: 'It happens again on 0.9.6.' })).statusCode).toBe(202);
    await work();
    expect(await work()).toMatchObject({ kind: 'reopen', state: 'done' });
    expect(gh.calls).toEqual(['comment #11 as mai', 'reopen #11', 'status #11 Todo']);
    expect(await issue(11)).toMatchObject({ state: 'open', stateReason: 'reopened', boardStatus: 'Todo' });
    expect((await loadWriteLog(db))[0]?.text).toBe('got #11 reopened on GitHub');
  });
});

describe("an agent's draft (PR 10)", () => {
  /** The person's agent: their read token, no page, no Origin. */
  const agent = async (who: Who, path: string, body: unknown) => {
    const { createApiToken } = await import('../../src/auth/api-tokens.js');
    const t = await createApiToken(db, PEOPLE[who].id, 'read', new Date());
    return app.inject({
      method: 'POST',
      url: path,
      headers: { authorization: `Bearer ${t?.token}` },
      payload: body as object,
    });
  };
  const today = async (who: Who) => {
    await widgets.refresh();
    const res = await app.inject({ url: '/api/me/work', cookies: { [SESSION_COOKIE]: cookies[who] as string } });
    return res.json().items as { key: string; stage: string; reason: string; why: string; draft?: object }[];
  };

  it('waits in the panel and on Today, then goes once its person posts it; nothing reaches GitHub before', async () => {
    const res = await agent('dev', '/api/issues/10/draft', { kind: 'comment', text: 'It still happens on 0.9.5.' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ issue: 10, draft: { kind: 'comment', via: 'agent' } });
    expect(await rows()).toEqual([]);
    expect((await detail('dev', 10)).github.draft).toMatchObject({
      kind: 'comment',
      text: 'It still happens on 0.9.5.',
    });
    expect((await today('dev')).find((i) => i.key === 'draft-10')).toMatchObject({
      stage: 'act',
      reason: 'agent-draft',
      why: 'your agent drafted a comment',
      draft: { kind: 'comment' },
    });
    // Theirs alone.
    expect((await detail('pm', 10)).github.draft).toBeNull();
    expect((await today('pm')).find((i) => i.key === 'draft-10')).toBeUndefined();

    expect((await post('dev', '/api/issues/10/comments', { text: 'It still happens on 0.9.5.' })).statusCode).toBe(202);
    expect((await detail('dev', 10)).github.draft).toBeNull();
    expect((await today('dev')).find((i) => i.key === 'draft-10')).toBeUndefined();
  });

  it('one per issue: a new one takes its place; posting another kind leaves it; discarded, it is gone', async () => {
    await agent('pm', '/api/issues/10/draft', { kind: 'comment', text: 'First.' });
    await agent('pm', '/api/issues/10/draft', { kind: 'close', text: 'Fixed by #20.', reason: 'completed' });
    expect((await detail('pm', 10)).github.draft).toMatchObject({
      kind: 'close',
      text: 'Fixed by #20.',
      reason: 'completed',
    });
    await post('pm', '/api/issues/10/comments', { text: 'A word first.' });
    expect((await detail('pm', 10)).github.draft).toMatchObject({ kind: 'close' });
    expect((await today('pm')).find((i) => i.key === 'draft-10')).toBeDefined();
    expect((await post('pm', '/api/issues/10/draft/discard', {})).statusCode).toBe(200);
    expect((await detail('pm', 10)).github.draft).toBeNull();
    // Its Today item goes with it, without waiting for another change.
    await new Promise((r) => setTimeout(r, 100));
    const res = await app.inject({ url: '/api/me/work', cookies: { [SESSION_COOKIE]: cookies.pm as string } });
    expect(res.json().items.find((i: { key: string }) => i.key === 'draft-10')).toBeUndefined();
    expect((await post('pm', '/api/issues/10/draft/discard', {})).statusCode).toBe(404);
  });

  it('is what its person may post: a close or a reopen is a planner’s or a maintainer’s, on an issue that allows it', async () => {
    expect((await agent('dev', '/api/issues/10/draft', { kind: 'close', text: 'Done.' })).statusCode).toBe(403);
    expect((await agent('pm', '/api/issues/11/draft', { kind: 'close', text: 'Done.' })).json().error).toBe(
      'already closed',
    );
    expect((await agent('pm', '/api/issues/12/draft', { kind: 'close', text: 'Done.' })).statusCode).toBe(409);
    expect((await agent('pm', '/api/issues/10/draft', { kind: 'reopen', text: 'Back.' })).json().error).toBe(
      'already open',
    );
    expect((await agent('mai', '/api/issues/11/draft', { kind: 'reopen', text: 'It came back.' })).statusCode).toBe(
      201,
    );
    const dup = await agent('pm', '/api/issues/10/draft', { kind: 'close', text: 'Same.', reason: 'duplicate' });
    expect(dup.json().error).toMatch(/duplicateOf/);
    expect(
      (
        await agent('pm', '/api/issues/10/draft', {
          kind: 'close',
          text: 'Same.',
          reason: 'duplicate',
          duplicateOf: 999,
        })
      ).statusCode,
    ).toBe(400);
  });

  it('is checked as a comment is, and refused where the Hub writes nothing, from another page, or out of sight', async () => {
    const flagged = await agent('dev', '/api/issues/10/draft', { kind: 'comment', text: 'Claude found it.' });
    expect(flagged.statusCode).toBe(422);
    expect(flagged.json().problems).toEqual([{ found: 'Claude', why: 'names an AI assistant' }]);
    // A marker of the Hub's is the Hub's alone to add.
    await agent('dev', '/api/issues/10/draft', { kind: 'comment', text: 'Hi <!-- aurora-hub qa-report pass -->' });
    expect((await detail('dev', 10)).github.draft.text).toBe('Hi');
    expect(
      (await agent('dev', '/api/issues/10/draft', { kind: 'report', text: 'x', verdict: 'pass' })).json().error,
    ).toMatch(/test/);
    expect(
      (await post('dev', '/api/issues/10/draft', { kind: 'comment', text: 'Hi' }, 'https://elsewhere.test')).statusCode,
    ).toBe(403);
    expect((await agent('cleo', '/api/issues/10/draft', { kind: 'comment', text: 'Hi' })).statusCode).toBe(404);
    await app.close();
    widgets.stop();
    await build({ issues: false, status: true });
    expect((await agent('dev', '/api/issues/10/draft', { kind: 'comment', text: 'Hi' })).json()).toMatchObject({
      code: 'off',
    });
  });

  it('shows in the panel without the leave to comment, which posting it needs', async () => {
    await agent('dev', '/api/issues/10/draft', { kind: 'comment', text: 'Hi.' });
    granted.delete(PEOPLE.dev.id);
    expect((await detail('dev', 10)).github).toMatchObject({ needs: 'grant', draft: { kind: 'comment' } });
  });
});
