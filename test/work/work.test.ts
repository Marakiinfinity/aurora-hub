import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { agentReporters, agentTasks, pullRequests } from '../../src/db/schema.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { buildServer } from '../../src/http/server.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import type { MergedPr, SnapshotPr } from '../../src/widgets/model.js';
import type { SnapshotBoardIssue } from '../../src/widgets/phase2.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { buildWork, type SnapshotAgentRow } from '../../src/widgets/work.js';
import { forgetSilentReporters } from '../../src/work/report.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const ALICE = { id: 101, login: 'alice', name: 'Alice', avatarUrl: null };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let clock: Date;
let reports: number;

beforeEach(async () => {
  ({ db, close } = await testDb());
  clock = new Date('2026-11-26T10:00:00Z');
  reports = 0;
  app = await buildServer({
    db,
    webhookSecret: 'x',
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
      now: () => clock,
    },
  });
  // The route recomputes the widgets through this hook; there are none here.
  app.addHook('onResponse', async (req, reply) => {
    if (req.url === '/api/work/report' && reply.statusCode === 200) reports++;
  });
});
afterEach(async () => {
  await app.close();
  await close();
});

async function tokens() {
  await createSession(db, ALICE, clock, ['dev']);
  const report = (await createApiToken(db, ALICE.id, 'reporter', clock, 'report'))?.token as string;
  const read = (await createApiToken(db, ALICE.id, 'script', clock, 'read'))?.token as string;
  return { report, read };
}
const send = (token: string, payload: object) =>
  app.inject({ method: 'PUT', url: '/api/work/report', headers: { authorization: `Bearer ${token}` }, payload });
const task = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  branch: `feat/${name}`,
  lastCommitAt: '2026-11-26T09:00:00Z',
  lastCommit: `Work on ${name}`,
  lastChangeAt: '2026-11-26T09:55:00Z',
  changedFiles: 2,
  ahead: 3,
  ...extra,
});

describe('the report route', () => {
  it('stores a PC worktrees, and the next report replaces them', async () => {
    const { report } = await tokens();
    const first = await send(report, { machine: 'desk', version: '1', tasks: [task('gaze'), task('wind')] });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, tasks: 2 });
    expect((await db.select().from(agentTasks)).map((t) => t.name).sort()).toEqual(['gaze', 'wind']);

    clock = new Date('2026-11-26T10:02:00Z');
    await send(report, { machine: 'desk', tasks: [task('gaze', { changedFiles: 5 })] });
    const rows = await db.select().from(agentTasks);
    expect(rows.map((t) => [t.name, t.changedFiles])).toEqual([['gaze', 5]]);
    // Still the time it was first seen.
    expect(Date.parse(rows[0]?.firstSeenAt ?? '')).toBe(Date.parse('2026-11-26T10:00:00Z'));

    // Another PC of the same person keeps its own list.
    await send(report, { machine: 'laptop', tasks: [task('fog')] });
    await send(report, { machine: 'desk', tasks: [] });
    expect((await db.select().from(agentTasks)).map((t) => `${t.machine}/${t.name}`)).toEqual(['laptop/fog']);
    expect(reports).toBe(4);
  });

  it('tells a reporter which repository it may report', async () => {
    const { report, read } = await tokens();
    const res = await app.inject({ url: '/api/work/repo', headers: { authorization: `Bearer ${report}` } });
    expect(res.json()).toEqual({ owner: 'Aurora-Viewer', name: 'Aurora-Viewer' });
    expect((await app.inject({ url: '/api/work/repo', headers: { authorization: `Bearer ${read}` } })).statusCode).toBe(
      403,
    );
  });

  it('takes only a report token, which reads nothing', async () => {
    const { report, read } = await tokens();
    expect((await send(read, { machine: 'desk', tasks: [] })).statusCode).toBe(403);
    const cookie = `${SESSION_COOKIE}=${await createSession(db, ALICE, clock, ['dev'])}`;
    const bySession = await app.inject({
      method: 'PUT',
      url: '/api/work/report',
      headers: { cookie, origin: PUBLIC },
      payload: { machine: 'desk', tasks: [] },
    });
    expect(bySession.statusCode).toBe(401);
    const reading = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${report}` } });
    expect(reading.statusCode).toBe(403);
    expect(reading.json().error).toContain('only reports');
    expect((await send('hub_unknown', { machine: 'd', tasks: [] })).statusCode).toBe(401);
  });

  it('refuses a malformed report and cleans what it keeps', async () => {
    const { report } = await tokens();
    expect((await send(report, { tasks: [] })).statusCode).toBe(400);
    expect((await send(report, { machine: 'd', tasks: [{ branch: 'x' }] })).statusCode).toBe(400);
    expect((await send(report, { machine: 'd', tasks: [task('x', { lastChangeAt: 'yesterday' })] })).statusCode).toBe(
      400,
    );
    const ok = await send(report, {
      machine: ' desk\u0007 ',
      tasks: [task('a\nb', { lastCommit: 'x'.repeat(300), agentAt: '2027-01-01T00:00:00Z' }), task('a\nb')],
    });
    expect(ok.statusCode).toBe(200);
    const [row] = await db.select().from(agentTasks);
    expect(row?.machine).toBe('desk');
    expect(row?.name).toBe('a b');
    expect(row?.lastCommit).toHaveLength(200);
    // A PC clock ahead of the Hub's can't read "active" for a month.
    expect(Date.parse(row?.agentAt ?? '')).toBe(clock.getTime());
  });

  it('keeps the Claude sessions of each task and of the main checkout', async () => {
    const { report } = await tokens();
    const sess = (id: string, state: string) => ({
      id,
      state,
      startedAt: '2026-11-26T09:00:00Z',
      lastAt: '2026-11-26T09:59:00Z',
    });
    const ok = await send(report, {
      machine: 'desk',
      tasks: [task('gaze', { sessions: [sess('aaaa1111', 'working'), sess('bbbb2222', 'waiting')] })],
      sessions: [sess('cccc3333', 'idle')],
    });
    expect(ok.statusCode).toBe(200);
    expect((await db.select().from(agentTasks))[0]?.sessions.map((x) => x.state)).toEqual(['working', 'waiting']);
    expect((await db.select().from(agentReporters))[0]?.sessions.map((x) => x.id)).toEqual(['cccc3333']);
    // An older reporter (no sessions) clears them.
    await send(report, { machine: 'desk', tasks: [task('gaze')] });
    expect((await db.select().from(agentTasks))[0]?.sessions).toEqual([]);
    expect((await db.select().from(agentReporters))[0]?.sessions).toEqual([]);

    // What a session waits for: kept while it waits, an unknown kind read as unknown.
    await send(report, {
      machine: 'desk',
      tasks: [],
      sessions: [
        { ...sess('aaaa1111', 'waiting'), waitingFor: 'question', pr: 3935 },
        { ...sess('bbbb2222', 'waiting'), waitingFor: 'telepathy' },
        { ...sess('cccc3333', 'working'), waitingFor: 'permission' },
      ],
    });
    expect((await db.select().from(agentReporters))[0]?.sessions.map((x) => [x.id, x.waitingFor, x.pr])).toEqual([
      ['aaaa1111', 'question', 3935],
      ['bbbb2222', null, null],
      ['cccc3333', null, null],
    ]);

    for (const bad of [sess('not-hex!', 'working'), sess('aaaa1111', 'sleeping')]) {
      expect((await send(report, { machine: 'desk', tasks: [], sessions: [bad] })).statusCode).toBe(400);
    }
  });

  it('keeps the first 100 tasks and 20 sessions of a longer report, instead of refusing it', async () => {
    const { report } = await tokens();
    const sess = (i: number) => ({ id: `aaaa${String(i).padStart(4, '0')}`, state: 'idle' });
    const sessions = Array.from({ length: 25 }, (_, i) => sess(i));
    // Past the cut, items are not checked: a bad one there doesn't refuse the report.
    const tasks = [
      ...Array.from({ length: 100 }, (_, i) => task(`t${i}`, i === 0 ? { sessions } : {})),
      task('t100', { lastChangeAt: 'yesterday' }),
    ];
    const ok = await send(report, { machine: 'desk', tasks, sessions: [...sessions, { id: 'bad!', state: 'idle' }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().tasks).toBe(100);
    const rows = await db.select().from(agentTasks);
    expect(rows.map((r) => r.name)).not.toContain('t100');
    expect(rows.find((r) => r.name === 't0')?.sessions.map((x) => x.id)).toEqual(
      sessions.slice(0, 20).map((x) => x.id),
    );
    expect((await db.select().from(agentReporters))[0]?.sessions).toHaveLength(20);
  });

  it('forgets a reporter silent for two weeks, with its tasks', async () => {
    const { report } = await tokens();
    await send(report, { machine: 'old', tasks: [task('x')] });
    clock = new Date(clock.getTime() + 13 * 86_400_000);
    await send(report, { machine: 'new', tasks: [task('y')] });
    expect(await forgetSilentReporters(db, new Date(clock.getTime() + 2 * 86_400_000))).toBe(1);
    expect((await db.select().from(agentReporters)).map((r) => r.machine)).toEqual(['new']);
    expect((await db.select().from(agentTasks)).map((t) => t.name)).toEqual(['y']);
  });

  it("keeps what the desktop app tells: each task's remote branch, the rules behind main, the hook", async () => {
    const { report } = await tokens();
    const res = await send(report, {
      machine: 'desk',
      hook: 'partial',
      rulesBehind: ['AGENTS.md'],
      tasks: [
        task('gaze', { upstream: 'set', unpushed: 2, rulesBehind: ['.claude/hooks/rules.sh', 'AGENTS.md'] }),
        // Never pushed: its commits on no remote are counted too.
        task('wind', { upstream: 'none', unpushed: 9, rulesBehind: [] }),
        // Deleted on the remote: its squashed commits are on no remote, and not counted.
        task('gone', { upstream: 'gone', unpushed: 4 }),
        // A newer reporter's state the Hub doesn't know reads as unknown, never a refusal.
        task('fog', { upstream: 'mirrored', rulesBehind: 'AGENTS.md' }),
      ],
    });
    expect(res.statusCode).toBe(200);
    const [pc] = await db.select().from(agentReporters);
    expect([pc?.hook, pc?.rulesBehind]).toEqual(['partial', ['AGENTS.md']]);
    const rows = await db.select().from(agentTasks);
    const by = (n: string) => rows.find((r) => r.name === n);
    expect([by('gaze')?.upstream, by('gaze')?.unpushed, by('gaze')?.rulesBehind]).toEqual([
      'set',
      2,
      ['.claude/hooks/rules.sh', 'AGENTS.md'],
    ]);
    expect([by('wind')?.upstream, by('wind')?.unpushed, by('wind')?.rulesBehind]).toEqual(['none', 9, []]);
    expect([by('gone')?.upstream, by('gone')?.unpushed]).toEqual(['gone', null]);
    expect([by('fog')?.upstream, by('fog')?.rulesBehind]).toEqual([null, null]);

    // The script tells none of it: unknown, not "all is well".
    await send(report, { machine: 'desk', tasks: [task('gaze')] });
    const [again] = await db.select().from(agentReporters);
    expect([again?.hook, again?.rulesBehind]).toEqual([null, null]);
    const [gaze] = await db.select().from(agentTasks);
    expect([gaze?.upstream, gaze?.unpushed, gaze?.rulesBehind]).toEqual([null, null, null]);
  });

  it("keeps a session's Hub calls, a tool and a number each; one it can't read costs the list, not the report", async () => {
    const { report } = await tokens();
    const call = (tool: string, number: number | null, at = '2026-11-26T09:50:00Z') => ({ tool, number, at });
    const res = await send(report, {
      machine: 'desk',
      tasks: [
        task('gaze', {
          sessions: [
            {
              id: 'aaaa1111',
              state: 'working',
              startedAt: '2026-11-26T09:00:00Z',
              lastAt: '2026-11-26T09:58:00Z',
              // A PC clock ahead is brought back to the Hub's.
              hub: [call('issue', 904), call('draft', 904, '2026-11-26T11:00:00Z'), call('search', null)],
            },
            {
              id: 'bbbb2222',
              state: 'idle',
              startedAt: null,
              lastAt: null,
              hub: [call('Not A Tool', 1)],
            },
          ],
        }),
      ],
    });
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(agentTasks);
    const [a, b] = row?.sessions ?? [];
    // Times as the Hub writes them, none later than its clock.
    expect(a?.hub).toEqual([
      call('issue', 904, '2026-11-26T09:50:00.000Z'),
      call('draft', 904, '2026-11-26T10:00:00.000Z'),
      call('search', null, '2026-11-26T09:50:00.000Z'),
    ]);
    expect(b?.hub).toBeUndefined();
  });

  it("keeps a session's status line as the Hub shows it; an empty or unreadable one is none", async () => {
    const { report } = await tokens();
    const s = (id: string, status: unknown) => ({
      id,
      state: 'working',
      startedAt: '2026-11-26T09:00:00Z',
      lastAt: '2026-11-26T09:58:00Z',
      status,
    });
    const res = await send(report, {
      machine: 'desk',
      tasks: [
        task('gaze', {
          sessions: [
            // A PC clock ahead is brought back to the Hub's; the text on one line, cut.
            s('aaaa1111', { text: ' writing\tthe\n gaze  tests ', at: '2026-11-26T11:00:00Z' }),
            s('bbbb2222', { text: `${'é'.repeat(100)}`, at: '2026-11-26T09:50:00Z' }),
            s('cccc3333', { text: '\u200b ', at: '2026-11-26T09:50:00Z' }),
            s('dddd4444', { text: 'no time' }),
          ],
        }),
      ],
    });
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(agentTasks);
    const [a, b, c, d] = row?.sessions ?? [];
    expect(a?.status).toEqual({ text: 'writing the gaze tests', at: '2026-11-26T10:00:00.000Z' });
    expect(b?.status?.text).toBe(`${'é'.repeat(79)}…`);
    expect(c?.status).toBeUndefined();
    expect(d?.status).toBeUndefined();
  });

  it("keeps a task's changed paths, plain ones only, for collisions: never in the snapshot's rows", async () => {
    const { report } = await tokens();
    const res = await send(report, {
      machine: 'desk',
      tasks: [
        task('gaze', {
          paths: ['src/hud.rs', 'assets/ui (old)/a b.png', '../etc/passwd', '/abs', 'a/../b', 7, 'bad\nname'],
        }),
        task('fog', { paths: Array.from({ length: 400 }, (_, k) => `src/f${k}.rs`) }),
        task('old'),
      ],
    });
    expect(res.statusCode).toBe(200);
    const rows = await db.select().from(agentTasks);
    const of = (name: string) => rows.find((r) => r.name === name)?.paths;
    expect(of('gaze')).toEqual(['src/hud.rs', 'assets/ui (old)/a b.png']);
    expect(of('fog')).toHaveLength(300);
    expect(of('old')).toBeNull();
    const snap = await loadSnapshot(db, null, { bots: [] });
    expect(JSON.stringify(snap.agents)).not.toContain('src/hud.rs');
  });

  it('reach the snapshot with the owner login', async () => {
    const { report } = await tokens();
    await send(report, { machine: 'desk', tasks: [task('gaze')] });
    await send(report, { machine: 'idle-pc', tasks: [] });
    const snap = await loadSnapshot(db, null, { bots: [] });
    expect(snap.agents.map((a) => [a.login, a.machine, a.task?.name ?? null]).sort()).toEqual([
      ['alice', 'desk', 'gaze'],
      ['alice', 'idle-pc', null],
    ]);
  });

  it("settle a single-branch clone's merged branch on the full snapshot, for every reader", async () => {
    // A reader's narrowed snapshot keeps every task but only the merges they see: decided here, it holds for all.
    const repo = { id: 1000003, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
    await upsertRepoInfo(db, repo);
    const { report } = await tokens();
    await send(report, {
      machine: 'desk',
      tasks: [task('gaze', { upstream: 'set' }), task('wind', { upstream: 'set' })],
    });
    await db.insert(pullRequests).values({
      repoId: repo.id,
      number: 70,
      title: 'Gaze',
      url: 'u70',
      state: 'merged',
      authorLogin: 'alice',
      headRef: 'feat/gaze',
      updatedAt: '2026-11-26T09:30:00Z',
      createdAt: '2026-11-25T09:00:00Z',
      mergedAt: '2026-11-26T09:30:00Z',
      closedAt: '2026-11-26T09:30:00Z',
    });
    const snap = await loadSnapshot(db, repo.id, { bots: [] }, clock);
    expect(snap.agents.map((a) => [a.task?.name, a.task?.upstream]).sort()).toEqual([
      ['gaze', 'gone'],
      ['wind', 'set'],
    ]);
  });
});

describe('the Work in progress model', () => {
  const NOW = '2026-11-26T10:00:00Z';
  const snapPr = (n: number, extra: Partial<SnapshotPr>): SnapshotPr => ({
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/x/pull/${n}`,
    author: 'alice',
    authorAssociation: 'MEMBER',
    isBot: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    labels: [],
    headSha: null,
    headRef: null,
    headRepoFullName: null,
    updatedAt: NOW,
    state: classify(fromGraphQl(pr(n, { rollup: 'SUCCESS' }))),
    awaitingApproval: [],
    closesIssues: [],
    ...extra,
  });
  const issue = (
    n: number,
    assignees: string[],
    updatedAt: string,
    boardStatus = 'In progress',
  ): SnapshotBoardIssue => ({
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    assignees,
    labels: [],
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt,
    boardStatus,
  });
  const agent = (
    login: string,
    machine: string,
    name: string | null,
    at = '2026-11-26T09:58:00Z',
  ): SnapshotAgentRow => ({
    login,
    machine,
    reportedAt: '2026-11-26T09:59:00Z',
    task: name
      ? {
          name,
          branch: `feat/${name}`,
          lastCommitAt: '2026-11-26T08:00:00Z',
          lastCommit: 'Add it',
          lastChangeAt: at,
          agentAt: null,
          changedFiles: 1,
          ahead: 1,
          firstSeenAt: '2026-11-25T00:00:00Z',
        }
      : null,
  });

  it('links a task to its PR by branch and author, and the PR issues to the task', () => {
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [
        snapPr(500, { headRef: 'feat/gaze', closesIssues: [40] }),
        // Same branch name from someone else's fork: not Alice's task.
        snapPr(501, { headRef: 'feat/wind', author: 'bob' }),
      ],
      board: [issue(40, ['alice'], '2026-11-25T00:00:00Z'), issue(41, ['alice'], '2026-11-25T00:00:00Z')],
      agents: [agent('Alice', 'desk', 'gaze'), agent('Alice', 'desk', 'wind', '2026-11-26T07:00:00Z')],
    });
    const [alice] = model.people;
    expect(alice?.login).toBe('Alice');
    expect(alice?.tasks.map((t) => [t.name, t.pr?.number ?? null])).toEqual([
      ['gaze', 500],
      ['wind', null],
    ]);
    expect(alice?.tasks[0]?.issues.map((i) => i.number)).toEqual([40]);
    expect(alice?.tasks[0]?.lastActivityAt).toBe('2026-11-26T09:58:00Z');
    // Issue 40 is under its task; 41 stays in the list.
    expect(alice?.issues.map((i) => i.number)).toEqual([41]);
    // PR 500 is shown with its task, not again; Bob's PR is his.
    expect(alice?.prs).toEqual([]);
    expect(model.people.find((p) => p.login === 'bob')?.prs.map((p) => p.number)).toEqual([501]);
    expect(alice?.machines).toEqual([
      { machine: 'desk', reportedAt: '2026-11-26T09:59:00Z', hook: null, rulesBehind: null },
    ]);
  });

  it("lists the team's open PRs by author, without outside contributors' or those on hold", () => {
    const onHold = snapPr(702, { author: 'frank' });
    onHold.state = { ...onHold.state, hidden: true };
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [
        snapPr(700, { author: 'Memekiller', updatedAt: '2026-11-25T00:00:00Z' }),
        snapPr(701, { author: 'Memekiller', updatedAt: '2026-11-26T00:00:00Z', isDraft: true }),
        onHold,
        snapPr(703, { author: 'visitor', authorAssociation: 'CONTRIBUTOR' }),
        snapPr(704, { author: 'renovate[bot]', isBot: true }),
      ],
      board: [],
      agents: [],
    });
    expect(model.people.map((p) => [p.login, p.prs.map((x) => x.number)])).toEqual([['Memekiller', [701, 700]]]);
  });

  it('shows Claude sessions, waiting first, and counts them as activity', () => {
    const row = agent('alice', 'desk', 'gaze', '2026-11-26T05:00:00Z');
    const s = (id: string, state: 'working' | 'waiting' | 'idle', lastAt: string) => ({
      id,
      state,
      startedAt: '2026-11-26T04:00:00Z',
      lastAt,
    });
    if (row.task)
      row.task.sessions = [
        s('a1', 'idle', '2026-11-26T09:00:00Z'),
        s('b2', 'working', '2026-11-26T09:58:30Z'),
        s('c3', 'waiting', '2026-11-26T09:40:00Z'),
      ];
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [],
      board: [],
      agents: [
        row,
        {
          login: 'bob',
          machine: 'pc',
          reportedAt: NOW,
          sessions: [s('d4', 'working', '2026-11-26T09:59:30Z')],
          task: null,
        },
      ],
    });
    // Bob's session in his main checkout is the newest activity.
    expect(model.people.map((p) => p.login)).toEqual(['bob', 'alice']);
    expect(model.people[0]?.mainSessions).toMatchObject([{ machine: 'pc', sessions: [{ id: 'd4' }] }]);
    const t = model.people[1]?.tasks[0];
    expect(t?.sessions.map((x) => x.id)).toEqual(['c3', 'b2', 'a1']);
    expect(t?.lastActivityAt).toBe('2026-11-26T09:58:30Z');
  });

  it("names a waiting session's PR only when it is one they may see", () => {
    const row = agent('alice', 'desk', 'gaze', '2026-11-26T05:00:00Z');
    const s = (id: string, pr: number) => ({
      id,
      state: 'waiting' as const,
      startedAt: null,
      lastAt: '2026-11-26T09:40:00Z',
      waitingFor: 'reply' as const,
      pr,
    });
    if (row.task) row.task.sessions = [s('a1', 600), s('b2', 601)];
    // #601 is not in their (scoped) snapshot.
    const model = buildWork({ computedAt: NOW, staleDays: 7, prs: [snapPr(600, {})], board: [], agents: [row] });
    expect(model.waiting.map((w) => [w.id, w.pr, w.waitingFor])).toEqual([
      ['a1', 600, 'reply'],
      ['b2', null, 'reply'],
    ]);
  });

  it('lists In progress issues per assignee, stale last, and the unassigned for a cleanup', () => {
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [snapPr(600, { closesIssues: [3] })],
      board: [
        issue(1, ['bob'], '2026-11-01T00:00:00Z'),
        issue(2, ['bob'], '2026-11-25T00:00:00Z'),
        // Old, but its PR is open: not stale.
        issue(3, ['bob'], '2026-10-01T00:00:00Z'),
        issue(4, [], '2026-10-15T00:00:00Z'),
        issue(5, [], '2026-11-24T00:00:00Z'),
        issue(6, ['carol'], '2026-11-25T00:00:00Z', 'Todo'),
      ],
      agents: [agent('dave', 'pc', 'fog'), agent('erin', 'pc', null)],
    });
    // Dave's live task first, then by latest update: Alice's PR 600, Bob's issues, Erin's idle reporter.
    expect(model.people.map((p) => p.login)).toEqual(['dave', 'alice', 'bob', 'erin']);
    const bob = model.people[2];
    expect(bob?.issues.map((i) => [i.number, i.stale, i.pr?.number ?? null])).toEqual([
      [2, false, null],
      [3, false, 600],
      [1, true, null],
    ]);
    expect(model.unassigned).toMatchObject({ total: 2, stale: 1 });
    expect(model.unassigned.oldest.map((i) => i.number)).toEqual([4, 5]);
    // Someone running a reporter with no task still shows, as reporting.
    expect(model.people[3]).toMatchObject({ tasks: [], prs: [], issues: [], machines: [{ machine: 'pc' }] });
  });

  it('lists PRs and In progress issues together, the latest first: 5 shown, or 10 with no reporter', () => {
    const day = (d: number) => `2026-11-${String(d).padStart(2, '0')}T00:00:00Z`;
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [
        snapPr(800, { updatedAt: day(20) }),
        snapPr(801, { updatedAt: day(24) }),
        snapPr(802, { author: 'bob', updatedAt: day(1) }),
      ],
      board: [issue(80, ['alice'], day(22)), issue(81, ['alice'], day(25)), issue(82, ['bob'], day(2))],
      agents: [agent('alice', 'desk', 'gaze')],
    });
    const alice = model.people.find((p) => p.login === 'alice');
    expect(alice?.github.map((x) => (x.kind === 'pr' ? `PR ${x.pr.number}` : `#${x.issue.number}`))).toEqual([
      '#81',
      'PR 801',
      '#80',
      'PR 800',
    ]);
    expect(alice?.shown).toEqual({ tasks: 5, github: 5 });
    // No reporter, no tasks: twice the room for GitHub work.
    expect(model.people.find((p) => p.login === 'bob')?.shown).toEqual({ tasks: 5, github: 10 });
  });

  it('leaves epics out of In progress and stale, and shows each issue under its epic', () => {
    const epic = (n: number, assignees: string[]): SnapshotBoardIssue => ({
      ...issue(n, assignees, '2026-10-01T00:00:00Z'),
      title: `1.0 Epic ${n}`,
      issueType: 'Epic',
      subTotal: 10,
      subDone: 4,
    });
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [snapPr(600, { closesIssues: [2, 8], headRef: 'feat/hud' })],
      board: [
        epic(7, []),
        epic(8, ['bob']),
        { ...issue(1, ['bob'], '2026-11-25T00:00:00Z'), parentNumber: 7 },
        { ...issue(2, [], '2026-10-01T00:00:00Z'), parentNumber: 8 },
        // Its parent is no epic (or not open): no landmark.
        { ...issue(3, [], '2026-10-01T00:00:00Z'), parentNumber: 1 },
      ],
      agents: [agent('alice', 'pc', 'hud')],
    });
    // Alice's task holds PR 600, which closes #2 and the epic #8: only #2 shows under it.
    const alice = model.people.find((p) => p.login === 'alice');
    expect(alice?.tasks[0]?.issues.map((i) => i.number)).toEqual([2]);
    const bob = model.people.find((p) => p.login === 'bob');
    expect(bob?.issues.map((i) => [i.number, i.epic?.title ?? null])).toEqual([[1, '1.0 Epic 7']]);
    expect(model.unassigned).toMatchObject({ total: 2, stale: 1 });
    expect(model.unassigned.oldest.map((i) => [i.number, i.stale, i.epic?.number ?? null])).toEqual([
      [2, false, 8],
      [3, true, null],
    ]);
  });

  it('marks work only a PC holds, or left uncommitted, as at risk; and tells the setup', () => {
    const at = (name: string, extra: Partial<NonNullable<SnapshotAgentRow['task']>>): SnapshotAgentRow => {
      const row = agent('alice', 'desk', name);
      return {
        ...row,
        hook: 'off',
        rulesBehind: ['CLAUDE.md'],
        task: { ...(row.task as NonNullable<SnapshotAgentRow['task']>), ...extra },
      };
    };
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [snapPr(9, { author: 'bob', headRef: 'feat/theirs', headSha: 'c'.repeat(40) })],
      board: [],
      agents: [
        // Pushed, then two commits more, the last 2 hours ago.
        at('pushed-then', { upstream: 'set', unpushed: 2, lastCommitAt: '2026-11-26T08:00:00Z', rulesBehind: [] }),
        // Never pushed: its commits are on this PC alone.
        at('never', { upstream: 'none', ahead: 3, unpushed: 3, lastCommitAt: '2026-11-26T07:00:00Z' }),
        // Pushed without -u, so still following main: its commits are on the remote.
        at('no-u', { upstream: 'none', ahead: 3, unpushed: 0, lastCommitAt: '2026-11-26T07:00:00Z' }),
        // Just committed: about to be pushed, not at risk yet.
        at('fresh', { upstream: 'none', ahead: 1, unpushed: 1, lastCommitAt: '2026-11-26T09:30:00Z' }),
        // Deleted on the remote, as after a merge: nothing is told at risk.
        at('merged', { upstream: 'gone', ahead: 4, unpushed: null }),
        // Files changed a day ago and never committed.
        at('stale-files', {
          upstream: 'set',
          unpushed: 0,
          changedFiles: 4,
          lastChangeAt: '2026-11-25T09:00:00Z',
          rulesBehind: ['AGENTS.md'],
        }),
        // Someone else's PR checked out to review: its commits are theirs.
        at('review-9', { branch: 'review/9', upstream: 'none', ahead: 5, lastCommitAt: '2026-11-20T00:00:00Z' }),
        // The script's: it tells no remote branch, so nothing is at risk, old files included.
        at('script', {
          ahead: 6,
          lastCommitAt: '2026-11-20T00:00:00Z',
          changedFiles: 3,
          lastChangeAt: '2026-11-20T00:00:00Z',
        }),
      ],
    });
    const me = model.people.find((p) => p.login === 'alice');
    const risks = Object.fromEntries((me?.tasks ?? []).map((t) => [t.name, t.risks]));
    expect(risks['pushed-then']).toEqual([{ kind: 'unpushed', commits: 2, since: '2026-11-26T08:00:00Z' }]);
    expect(risks.never).toEqual([{ kind: 'unpushed', commits: 3, since: '2026-11-26T07:00:00Z' }]);
    expect(risks.fresh).toEqual([]);
    expect(risks['no-u']).toEqual([]);
    expect(risks.merged).toEqual([]);
    expect(risks['stale-files']).toEqual([{ kind: 'uncommitted', files: 4, since: '2026-11-25T09:00:00Z' }]);
    expect(risks['review-9']).toEqual([]);
    expect(risks.script).toEqual([]);
    const t = (n: string) => me?.tasks.find((x) => x.name === n);
    expect([t('never')?.unpushed, t('merged')?.unpushed, t('script')?.unpushed]).toEqual([3, null, null]);
    expect(t('stale-files')?.rulesBehind).toEqual(['AGENTS.md']);
    expect(t('script')?.upstream).toBeNull();
    expect(me?.machines).toEqual([
      { machine: 'desk', reportedAt: '2026-11-26T09:59:00Z', hook: 'off', rulesBehind: ['CLAUDE.md'] },
    ]);
  });

  it("reads a single-branch clone's task as gone once its PR merged, unless worked on since", () => {
    // A clone that fetches main alone tells `set` with no count, before the merge and after it.
    const single = (name: string, lastCommitAt: string, unpushed: number | null = null): SnapshotAgentRow => {
      const row = agent('alice', 'desk', name);
      return {
        ...row,
        task: {
          ...(row.task as NonNullable<SnapshotAgentRow['task']>),
          upstream: 'set',
          unpushed,
          lastCommitAt,
        },
      };
    };
    const merged = (n: number, headRef: string, mergedAt: string, author = 'alice') =>
      ({ number: n, author, headRef, mergedAt, isBot: false }) as MergedPr;
    const model = buildWork({
      computedAt: NOW,
      staleDays: 7,
      prs: [snapPr(31, { headRef: 'feat/again' })],
      board: [],
      mergedRecent: [
        merged(30, 'feat/done', '2026-11-25T12:00:00Z'),
        merged(32, 'feat/more', '2026-11-24T12:00:00Z'),
        merged(33, 'feat/again', '2026-11-24T12:00:00Z'),
        merged(34, 'feat/bobs', '2026-11-24T12:00:00Z', 'bob'),
        merged(35, 'feat/full', '2026-11-24T12:00:00Z'),
      ],
      agents: [
        // Its PR merged after its last commit: done, as a pruned branch would be.
        single('done', '2026-11-25T10:00:00Z'),
        // Committed on since its PR merged: new work on the same branch.
        single('more', '2026-11-25T10:00:00Z'),
        // A PR open from it again.
        single('again', '2026-11-24T10:00:00Z'),
        // Bob's PR from a branch of the same name is not hers.
        single('bobs', '2026-11-24T10:00:00Z'),
        // A full clone counts its commits: what it tells stands.
        single('full', '2026-11-24T10:00:00Z', 0),
      ],
    });
    const me = model.people.find((p) => p.login === 'alice');
    const upstream = Object.fromEntries((me?.tasks ?? []).map((t) => [t.name, t.upstream]));
    expect(upstream).toEqual({ done: 'gone', more: 'set', again: 'set', bobs: 'set', full: 'set' });
  });
});
