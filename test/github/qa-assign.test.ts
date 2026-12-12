// A planner's QA (docs/writes.md, "A planner's QA"; src/http/issue-writes.ts,
// the queue's `qa`), against a GitHub a test plays: naming a QA sets the
// board's QA field and puts the `qa-assigned` label on; taking them off
// clears both. Only planners, with `writes.status` on, from the board's QA
// options; a QA someone set on the board since wins.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { githubWrites, issues } from '../../src/db/schema.js';
import { abandonQueued, CANCELLED, loadWriteLog, NO_QA_LABEL, processWrite } from '../../src/github/write-queue.js';
import type { BoardItem, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { storeIssueRest } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const PEOPLE = {
  pm: { id: 1, login: 'pm', roles: ['planner'] },
  mai: { id: 2, login: 'mai', roles: ['maintainer'] },
  quinn: { id: 3, login: 'quinn', roles: ['qa'] },
} as const;
type Who = keyof typeof PEOPLE;
/** The board's QA field's options, as the board spells them. */
const OPTIONS = ['Quinn', 'tess'];

const rest = (n: number, labels: string[] = []): RestIssue => ({
  id: n,
  node_id: `I_${n}`,
  number: n,
  title: `Issue ${n}`,
  html_url: `https://github.com/x/issues/${n}`,
  state: 'open',
  user: { login: 'someone', type: 'User' },
  assignees: [{ login: 'dev' }],
  labels: labels.map((name) => ({ name })),
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-20T00:00:00Z',
});

/** GitHub as a test sets it up: each issue's QA on the board, its labels, the labels the repository has. */
class FakeGitHub implements GitHubWriter {
  calls: string[] = [];
  qa = new Map<number, string | null>();
  labels = new Map<number, string[]>();
  repoLabels = new Set(['qa-assigned', 'bug']);
  noQaField = false;
  async boardItem(n: number): Promise<BoardItem | null> {
    if (!this.qa.has(n)) return null;
    return {
      projectId: 'P',
      itemId: `PVTI_${n}`,
      fieldId: 'F',
      status: 'Waiting Review',
      options: {},
      qa: this.noQaField
        ? null
        : {
            fieldId: 'F_qa',
            value: this.qa.get(n) ?? null,
            options: Object.fromEntries(OPTIONS.map((o) => [o, `O_${o}`])),
          },
    };
  }
  async setQa(item: BoardItem, login: string | null) {
    const n = Number(item.itemId.slice(5));
    this.calls.push(`qa #${n} ${login}`);
    this.qa.set(n, login === null ? null : (OPTIONS.find((o) => o.toLowerCase() === login.toLowerCase()) ?? login));
  }
  async labelExists(name: string) {
    return this.repoLabels.has(name);
  }
  async addLabel(n: number, name: string) {
    this.calls.push(`label #${n} +${name}`);
    const now = [...new Set([...(this.labels.get(n) ?? []), name])];
    this.labels.set(n, now);
    return now;
  }
  async removeLabel(n: number, name: string) {
    this.calls.push(`label #${n} -${name}`);
    const before = this.labels.get(n) ?? [];
    if (!before.includes(name)) return null;
    const now = before.filter((l) => l !== name);
    this.labels.set(n, now);
    return now;
  }
  async setStatus(): Promise<void> {
    throw new Error('not in these tests');
  }
  async findComment(): Promise<string | null> {
    throw new Error('not in these tests');
  }
  async comment(): Promise<string> {
    throw new Error('not in these tests');
  }
  async closeIssue(): Promise<void> {
    throw new Error('not in these tests');
  }
  async reopenIssue(): Promise<void> {
    throw new Error('not in these tests');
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
  async openIssue(): Promise<RestIssue> {
    throw new Error('not in these tests');
  }
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let gh: FakeGitHub;
let woken: number;
const cookies: Partial<Record<Who, string>> = {};

async function build(status = true) {
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    writes: { claims: false, issues: false, status, queued: () => woken++ },
    qaOptions: async () => OPTIONS,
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
  await setAccessRule(db, { role: 'maintainer' }, EVERYTHING, 'pm');
  await setAccessRule(db, { role: 'qa' }, EVERYTHING, 'pm');
  // #10: on the board, no QA. #11: Quinn named and labelled. #12: labelled, no QA named. #13: not on the board.
  await storeIssueRest(db, REPO.id, rest(10));
  await storeIssueRest(db, REPO.id, rest(11, ['qa-assigned']));
  await storeIssueRest(db, REPO.id, rest(12, ['qa-assigned']));
  await storeIssueRest(db, REPO.id, rest(13));
  for (const n of [10, 11, 12])
    await db.update(issues).set({ boardStatus: 'Waiting Review' }).where(eq(issues.number, n));
  await db.update(issues).set({ qa: 'Quinn', qaCommentedAt: '2026-11-25T00:00:00Z' }).where(eq(issues.number, 11));
  gh = new FakeGitHub();
  gh.qa.set(10, null);
  gh.qa.set(11, 'Quinn');
  gh.qa.set(12, null);
  gh.labels.set(11, ['qa-assigned']);
  gh.labels.set(12, ['qa-assigned']);
  woken = 0;
  await build();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const post = (who: Who, n: number, qa: unknown, origin = ORIGIN) =>
  app.inject({
    method: 'POST',
    url: `/api/issues/${n}/qa`,
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    headers: { origin },
    payload: { qa },
  });
const detail = async (who: Who, n: number) =>
  (await app.inject({ url: `/api/issues/${n}`, cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json();
const rows = async () =>
  (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [
    w.kind,
    w.number,
    w.login,
    w.askedBy,
    JSON.parse(w.value ?? '{}'),
    w.state,
  ]);
const work = () => processWrite(db, gh, REPO.id, new Date(Date.now() + 1000));
const issue = async (n: number) => (await db.select().from(issues).where(eq(issues.number, n)))[0];

describe("a planner's QA", () => {
  it("sets the board's QA field and puts the label on, as the board spells the QA", async () => {
    expect((await detail('pm', 10)).qaPick).toEqual({ options: OPTIONS });
    const res = await post('pm', 10, 'quinn');
    expect(res.statusCode).toBe(202);
    expect(woken).toBe(1);
    expect(await rows()).toEqual([['qa', 10, 'Quinn', 'pm', { to: 'Quinn', from: null }, 'queued']]);
    // Waiting: the panel says so.
    expect((await detail('pm', 10)).qaPick).toEqual({ options: OPTIONS, pending: 'Quinn' });

    expect(await work()).toMatchObject({ kind: 'qa', state: 'done' });
    expect(gh.calls).toEqual(['qa #10 Quinn', 'label #10 +qa-assigned']);
    // Kept at once: the Hub shows it before the webhook.
    expect(await issue(10)).toMatchObject({ qa: 'Quinn', labels: ['qa-assigned'] });
    expect((await detail('pm', 10)).qaPick).toEqual({ options: OPTIONS });
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text])).toEqual([
      ['pm', 'got Quinn named QA of #10 on GitHub'],
    ]);
  });

  it('swaps the QA, and takes them off: the field cleared, the label off', async () => {
    expect((await post('pm', 11, 'tess')).statusCode).toBe(202);
    await work();
    expect(await issue(11)).toMatchObject({ qa: 'tess', labels: ['qa-assigned'], qaCommentedAt: null });
    expect((await post('pm', 11, null)).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual(['qa #11 tess', 'label #11 +qa-assigned', 'qa #11 null', 'label #11 -qa-assigned']);
    expect(await issue(11)).toMatchObject({ qa: null, labels: [] });
    expect((await loadWriteLog(db)).map((l) => l.text)).toEqual([
      'got the QA taken off #11 on GitHub',
      'got tess named QA of #11 on GitHub',
    ]);
  });

  it('follows a pick still waiting: the next one moves from it', async () => {
    await post('pm', 10, 'Quinn');
    await post('pm', 10, 'tess');
    expect((await rows()).map((r) => r[4])).toEqual([
      { to: 'Quinn', from: null },
      { to: 'tess', from: 'Quinn' },
    ]);
    await work();
    await work();
    expect(gh.qa.get(10)).toBe('tess');
  });

  it('names the QA of an issue labelled with none named, or puts the label on one named without it', async () => {
    await post('pm', 12, 'tess');
    await work();
    expect(gh.calls).toEqual(['qa #12 tess', 'label #12 +qa-assigned']);
    // Named on the board, not labelled: the same QA again puts the label on, the field left as it is.
    await db.update(issues).set({ qa: 'Quinn', labels: [] }).where(eq(issues.number, 10));
    gh.qa.set(10, 'Quinn');
    expect((await post('pm', 10, 'Quinn')).statusCode).toBe(202);
    await work();
    expect(gh.calls.slice(2)).toEqual(['label #10 +qa-assigned']);
  });

  it('leaves a QA someone set on the board since', async () => {
    await post('pm', 10, 'Quinn');
    gh.qa.set(10, 'tess');
    expect(await work()).toMatchObject({ state: 'cancelled' });
    expect(gh.calls).toEqual([]);
    expect((await rows())[0]?.[5]).toBe('cancelled');
    expect((await db.select().from(githubWrites))[0]?.error).toBe(CANCELLED.qaMoved);
    // Already what it asks: only the label is left to do.
    await post('pm', 12, 'Quinn');
    gh.qa.set(12, 'quinn');
    await work();
    expect(gh.calls).toEqual(['label #12 +qa-assigned']);
  });

  it('never creates the label, says so, and fails on a board with no QA field', async () => {
    gh.repoLabels.delete('qa-assigned');
    await post('pm', 10, 'Quinn');
    expect(await work()).toMatchObject({ state: 'done' });
    expect(gh.calls).toEqual(['qa #10 Quinn']);
    expect((await loadWriteLog(db))[0]).toMatchObject({
      warn: true,
      text: `got Quinn named QA of #10 on GitHub (${NO_QA_LABEL})`,
    });

    gh.noQaField = true;
    await post('pm', 12, 'tess');
    expect(await work()).toMatchObject({ state: 'failed' });
  });

  it("is a planner's, with the switch on, from the board's options, on an issue on the board", async () => {
    expect((await detail('mai', 10)).qaPick).toBeNull();
    expect((await post('mai', 10, 'Quinn')).statusCode).toBe(403);
    expect((await post('quinn', 10, 'Quinn')).statusCode).toBe(403);
    expect((await post('pm', 10, 'Quinn', 'https://elsewhere.test')).statusCode).toBe(403);
    expect((await post('pm', 10, 'stranger')).statusCode).toBe(400);
    expect((await post('pm', 10, 42)).statusCode).toBe(400);
    expect((await post('pm', 999, 'Quinn')).statusCode).toBe(404);
    // Not on the board: its QA field is the board's.
    expect((await detail('pm', 13)).qaPick).toBeNull();
    expect((await post('pm', 13, 'Quinn')).statusCode).toBe(409);
    // Nothing to change.
    expect((await post('pm', 11, 'quinn')).statusCode).toBe(409);
    expect((await post('pm', 10, null)).statusCode).toBe(409);
    expect(await rows()).toEqual([]);

    await app.close();
    widgets.stop();
    await build(false);
    expect((await detail('pm', 10)).qaPick).toBeNull();
    expect((await post('pm', 10, 'Quinn')).json()).toMatchObject({ code: 'off' });
  });

  it('is offered on the QA page to a planner, with the picks waiting', async () => {
    await post('pm', 12, 'tess');
    const page = (await app.inject({ url: '/api/qa', cookies: { [SESSION_COOKIE]: cookies.pm as string } })).json();
    expect(page.assign).toEqual({ options: OPTIONS, pending: { 12: 'tess' } });
    const theirs = (
      await app.inject({ url: '/api/qa', cookies: { [SESSION_COOKIE]: cookies.quinn as string } })
    ).json();
    expect(theirs.assign).toBeNull();
  });

  it('is cancelled with writes.status switched off', async () => {
    await post('pm', 10, 'Quinn');
    await abandonQueued(db, []);
    expect((await rows())[0]?.[5]).toBe('cancelled');
  });
});
