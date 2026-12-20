// A QA's report (#101, PR 9a), from the test page through the write path to
// a GitHub the test plays: posted as the tester, its verdict in a hidden
// marker; Pass closes nothing, the issue waiting in the planners' closing
// queue (#183), Fail sends it back to Todo with the assignment kept. A closed
// issue still in Waiting Review (the Viewer closes at release) is on the bench
// too: Fail reopens it. A planner's Accept closes the issue after the report
// (Done for a closed one); Send back retests it or sends it to the dev. What
// is refused, and what the pages say.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { githubWrites, issues, qaRuns } from '../../src/db/schema.js';
import { reportMarker } from '../../src/domain/qa-runs.js';
import { CANCELLED, commentMarker, loadWriteLog, processWrite } from '../../src/github/write-queue.js';
import type { BoardItem, CloseReason, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { buildServer } from '../../src/http/server.js';
import { acceptPass } from '../../src/qa/closing.js';
import { standingReports } from '../../src/qa/runs.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { handlers } from '../../src/webhooks/handlers.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ANN = { id: 201, login: 'qa-ann', name: null, avatarUrl: null };
const BEN = { id: 202, login: 'qa-ben', name: null, avatarUrl: null };
const DEV = { id: 203, login: 'dev', name: null, avatarUrl: null };
const PM = { id: 204, login: 'pm', name: null, avatarUrl: null };

const STEPS = (n: number) => `Closes #${n}

## How to test

1. Open three chat tabs.
   Expect: they show in the order you opened them.
2. Close and reopen the chat window.
   Expect: the order is kept.
`;

/** An issue given to qa-ann in Waiting Review since Dec 5, assigned to the dev who fixed it. */
function issue(n: number, closed = false) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: closed ? ('CLOSED' as const) : ('OPEN' as const),
    stateReason: closed ? 'COMPLETED' : null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: closed ? new Date(Date.now() - 86_400_000).toISOString() : null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: [{ login: 'dev' }] },
    labels: { nodes: [{ name: 'qa-assigned' }] },
    milestone: null,
    issueType: null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    statusChanges: { nodes: [{ createdAt: '2026-12-05T00:00:00Z', project: { title: 'Aurora Team Planning' } }] },
    comments: { nodes: [] },
    projectItems: {
      nodes: [
        {
          createdAt: '2026-11-01T00:00:00Z',
          project: { title: 'Aurora Team Planning' },
          status: { name: 'Waiting Review' },
          qa: { name: 'qa-ann' },
        },
      ],
    },
  };
}

async function fix(db: Db, n: number, closes: number, state: 'MERGED' | 'OPEN' = 'MERGED') {
  await db.transaction((tx) =>
    storePrNode(
      tx,
      REPO.id,
      {
        ...pr(n),
        body: STEPS(closes),
        state,
        author: { login: 'dev' },
        mergedAt: state === 'MERGED' ? '2026-12-01T10:00:00Z' : null,
        closingIssuesReferences: { nodes: [{ number: closes }] },
      },
      new Date().toISOString(),
    ),
  );
}

/** GitHub as the test plays it: the comments, closes, reopens and board moves it is asked for. */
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
  board = new Map<number, string>();
  refuse = new Set<string>();
  async comment(n: number, body: string, as: string | null = null) {
    if (as && this.refuse.has(as))
      throw Object.assign(new Error(`${as} doesn't let the Hub comment as them`), { status: 403 });
    this.calls.push(`comment #${n} as ${as}`);
    this.comments.push({ n, body, as });
    return `https://github.com/x/issues/${n}#issuecomment-${this.comments.length}`;
  }
  async findComment() {
    return null;
  }
  async closeIssue(n: number, reason: CloseReason) {
    this.calls.push(`close #${n} ${reason}`);
  }
  async reopenIssue(n: number) {
    this.calls.push(`reopen #${n}`);
  }
  async boardItem(n: number): Promise<BoardItem | null> {
    const status = this.board.get(n);
    if (status === undefined) return null;
    const names = ['Triage', 'Todo', 'In progress', 'Waiting Review', 'Done'];
    return {
      projectId: 'P',
      itemId: `PVTI_${n}`,
      fieldId: 'F',
      status,
      options: Object.fromEntries(names.map((s) => [s, `O_${s}`])),
    };
  }
  async setStatus(item: BoardItem, status: string) {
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
let granted: Set<number>;
let woken: number;
const cookies: Record<string, string> = {};

async function build(writes = { issues: true, status: true }) {
  if (app) {
    widgets.stop();
    await app.close();
  }
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  const roles = (login: string) => (login === 'pm' ? ['planner'] : login.startsWith('qa-') ? ['qa'] : ['dev']);
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    teamMembers: async () => ['qa-ann', 'qa-ben', 'dev', 'pm'].map((login) => ({ login, roles: roles(login) })),
    writes: { claims: false, ...writes, queued: () => woken++ },
    granted: async (id) => granted.has(id),
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ANN },
      isMember: async (login) => ({ state: 'active', roles: roles(login) }),
    },
  });
  await widgets.refresh();
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  // #35 open, fixed by merged #52; #36 open with no PR; #37 and #38 closed at release, still to test.
  await fix(db, 52, 35);
  await fix(db, 53, 37);
  await fix(db, 54, 38);
  await recomputePrStates(db, REPO.id, []);
  for (const i of [issue(35), issue(36), issue(37, true), issue(38, true)])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  gh = new FakeGitHub();
  for (const n of [35, 36, 37, 38]) gh.board.set(n, 'Waiting Review');
  granted = new Set([ANN.id, BEN.id, PM.id]);
  woken = 0;
  await build();
  cookies.ann = await createSession(db, ANN, new Date(), ['qa']);
  cookies.ben = await createSession(db, BEN, new Date(), ['qa']);
  cookies.dev = await createSession(db, DEV, new Date(), ['dev']);
  cookies.pm = await createSession(db, PM, new Date(), ['planner']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const read = (url: string, who = 'ann') => app.inject({ url, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const send = (method: 'POST' | 'PATCH', url: string, payload?: object, who = 'ann', origin = ORIGIN) =>
  app.inject({
    method,
    url,
    headers: { origin },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    ...(payload === undefined ? {} : { payload }),
  });
/** Starts qa-ann's test of `n`, each step given its result. */
async function tested(n: number, results: ('passed' | 'failed' | 'blocked' | 'skipped' | null)[]) {
  const run = (await send('POST', `/api/qa/test/${n}/run`)).json().run;
  for (const [index, result] of results.entries()) {
    const s = run.steps[index];
    const res = await send('PATCH', `/api/qa/test/${n}/run`, {
      step: { index, words: s.step, expect: s.expect, result },
    });
    expect(res.statusCode).toBe(200);
  }
  return run;
}
const report = (n: number, verdict: string, text: unknown, who = 'ann', origin = ORIGIN) =>
  send('POST', `/api/qa/test/${n}/run/report`, { verdict, text }, who, origin);
const rows = async () =>
  (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [w.kind, w.number, w.asLogin ?? w.value]);
/** Every due write, in order, as the worker sends them. */
async function work() {
  const out = [];
  for (let next = await processWrite(db, gh, REPO.id); next; next = await processWrite(db, gh, REPO.id)) out.push(next);
  return out;
}
const issueRow = async (n: number) => (await db.select().from(issues).where(eq(issues.number, n)))[0];

describe('a Pass', () => {
  it('is posted as the tester with its verdict, and closes nothing: the issue waits for a planner', async () => {
    await tested(35, ['passed', 'skipped']);
    const page = (await read('/api/qa/test/35')).json();
    expect(page.report).toEqual({
      posting: 'on',
      plan: {
        pass: {
          queue: true,
          says: 'Your report is posted; the issue waits in the closing queue for a planner to close it.',
        },
        fail: { reopen: false, todo: true, says: 'Moves the issue back to Todo on the board; the assignment stays.' },
      },
      fixes: [52],
      noPass: null,
      draft: null,
    });

    // A marker typed in the text is taken out: only the Hub's carries the verdict.
    const res = await report(35, 'pass', '  Works on nightly.\n<!-- aurora-hub qa-report fail -->  ');
    expect(res.statusCode).toBe(201);
    expect(woken).toBe(1);
    const after = res.json();
    expect(after.run).toBeNull();
    expect(after.history[0]).toMatchObject({
      login: 'qa-ann',
      state: 'reported',
      verdict: 'pass',
      report: { state: 'queued', url: null },
    });
    expect(await rows()).toEqual([['reply', 35, 'qa-ann']]);

    const done = await work();
    expect(done.map((w) => [w.kind, w.state])).toEqual([['reply', 'done']]);
    expect(gh.comments).toEqual([
      {
        n: 35,
        body: `Works on nightly.\n\n${reportMarker('pass')}\n\n${commentMarker(done[0]?.id as number)}`,
        as: 'qa-ann',
      },
    ]);
    expect(gh.calls).toEqual(['comment #35 as qa-ann']);
    expect(await issueRow(35)).toMatchObject({ state: 'open', boardStatus: 'Waiting Review', assignees: ['dev'] });
    expect((await read('/api/qa/test/35')).json().history[0].report).toMatchObject({
      state: 'done',
      url: 'https://github.com/x/issues/35#issuecomment-1',
    });
    expect((await loadWriteLog(db)).map((l) => l.text)).toContain(
      'got a QA report (Pass) posted as themselves on #35 on GitHub',
    );
  });

  it('counts as their answer on the bench at once, before GitHub brings the comment back', async () => {
    // No fix PR: no steps to mark.
    await tested(36, []);
    const ready = async () =>
      (await read('/api/qa')).json().bench.ready.map((i: { number: number }) => i.number) as number[];
    expect(await ready()).toContain(36);
    // The report refused by GitHub: nothing on the issue, so it is to test again.
    gh.refuse.add('qa-ann');
    expect((await report(36, 'pass', 'Fine.')).statusCode).toBe(201);
    expect(await ready()).not.toContain(36);
    await work();
    expect(await ready()).toContain(36);
  });

  it('is the only way a verdict reaches a comment: a marker in a panel comment is taken out', async () => {
    const res = await send('POST', '/api/issues/35/comments', { text: `Looks fine. ${reportMarker('pass')}` });
    expect(res.statusCode).toBe(202);
    const [row] = await db.select().from(githubWrites);
    expect(row?.value).toBe('Looks fine.');
  });

  it('with no merged PR naming the issue, or an open one still naming it, posts the report alone too', async () => {
    await tested(36, []);
    expect((await read('/api/qa/test/36')).json().report.plan.pass).toMatchObject({ queue: true });
    expect((await report(36, 'pass', 'Fine.')).statusCode).toBe(201);
    await fix(db, 55, 35, 'OPEN');
    await tested(35, ['passed', 'passed']);
    expect((await report(35, 'pass', 'Fine.')).statusCode).toBe(201);
    expect(await rows()).toEqual([
      ['reply', 36, 'qa-ann'],
      ['reply', 35, 'qa-ann'],
    ]);
  });

  it('needs a clean checklist: every step passed or skipped', async () => {
    await tested(35, ['passed', 'blocked']);
    expect((await read('/api/qa/test/35')).json().report.noPass).toBe(
      'Pass needs every step passed or skipped: 1 blocked',
    );
    const res = await report(35, 'pass', 'Fine.');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'not-clean' });
    expect(await rows()).toEqual([]);
    expect((await read('/api/qa/test/35')).json().run.state).toBe('open');
  });
});

describe('a Fail', () => {
  it('is posted, then sends the issue back to Todo; the assignment stays', async () => {
    await tested(35, ['passed', 'failed']);
    expect((await report(35, 'fail', 'Step 2 fails.')).statusCode).toBe(201);
    expect(await rows()).toEqual([
      ['reply', 35, 'qa-ann'],
      ['status', 35, 'Todo'],
    ]);
    await work();
    expect(gh.comments[0]?.body).toContain(reportMarker('fail'));
    expect(gh.calls).toEqual(['comment #35 as qa-ann', 'status #35 Todo']);
    expect(await issueRow(35)).toMatchObject({ state: 'open', boardStatus: 'Todo', assignees: ['dev'] });
  });

  it('leaves the board as it is when the report is not posted, or the Status moved since', async () => {
    await tested(35, ['failed', null]);
    gh.refuse.add('qa-ann');
    await report(35, 'fail', 'Broken.');
    const out = await work();
    expect(out.map((w) => [w.kind, w.state])).toEqual([
      ['reply', 'failed'],
      ['status', 'cancelled'],
    ]);
    expect((await db.select().from(githubWrites).where(eq(githubWrites.kind, 'status')))[0]?.error).toBe(
      CANCELLED.noSummary,
    );
    expect(gh.calls).toEqual([]);

    gh.refuse.clear();
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Still broken.');
    gh.board.set(35, 'In progress');
    await work();
    expect(gh.calls).toEqual(['comment #35 as qa-ann']);
  });
});

describe('a closed issue still waiting for its test', () => {
  it('is on the bench, and a Fail reopens it, back to Todo', async () => {
    // No build published in these tests: their fixes are not in one yet.
    const bench = (await read('/api/qa')).json().bench;
    expect(bench.notInBuild.map((i: { number: number }) => i.number)).toEqual(expect.arrayContaining([35, 37, 38]));
    await tested(37, ['failed', 'passed']);
    expect((await read('/api/qa/test/37')).json().report.plan.fail).toMatchObject({ reopen: true, todo: true });
    expect((await report(37, 'fail', 'Back again.')).statusCode).toBe(201);
    await work();
    expect(gh.calls).toEqual(['comment #37 as qa-ann', 'reopen #37', 'status #37 Todo']);
    expect(await issueRow(37)).toMatchObject({ state: 'open', boardStatus: 'Todo', assignees: ['dev'] });
  });

  it('stays in Waiting Review on a Pass, for a planner to set Done', async () => {
    await tested(38, ['passed', 'passed']);
    expect((await report(38, 'pass', 'Fixed.')).statusCode).toBe(201);
    expect(await rows()).toEqual([['reply', 38, 'qa-ann']]);
    await work();
    expect(gh.calls).toEqual(['comment #38 as qa-ann']);
    expect(await issueRow(38)).toMatchObject({ state: 'closed', boardStatus: 'Waiting Review' });
  });
});

describe('a report', () => {
  it('is refused when this Hub posts nothing, or without the tester’s leave to comment as them', async () => {
    await tested(35, ['passed', 'passed']);
    granted.delete(ANN.id);
    expect((await read('/api/qa/test/35')).json().report.posting).toBe('grant');
    expect((await report(35, 'pass', 'Fine.')).json()).toMatchObject({ code: 'grant' });
    await build({ issues: false, status: false });
    granted.add(ANN.id);
    expect((await read('/api/qa/test/35')).json().report.posting).toBe('off');
    expect((await report(35, 'pass', 'Fine.')).json()).toMatchObject({ code: 'off' });
    expect(await rows()).toEqual([]);
  });

  it('is the tester’s alone, from the Hub’s page, checked like any comment', async () => {
    await tested(35, ['passed', 'passed']);
    // Another QA: not their QA work.
    expect((await report(35, 'pass', 'Fine.', 'ben')).statusCode).toBe(404);
    expect((await report(35, 'pass', 'Fine.', 'ann', 'https://elsewhere.test')).statusCode).toBe(403);
    const token = (await createApiToken(db, ANN.id, 'read', new Date()))?.token as string;
    const byToken = await app.inject({
      method: 'POST',
      url: '/api/qa/test/35/run/report',
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
      payload: { verdict: 'pass', text: 'Fine.' },
    });
    expect(byToken.statusCode).toBe(403);
    expect((await report(35, 'maybe', 'Fine.')).statusCode).toBe(400);
    expect((await report(35, 'pass', `  ${reportMarker('pass')} `)).statusCode).toBe(400);
    const flagged = await report(35, 'pass', 'Copilot checked it.');
    expect(flagged.statusCode).toBe(422);
    expect(flagged.json().problems).toEqual([{ found: 'Copilot', why: 'names an AI assistant' }]);
    expect((await report(36, 'pass', 'Fine.')).json()).toMatchObject({ code: 'none' });
    expect(await rows()).toEqual([]);
  });

  it('waits for the new steps when the fix PR’s changed since the test started', async () => {
    await tested(35, ['passed', 'passed']);
    await db.transaction((tx) =>
      storePrNode(
        tx,
        REPO.id,
        {
          ...pr(52),
          body: `${STEPS(35)}3. Log out.\n   Expect: nothing breaks.\n`,
          state: 'MERGED' as const,
          author: { login: 'dev' },
          mergedAt: '2026-12-01T10:00:00Z',
          closingIssuesReferences: { nodes: [{ number: 35 }] },
        },
        new Date().toISOString(),
      ),
    );
    const res = await report(35, 'pass', 'Fine.');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'steps' });
    expect(await rows()).toEqual([]);
  });
});

describe('a report read back from GitHub (PR 9b)', () => {
  /** The issue_comment webhook, as GitHub sends it for a comment on issue `n`. */
  const webhook = (
    n: number,
    action: string,
    id: number,
    body: string,
    author = 'qa-ann',
    updatedAt = new Date().toISOString(),
  ) =>
    db.transaction((tx) =>
      // biome-ignore lint/style/noNonNullAssertion: the handler is there
      handlers.issue_comment!(tx, {
        action,
        issue: { number: n, node_id: `I_${n}`, labels: [{ name: 'qa-assigned' }], user: { login: 'someone' } },
        comment: {
          id,
          body,
          user: { login: author },
          html_url: `https://github.com/x/issues/${n}#issuecomment-${id}`,
          updated_at: updatedAt,
        },
        repository: { id: REPO.id, name: REPO.name, owner: { login: REPO.owner } },
      }),
    );
  const todayOf = async (who = 'dev') => {
    await widgets.refresh();
    return (await read('/api/me/work', who)).json().items as { key: string; stage: string; reason: string }[];
  };
  const failedItem = async () => (await todayOf()).find((i) => i.key === 'issue-35');

  it("puts a Fail on the dev's Today once posted, and keeps the comment's id when GitHub sends it back", async () => {
    await tested(35, ['passed', 'failed']);
    await report(35, 'fail', 'Step 2 fails.');
    // On its way: nothing to act on yet.
    expect((await failedItem())?.reason).not.toBe('qa-failed');
    await work();
    expect(await failedItem()).toMatchObject({ stage: 'act', reason: 'qa-failed' });
    const body = gh.comments[0]?.body as string;
    await webhook(35, 'created', 9001, body);
    expect((await db.select().from(qaRuns))[0]).toMatchObject({ commentId: 9001, withdrawnAt: null });
  });

  it('withdraws it once its verdict is edited out or the comment deleted, and takes it back with the verdict', async () => {
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Broken.');
    await work();
    const body = gh.comments[0]?.body as string;
    await webhook(35, 'created', 9001, body);
    await webhook(35, 'edited', 9001, body.replace(reportMarker('fail'), ''));
    expect(await standingReports(db)).toEqual([]);
    expect((await failedItem())?.reason).not.toBe('qa-failed');
    await webhook(35, 'edited', 9001, body);
    expect((await standingReports(db)).map((r) => [r.number, r.verdict])).toEqual([[35, 'fail']]);
    await webhook(35, 'deleted', 9001, body);
    expect(await standingReports(db)).toEqual([]);
  });

  it('reads only its own reports: another author, or a write it never made, changes nothing', async () => {
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Broken.');
    await work();
    const body = gh.comments[0]?.body as string;
    await webhook(35, 'edited', 9001, body.replace(reportMarker('fail'), ''), 'dev');
    await webhook(35, 'edited', 9002, `${reportMarker('pass')}\n\n${commentMarker(999)}`);
    expect((await db.select().from(qaRuns))[0]).toMatchObject({ commentId: null, withdrawnAt: null });
    expect((await standingReports(db)).map((r) => r.verdict)).toEqual(['fail']);
  });

  it('takes the latest report: a Pass after the Fail ends it, even before it is posted', async () => {
    await tested(36, []);
    await report(36, 'fail', 'Still there.');
    await work();
    expect((await standingReports(db)).map((r) => [r.number, r.verdict])).toEqual([[36, 'fail']]);
    await tested(36, []);
    await report(36, 'pass', 'Gone now.');
    expect(await standingReports(db)).toEqual([]);
    await work();
    expect((await standingReports(db)).map((r) => [r.number, r.verdict])).toEqual([[36, 'pass']]);
  });

  it('withdraws a report rewritten whole, the Hub’s lines gone with the rest, and ignores a late older delivery', async () => {
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Broken.');
    await work();
    const body = gh.comments[0]?.body as string;
    await webhook(35, 'created', 9001, body, 'qa-ann', '2026-12-10T10:00:00Z');
    await webhook(35, 'edited', 9001, 'Never mind, it works for me.', 'qa-ann', '2026-12-10T11:00:00Z');
    expect(await standingReports(db)).toEqual([]);
    // The created delivery again, come late: older than the edit, it changes nothing.
    await webhook(35, 'edited', 9001, body, 'qa-ann', '2026-12-10T10:00:00Z');
    expect(await standingReports(db)).toEqual([]);
  });

  it('reads the verdict just above the Hub’s write line: one typed in the text above counts for nothing', async () => {
    await tested(35, ['failed', null]);
    // The tester's text can't carry a marker (taken out when posted); a text edited on GitHub can.
    await report(35, 'fail', 'Broken.');
    await work();
    const body = gh.comments[0]?.body as string;
    await webhook(35, 'created', 9001, `${reportMarker('pass')}\n${body}`);
    expect((await standingReports(db)).map((r) => r.verdict)).toEqual(['fail']);
  });

  it('counts a report GitHub posted though its write failed, once its comment comes back', async () => {
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Broken.');
    await work();
    const body = gh.comments[0]?.body as string;
    await db.update(githubWrites).set({ state: 'failed', url: null }).where(eq(githubWrites.kind, 'reply'));
    expect(await standingReports(db)).toEqual([]);
    await webhook(35, 'created', 9001, body);
    expect(await standingReports(db)).toMatchObject([
      { number: 35, verdict: 'fail', url: 'https://github.com/x/issues/35#issuecomment-9001' },
    ]);
  });

  it('skips a newer report that never reached GitHub, and knows when the Hub moved the board after a Fail', async () => {
    await tested(35, ['failed', null]);
    await report(35, 'fail', 'Broken.');
    await work();
    const [fail] = await standingReports(db);
    expect(fail).toMatchObject({ verdict: 'fail', movedAt: expect.any(String) });
    await tested(35, ['failed', null]);
    gh.refuse.add('qa-ann');
    await report(35, 'fail', 'Still broken.');
    await work();
    expect(await standingReports(db)).toEqual([fail]);
  });
});

describe("an agent's report drafted (PR 10)", () => {
  const agentDraft = async (n: number, body: object, person = ANN) => {
    const t = await createApiToken(db, person.id, 'read', new Date());
    return app.inject({
      method: 'POST',
      url: `/api/qa/test/${n}/run/draft`,
      headers: { authorization: `Bearer ${t?.token}` },
      payload: body,
    });
  };

  it("waits on the test page and the tester's Today, and goes once they post their report", async () => {
    // No test under way: nothing to draft a report of.
    expect((await agentDraft(35, { kind: 'report', verdict: 'fail', text: 'Step 2 fails.' })).json()).toMatchObject({
      code: 'none',
    });
    await tested(35, ['passed', 'failed']);
    const res = await agentDraft(35, { kind: 'report', verdict: 'fail', text: 'Step 2 fails.' });
    expect(res.statusCode).toBe(201);
    expect((await read('/api/qa/test/35')).json().report.draft).toMatchObject({
      kind: 'report',
      verdict: 'fail',
      text: '**QA: ❌ Fail**\n\nStep 2 fails.',
      via: 'agent',
    });
    await widgets.refresh();
    const items = (await read('/api/me/work')).json().items as { key: string; reason: string; kind: string }[];
    expect(items.find((i) => i.key === 'draft-35')).toMatchObject({ reason: 'agent-draft', kind: 'test' });
    expect(await rows()).toEqual([]);
    await report(35, 'fail', 'Step 2 fails.');
    expect((await db.select().from((await import('../../src/db/schema.js')).drafts)).map((d) => d.issueNumber)).toEqual(
      [],
    );
  });

  it('is checked as posting it: Pass on a clean checklist only; starts with its verdict; goes with the test', async () => {
    await tested(35, ['passed', 'failed']);
    const pass = await agentDraft(35, { kind: 'report', verdict: 'pass', text: 'Fine.' });
    expect(pass.statusCode).toBe(409);
    expect(pass.json()).toMatchObject({
      code: 'not-clean',
      error: 'Pass needs every step passed or skipped: 1 failed',
    });
    await agentDraft(35, { kind: 'report', verdict: 'fail', text: 'Step 2 fails.' });
    expect((await read('/api/qa/test/35')).json().report.draft.text).toBe('**QA: ❌ Fail**\n\nStep 2 fails.');
    // Dropped with its test: nothing left to report on.
    await send('POST', '/api/qa/test/35/run/drop');
    const { drafts } = await import('../../src/db/schema.js');
    expect(await db.select().from(drafts)).toEqual([]);
  });

  it("is the issue's QA's alone, with a verdict", async () => {
    await tested(35, ['passed', 'passed']);
    expect((await agentDraft(35, { kind: 'report', verdict: 'pass', text: 'Fine.' }, BEN)).statusCode).toBe(404);
    expect((await agentDraft(35, { kind: 'report', text: 'Fine.' })).json().error).toMatch(/verdict/);
    expect((await agentDraft(35, { kind: 'comment', text: 'Fine.' })).json().error).toMatch(/kind/);
  });
});

describe('the closing queue (#183)', () => {
  const queue = async () => (await read('/api/plan/closing', 'pm')).json();
  const numbers = (items: { number: number }[]) => items.map((i) => i.number);
  /** qa-ann's Pass on `n`, posted on GitHub. */
  async function passed(n: number) {
    await tested(n, ['passed', 'passed']);
    expect((await report(n, 'pass', 'Works.')).statusCode).toBe(201);
    await work();
    gh.calls = [];
  }
  const accept = (n: number, payload: object = {}, who = 'pm', origin = ORIGIN) =>
    send('POST', `/api/plan/closing/${n}/accept`, payload, who, origin);
  const sendBack = (n: number, to: string, text: unknown, who = 'pm') =>
    send('POST', `/api/plan/closing/${n}/send-back`, { to, text }, who);

  it('lists a Pass once its report is on GitHub, for the planners, and counts it on the Control room card', async () => {
    await tested(35, ['passed', 'passed']);
    await report(35, 'pass', 'Works.');
    // Still queued: nothing on the issue yet.
    expect((await queue()).items).toEqual([]);
    await work();
    expect((await read('/api/plan/closing', 'ann')).statusCode).toBe(403);
    const q = await queue();
    expect(q).toMatchObject({ posting: 'on', board: true, recent: [] });
    expect(q.items).toEqual([
      expect.objectContaining({
        number: 35,
        qa: 'qa-ann',
        state: 'open',
        status: 'Waiting Review',
        merged: [52],
        openPr: false,
        reportUrl: 'https://github.com/x/issues/35#issuecomment-1',
        accept: { close: true, done: false, blocked: null, note: null },
        back: expect.objectContaining({ reopen: false, todo: true }),
        failed: null,
      }),
    ]);
    await widgets.refresh();
    expect((await read('/api/plan', 'pm')).json().cards.closing).toMatchObject({
      waiting: 1,
      accepted: 0,
      sentBack: 0,
    });
  });

  it('Accept closes the issue as the App after the QA’s report, Done on the board', async () => {
    await passed(35);
    expect((await accept(35)).statusCode).toBe(202);
    expect(await rows()).toEqual([
      ['reply', 35, 'qa-ann'],
      ['close', 35, expect.stringContaining('"reason":"completed"')],
    ]);
    await work();
    expect(gh.calls).toEqual(['close #35 completed', 'status #35 Done']);
    expect(await issueRow(35)).toMatchObject({ state: 'closed', boardStatus: 'Done', assignees: ['dev'] });
    const q = await queue();
    expect(q.items).toEqual([]);
    expect(q.recent).toEqual([expect.objectContaining({ number: 35, closing: 'accepted', by: 'pm', qa: 'qa-ann' })]);
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text])).toContainEqual([
      'pm',
      'got #35 closed as completed on GitHub',
    ]);
    // Answered: a second answer is refused.
    expect((await accept(35)).json()).toMatchObject({ code: 'gone' });
  });

  it('posts a planner’s note as them before the close', async () => {
    await passed(35);
    expect((await accept(35, { note: 'Ships in the next release.' })).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual(['comment #35 as pm', 'close #35 completed', 'status #35 Done']);
    expect(gh.comments.at(-1)?.body).toMatch(/^Ships in the next release\./);
  });

  it('sets a closed issue still in Waiting Review Done', async () => {
    await passed(38);
    expect((await queue()).items[0]).toMatchObject({
      number: 38,
      state: 'closed',
      accept: { close: false, done: true },
      back: expect.objectContaining({ reopen: true }),
    });
    expect((await accept(38)).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual(['status #38 Done']);
    expect(await issueRow(38)).toMatchObject({ state: 'closed', boardStatus: 'Done' });
  });

  it('refuses an Accept past an open PR, from anyone but a planner, or from another page', async () => {
    await passed(35);
    await fix(db, 55, 35, 'OPEN');
    expect((await queue()).items[0].accept.blocked).toMatch(/open PR/);
    const blocked = await accept(35);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ code: 'blocked' });
    expect((await accept(35, {}, 'dev')).statusCode).toBe(403);
    expect((await accept(35, {}, 'pm', 'https://elsewhere.example.test')).statusCode).toBe(403);
    expect((await accept(36)).json()).toMatchObject({ code: 'gone' });
    expect(await rows()).toEqual([['reply', 35, 'qa-ann']]);
  });

  it('brings an Accept GitHub didn’t take back, saying why', async () => {
    await passed(35);
    await accept(35);
    // A PR opened for it since: the write path cancels the close.
    await fix(db, 55, 35, 'OPEN');
    await work();
    expect(gh.calls).toEqual([]);
    const [item] = (await queue()).items;
    expect(item).toMatchObject({ number: 35, failed: CANCELLED.openPr });
  });

  it('Retest puts it back on the QA’s To test, the wait counted from then', async () => {
    await passed(35);
    const toTest = async () => {
      await widgets.refresh();
      const bench = (await read('/api/qa')).json().bench;
      return numbers([...bench.ready, ...bench.notInBuild]);
    };
    expect(await toTest()).not.toContain(35);
    expect((await sendBack(35, 'retest', 'Check it on Windows too.')).statusCode).toBe(202);
    expect(await rows()).toEqual([
      ['reply', 35, 'qa-ann'],
      ['reply', 35, 'pm'],
    ]);
    await work();
    expect(gh.calls).toEqual(['comment #35 as pm']);
    expect(await toTest()).toContain(35);
    const q = await queue();
    expect(q.items).toEqual([]);
    expect(q.recent[0]).toMatchObject({ number: 35, closing: 'retest', by: 'pm' });
    // Her new Pass waits for a planner again.
    await passed(35);
    expect(numbers((await queue()).items)).toEqual([35]);
  });

  it('Back to dev does what a Fail does: back to Todo, a closed one reopened; the assignment stays', async () => {
    await passed(35);
    await passed(38);
    expect((await sendBack(35, 'back', 'The order is lost after a restart.')).statusCode).toBe(202);
    expect((await sendBack(38, 'back', 'Still broken on 1.2.')).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual([
      'comment #35 as pm',
      'status #35 Todo',
      'comment #38 as pm',
      'reopen #38',
      'status #38 Todo',
    ]);
    expect(await issueRow(35)).toMatchObject({ state: 'open', boardStatus: 'Todo', assignees: ['dev'] });
    expect(await issueRow(38)).toMatchObject({ state: 'open', boardStatus: 'Todo', assignees: ['dev'] });
    expect((await queue()).items).toEqual([]);
  });

  it('leaves out a Pass older than the issue’s return to Waiting Review: it was of an earlier fix', async () => {
    await passed(35);
    expect(numbers((await queue()).items)).toEqual([35]);
    // Back to work and back to Waiting Review since (a new fix): the QA tests it again.
    await db
      .update(issues)
      .set({ boardStatus: 'Waiting Review', statusSince: new Date(Date.now() + 60_000).toISOString() })
      .where(eq(issues.number, 35));
    expect((await queue()).items).toEqual([]);
  });

  it('asks for a note when the QA’s comment stands only as read back from GitHub', async () => {
    await passed(35);
    // GitHub posted it, the write gave up: the comment came back by the webhook.
    const [run] = await db.select().from(qaRuns).where(eq(qaRuns.issueNumber, 35));
    await db
      .update(githubWrites)
      .set({ state: 'failed' })
      .where(eq(githubWrites.id, run?.reportWrite as number));
    await db
      .update(qaRuns)
      .set({ commentId: 9100 })
      .where(eq(qaRuns.id, run?.id as number));
    expect((await queue()).items[0]).toMatchObject({ number: 35, needsNote: true });
    expect((await accept(35)).json()).toMatchObject({ code: 'note' });
    expect((await accept(35, { note: 'Tested by the QA above.' })).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual(['comment #35 as pm', 'close #35 completed', 'status #35 Done']);
  });

  it('brings a Back to dev back when its comment was refused, nothing having moved', async () => {
    await passed(35);
    gh.refuse.add('pm');
    await sendBack(35, 'back', 'The order is lost.');
    await work();
    expect(gh.calls).toEqual([]);
    expect((await queue()).items[0]).toMatchObject({ number: 35, failed: expect.stringContaining('pm') });
    gh.refuse.clear();
    expect((await sendBack(35, 'back', 'The order is lost.')).statusCode).toBe(202);
    await work();
    expect(gh.calls).toEqual(['comment #35 as pm', 'status #35 Todo']);
  });

  it('answers only the issue’s latest report: a newer one from the QA comes first', async () => {
    await passed(35);
    const [pass] = await db.select().from(qaRuns).where(eq(qaRuns.issueNumber, 35));
    await tested(35, ['failed', 'passed']);
    await report(35, 'fail', 'Broken again.');
    const ok = await acceptPass(db, {
      run: pass?.id as number,
      reportWrite: pass?.reportWrite as number,
      issue: 35,
      by: 'pm',
      note: null,
      plan: { close: true, done: false, blocked: null, note: null },
      board: true,
      seen: { closing: null },
    });
    expect(ok).toBe(false);
    expect((await rows()).map((r) => r[0])).not.toContain('close');
  });

  it('a Fail after an Accept not sent yet stops its close: the issue goes back to work, never closed', async () => {
    await passed(35);
    expect((await accept(35, { note: 'Ships in the next release.' })).statusCode).toBe(202);
    await tested(35, ['passed', 'failed']);
    expect((await report(35, 'fail', 'Broken on a second look.')).statusCode).toBe(201);
    await work();
    // The planner's note stands (their words, already queued); the close and its Done never go.
    expect(gh.calls).toEqual(['comment #35 as pm', 'comment #35 as qa-ann', 'status #35 Todo']);
    expect(await issueRow(35)).toMatchObject({ state: 'open', boardStatus: 'Todo' });
    const [close] = await db.select().from(githubWrites).where(eq(githubWrites.kind, 'close'));
    expect(close).toMatchObject({ state: 'cancelled', error: CANCELLED.failedSince });
    // Out of the queue and of its recent answers: the Fail is the issue's latest word.
    const q = await queue();
    expect(q.items).toEqual([]);
    expect(numbers(q.recent)).toEqual([]);
  });

  it('a Fail after an Accept of a closed issue not sent yet stops its Done, and reopens it', async () => {
    await passed(38);
    expect((await accept(38)).statusCode).toBe(202);
    await tested(38, ['failed', 'passed']);
    expect((await report(38, 'fail', 'Still broken.')).statusCode).toBe(201);
    await work();
    expect(gh.calls).not.toContain('status #38 Done');
    expect(await issueRow(38)).toMatchObject({ state: 'open' });
  });

  it('a Fail once the close is sent leaves it: GitHub has it, the Fail reopens', async () => {
    await passed(35);
    expect((await accept(35)).statusCode).toBe(202);
    await work();
    await tested(35, ['failed', 'passed']);
    expect((await report(35, 'fail', 'Broken after all.')).statusCode).toBe(201);
    await work();
    expect(gh.calls).toEqual([
      'close #35 completed',
      'status #35 Done',
      'comment #35 as qa-ann',
      'reopen #35',
      'status #35 Todo',
    ]);
  });

  it('needs why, and the planner’s leave to comment as them for a note or a send-back; nothing with writes.issues off', async () => {
    await passed(35);
    expect((await sendBack(35, 'retest', '  ')).statusCode).toBe(400);
    expect((await sendBack(35, 'later', 'Why.')).statusCode).toBe(400);
    granted.delete(PM.id);
    expect((await queue()).posting).toBe('grant');
    expect((await sendBack(35, 'retest', 'Again.')).json()).toMatchObject({ code: 'grant' });
    expect((await accept(35, { note: 'Done.' })).json()).toMatchObject({ code: 'grant' });
    await build({ issues: false, status: false });
    expect((await queue()).posting).toBe('off');
    expect((await accept(35)).json()).toMatchObject({ code: 'off' });
    expect(await rows()).toEqual([['reply', 35, 'qa-ann']]);
    // The App closes after the QA's report: no leave needed for a plain Accept.
    await build();
    expect((await accept(35)).statusCode).toBe(202);
  });
});
