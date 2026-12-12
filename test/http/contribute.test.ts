// The contributor view through its routes: a planner offers issues, a
// contributor sees them (and only them, beyond their own), claims one.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { recentAccessLog, setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import { claimIssue } from '../../src/contribute/store.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { recentLog, setAreas, setDevOffers, setFocus } from '../../src/priorities/store.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import type { ContributeModel } from '../../src/widgets/contribute.js';
import { WidgetService } from '../../src/widgets/service.js';
import type { TodayModel } from '../../src/widgets/today.js';
import { taskKind, taskName } from '../../src/work/starts.js';
import { pr } from '../fixtures/prs/cases.js';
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
    parent?: number;
  } = {},
) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: 'OPEN' as const,
    stateReason: null,
    createdAt: `2026-11-${String(n % 28 || 1).padStart(2, '0')}T00:00:00Z`,
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: (o.assignees ?? []).map((login) => ({ login })) },
    labels: { nodes: (o.labels ?? []).map((name) => ({ name })) },
    milestone: null,
    issueType: o.type ? { name: o.type } : null,
    parent: o.parent ? { number: o.parent } : null,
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

const get = async (who: string) =>
  (
    await app.inject({ url: '/api/contribute', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
  ).json() as ContributeModel;
const send = (who: string, method: 'PUT' | 'DELETE', url: string, origin = ORIGIN) =>
  app.inject({ method, url, headers: { origin }, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const offered = (m: ContributeModel, login: string) =>
  m.people.find((p) => p.login.toLowerCase() === login.toLowerCase())?.offered.map((i) => i.number);
const claimed = (m: ContributeModel, login: string) =>
  m.people.find((p) => p.login.toLowerCase() === login.toLowerCase())?.claimed.map((i) => i.number);
/** Their Today's issues, whatever the stage: number and why. */
const today = async (login: string) =>
  ((await widgets.get('today', { login, roles: ['contributor'] })) as unknown as TodayModel).groups
    .flatMap((g) => g.items)
    .filter((i) => i.kind === 'issue')
    .map((i) => [i.issue?.number, i.why]);
/** The board as Carla's access shows it. */
const carlaSees = async () =>
  (await widgets.view({ login: 'Carla', roles: ['contributor'] })).snap.board.map((b) => b.number).sort();

describe('the contributor view', () => {
  it('shows a contributor nothing offered and their own issue, and only those', async () => {
    const m = await get('carla');
    expect(m).toMatchObject({ planner: false, offerable: [] });
    expect(m.people).toEqual([
      {
        login: 'Carla',
        offered: [],
        claimed: [],
        theirs: [expect.objectContaining({ number: 13, status: 'In progress', prs: [] })],
        prs: [],
      },
    ]);
    expect(await carlaSees()).toEqual([13]);
  });

  it('lets a planner offer an issue, which the contributor then sees, and the planner withdraw it', async () => {
    expect((await send('pm', 'PUT', '/api/contribute/offers/10/Carla')).statusCode).toBe(204);
    // Again: nothing changes.
    expect((await send('pm', 'PUT', '/api/contribute/offers/10/carla')).statusCode).toBe(204);
    expect(offered(await get('carla'), 'carla')).toEqual([10]);
    expect((await get('carla')).people[0]?.offered[0]).toMatchObject({
      number: 10,
      why: { from: 'planner', by: 'pm' },
    });
    expect(await carlaSees()).toEqual([10, 13]);
    const pm = await get('pm');
    expect(pm.planner).toBe(true);
    // The contributors, by the role of their teams or logins.
    expect(pm.people.map((p) => p.login)).toEqual(['Carla', 'Dana']);
    // Open, nobody assigned, not an epic.
    expect(pm.offerable.map((i) => i.number)).toEqual([15, 11, 10]);

    // Withdrawn: gone from their view.
    expect((await send('pm', 'DELETE', '/api/contribute/offers/10/Carla')).statusCode).toBe(204);
    expect((await send('pm', 'DELETE', '/api/contribute/offers/10/Carla')).statusCode).toBe(404);
    expect(offered(await get('carla'), 'carla')).toEqual([]);
    expect(await carlaSees()).toEqual([13]);
    // In the Access history, which only the planners read; not in the Priorities one, which everyone does.
    expect((await recentAccessLog(db)).map((l) => `${l.by} ${l.text}`).slice(0, 2)).toEqual([
      'pm withdrew the offer of #10 to Carla',
      'pm offered #10 to Carla',
    ]);
    expect(await recentLog(db)).toEqual([]);
  });

  it("makes a claim the assignment: off everyone else's offers, in the claimer's Today, until let go", async () => {
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    await send('pm', 'PUT', '/api/contribute/offers/10/Dana');
    expect(offered(await get('pm'), 'dana')).toEqual([10]);

    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    // Again: theirs already.
    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    const carla = (await get('carla')).people[0];
    expect(carla?.offered).toEqual([]);
    expect(carla?.claimed).toEqual([
      expect.objectContaining({ number: 10, status: 'Todo', claimedAt: expect.any(String) }),
    ]);
    // Assigned on GitHub stays apart.
    expect(carla?.theirs.map((i) => i.number)).toEqual([13]);
    expect(await carlaSees()).toEqual([10, 13]);
    expect(await today('Carla')).toEqual([
      [10, 'you claimed it'],
      [13, 'In progress, no PR, quiet for 7 days'],
    ]);

    // Taken from Dana's offers, and from what a planner can offer.
    const pm = await get('pm');
    expect(offered(pm, 'dana')).toEqual([]);
    expect(claimed(pm, 'carla')).toEqual([10]);
    expect(pm.offerable.map((i) => i.number)).toEqual([15, 11]);
    // Dana, whose page still offers it, is told; Bob, never offered it, is not.
    expect((await send('dana', 'PUT', '/api/contribute/claims/10')).json()).toEqual({
      error: '#10 is claimed already',
    });
    expect((await send('bob', 'PUT', '/api/contribute/claims/10')).json()).toEqual({
      error: '#10 is not offered to you',
    });
    // The Board shows the claim as the assignment, and in Carla's own.
    const board = async (who: string, q = '') =>
      (
        await app.inject({ url: `/api/board?list=Todo${q}`, cookies: { [SESSION_COOKIE]: cookies[who] as string } })
      ).json() as { items: { number: number; assignees: string[] }[] };
    expect((await board('pm')).items.find((i) => i.number === 10)?.assignees).toEqual(['Carla']);
    expect((await board('carla', '&mine=1')).items.map((i) => i.number)).toEqual([10]);
    // A withdrawn offer leaves the claim: Release ends it.
    expect((await send('pm', 'DELETE', '/api/contribute/offers/10/Carla')).statusCode).toBe(204);
    expect(claimed(await get('pm'), 'carla')).toEqual([10]);
    expect((await send('pm', 'PUT', '/api/contribute/offers/10/Dana')).json()).toEqual({
      error: '#10 is claimed already',
    });
    // Two at once: the first wins.
    expect(await claimIssue(db, 10, 'Dana')).toBe('taken');

    // Let go: offered again, to Dana alone now that Carla's offer is withdrawn.
    expect((await send('dana', 'DELETE', '/api/contribute/claims/10')).statusCode).toBe(404);
    expect((await send('carla', 'DELETE', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(offered(await get('pm'), 'dana')).toEqual([10]);
    expect(offered(await get('carla'), 'carla')).toEqual([]);
    expect(await today('Carla')).toEqual([[13, 'In progress, no PR, quiet for 7 days']]);

    // A planner releases anyone's.
    expect((await send('dana', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(await carlaSees()).toEqual([13]);
    expect((await send('pm', 'DELETE', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect((await send('pm', 'DELETE', '/api/contribute/claims/10')).json()).toEqual({ error: 'nobody claimed #10' });
    expect(claimed(await get('pm'), 'dana')).toEqual([]);
    const claims = (await recentAccessLog(db)).map((l) => `${l.by} ${l.text}`).filter((l) => !l.includes('offer'));
    expect(claims.slice(0, 4)).toEqual([
      "pm released Dana's claim of #10",
      'Dana claimed #10',
      'Carla let #10 go',
      'Carla claimed #10',
    ]);
  });

  it('keeps a claim through a rule showing them nothing, and lists a claimer known by nothing else', async () => {
    await setAreas(db, 'Carla', ['secret'], 'pm');
    await widgets.refresh();
    expect((await send('carla', 'PUT', '/api/contribute/claims/15')).statusCode).toBe(204);
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/carla',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: {
        exceptions: { prs: { level: 'none', labels: [] }, issues: { level: 'none', labels: [] }, qa: 'none' },
      },
    });
    // Their Areas no longer offer it (it is theirs), and their rule shows nothing: the claim still does.
    expect(await carlaSees()).toEqual([15]);
    expect(claimed(await get('carla'), 'carla')).toEqual([15]);
  });

  it("offers the Todo issues carrying a label of a contributor's Areas, after the picks", async () => {
    await setAreas(db, 'carla', ['good first issue'], 'pm');
    await send('pm', 'PUT', '/api/contribute/offers/15/carla');
    await widgets.refresh();
    const m = await get('carla');
    expect(m.people[0]?.offered.map((i) => [i.number, i.why.from])).toEqual([
      [15, 'planner'],
      [11, 'area'],
    ]);
    expect(await carlaSees()).toEqual([11, 13, 15]);
    // The planner sees the same for them.
    expect(offered(await get('pm'), 'carla')).toEqual([15, 11]);
  });

  it("offers nothing by the Areas of someone who isn't a contributor: they only order their queue", async () => {
    // Bob sees only his own issues, as a contributor does.
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/bob',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: {
        exceptions: { prs: { level: 'mine', labels: [] }, issues: { level: 'mine', labels: [] }, qa: 'none' },
      },
    });
    await setAreas(db, 'bob', ['secret'], 'pm');
    await widgets.refresh();
    expect(offered(await get('bob'), 'bob')).toEqual([]);
    expect((await widgets.view({ login: 'bob', roles: ['dev'] })).snap.board.map((b) => b.number)).toEqual([12]);
    expect((await send('bob', 'PUT', '/api/contribute/claims/15')).statusCode).toBe(404);
  });

  it('lets a dev claim an open issue of their Areas once the team offers them, among what their access shows', async () => {
    const bobToday = async () =>
      ((await widgets.get('today', { login: 'bob', roles: ['dev'] })) as unknown as TodayModel).groups
        .flatMap((g) => g.items)
        .filter((i) => i.kind === 'issue')
        .map((i) => [i.issue?.number, i.reason]);
    await setAreas(db, 'bob', ['good first issue', 'secret'], 'pm');
    await widgets.refresh();
    // The switch off: their Areas only order their queue.
    expect(await bobToday()).toEqual([[12, 'todo']]);
    expect((await send('bob', 'PUT', '/api/contribute/claims/11')).json()).toEqual({
      error: '#11 is not offered to you',
    });

    await setDevOffers(db, true, 'pm');
    await widgets.refresh();
    // His own Todo first, then the open ones of his Areas; #12, assigned to him, is his own.
    expect(await bobToday()).toEqual([
      [12, 'todo'],
      [11, 'area-open'],
      [15, 'area-open'],
    ]);
    // Contribute offers him nothing: the switch is Today's, a contributor's offers stay theirs.
    expect(offered(await get('bob'), 'bob')).toEqual([]);
    expect((await send('bob', 'PUT', '/api/contribute/claims/11')).statusCode).toBe(204);
    expect(await bobToday()).toEqual([
      [11, 'claimed'],
      [12, 'todo'],
      [15, 'area-open'],
    ]);
    // Taken: Carla, whose Areas would offer it, is told.
    await setAreas(db, 'Carla', ['good first issue'], 'pm');
    await widgets.refresh();
    expect((await send('carla', 'PUT', '/api/contribute/claims/11')).json()).toEqual({
      error: '#11 is claimed already',
    });

    // His access narrowed to his own: #15 is offered no more, nor claimed.
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/bob',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: {
        exceptions: { prs: { level: 'mine', labels: [] }, issues: { level: 'mine', labels: [] }, qa: 'none' },
      },
    });
    await widgets.refresh();
    expect(await bobToday()).toEqual([
      [11, 'claimed'],
      [12, 'todo'],
    ]);
    expect((await send('bob', 'PUT', '/api/contribute/claims/15')).statusCode).toBe(404);
    expect((await recentLog(db)).map((l) => `${l.by} ${l.text}`)).toContain(
      'pm offered devs the open issues of their assigned labels and epics',
    );
  });

  it("lets a dev, a maintainer or a contributor claim an epic's free issue in Todo or In progress, among what they see", async () => {
    for (const i of [
      issue(40, { type: 'Epic' }),
      issue(41, { parent: 40 }),
      issue(42, { parent: 40, status: 'In progress' }),
      issue(43, { parent: 40, status: 'Triage' }),
      issue(44, { parent: 40, assignees: ['pm'] }),
    ])
      await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
    cookies.quinn = await createSession(db, { id: 9, login: 'quinn', name: null, avatarUrl: null }, NOW, ['qa']);
    await widgets.refresh();
    // His rule shows him only his own: the epic's issues aren't his to see, nor to claim.
    expect((await send('bob', 'PUT', '/api/contribute/claims/41')).statusCode).toBe(404);
    await setAccessRule(db, { role: 'dev' }, EVERYTHING, 'pm');
    await widgets.refresh();
    // Neither offered to him nor in his areas: under an epic, his to take.
    expect((await send('bob', 'PUT', '/api/contribute/claims/41')).statusCode).toBe(204);
    expect(claimed(await get('pm'), 'bob')).toEqual([41]);
    // Triage isn't ready to take; #44 is pm's.
    expect((await send('bob', 'PUT', '/api/contribute/claims/43')).statusCode).toBe(404);
    expect((await send('bob', 'PUT', '/api/contribute/claims/44')).json()).toEqual({
      error: '#44 is not offered to you',
    });
    // A QA has no claim of their own.
    expect((await send('quinn', 'PUT', '/api/contribute/claims/42')).statusCode).toBe(404);
    // The same for a contributor.
    expect((await send('carla', 'PUT', '/api/contribute/claims/42')).statusCode).toBe(404);
    await setAccessRule(db, { role: 'contributor' }, EVERYTHING, 'pm');
    await widgets.refresh();
    expect((await send('carla', 'PUT', '/api/contribute/claims/42')).statusCode).toBe(204);
    // Taken: the next is told so.
    expect((await send('dana', 'PUT', '/api/contribute/claims/41')).json()).toEqual({
      error: '#41 is claimed already',
    });
  });

  it("keeps the offers of a contributor's Areas under exceptions showing them nothing", async () => {
    await setAreas(db, 'Carla', ['secret'], 'pm');
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/carla',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: {
        exceptions: { prs: { level: 'none', labels: [] }, issues: { level: 'none', labels: [] }, qa: 'none' },
      },
    });
    await widgets.refresh();
    expect(offered(await get('carla'), 'carla')).toEqual([15]);
    expect(await carlaSees()).toEqual([15]);
  });

  it('lists their open PRs, and only theirs', async () => {
    for (const n of [
      { ...pr(60, { rollup: 'SUCCESS' }), author: { login: 'Carla' } },
      { ...pr(61, { rollup: 'SUCCESS' }), author: { login: 'bob' } },
    ])
      await db.transaction((tx) => storePrNode(tx, REPO.id, n, NOW.toISOString()));
    await recomputePrStates(db, REPO.id, []);
    await widgets.refresh();
    expect((await get('carla')).people[0]?.prs.map((p) => [p.number, p.author])).toEqual([[60, 'Carla']]);
    expect((await get('pm')).people.find((p) => p.login === 'Dana')?.prs).toEqual([]);
  });

  it('links a claimed or assigned issue to the PRs referring to it (Refs #n), as to those closing it', async () => {
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    await send('carla', 'PUT', '/api/contribute/claims/10');
    for (const n of [
      // Refs: GitHub links no closing issue.
      { ...pr(62, { rollup: 'SUCCESS' }), author: { login: 'Carla' }, body: 'Refs #10\n\n## What it is for' },
      { ...pr(63, { rollup: 'SUCCESS' }), author: { login: 'Carla' }, body: 'Refs #13' },
      {
        ...pr(64, { rollup: 'SUCCESS' }),
        author: { login: 'bob' },
        closingIssuesReferences: { nodes: [{ number: 13 }] },
      },
    ])
      await db.transaction((tx) => storePrNode(tx, REPO.id, n, NOW.toISOString()));
    await recomputePrStates(db, REPO.id, []);
    await widgets.refresh();
    // Bob's PR as their access shows it: not to Carla, whose rule shows her own PRs.
    for (const [who, on13] of [
      ['carla', [63]],
      ['pm', [63, 64]],
    ] as const) {
      const carla = (await get(who)).people.find((p) => p.login === 'Carla');
      expect(carla?.claimed.map((i) => [i.number, i.prs.map((p) => p.number)])).toEqual([[10, [62]]]);
      expect(carla?.theirs.map((i) => [i.number, i.prs.map((p) => p.number)])).toEqual([[13, on13]]);
    }
    // In progress with a PR: no longer "no PR".
    expect(await today('Carla')).toContainEqual([13, expect.not.stringContaining('no PR')]);
  });

  it("explains a contributor's own PRs, and folds the guide once one of theirs merged", async () => {
    await db.transaction((tx) =>
      storePrNode(tx, REPO.id, { ...pr(60, { rollup: 'FAILURE' }), author: { login: 'Carla' } }, NOW.toISOString()),
    );
    await recomputePrStates(db, REPO.id, []);
    await widgets.refresh();
    const yours = (await get('carla')).yours;
    expect(yours?.prs.map((p) => [p.pr.number, p.group, p.status.lead])).toEqual([
      [60, 'you', 'Checks failed: push a fix'],
    ]);
    expect(yours?.merged).toBe(false);
    // A planner sees everyone's lists, not their own explained.
    expect((await get('pm')).yours).toBeNull();

    await db.transaction((tx) =>
      storePrNode(
        tx,
        REPO.id,
        { ...pr(59), state: 'MERGED' as const, mergedAt: NOW.toISOString(), author: { login: 'carla' } },
        NOW.toISOString(),
      ),
    );
    expect((await get('carla')).yours?.merged).toBe(true);
  });

  it('offers nothing by the Focus, which holds for everyone', async () => {
    const f = {
      items: [{ label: 'secret' }],
      follow: false,
      only: true,
      endsAt: '2099-01-01T00:00:00.000Z',
      untilMilestone: null,
    };
    await setFocus(db, f, 'pm', 'secret');
    await widgets.refresh();
    expect(offered(await get('carla'), 'carla')).toEqual([]);
    expect(await carlaSees()).toEqual([13]);
  });

  it('refuses an offer of a taken, epic or closed issue, a claim of what is not offered, and anyone but a planner', async () => {
    expect((await send('pm', 'PUT', '/api/contribute/offers/12/carla')).json()).toEqual({
      error: '#12 is assigned already',
    });
    expect((await send('pm', 'PUT', '/api/contribute/offers/14/carla')).statusCode).toBe(409);
    expect((await send('pm', 'PUT', '/api/contribute/offers/99/carla')).statusCode).toBe(409);
    expect((await send('pm', 'PUT', '/api/contribute/offers/10/-carla')).statusCode).toBe(400);
    expect((await send('pm', 'PUT', '/api/contribute/offers/x/carla')).statusCode).toBe(400);
    expect((await send('bob', 'PUT', '/api/contribute/offers/10/carla')).statusCode).toBe(403);
    expect((await send('carla', 'PUT', '/api/contribute/offers/10/carla')).statusCode).toBe(403);
    expect((await send('pm', 'PUT', '/api/contribute/offers/10/carla', 'https://evil.test')).statusCode).toBe(403);
    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).json()).toEqual({
      error: '#10 is not offered to you',
    });
    expect(await carlaSees()).toEqual([13]);
  });

  it("shows a contributor only their own offers, and takes no claim of someone else's", async () => {
    await send('pm', 'PUT', '/api/contribute/offers/11/dana');
    expect(offered(await get('carla'), 'carla')).toEqual([]);
    expect((await get('carla')).people.map((p) => p.login)).toEqual(['Carla']);
    expect(await carlaSees()).toEqual([13]);
    expect((await send('carla', 'PUT', '/api/contribute/claims/11')).statusCode).toBe(404);
    // Bob, on the same rule with nothing offered, doesn't share a view with whoever has an offer.
    await send('pm', 'PUT', '/api/contribute/offers/10/carla');
    const contributor = { prs: { level: 'mine', labels: [] }, issues: { level: 'none', labels: [] }, qa: 'none' };
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/bob',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: { exceptions: contributor },
    });
    await app.inject({
      method: 'PUT',
      url: '/api/access/people/carla',
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies.pm as string },
      payload: { exceptions: contributor },
    });
    expect((await widgets.view({ login: 'bob', roles: ['dev'] })).snap.board.map((b) => b.number)).toEqual([]);
    expect(await carlaSees()).toEqual([10]);
  });

  it('answers a read token too', async () => {
    const made = await createApiToken(db, CARLA.id, 'scripts', NOW);
    const r = await app.inject({ url: '/api/contribute', headers: { authorization: `Bearer ${made?.token}` } });
    expect(r.statusCode).toBe(200);
    expect((r.json() as ContributeModel).people[0]?.login).toBe('Carla');
  });

  it('forgets the offer and claim of an issue assigned on GitHub: unassigned again, it is not offered again', async () => {
    await send('pm', 'PUT', '/api/contribute/offers/10/carla');
    await send('carla', 'PUT', '/api/contribute/claims/10');
    await storeIssueNode(db, REPO.id, issue(10, { assignees: ['bob'] }), 'Aurora Team Planning');
    await widgets.refresh();
    await storeIssueNode(db, REPO.id, issue(10), 'Aurora Team Planning');
    await widgets.refresh();
    expect(offered(await get('carla'), 'carla')).toEqual([]);
    expect((await get('pm')).people.map((p) => [p.login, p.offered])).toEqual([
      ['Carla', []],
      ['Dana', []],
    ]);
    expect(claimed(await get('pm'), 'carla')).toEqual([]);
    expect((await send('carla', 'DELETE', '/api/contribute/claims/10')).statusCode).toBe(404);
  });

  it('drops an offer once someone is assigned: to them it is theirs', async () => {
    await send('pm', 'PUT', '/api/contribute/offers/10/carla');
    await storeIssueNode(db, REPO.id, issue(10, { assignees: ['Carla'] }), 'Aurora Team Planning');
    await widgets.refresh();
    const m = await get('carla');
    expect(m.people[0]?.offered).toEqual([]);
    expect(m.people[0]?.theirs.map((i) => i.number)).toEqual([10, 13]);
  });
});

// Start work from the Hub (C3, src/work/starts.ts): one of your PCs whose desktop app asks for
// requests starts a task on an issue you may take; once it started, the Hub claims it for you.
describe('starting work on a PC', () => {
  const tokenOf = async (user: typeof CARLA) =>
    (await createApiToken(db, user.id, 'desk', NOW, 'report'))?.token as string;
  const tray = (token: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  const ask = (who: string, payload: object, origin = ORIGIN) =>
    app.inject({
      method: 'POST',
      url: '/api/work/starts',
      headers: { origin },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
      payload,
    });
  const mine = async (who: string) =>
    (await app.inject({ url: '/api/work/starts', cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json() as {
      pcs: string[];
      starts: {
        id: string;
        number: number;
        machine: string;
        state: string;
        agent?: string;
        claim?: string;
        name: string;
      }[];
    };

  it('names the task as the Viewer does, ending in the issue, and fixes a bug', () => {
    expect(taskName('Fog in busy regions: the far plane flickers!', 901)).toBe('fog-in-busy-regions-the-far-plane-901');
    expect(taskName('Écran noir', 7)).toBe('ecran-noir-7');
    expect(taskName('???', 3)).toBe('issue-3');
    expect(taskKind('Bug', [])).toBe('fix');
    expect(taskKind(null, ['bug'])).toBe('fix');
    expect(taskKind('Feature', ['area:ui'])).toBe('feat');
  });

  it('asks a PC whose app asks for requests, then claims the issue once it started there', async () => {
    const carla = await tokenOf(CARLA);
    // No PC asking: nothing to start on.
    expect((await ask('carla', { number: 10, machine: 'desk' })).statusCode).toBe(409);
    expect((await tray(carla, 'GET', '/api/work/starts/next?machine=desk')).json()).toEqual({ starts: [] });
    expect((await mine('carla')).pcs).toEqual(['desk']);
    expect((await mine('bob')).pcs).toEqual([]);
    // Not one they may take yet.
    expect((await ask('carla', { number: 10, machine: 'desk' })).json()).toEqual({
      error: '#10 is not offered to you',
    });
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    // From the Hub's page only, signed in.
    expect((await ask('carla', { number: 10, machine: 'desk' }, 'https://evil.example')).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/work/starts',
          headers: { origin: ORIGIN, authorization: `Bearer ${carla}` },
          payload: { number: 10, machine: 'desk' },
        })
      ).statusCode,
    ).toBeOneOf([401, 403]);
    const asked = await ask('carla', { number: 10, machine: 'desk' });
    expect(asked.statusCode).toBe(202);
    expect(asked.json()).toMatchObject({
      number: 10,
      name: 'issue-10-10',
      kind: 'feat',
      state: 'asked',
      machine: 'desk',
    });
    // Twice: the same request.
    expect((await ask('carla', { number: 10, machine: 'desk' })).json().id).toBe(asked.json().id);
    // The PC gets it, nobody else's.
    const next = (await tray(carla, 'GET', '/api/work/starts/next?machine=desk')).json().starts;
    expect(next).toEqual([
      {
        id: asked.json().id,
        number: 10,
        title: 'Issue 10',
        url: 'https://github.com/x/issues/10',
        name: 'issue-10-10',
        kind: 'feat',
      },
    ]);
    expect((await tray(await tokenOf(BOB), 'GET', '/api/work/starts/next?machine=desk')).json()).toEqual({
      starts: [],
    });
    expect((await tray(carla, 'GET', '/api/work/starts/next?machine=other')).json()).toEqual({ starts: [] });
    // Its answer, from that PC only, once.
    const id = asked.json().id as string;
    expect(
      (await tray(carla, 'PUT', `/api/work/starts/${id}`, { machine: 'other', state: 'started' })).statusCode,
    ).toBe(404);
    expect(
      (
        await tray(carla, 'PUT', `/api/work/starts/${id}`, {
          machine: 'desk',
          state: 'started',
          agent: 'a1f0df6b',
          opened: 'terminal',
        })
      ).statusCode,
    ).toBe(204);
    expect((await tray(carla, 'PUT', `/api/work/starts/${id}`, { machine: 'desk', state: 'failed' })).statusCode).toBe(
      404,
    );
    expect((await mine('carla')).starts[0]).toMatchObject({
      number: 10,
      state: 'started',
      agent: 'a1f0df6b',
      opened: 'terminal',
    });
    // Claimed for them, as Claim does.
    expect(claimed(await get('carla'), 'carla')).toEqual([10]);
    expect((await tray(carla, 'GET', '/api/work/starts/next?machine=desk')).json()).toEqual({ starts: [] });
  });

  it('claims a Claude Desktop start only once its prompt is sent, and offers it no more meanwhile', async () => {
    const carla = await tokenOf(CARLA);
    await tray(carla, 'GET', '/api/work/starts/next?machine=desk');
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    const id = (await ask('carla', { number: 10, machine: 'desk' })).json().id as string;
    const put = (payload: object) => tray(carla, 'PUT', `/api/work/starts/${id}`, { machine: 'desk', ...payload });
    // Only Claude Desktop waits for its prompt.
    expect((await put({ state: 'opened', opened: 'terminal' })).statusCode).toBe(400);
    expect((await put({ state: 'opened', opened: 'desktop' })).statusCode).toBe(204);
    // The same answer twice is taken; a refusal after it is not.
    expect((await put({ state: 'opened', opened: 'desktop' })).statusCode).toBe(204);
    expect((await put({ state: 'refused' })).statusCode).toBe(404);
    expect((await mine('carla')).starts[0]).toMatchObject({ state: 'opened', opened: 'desktop' });
    expect(claimed(await get('carla'), 'carla')).toEqual([]);
    expect((await tray(carla, 'GET', '/api/work/starts/next?machine=desk')).json()).toEqual({ starts: [] });
    // Asked again meanwhile: that same request, not a second one.
    expect((await ask('carla', { number: 10, machine: 'desk' })).json().id).toBe(id);
    // The prompt sent: started, and claimed.
    expect((await put({ state: 'started', opened: 'desktop' })).statusCode).toBe(204);
    expect((await mine('carla')).starts[0]).toMatchObject({ state: 'started', opened: 'desktop' });
    expect(claimed(await get('carla'), 'carla')).toEqual([10]);
    expect((await put({ state: 'failed' })).statusCode).toBe(404);
  });

  it("lets nobody else settle a person's request, a token neither ask nor read, and five wait at most", async () => {
    const carla = await tokenOf(CARLA);
    const bob = await tokenOf(BOB);
    await tray(carla, 'GET', '/api/work/starts/next?machine=desk');
    await tray(bob, 'GET', '/api/work/starts/next?machine=desk');
    const asked = await ask('carla', { number: 13, machine: 'desk' });
    // Bob's token, his PC of the same name: not Carla's request.
    expect(
      (await tray(bob, 'PUT', `/api/work/starts/${asked.json().id}`, { machine: 'desk', state: 'started' })).statusCode,
    ).toBe(404);
    expect((await mine('carla')).starts[0]?.state).toBe('asked');
    // A report token reads and asks nothing of the page's.
    expect((await tray(carla, 'GET', '/api/work/starts')).statusCode).toBeOneOf([401, 403]);
    expect((await mine('bob')).starts).toEqual([]);
    // Five waiting at most.
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    await send('pm', 'PUT', '/api/contribute/offers/11/Carla');
    await send('pm', 'PUT', '/api/contribute/offers/15/Carla');
    await tray(carla, 'GET', '/api/work/starts/next?machine=laptop');
    for (const [n, pc] of [
      [10, 'desk'],
      [11, 'desk'],
      [15, 'desk'],
      [13, 'laptop'],
    ] as const)
      expect((await ask('carla', { number: n, machine: pc })).statusCode).toBe(202);
    expect((await ask('carla', { number: 10, machine: 'laptop' })).statusCode).toBe(429);
    // A long reason is cut, not refused.
    const id = (await mine('carla')).starts.find((s) => s.number === 13 && s.machine === 'laptop')?.id;
    expect(
      (
        await tray(carla, 'PUT', `/api/work/starts/${id}`, {
          machine: 'laptop',
          state: 'failed',
          error: 'x'.repeat(2000),
        })
      ).statusCode,
    ).toBe(204);
  });

  it('starts on an issue already theirs without claiming it, and claims nothing when refused or taken meanwhile', async () => {
    const carla = await tokenOf(CARLA);
    await tray(carla, 'GET', '/api/work/starts/next?machine=desk');
    // Assigned to them on GitHub: theirs already.
    const own = await ask('carla', { number: 13, machine: 'desk' });
    expect(own.statusCode).toBe(202);
    await tray(carla, 'PUT', `/api/work/starts/${own.json().id}`, { machine: 'desk', state: 'started' });
    expect(claimed(await get('carla'), 'carla')).toEqual([]);
    // An epic is no work item.
    expect((await ask('carla', { number: 14, machine: 'desk' })).statusCode).toBe(404);
    // Refused on the PC: nothing claimed, the reason kept.
    await send('pm', 'PUT', '/api/contribute/offers/11/Carla');
    await send('pm', 'PUT', '/api/contribute/offers/11/Dana');
    const no = await ask('carla', { number: 11, machine: 'desk' });
    await tray(carla, 'PUT', `/api/work/starts/${no.json().id}`, { machine: 'desk', state: 'refused' });
    expect(claimed(await get('carla'), 'carla')).toEqual([]);
    // Dana claims it while Carla's PC starts: said, not fought.
    const again = await ask('carla', { number: 11, machine: 'desk' });
    expect((await send('dana', 'PUT', '/api/contribute/claims/11')).statusCode).toBe(204);
    await tray(carla, 'PUT', `/api/work/starts/${again.json().id}`, { machine: 'desk', state: 'started' });
    expect((await mine('carla')).starts[0]).toMatchObject({
      number: 11,
      state: 'started',
      claim: '#11 is claimed already',
    });
    expect(claimed(await get('dana'), 'dana')).toEqual([11]);
    // A failure's words, one line.
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    const bad = await ask('carla', { number: 10, machine: 'desk' });
    await tray(carla, 'PUT', `/api/work/starts/${bad.json().id}`, {
      machine: 'desk',
      state: 'failed',
      error: 'new-task.ps1:\nThe folder exists\u001b[0m',
    });
    expect((await mine('carla')).starts[0]).toMatchObject({
      state: 'failed',
      error: 'new-task.ps1: The folder exists [0m',
    });
  });
});

describe('the start requests store', () => {
  it("keeps each person's PCs and requests apart, and forgets them after the hour", async () => {
    const { StartStore, START_FRESH_MS, START_WINDOW_MS } = await import('../../src/work/starts.js');
    const s = new StartStore();
    s.forPc(1, 'desk', 0);
    s.forPc(12, 'desk', 0);
    s.forPc(12, 'laptop', 0);
    expect(s.pcs(1, 0)).toEqual(['desk']);
    expect(s.pcs(12, 0)).toEqual(['desk', 'laptop']);
    expect(s.pcs(1, START_FRESH_MS + 1)).toEqual([]);
    const order = { number: 5, title: 'Five', url: 'u', name: 'five-5', kind: 'feat' as const };
    const a = s.ask(1, 'desk', order, 0);
    expect(s.forPc(12, 'desk', 0)).toEqual([]);
    expect(s.forPc(1, 'desk', 0).map((o) => o.id)).toEqual([a?.id]);
    expect(s.of(1, START_WINDOW_MS - 1)).toHaveLength(1);
    expect(s.of(1, START_WINDOW_MS + 1)).toEqual([]);
  });
});
