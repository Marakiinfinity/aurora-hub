import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { parseTaskLines } from '../../src/domain/tasks.js';
import { numberOf } from '../../src/http/search.js';
import { buildServer } from '../../src/http/server.js';
import { storeIssueNode, storeMilestoneNode, storeTaskLines } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const NOW = '2026-11-26T12:00:00Z';

function issue(n: number, title: string, o: { closed?: boolean; assignees?: string[]; bot?: boolean } = {}) {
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
    labels: { nodes: [] },
    issueType: null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: { nodes: [] },
  };
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let token: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  app = await buildServer({
    db,
    webhookSecret: 'x',
    bots: ['aurora-ci'],
    auth: {
      publicUrl: 'https://hub.example.test',
      org: 'Aurora-Viewer',
      team: 'Devs',
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
      isMember: async () => 'active',
    },
  });
  await createSession(db, ALICE, new Date());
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
    issue(12, 'Rain looks wrong', { assignees: ['alice'] }),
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
  await storeTaskLines(
    db,
    REPO.id,
    parseTaskLines('## Weather\n- ✅ Rain shader\n- ⬜ Rain sound\n- ⬜ Snow drifts\n'),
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
  it('finds PRs, issues, milestones and tasks, open first, bots left out', async () => {
    const r = await search('rain');
    expect(r.prs.map((p: { number: number }) => p.number)).toEqual([4732, 4733]);
    expect(r.prs[1]).toMatchObject({ state: 'merged', title: 'fix(render): rain flickers' });
    expect(r.issues.map((i: { number: number }) => i.number)).toEqual([12, 13]);
    // Open tasks before done ones.
    expect(r.tasks.map((t: { text: string }) => t.text)).toEqual(['Rain sound', 'Rain shader']);
    expect(r.tasks[0].url).toBe('https://github.com/Aurora-Viewer/Aurora-Viewer/blob/main/TASKS.md#L3');
    expect(r.milestones).toEqual([]);
    expect((await search('release')).milestones).toMatchObject([{ number: 3, title: '1.0 Release', open: 655 }]);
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
    expect(await search('  ')).toEqual({ prs: [], issues: [], milestones: [], tasks: [] });
    // A lone `#` is no word at all.
    expect((await search('#')).prs).toEqual([]);
  });

  it('needs a sign-in', async () => {
    expect((await app.inject({ url: '/api/search?q=rain' })).statusCode).toBe(401);
  });

  it('reads a number word', () => {
    expect([numberOf('#4732'), numberOf('4732'), numberOf('47a'), numberOf('#')]).toEqual([4732, 4732, null, null]);
  });
});
