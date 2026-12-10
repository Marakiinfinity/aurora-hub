// Who sees what, through the routes: a QA, a dev and a planner reading the
// same data, and the planners' Access window.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { ownersOf } from '../../src/auth/roster.js';
import { RECHECK_MS, SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import { seedConfigTeams } from '../../src/auth/sign-in-teams.js';
import type { Db } from '../../src/db/client.js';
import { apiTokens, sessions } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-11-27T12:00:00Z');
const PM = { id: 1, login: 'pm', name: null, avatarUrl: null };
const BOB = { id: 2, login: 'bob', name: null, avatarUrl: null };
const ANN = { id: 3, login: 'ann', name: null, avatarUrl: null };

function issue(n: number, o: { status?: string; assignees?: string[]; labels?: string[]; qa?: string } = {}) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: 'OPEN' as const,
    stateReason: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: null,
    issueType: null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: [
        {
          createdAt: '2026-11-01T00:00:00Z',
          project: { title: 'Aurora Team Planning' },
          status: { name: o.status ?? 'Todo' },
          qa: o.qa ? { name: o.qa } : null,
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
let teamsChanged = 0;
let orgTeamsDown = false;
/** GitHub's users, for listing someone by login; `throw`: GitHub is down. */
let githubUsers: Record<string, { id: number; login: string } | 'throw'> = {};
/** The logins looked up on GitHub. */
let lookups: string[] = [];
/** Who the gate asked GitHub about: the membership rechecks. */
let membershipChecks: string[] = [];
const ORG_TEAMS = [
  { slug: 'devs', name: 'Devs' },
  { slug: 'qa', name: 'QA' },
  { slug: 'qa-mac', name: 'QA Mac' },
  { slug: 'docs', name: 'Docs' },
];

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  const nodes = [
    {
      ...pr(42, { rollup: 'SUCCESS' }),
      author: { login: 'alice' },
      closingIssuesReferences: { nodes: [{ number: 21 }] },
    },
    { ...pr(44, { rollup: 'SUCCESS', labels: ['mac'] }), author: { login: 'bob' } },
  ];
  for (const n of nodes) await db.transaction((tx) => storePrNode(tx, REPO.id, n, NOW.toISOString()));
  await recomputePrStates(db, REPO.id, []);
  for (const i of [
    issue(21, { assignees: ['bob'] }),
    issue(22, { labels: ['mac'] }),
    issue(30, { status: 'Waiting Review', labels: ['qa-assigned'], qa: 'ann' }),
    issue(31, { status: 'Waiting Review', labels: ['qa-assigned'], qa: 'ben' }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');

  await seedConfigTeams(db, [
    { team: 'Devs', role: 'dev' },
    { team: 'QA', role: 'qa' },
  ]);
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
      { login: 'ann', roles: ['qa'] },
      { login: 'ben', roles: ['qa'] },
    ],
    orgTeams: async () => {
      if (orgTeamsDown) throw Object.assign(new Error('GitHub is down'), { status: 502 });
      return ORG_TEAMS;
    },
    onSignInTeamsChanged: () => {
      teamsChanged++;
    },
    githubAccount: async (login) => {
      lookups.push(login);
      const u = githubUsers[login.toLowerCase()];
      if (u === 'throw') throw Object.assign(new Error('GitHub is down'), { status: 502 });
      return u ?? null;
    },
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs', 'QA'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
      isMember: async (login) => {
        membershipChecks.push(login);
        return { state: 'active', roles: ['dev'] };
      },
      now: () => NOW,
    },
  });
  teamsChanged = 0;
  orgTeamsDown = false;
  membershipChecks = [];
  githubUsers = { carla: { id: 7, login: 'Carla' }, dan: { id: 9, login: 'dan' } };
  lookups = [];
  cookies.pm = await createSession(db, PM, NOW, ['dev']);
  // As their first sign-in through GitHub does: the owner's login pinned to their account.
  await ownersOf(db, ['pm']).pin(PM.login, PM.id);
  cookies.bob = await createSession(db, BOB, NOW, ['dev']);
  cookies.ann = await createSession(db, ANN, NOW, ['qa']);
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const get = (who: string, url: string) => app.inject({ url, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const numbers = async (who: string, url: string, pick: (j: never) => { number: number }[]) =>
  pick((await get(who, url)).json() as never).map((x) => x.number);
const putRule = (who: string, path: string, rule: unknown, origin = ORIGIN) =>
  app.inject({
    method: 'PUT',
    url: path,
    headers: { origin },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    payload: { rule },
  });
const putExceptions = (who: string, login: string, exceptions: unknown) =>
  app.inject({
    method: 'PUT',
    url: `/api/access/people/${login}`,
    headers: { origin: ORIGIN },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    payload: { exceptions },
  });
const QA_MAC = {
  prs: { level: 'none', labels: ['mac'] },
  issues: { level: 'none', labels: ['mac'] },
  qa: 'mine',
};

describe('what each person is sent', () => {
  it('tells the page who they are and what they see', async () => {
    expect((await get('ann', '/api/me')).json()).toMatchObject({
      login: 'ann',
      roles: ['qa'],
      access: { from: 'roles', prs: { level: 'mine' }, issues: { level: 'mine' }, qa: 'mine' },
    });
    expect((await get('pm', '/api/me')).json()).toMatchObject({ access: { from: 'planner', qa: 'all' } });
    expect((await get('bob', '/api/me')).json()).toMatchObject({
      access: { prs: { level: 'focus' }, issues: { level: 'areas' }, qa: 'none' },
    });
  });

  it('gives a QA without a rule only their own: their issue to test, no one else’s PRs', async () => {
    expect(await numbers('ann', '/api/prs', (j: { items: { number: number }[] }) => j.items)).toEqual([]);
    expect(
      await numbers('ann', '/api/widgets/review', (j: { items: { pr: { number: number } }[] }) =>
        j.items.map((i) => i.pr),
      ),
    ).toEqual([]);
    expect(await numbers('ann', '/api/board?list=all', (j: { items: { number: number }[] }) => j.items)).toEqual([30]);
    const qa = (await get('ann', '/api/qa')).json();
    expect(qa.open.flatMap((g: { items: { number: number }[] }) => g.items.map((i) => i.number))).toEqual([30]);
    expect((await get('ann', '/api/prs/42')).statusCode).toBe(404);
    const found = (await get('ann', '/api/search?q=issue')).json();
    expect(found.issues.map((i: { number: number }) => i.number)).toEqual([30]);
    expect((await get('ann', '/api/search/values?key=branch&q=')).json()).toEqual({ values: [] });
    const today = (await get('ann', '/api/widgets/today')).json();
    expect(
      today.groups
        .flatMap((g: { items: { kind: string; issue: { number: number } }[] }) => g.items)
        .filter((i: { kind: string }) => i.kind === 'test')
        .map((i: { issue: { number: number } }) => i.issue.number),
    ).toEqual([30]);
  });

  it('follows the rule a planner gives the role: QA work, and the mac PRs and issues', async () => {
    expect((await putRule('pm', '/api/access/roles/qa', QA_MAC)).statusCode).toBe(204);
    await widgets.refresh();
    expect(await numbers('ann', '/api/prs', (j: { items: { number: number }[] }) => j.items)).toEqual([44]);
    expect(
      (await numbers('ann', '/api/board?list=all', (j: { items: { number: number }[] }) => j.items)).sort(),
    ).toEqual([22, 30]);
    // The PR closing issue 21 is not hers: its link stays off the board.
    expect((await get('ann', '/api/prs/44')).statusCode).toBe(200);
  });

  it("shows a PR by the label of an issue it closes, without that issue if it isn't theirs", async () => {
    await storeIssueNode(db, REPO.id, issue(21, { assignees: ['bob'], labels: ['mac'] }), 'Aurora Team Planning');
    await putExceptions('pm', 'ann', {
      prs: { level: 'none', labels: ['mac'] },
      issues: { level: 'none' },
      qa: 'none',
    });
    await widgets.refresh();
    expect((await numbers('ann', '/api/prs', (j: { items: { number: number }[] }) => j.items)).sort()).toEqual([
      42, 44,
    ]);
    const r = await get('ann', '/api/prs/42');
    expect(r.statusCode).toBe(200);
    expect(r.json().closes).toEqual([]);
  });

  it('shows a PR by the label of an issue it refers to (Refs #n), and lists that issue apart from those it closes', async () => {
    const node = {
      ...pr(45, { rollup: 'SUCCESS' }),
      author: { login: 'alice' },
      body: 'Refs #22\nRefs #21',
      closingIssuesReferences: { nodes: [{ number: 21 }] },
    };
    await db.transaction((tx) => storePrNode(tx, REPO.id, node, NOW.toISOString()));
    await recomputePrStates(db, REPO.id, []);
    await putExceptions('pm', 'ann', {
      prs: { level: 'none', labels: ['mac'] },
      issues: { level: 'none' },
      qa: 'none',
    });
    await widgets.refresh();
    expect(await numbers('ann', '/api/prs', (j: { items: { number: number }[] }) => j.items)).toContain(45);
    const d = (await get('pm', '/api/prs/45')).json();
    expect(d.closes.map((i: { number: number }) => i.number)).toEqual([21]);
    expect(d.refs.map((i: { number: number }) => i.number)).toEqual([22]);
  });

  it('gives a person their exceptions on top of their role', async () => {
    expect(
      (await putExceptions('pm', 'ann', { prs: { level: 'all' }, issues: { level: 'none' }, qa: 'none' })).statusCode,
    ).toBe(204);
    await widgets.refresh();
    expect((await numbers('ann', '/api/prs', (j: { items: { number: number }[] }) => j.items)).sort()).toEqual([
      42, 44,
    ]);
    expect((await get('ann', '/api/qa')).statusCode).toBe(403);
    expect(await numbers('ann', '/api/board?list=all', (j: { items: { number: number }[] }) => j.items)).toEqual([]);
  });

  it('gives the devs the shared cards as the planners get them: none of them holds QA work', async () => {
    const { SHARED_WIDGETS } = await import('../../src/widgets/model.js');
    const { content } = await import('../../src/widgets/service.js');
    // A dev rule that shows every PR and issue, as a planner can set it.
    await putRule('pm', '/api/access/roles/dev', { prs: { level: 'all' }, issues: { level: 'all' }, qa: 'none' });
    await widgets.refresh();
    expect(await widgets.seesAll({ login: 'bob', roles: ['dev'] })).toBe(true);
    for (const id of SHARED_WIDGETS) {
      const dev = (await get('bob', `/api/widgets/${id}`)).json();
      const pm = (await get('pm', `/api/widgets/${id}`)).json();
      expect(content(dev), id).toBe(content(pm));
    }
    // Built from the dev's scoped snapshot, they are the same too.
    const { buildShared } = await import('../../src/widgets/model.js');
    const { snap } = await widgets.view({ login: 'bob', roles: ['dev'] });
    const full = await widgets.current();
    for (const id of SHARED_WIDGETS) expect(content(buildShared(id, snap)), id).toBe(content(buildShared(id, full)));
  });

  it('keeps QA work from the devs, and everything for the planners', async () => {
    // A dev rule that shows every PR and issue, as a planner can set it.
    await putRule('pm', '/api/access/roles/dev', { prs: { level: 'all' }, issues: { level: 'all' }, qa: 'none' });
    await widgets.refresh();
    expect((await get('bob', '/api/qa')).statusCode).toBe(403);
    expect(
      (await numbers('bob', '/api/board?list=all', (j: { items: { number: number }[] }) => j.items)).sort(),
    ).toEqual([21, 22, 30, 31]);
    const today = (await get('bob', '/api/widgets/today')).json();
    expect(
      today.groups
        .flatMap((g: { items: { kind: string }[] }) => g.items)
        .filter((i: { kind: string }) => i.kind === 'test'),
    ).toEqual([]);
    expect((await get('pm', '/api/qa')).statusCode).toBe(200);
    expect((await numbers('pm', '/api/prs', (j: { items: { number: number }[] }) => j.items)).sort()).toEqual([42, 44]);
  });
});

describe("a dev's own work and areas", () => {
  it('shows a dev their own PRs and issues, then those of their areas', async () => {
    const prs = () => numbers('bob', '/api/prs', (j: { items: { number: number }[] }) => j.items);
    const board = async () =>
      (await numbers('bob', '/api/board?list=all', (j: { items: { number: number }[] }) => j.items)).sort();
    // PR 44 is his; issue 21 is assigned to him. Alice's PR 42 closes it, but is neither his nor in his areas.
    expect(await prs()).toEqual([44]);
    expect(await board()).toEqual([21]);
    expect((await get('bob', '/api/prs/42')).statusCode).toBe(404);
    const { setAreas } = await import('../../src/priorities/store.js');
    await setAreas(db, 'bob', ['mac'], 'pm');
    await widgets.refresh();
    expect(await board()).toEqual([21, 22]);
    // An area's label on the issue a PR closes brings the PR in.
    await storeIssueNode(db, REPO.id, issue(21, { assignees: ['bob'], labels: ['mac'] }), 'Aurora Team Planning');
    await widgets.refresh();
    expect((await prs()).sort()).toEqual([42, 44]);
  });
});

describe('the Access window', () => {
  it('is for the planners only', async () => {
    expect((await get('bob', '/api/access')).statusCode).toBe(403);
    expect((await putRule('bob', '/api/access/roles/qa', QA_MAC)).statusCode).toBe(403);
    const token = (await createApiToken(db, PM.id, 'read', NOW))?.token;
    const viaToken = await app.inject({ url: '/api/access', headers: { authorization: `Bearer ${token}` } });
    expect(viaToken.statusCode).toBe(403);
    expect((await putRule('pm', '/api/access/roles/qa', QA_MAC, 'https://evil.test')).statusCode).toBe(403);
  });

  it('lists the roles, the people and the history', async () => {
    const a = (await get('pm', '/api/access')).json();
    // Every fixed role, in order, whoever has it; the planner's locked.
    expect(a.roleNames).toEqual(['planner', 'maintainer', 'dev', 'qa', 'community', 'contributor']);
    expect(a.roles).toEqual([
      { role: 'planner', teams: [], logins: [], rule: expect.objectContaining({ qa: 'all' }), locked: true },
      {
        role: 'maintainer',
        teams: [],
        logins: [],
        rule: expect.objectContaining({ prs: { level: 'all', labels: [] } }),
        locked: false,
      },
      { role: 'dev', teams: ['Devs'], logins: [], rule: expect.objectContaining({ qa: 'none' }), locked: false },
      { role: 'qa', teams: ['QA'], logins: [], rule: null, locked: false },
      // Seeded by its migration: every PR and issue, no QA work.
      {
        role: 'community',
        teams: [],
        logins: [],
        rule: { prs: { level: 'all', labels: [] }, issues: { level: 'all', labels: [] }, qa: 'none' },
        locked: false,
      },
      // Seeded for the people listed by login, before any is.
      { role: 'contributor', teams: [], logins: [], rule: expect.objectContaining({ qa: 'none' }), locked: false },
    ]);
    expect(
      a.people.map((p: { login: string; roles: string[]; signedIn: boolean; planner: boolean }) => [
        p.login,
        p.roles,
        p.signedIn,
        p.planner,
      ]),
    ).toEqual([
      ['ann', ['qa'], true, false],
      ['ben', ['qa'], false, false],
      ['bob', ['dev'], true, false],
      ['pm', ['dev', 'planner'], true, true],
    ]);
    // Their roles' rule, what an exception's level replaces.
    expect(a.people.find((p: { login: string }) => p.login === 'bob')).toMatchObject({
      exceptions: null,
      rolesRule: { prs: { level: 'focus' }, issues: { level: 'areas' }, qa: 'none' },
    });
    expect(a.labels).toEqual(['mac', 'qa-assigned']);
    expect(a.log.map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'hub added the sign-in team QA, as qa, from hub.config.yaml',
      'hub added the sign-in team Devs, as dev, from hub.config.yaml',
      "hub set the community role's rule: PRs all, issues all, QA none",
      "hub set the maintainer role's rule: PRs all, issues all, QA none",
      "hub set the dev role's rule: PRs their own, areas and Focus, issues their own and areas, QA none",
      "hub set the contributor role's rule: PRs their own, issues their own, QA none",
      "hub set the dev role's rule: PRs all, issues all, QA none",
    ]);
  });

  it('sets and removes rules and exceptions, each in the history', async () => {
    expect((await putRule('pm', '/api/access/roles/qa', QA_MAC)).statusCode).toBe(204);
    expect((await putExceptions('pm', 'Ben', { prs: { labels: ['ci'] }, qa: 'all' })).statusCode).toBe(204);
    let a = (await get('pm', '/api/access')).json();
    expect(a.people.find((p: { login: string }) => p.login === 'ben')).toMatchObject({
      exceptions: { prs: { labels: ['ci'] }, issues: { labels: [] }, qa: 'all' },
      rolesRule: QA_MAC,
    });
    expect((await putExceptions('pm', 'ben', null)).statusCode).toBe(204);
    expect((await putExceptions('pm', 'ben', null)).statusCode).toBe(404);
    // Exceptions that change nothing, for someone with none: done, no line in the history.
    expect((await putExceptions('pm', 'ann', { prs: { level: null } })).statusCode).toBe(204);
    a = (await get('pm', '/api/access')).json();
    expect(a.roles.find((r: { role: string }) => r.role === 'qa').rule).toEqual(QA_MAC);
    expect(a.log.slice(0, 3).map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      "pm removed ben's exceptions: they follow their roles",
      "pm set Ben's exceptions: PRs + ci, QA all",
      "pm set the qa role's rule: PRs none + mac, issues none + mac, QA their own",
    ]);
  });

  it("refuses a rule or exceptions it cannot read, and a role that is not one of the Hub's", async () => {
    expect((await putRule('pm', '/api/access/roles/qa', { prs: { level: 'some' } })).json().error).toMatch(
      /^rule: PRs/,
    );
    expect((await putRule('pm', '/api/access/roles/qa', undefined)).statusCode).toBe(400);
    expect((await putRule('pm', '/api/access/roles/docs', QA_MAC)).json().error).toMatch(/^not a role: planner,/);
    expect((await putRule('pm', '/api/access/roles/constructor', QA_MAC)).statusCode).toBe(400);
    // A role nobody has yet takes a rule: the table is the fixed roles'.
    expect((await putRule('pm', '/api/access/roles/maintainer', QA_MAC)).statusCode).toBe(204);
    expect((await putExceptions('pm', 'ann', { qa: 'some' })).json().error).toMatch(/^exceptions: QA/);
    expect((await putExceptions('pm', 'ann', undefined)).statusCode).toBe(400);
    // The old body is not read as exceptions.
    expect((await putRule('pm', '/api/access/people/ann', QA_MAC)).statusCode).toBe(400);
  });
});

describe('the sign-in teams', () => {
  const putTeam = (who: string, team: string, role: unknown, origin = ORIGIN) =>
    app.inject({
      method: 'PUT',
      url: `/api/access/teams/${team}`,
      headers: { origin },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
      payload: { role },
    });
  const removeTeam = (who: string, team: string) =>
    app.inject({
      method: 'DELETE',
      url: `/api/access/teams/${team}`,
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
    });
  const teams = async () =>
    ((await get('pm', '/api/access')).json().teams as { team: string; role: string; addedBy: string }[]).map(
      (t) => `${t.team} ${t.role} ${t.addedBy}`,
    );
  const checkedAt = async () =>
    (await db.select({ at: sessions.checkedAt }).from(sessions)).map((s) => Date.parse(s.at));

  it("lists the config's teams, which a planner changes like any other", async () => {
    const a = (await get('pm', '/api/access')).json();
    expect(a.canAddTeams).toBe(true);
    expect(await teams()).toEqual(['devs dev hub.config.yaml', 'qa qa hub.config.yaml']);
    expect((await putTeam('pm', 'QA', 'maintainer')).statusCode).toBe(204);
    expect((await removeTeam('pm', 'Devs')).statusCode).toBe(204);
    expect(await teams()).toEqual(['qa maintainer hub.config.yaml']);
  });

  it("adds an organisation's team, changes its role and removes it, each in the history", async () => {
    expect((await putTeam('pm', 'qa-mac', 'qa')).statusCode).toBe(204);
    expect(await teams()).toEqual(['devs dev hub.config.yaml', 'qa qa hub.config.yaml', 'qa-mac qa pm']);
    let a = (await get('pm', '/api/access')).json();
    expect(a.roles.find((r: { role: string }) => r.role === 'qa').teams).toEqual(['QA', 'QA Mac']);

    expect((await putTeam('pm', 'qa-mac', 'contributor')).statusCode).toBe(204);
    a = (await get('pm', '/api/access')).json();
    expect(a.roles.map((r: { role: string; teams: string[] }) => `${r.role}: ${r.teams.join(', ')}`)).toEqual([
      'planner: ',
      'maintainer: ',
      'dev: Devs',
      'qa: QA',
      'community: ',
      'contributor: QA Mac',
    ]);
    // The same role again changes nothing.
    expect((await putTeam('pm', 'qa-mac', 'contributor')).statusCode).toBe(204);

    expect((await removeTeam('pm', 'qa-mac')).statusCode).toBe(204);
    expect((await removeTeam('pm', 'qa-mac')).statusCode).toBe(404);
    expect(await teams()).toEqual(['devs dev hub.config.yaml', 'qa qa hub.config.yaml']);
    expect(teamsChanged).toBe(3);
    a = (await get('pm', '/api/access')).json();
    expect(a.log.slice(0, 3).map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'pm removed the sign-in team QA Mac (contributor)',
      'pm gave the team QA Mac the role contributor (was qa)',
      'pm added the sign-in team QA Mac, as qa',
    ]);
  });

  it('makes everyone due for their membership check, so the change reaches them now', async () => {
    const DUE = NOW.getTime() - RECHECK_MS;
    const OLD = '2026-11-27T09:00:00.000Z';
    await createApiToken(db, PM.id, 'read', NOW);
    // Already past due (GitHub hasn't answered for it since): left as it is.
    await createSession(db, BOB, new Date(OLD), ['dev']);
    const tokenChecks = async () =>
      (await db.select({ at: apiTokens.checkedAt }).from(apiTokens)).map((t) => Date.parse(t.at));
    expect((await checkedAt()).sort()).toEqual([Date.parse(OLD), ...Array(3).fill(NOW.getTime())]);

    expect((await get('bob', '/api/me')).statusCode).toBe(200);
    expect(membershipChecks).toEqual([]);
    expect((await putTeam('pm', 'qa-mac', 'qa')).statusCode).toBe(204);
    expect((await checkedAt()).sort()).toEqual([Date.parse(OLD), DUE, DUE, DUE]);
    expect(await tokenChecks()).toEqual([DUE]);
    // The next request asks GitHub again.
    expect((await get('bob', '/api/me')).statusCode).toBe(200);
    expect(membershipChecks).toEqual(['bob']);

    // Removing it too.
    await db.update(sessions).set({ checkedAt: NOW.toISOString() });
    expect((await removeTeam('pm', 'qa-mac')).statusCode).toBe(204);
    expect(await checkedAt()).toEqual(Array(4).fill(DUE));
  });

  it("says so when GitHub can't list the organisation's teams", async () => {
    orgTeamsDown = true;
    expect((await get('pm', '/api/access/org-teams')).statusCode).toBe(502);
    expect((await putTeam('pm', 'qa-mac', 'qa')).statusCode).toBe(502);
    expect(await teams()).toEqual(['devs dev hub.config.yaml', 'qa qa hub.config.yaml']);
  });

  it("names the teams by their name in the roles, and takes only the Hub's roles", async () => {
    expect((await putTeam('pm', 'qa-mac', 'planner')).statusCode).toBe(204);
    const a = (await get('pm', '/api/access')).json();
    expect(a.roles.find((r: { role: string }) => r.role === 'planner')).toMatchObject({ teams: ['QA Mac'] });
    expect((await putTeam('pm', 'qa-mac', 'constructor')).json().error).toMatch(/^role: one of planner,/);
    expect((await putTeam('pm', 'qa-mac', 'mac-testers')).statusCode).toBe(400);
  });

  it('refuses a team the organisation lacks, a bad role, and anyone but a planner', async () => {
    expect((await putTeam('pm', 'nobody', 'qa')).statusCode).toBe(404);
    expect((await putTeam('pm', 'docs', 'Docs Team')).statusCode).toBe(400);
    expect((await putTeam('pm', 'docs', 'docs')).statusCode).toBe(400);
    expect((await putTeam('pm', 'docs', undefined)).statusCode).toBe(400);
    expect((await putTeam('bob', 'docs', 'dev')).statusCode).toBe(403);
    expect((await putTeam('pm', 'docs', 'dev', 'https://evil.test')).statusCode).toBe(403);
    expect((await removeTeam('ann', 'docs')).statusCode).toBe(403);
    expect((await get('bob', '/api/access/org-teams')).statusCode).toBe(403);
    expect((await get('pm', '/api/access/org-teams')).json().teams.map((t: { name: string }) => t.name)).toEqual([
      'Devs',
      'Docs',
      'QA',
      'QA Mac',
    ]);
    expect(await teams()).toEqual(['devs dev hub.config.yaml', 'qa qa hub.config.yaml']);
    expect(teamsChanged).toBe(0);
  });
});

describe('the sign-in logins', () => {
  const CARLA = { id: 7, login: 'Carla', name: null, avatarUrl: null };
  const putLogin = (who: string, login: string, role: unknown, origin = ORIGIN) =>
    app.inject({
      method: 'PUT',
      url: `/api/access/logins/${login}`,
      headers: { origin },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
      payload: { role },
    });
  const removeLogin = (who: string, login: string) =>
    app.inject({
      method: 'DELETE',
      url: `/api/access/logins/${login}`,
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
    });
  const listed = async () =>
    ((await get('pm', '/api/access')).json().logins as { login: string; role: string; addedBy: string }[]).map(
      (l) => `${l.login} ${l.role} ${l.addedBy}`,
    );

  it('lists someone by the login GitHub gives, changes their role and takes them off, each in the history', async () => {
    expect((await get('pm', '/api/access')).json()).toMatchObject({ logins: [], canAddLogins: true });
    // The role they start with takes a rule before anyone has it.
    const OWN_PRS = { prs: { level: 'mine', labels: [] }, issues: { level: 'none', labels: [] }, qa: 'none' };
    expect((await putRule('pm', '/api/access/roles/contributor', OWN_PRS)).statusCode).toBe(204);
    expect((await putLogin('pm', 'carla', 'contributor')).statusCode).toBe(204);
    expect(await listed()).toEqual(['Carla contributor pm']);
    let a = (await get('pm', '/api/access')).json();
    expect(a.roles.find((r: { role: string }) => r.role === 'contributor')).toMatchObject({
      teams: [],
      logins: ['Carla'],
    });
    expect(a.people.find((p: { login: string }) => p.login === 'Carla')).toMatchObject({
      roles: ['contributor'],
      signedIn: false,
    });

    // Listed already: their role changes without asking GitHub again.
    expect((await putLogin('pm', 'CARLA', 'qa')).statusCode).toBe(204);
    expect(lookups).toEqual(['carla']);
    expect(await listed()).toEqual(['Carla qa pm']);

    expect((await removeLogin('pm', 'carla')).statusCode).toBe(204);
    expect((await removeLogin('pm', 'carla')).statusCode).toBe(404);
    expect(await listed()).toEqual([]);
    a = (await get('pm', '/api/access')).json();
    expect(a.log.slice(0, 3).map((l: { by: string; text: string }) => `${l.by} ${l.text}`)).toEqual([
      'pm no longer lets Carla sign in (qa)',
      'pm gave Carla the role qa (was contributor)',
      'pm let Carla sign in, as contributor',
    ]);
    expect(a.roles.find((r: { role: string }) => r.role === 'contributor')).toMatchObject({ rule: OWN_PRS });
    // Their sign-in teams' cache isn't theirs: it is not read again.
    expect(teamsChanged).toBe(0);
  });

  it('makes only their sessions due for a new role, and ends them when they are taken off', async () => {
    const DUE = NOW.getTime() - RECHECK_MS;
    cookies.carla = await createSession(db, CARLA, NOW, []);
    await createApiToken(db, CARLA.id, 'read', NOW);
    const mine = async () =>
      (await db.select({ at: sessions.checkedAt, user: sessions.userId }).from(sessions))
        .map((s) => `${s.user} ${Date.parse(s.at) === DUE ? 'due' : 'checked'}`)
        .sort();
    expect((await putLogin('pm', 'carla', 'contributor')).statusCode).toBe(204);
    expect(await mine()).toEqual(['1 checked', '2 checked', '3 checked', '7 due']);
    // The same role again changes nothing.
    await db.update(sessions).set({ checkedAt: NOW.toISOString() });
    expect((await putLogin('pm', 'carla', 'contributor')).statusCode).toBe(204);
    expect(await mine()).toEqual(['1 checked', '2 checked', '3 checked', '7 checked']);
    expect((await putLogin('pm', 'carla', 'qa')).statusCode).toBe(204);
    expect(await mine()).toEqual(['1 checked', '2 checked', '3 checked', '7 due']);
    // Taken off: signed out, their API token revoked, nobody else's.
    expect((await removeLogin('pm', 'carla')).statusCode).toBe(204);
    expect(await mine()).toEqual(['1 checked', '2 checked', '3 checked']);
    expect(await db.select().from(apiTokens)).toEqual([]);
    expect((await get('carla', '/api/me')).statusCode).toBe(401);
  });

  it('refuses a login GitHub lacks, a bad login or role, GitHub down, and anyone but a planner', async () => {
    expect((await putLogin('pm', 'nobody', 'contributor')).json()).toEqual({ error: 'GitHub has no user nobody' });
    expect((await putLogin('pm', '-carla', 'contributor')).statusCode).toBe(400);
    expect((await putLogin('pm', 'carla', 'Contributors')).statusCode).toBe(400);
    expect((await putLogin('pm', 'carla', undefined)).statusCode).toBe(400);
    githubUsers.carla = 'throw';
    expect((await putLogin('pm', 'carla', 'contributor')).statusCode).toBe(502);
    githubUsers.carla = { id: 7, login: 'Carla' };
    expect((await putLogin('bob', 'carla', 'contributor')).statusCode).toBe(403);
    expect((await putLogin('pm', 'carla', 'contributor', 'https://evil.test')).statusCode).toBe(403);
    expect((await removeLogin('ann', 'carla')).statusCode).toBe(403);
    expect(await listed()).toEqual([]);
  });
});

describe('the planners', () => {
  it('are the owners and whoever has the planner role, which takes no rule', async () => {
    expect((await get('pm', '/api/access')).statusCode).toBe(200);
    expect((await get('bob', '/api/access')).statusCode).toBe(403);
    // A team or a login giving the planner role: as the membership check stores it.
    cookies.lead = await createSession(db, { id: 4, login: 'lead', name: null, avatarUrl: null }, NOW, ['planner']);
    expect((await get('lead', '/api/access')).statusCode).toBe(200);
    expect((await get('lead', '/api/plan')).statusCode).toBe(200);
    expect((await putRule('pm', '/api/access/roles/planner', QA_MAC)).statusCode).toBe(400);
  });

  it('leaves out whoever took up an owner’s login on another account', async () => {
    // pm signed in through GitHub first (beforeEach): the login is pinned to their account.
    expect((await get('pm', '/api/me')).json()).toMatchObject({ access: { from: 'planner' } });
    cookies.taker = await createSession(db, { id: 66, login: 'pm', name: null, avatarUrl: null }, NOW, ['dev']);
    expect((await get('taker', '/api/access')).statusCode).toBe(403);
  });

  it('take an owner whose planner switch is off as their other roles, until they turn it on again', async () => {
    const turn = (who: string, on: unknown, origin = ORIGIN) =>
      app.inject({
        method: 'PUT',
        url: '/api/me/owner/planner',
        headers: { origin },
        cookies: { [SESSION_COOKIE]: cookies[who] as string },
        payload: { on },
      });
    expect((await get('pm', '/api/me')).json()).toMatchObject({ roles: ['dev', 'planner'], owner: { planner: true } });
    expect((await get('bob', '/api/me')).json()).toMatchObject({ roles: ['dev'], owner: null });

    expect((await turn('pm', false)).json()).toEqual({ planner: false });
    expect((await get('pm', '/api/me')).json()).toMatchObject({ roles: ['dev'], owner: { planner: false } });
    expect((await get('pm', '/api/access')).statusCode).toBe(403);
    // Still let in, and still offered the switch: their way back.
    expect((await turn('pm', true)).statusCode).toBe(200);
    expect((await get('pm', '/api/access')).statusCode).toBe(200);

    // Theirs alone, from the page.
    expect((await turn('bob', false)).statusCode).toBe(403);
    expect((await turn('pm', false, 'https://evil.test')).statusCode).toBe(403);
    expect((await turn('pm', 'no')).statusCode).toBe(400);
    expect((await get('pm', '/api/access')).statusCode).toBe(200);
  });
});
