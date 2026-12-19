import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { repos } from '../../src/db/schema.js';
import { numberOf } from '../../src/http/search.js';
import { buildServer } from '../../src/http/server.js';
import { setNickname } from '../../src/people/profiles.js';
import { storePlanTasks } from '../../src/plan/sync.js';
import { localBus } from '../../src/redis.js';
import { storeIssueNode, storeMilestoneNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';
import { PLAN, planTasksOf } from '../helpers/plan.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const NOW = '2026-11-26T12:00:00Z';

function issue(
  n: number,
  title: string,
  o: {
    closed?: boolean;
    assignees?: string[];
    bot?: boolean;
    labels?: string[];
    status?: string;
    type?: string;
    milestone?: number;
  } = {},
) {
  return {
    id: `I_${n}`,
    number: n,
    title,
    url: `https://github.com/x/issues/${n}`,
    state: o.closed ? ('CLOSED' as const) : ('OPEN' as const),
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: o.closed ? '2026-11-25T00:00:00Z' : '2026-11-20T00:00:00Z',
    author: o.bot ? { login: 'renovate[bot]', __typename: 'Bot' } : { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: o.milestone ? { number: o.milestone } : null,
    issueType: o.type ? { name: o.type } : null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: o.status
        ? [
            {
              createdAt: '2026-11-01T00:00:00Z',
              project: { title: 'Aurora Team Planning' },
              status: { name: o.status },
            },
          ]
        : [],
    },
  };
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let token: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  // Read as a dev who sees every PR and issue and no QA work, as a planner can set the role: the rule itself is tested in test/access.
  await setAccessRule(db, { role: 'dev' }, { ...EVERYTHING, qa: 'none' }, 'pm');
  const bus = localBus();
  app = await buildServer({
    db,
    bus,
    widgets: new WidgetService({ db, bus, config: { repo: REPO, bots: [] } }),
    plan: PLAN,
    webhookSecret: 'x',
    bots: ['aurora-ci'],
    auth: {
      publicUrl: 'https://hub.example.test',
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => ({ state: 'active', roles: ['dev'] }),
    },
  });
  await createSession(db, ALICE, new Date(), ['dev']);
  token = (await createApiToken(db, ALICE.id, 'read', new Date()))?.token as string;
  await upsertRepoInfo(db, REPO);
  const prs = [
    {
      ...pr(4732, { labels: ['render'], updatedAt: '2026-11-20T00:00:00Z' }),
      title: 'feat(render): coloured rain and snow',
      author: { login: 'memekiller' },
      headRefName: 'feat/weather',
    },
    {
      ...pr(4733, { updatedAt: '2026-11-26T00:00:00Z' }),
      state: 'MERGED' as const,
      title: 'fix(render): rain flickers',
    },
    { ...pr(4734), title: 'chore(deps): bump rain', author: { login: 'renovate[bot]', __typename: 'Bot' } },
    { ...pr(4735), title: 'ci: rain gauge', author: { login: 'aurora-ci' } },
    { ...pr(47), title: 'feat(ui): a small one' },
  ];
  for (const p of prs) await db.transaction((tx) => storePrNode(tx, REPO.id, p, NOW));
  for (const i of [
    issue(12, 'Rain looks wrong', {
      assignees: ['alice'],
      labels: ['render'],
      status: 'In progress',
      type: 'Bug',
      milestone: 3,
    }),
    issue(13, 'Rain was fixed', { closed: true }),
    issue(14, 'Rain from a bot', { bot: true }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  await storeMilestoneNode(db, REPO.id, {
    number: 3,
    title: '1.0 Release',
    state: 'OPEN',
    url: 'https://github.com/x/milestone/3',
    dueOn: null,
    closedAt: null,
    updatedAt: NOW,
    openIssues: { totalCount: 655 },
    closedIssues: { totalCount: 830 },
  });
  await storePlanTasks(
    db,
    planTasksOf([
      { title: 'Rain shader', section: 'Weather', state: 'done' },
      { title: 'Rain sound', section: 'Weather' },
      { title: 'Snow drifts', section: 'Weather', description: 'Not like **rain**', priority: 'high' },
    ]),
  );
});
afterEach(async () => {
  await app.close();
  await close();
});

const search = async (q: string) =>
  (
    await app.inject({ url: `/api/search?q=${encodeURIComponent(q)}`, headers: { authorization: `Bearer ${token}` } })
  ).json();

describe('search', () => {
  it("finds the tasks before GitHub's first read has stored the repository", async () => {
    await db.delete(repos);
    const r = await search('rain');
    expect([r.prs, r.issues, r.milestones]).toEqual([[], [], []]);
    expect(r.tasks.map((t: { title: string }) => t.title)).toEqual(['Rain sound', 'Snow drifts', 'Rain shader']);
  });

  it('lists the task named first, done or not, before open ones that only mention it', async () => {
    await storePlanTasks(
      db,
      planTasksOf([
        { title: 'Fog density', state: 'done' },
        ...Array.from({ length: 12 }, (_, i) => ({ title: `Follow-up of 1, part ${i}` })),
      ]),
    );
    const tasks = (await search('1')).tasks.map((t: { identifier: string }) => t.identifier);
    expect(tasks[0]).toBe('AV-1');
  });

  it('finds PRs, issues, milestones and tasks, open first, bots left out', async () => {
    const r = await search('rain');
    expect(r.prs.map((p: { number: number }) => p.number)).toEqual([4732, 4733]);
    expect(r.prs[1]).toMatchObject({ state: 'merged', title: 'fix(render): rain flickers' });
    expect(r.issues.map((i: { number: number }) => i.number)).toEqual([12, 13]);
    // Open tasks before done ones; the description is searched too.
    expect(r.tasks.map((t: { title: string }) => t.title)).toEqual(['Rain sound', 'Snow drifts', 'Rain shader']);
    expect(r.tasks[0]).toEqual({
      identifier: 'AV-2',
      title: 'Rain sound',
      section: 'Weather',
      state: 'todo',
      url: 'https://plan.example.org/projects/team.AV/issues/2',
    });
    // By its identifier, or the number alone.
    expect((await search('AV-3')).tasks.map((t: { title: string }) => t.title)).toEqual(['Snow drifts']);
    expect((await search('3')).tasks.map((t: { title: string }) => t.title)).toEqual(['Snow drifts']);
    expect((await search('#3')).tasks.map((t: { title: string }) => t.title)).toEqual(['Snow drifts']);
    // Another project's prefix is not this task.
    expect((await search('AH-3')).tasks).toEqual([]);
    expect((await search('is:task priority:high')).tasks.map((t: { title: string }) => t.title)).toEqual([
      'Snow drifts',
    ]);
    expect(r.milestones).toEqual([]);
    expect((await search('release')).milestones).toMatchObject([{ number: 3, title: '1.0 Release', open: 655 }]);
    // One word: the people whose login holds it, bots left out; not with more words or a filter.
    expect((await search('meme')).people).toEqual(['memekiller']);
    expect((await search('ali')).people).toEqual(['alice']);
    expect((await search('meme rain')).people).toEqual([]);
    expect((await search('bot')).people).toEqual([]);
  });

  it('finds people by their Hub nickname too, its words in order, with GitHub’s login', async () => {
    await setNickname(db, 'memekiller', 'Meme Lord', 'pm', ['memekiller']);
    expect((await search('meme lord')).people).toEqual(['memekiller']);
    expect((await search('lord')).people).toEqual(['memekiller']);
    expect((await search('lord meme')).people).toEqual([]);
    // Its nickname first, then logins that start with the word.
    await setNickname(db, 'alice', 'Almeme', 'pm', ['alice']);
    expect((await search('meme')).people).toEqual(['alice', 'memekiller']);
  });

  it('needs every word, and matches authors, branches, labels and assignees', async () => {
    expect((await search('rain memekiller')).prs.map((p: { number: number }) => p.number)).toEqual([4732]);
    expect((await search('weather')).prs.map((p: { number: number }) => p.number)).toEqual([4732]);
    expect((await search('render snow')).prs.map((p: { number: number }) => p.number)).toEqual([4732]);
    expect((await search('rain alice')).issues.map((i: { number: number }) => i.number)).toEqual([12]);
    expect((await search('rain nobody')).prs).toEqual([]);
  });

  it('puts the asked number first, with or without #', async () => {
    expect((await search('#47')).prs[0].number).toBe(47);
    expect((await search('4733')).prs.map((p: { number: number }) => p.number)).toEqual([4733]);
    expect((await search('#12')).issues.map((i: { number: number }) => i.number)).toEqual([12]);
  });

  it('leaves bots out in the query, so many of them hide no one', async () => {
    for (let n = 5000; n < 5020; n++)
      await db.transaction((tx) =>
        storePrNode(
          tx,
          REPO.id,
          { ...pr(n, { updatedAt: NOW }), title: `chore(deps): bump ${n}`, author: { login: 'dependabot[bot]' } },
          NOW,
        ),
      );
    const human = { ...pr(48, { updatedAt: '2026-01-01T00:00:00Z' }), title: 'chore: bump the icons' };
    await db.transaction((tx) => storePrNode(tx, REPO.id, human, NOW));
    expect((await search('bump')).prs.map((p: { number: number }) => p.number)).toEqual([48]);
  });

  it('reads `%` and `_` as themselves, and an empty query finds nothing', async () => {
    expect((await search('%')).prs).toEqual([]);
    expect(await search('  ')).toMatchObject({ prs: [], issues: [], milestones: [], tasks: [] });
    // A lone `#` is no word at all.
    expect((await search('#')).prs).toEqual([]);
  });

  it('narrows with qualifiers, and leaves out a kind that cannot have one', async () => {
    const numbers = async (q: string) => {
      const r = await search(q);
      return {
        prs: r.prs.map((p: { number: number }) => p.number),
        issues: r.issues.map((i: { number: number }) => i.number),
      };
    };
    expect(await numbers('rain author:memekiller')).toEqual({ prs: [4732], issues: [] });
    expect(await numbers('rain is:merged')).toEqual({ prs: [4733], issues: [] });
    expect(await numbers('rain -is:merged')).toEqual({ prs: [4732], issues: [12, 13] });
    expect(await numbers('label:render')).toEqual({ prs: [4732], issues: [12] });
    expect(await numbers('rain status:"in progress"')).toEqual({ prs: [], issues: [12] });
    expect(await numbers('type:bug milestone:"1.0 release"')).toEqual({ prs: [], issues: [12] });
    expect(await numbers('branch:weather')).toEqual({ prs: [4732], issues: [] });
    expect(await numbers('rain is:closed')).toEqual({ prs: [4733], issues: [13] });
    // Excluding what a kind doesn't have keeps it.
    expect(await numbers('rain -status:todo')).toEqual({ prs: [4732, 4733], issues: [12, 13] });
  });

  it('reads me as the signed-in person, and picks kinds', async () => {
    const r = await search('assignee:me');
    expect(r.issues.map((i: { number: number }) => i.number)).toEqual([12]);
    expect(r.query.filters).toEqual([{ key: 'assignee', value: 'alice', not: false, raw: 'assignee:me', at: 0 }]);
    const prs = await search('pr:rain');
    expect([prs.prs.length, prs.issues.length, prs.tasks.length]).toEqual([2, 0, 0]);
    expect((await search('is:task is:open')).tasks.map((t: { title: string }) => t.title)).toEqual([
      'Rain sound',
      'Snow drifts',
    ]);
    // Only a kind: the open ones, then the latest closed, bots left out.
    expect((await search('pr:')).prs.map((p: { number: number }) => p.number)).toEqual([47, 4732, 4733]);
  });

  it('suggests the values a qualifier can take', async () => {
    const values = async (key: string, q: string) =>
      (
        await app.inject({
          url: `/api/search/values?key=${key}&q=${encodeURIComponent(q)}`,
          headers: { authorization: `Bearer ${token}` },
        })
      ).json().values;
    // Those starting with what was typed first.
    expect(await values('author', 'me')).toEqual(['memekiller', 'someone']);
    expect(await values('author', 'bot')).toEqual([]);
    expect(await values('label', 'REN')).toEqual(['render']);
    expect(await values('status', '')).toEqual(['In progress']);
    expect(await values('milestone', '1.0')).toEqual(['1.0 Release']);
    expect(await values('branch', 'weather')).toEqual(['feat/weather']);
    // Many names: those starting with what was typed still come first.
    for (let n = 0; n < 30; n++)
      await db.transaction((tx) =>
        storePrNode(tx, REPO.id, { ...pr(6000 + n), author: { login: `xmem${String(n).padStart(2, '0')}` } }, NOW),
      );
    expect((await values('author', 'mem')).slice(0, 2)).toEqual(['memekiller', 'xmem00']);
    expect(await values('author', 'x'.repeat(500))).toEqual([]);
    const bad = await app.inject({ url: '/api/search/values?key=nope', headers: { authorization: `Bearer ${token}` } });
    expect(bad.statusCode).toBe(400);
  });

  it('needs a sign-in', async () => {
    expect((await app.inject({ url: '/api/search?q=rain' })).statusCode).toBe(401);
  });

  it('reads a number word', () => {
    expect([numberOf('#4732'), numberOf('4732'), numberOf('47a'), numberOf('#')]).toEqual([4732, 4732, null, null]);
  });
});
