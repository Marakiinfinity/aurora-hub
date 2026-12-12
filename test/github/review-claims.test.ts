// Review claims from the PR panel (#101, PR 11a), through the write path to a
// GitHub the test plays: a reviewer claims someone else's PR, the App assigns
// them, the claim shows at once; released, they are taken off it. Two claims
// at once leave the earlier one; what is refused, and what the panel is told.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { githubWrites, pullRequests } from '../../src/db/schema.js';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';
import { processWrite } from '../../src/github/write-queue.js';
import type { BoardItem, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const PEOPLE = {
  maya: { id: 1, login: 'maya', roles: ['dev'] },
  tom: { id: 2, login: 'tom', roles: ['maintainer'] },
  cleo: { id: 3, login: 'cleo', roles: ['contributor'] },
  // A planner alone: sees every PR, offered no reviews.
  pam: { id: 4, login: 'pam', roles: ['planner'] },
} as const;
type Who = keyof typeof PEOPLE;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/** An open PR as GitHub reads it, with what its claims need: its assignees and when each was assigned. */
function claimed(n: number, author: string, assignees: [string, number][] = [], extra: Partial<GqlPullRequest> = {}) {
  return {
    ...pr(n),
    author: { login: author },
    assignees: { nodes: assignees.map(([login]) => ({ login })) },
    assignedEvents: { nodes: assignees.map(([login, h]) => ({ createdAt: hoursAgo(h), assignee: { login } })) },
    claimComments: { nodes: [] },
    claimReviews: { nodes: [] },
    claimCommits: { nodes: [] },
    ...extra,
  } as GqlPullRequest;
}

/** GitHub as the test plays it: each PR's assignees. */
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
  assignees = new Map<number, string[]>();
  /** GitHub leaves the next one off without an error. */
  drops = false;
  async assign(n: number, login: string): Promise<RestIssue> {
    this.calls.push(`assign #${n} ${login}`);
    if (!this.drops) this.assignees.set(n, [...(this.assignees.get(n) ?? []), login]);
    return this.issue(n);
  }
  async unassign(n: number, login: string): Promise<RestIssue> {
    this.calls.push(`unassign #${n} ${login}`);
    this.assignees.set(
      n,
      (this.assignees.get(n) ?? []).filter((a) => a !== login),
    );
    return this.issue(n);
  }
  private issue(n: number): RestIssue {
    return {
      id: n,
      node_id: `PR_${n}`,
      number: n,
      title: `PR ${n}`,
      html_url: `https://github.com/x/pull/${n}`,
      state: 'open',
      user: { login: 'alice', type: 'User' },
      assignees: (this.assignees.get(n) ?? []).map((login) => ({ login })),
      labels: [],
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    };
  }
  async canAssign(): Promise<boolean> {
    throw new Error('not in these tests');
  }
  async comment(): Promise<string> {
    throw new Error('not in these tests');
  }
  async findComment(): Promise<string | null> {
    throw new Error('not in these tests');
  }
  async closeIssue() {
    throw new Error('not in these tests');
  }
  async reopenIssue() {
    throw new Error('not in these tests');
  }
  async boardItem(): Promise<BoardItem | null> {
    throw new Error('not in these tests');
  }
  async setStatus() {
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
let woken: number;
const cookies: Partial<Record<Who, string>> = {};

async function build(claims = true) {
  if (app) {
    widgets.stop();
    await app.close();
  }
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  const roles = (login: string) => [...(Object.values(PEOPLE).find((p) => p.login === login)?.roles ?? ['dev'])];
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    writes: { claims, issues: false, status: false, queued: () => woken++ },
    teamMembers: async () => Object.values(PEOPLE).map((p) => ({ login: p.login, roles: [...p.roles] })),
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ({ ...PEOPLE.maya, name: null, avatarUrl: null }) },
      isMember: async (login) => ({ state: 'active', roles: roles(login) }),
    },
  });
  await widgets.refresh();
}

async function store(...nodes: GqlPullRequest[]) {
  for (const n of nodes) await db.transaction((tx) => storePrNode(tx, REPO.id, n, new Date().toISOString()));
  await recomputePrStates(db, REPO.id, []);
  // As a sync does: the snapshot read again.
  if (widgets) await widgets.refresh();
}

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  // The devs see every PR, as a planner can set the role.
  await setAccessRule(db, { role: 'dev' }, EVERYTHING, 'pm');
  // #50 nobody's; #51 tom's claim; #52 maya's own.
  await store(claimed(50, 'alice'), claimed(51, 'alice', [['tom', 5]]), claimed(52, 'maya'));
  gh = new FakeGitHub();
  gh.assignees.set(51, ['tom']);
  woken = 0;
  for (const [who, p] of Object.entries(PEOPLE))
    cookies[who as Who] = await createSession(
      db,
      { id: p.id, login: p.login, name: null, avatarUrl: null },
      new Date(),
      [...p.roles],
    );
  await build();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
  // The next test builds its own: none of these is refreshed on its database.
  widgets = undefined as unknown as WidgetService;
  app = undefined as unknown as FastifyInstance;
});

const detail = async (who: Who, n: number) =>
  (await app.inject({ url: `/api/prs/${n}`, cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json();
const post = (who: Who, path: string, origin = ORIGIN) =>
  app.inject({
    method: 'POST',
    url: path,
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    headers: { origin },
  });
const work = () => processWrite(db, gh, REPO.id);
const rows = async () => (await db.select().from(githubWrites)).map((w) => [w.kind, w.number, w.login, w.state]);
const claimOf = async (n: number) =>
  (await db.select({ c: pullRequests.reviewClaim }).from(pullRequests).where(eq(pullRequests.number, n)))[0]?.c;

describe('a review claim', () => {
  it('is read from the PR: its claims, who may claim and why not', async () => {
    expect((await detail('maya', 50)).claim).toEqual({
      claims: [],
      hold: null,
      mine: false,
      refusal: null,
      posting: 'on',
      pending: null,
    });
    expect((await detail('maya', 51)).claim).toMatchObject({
      claims: [{ login: 'tom', stale: false }],
      refusal: 'claimed by tom; ask them before taking it',
    });
    expect((await detail('maya', 52)).claim.refusal).toBe('it is your own PR');
    // A read without the claims' fields (merged history, an older recording) leaves them as stored.
    await store(pr(51));
    expect((await claimOf(51))?.claims.map((c) => c.login)).toEqual(['tom']);
    expect((await detail('pam', 50)).claim.posting).toBe('role');
  });

  it('assigns its reviewer on GitHub, shows at once, and takes them off once released', async () => {
    const res = await post('maya', '/api/prs/50/review/claim');
    expect(res.statusCode).toBe(202);
    expect(woken).toBe(1);
    expect((await detail('maya', 50)).claim.pending).toBe('claim');
    expect(await work()).toMatchObject({ kind: 'review-claim', state: 'done' });
    expect(gh.calls).toEqual(['assign #50 maya']);
    expect((await claimOf(50))?.claims.map((c) => c.login)).toEqual(['maya']);
    expect((await detail('maya', 50)).claim).toMatchObject({ mine: true, pending: null, refusal: null });
    // Tom sees it taken.
    expect((await detail('tom', 50)).claim.refusal).toBe('claimed by maya; ask them before taking it');

    expect((await post('maya', '/api/prs/50/review/release')).statusCode).toBe(202);
    expect(await work()).toMatchObject({ kind: 'review-release', state: 'done' });
    expect(gh.calls).toEqual(['assign #50 maya', 'unassign #50 maya']);
    expect((await claimOf(50))?.claims).toEqual([]);
  });

  it('fails, with no claim kept, when GitHub leaves the reviewer off', async () => {
    await post('maya', '/api/prs/50/review/claim');
    gh.drops = true;
    expect(await work()).toMatchObject({ kind: 'review-claim', state: 'failed' });
    expect((await claimOf(50))?.claims).toEqual([]);
    expect((await db.select().from(githubWrites))[0]?.error).toMatch(/^GitHub didn't assign them/);
  });

  it('two at once: the earlier stays, the later backs off', async () => {
    await post('maya', '/api/prs/50/review/claim');
    // Tom claimed it on GitHub a moment before the Hub sent maya's.
    gh.assignees.set(50, ['tom']);
    expect(await work()).toMatchObject({ kind: 'review-claim', state: 'skipped' });
    expect(gh.calls).toEqual(['assign #50 maya', 'unassign #50 maya']);
    expect((await db.select().from(githubWrites))[0]?.error).toBe('claimed by tom first');
  });

  it("is refused on another's claim, a held re-review, one's own PR, and checked again before it is sent", async () => {
    expect((await post('maya', '/api/prs/51/review/claim')).json().error).toBe(
      'claimed by tom; ask them before taking it',
    );
    expect((await post('maya', '/api/prs/52/review/claim')).statusCode).toBe(409);
    // A re-review held for tom: alice answered his review an hour ago.
    await store(
      claimed(53, 'alice', [], {
        claimComments: {
          nodes: [
            {
              author: { login: 'tom' },
              authorAssociation: 'MEMBER',
              createdAt: hoursAgo(30),
              body: '## Changes requested',
            },
            { author: { login: 'alice' }, authorAssociation: 'CONTRIBUTOR', createdAt: hoursAgo(1), body: 'Done.' },
          ],
        },
      }),
    );
    expect((await post('maya', '/api/prs/53/review/claim')).json().error).toMatch(
      /^re-review for tom, open to anyone in 47 h$/,
    );
    expect((await post('tom', '/api/prs/53/review/claim')).statusCode).toBe(202);

    // Queued, then tom claimed it on GitHub before it went: cancelled, never sent.
    await post('maya', '/api/prs/50/review/claim');
    await store(claimed(50, 'alice', [['tom', 0.1]]));
    await work();
    const out = await work();
    expect(out).toMatchObject({ kind: 'review-claim', state: 'cancelled' });
    expect(gh.calls).not.toContain('assign #50 maya');
  });

  it('is the page’s, a reviewer’s, and needs the switch', async () => {
    expect((await post('maya', '/api/prs/50/review/claim', 'https://elsewhere.test')).statusCode).toBe(403);
    expect((await post('cleo', '/api/prs/50/review/claim')).statusCode).toBe(404);
    expect((await post('pam', '/api/prs/50/review/claim')).json()).toMatchObject({ code: 'role' });
    expect((await post('maya', '/api/prs/50/review/release')).statusCode).toBe(409);
    expect((await post('maya', '/api/prs/999/review/claim')).statusCode).toBe(404);
    await build(false);
    expect((await detail('maya', 50)).claim.posting).toBe('off');
    expect((await post('maya', '/api/prs/50/review/claim')).json()).toMatchObject({ code: 'off' });
    expect(await rows()).toEqual([]);
  });
});

// Review on my PC (src/work/starts.ts): one of their PCs whose desktop app takes reviews is asked
// to start Claude on the review; once it says Claude started, the Hub claims the review as Claim does.
describe('a review started on a PC', () => {
  const tokenOf = async (who: Who) =>
    (await createApiToken(db, PEOPLE[who].id, 'desk', new Date(), 'report'))?.token as string;
  const tray = (token: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  const start = (who: Who, n: number, machine: unknown = 'desk', origin = ORIGIN) =>
    app.inject({
      method: 'POST',
      url: `/api/prs/${n}/review/start`,
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
      headers: { origin },
      payload: { machine },
    });
  const mine = async (who: Who) =>
    (await app.inject({ url: '/api/work/starts', cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json() as {
      pcs: string[];
      reviewPcs: string[];
      starts: { id: string; number: number; state: string; what?: string; claim?: string; name: string }[];
    };

  it('asks a PC that takes reviews, and claims the review once Claude started there', async () => {
    const maya = await tokenOf('maya');
    // An app from before reviews asks without can=review: offered issues only.
    await tray(maya, 'GET', '/api/work/starts/next?machine=old');
    expect(await mine('maya')).toMatchObject({ pcs: ['old'], reviewPcs: [] });
    expect((await start('maya', 50, 'old')).statusCode).toBe(409);
    await tray(maya, 'GET', '/api/work/starts/next?machine=desk&can=review');
    expect(await mine('maya')).toMatchObject({ pcs: ['desk', 'old'], reviewPcs: ['desk'] });

    // From the Hub's page only, on a PC of theirs.
    expect((await start('maya', 50, 'desk', 'https://elsewhere.test')).statusCode).toBe(403);
    expect((await start('maya', 50, '')).statusCode).toBe(400);
    const asked = await start('maya', 50);
    expect(asked.statusCode).toBe(202);
    expect(asked.json()).toMatchObject({
      number: 50,
      name: 'review-50',
      kind: 'chore',
      what: 'review',
      state: 'asked',
    });
    // Asked again: the same request.
    expect((await start('maya', 50)).json().id).toBe(asked.json().id);
    // Nothing claimed before the PC says it started.
    expect(await rows()).toEqual([]);

    const next = (await tray(maya, 'GET', '/api/work/starts/next?machine=desk&can=review')).json().starts;
    expect(next).toEqual([
      {
        id: asked.json().id,
        number: 50,
        title: expect.any(String),
        url: expect.stringMatching(/\/pull\/50$/),
        name: 'review-50',
        kind: 'chore',
        what: 'review',
      },
    ]);

    expect(
      (await tray(maya, 'PUT', `/api/work/starts/${asked.json().id}`, { machine: 'desk', state: 'started' }))
        .statusCode,
    ).toBe(204);
    expect(await rows()).toEqual([['review-claim', 50, 'maya', 'queued']]);
    expect(woken).toBe(1);
    expect((await mine('maya')).starts[0]).toMatchObject({ number: 50, what: 'review', state: 'started' });
    expect((await mine('maya')).starts[0]?.claim).toBeUndefined();
    expect(await work()).toMatchObject({ kind: 'review-claim', state: 'done' });
    expect(gh.calls).toEqual(['assign #50 maya']);
  });

  it("is refused as Claim is, claims nothing when refused on the PC, and says another's claim meanwhile", async () => {
    const maya = await tokenOf('maya');
    await tray(maya, 'GET', '/api/work/starts/next?machine=desk&can=review');
    expect((await start('maya', 51)).json().error).toBe('claimed by tom; ask them before taking it');
    expect((await start('maya', 52)).json().error).toBe('it is your own PR');
    expect((await start('maya', 999)).statusCode).toBe(404);
    expect((await start('pam', 50)).json()).toMatchObject({ code: 'role' });

    // Not now, on the PC: nothing claimed.
    const no = (await start('maya', 50)).json();
    await tray(maya, 'PUT', `/api/work/starts/${no.id}`, { machine: 'desk', state: 'refused' });
    expect(await rows()).toEqual([]);

    // Tom claimed it while the dialog waited: said, not fought.
    const again = (await start('maya', 50)).json();
    await store(claimed(50, 'alice', [['tom', 0.1]]));
    await tray(maya, 'PUT', `/api/work/starts/${again.id}`, { machine: 'desk', state: 'started' });
    expect(await rows()).toEqual([]);
    expect((await mine('maya')).starts[0]?.claim).toBe('claimed by tom; ask them before taking it');

    // A Hub that claims no reviews offers none.
    await build(false);
    await tray(maya, 'GET', '/api/work/starts/next?machine=desk&can=review');
    expect(await mine('maya')).toMatchObject({ pcs: ['desk'], reviewPcs: [] });
    expect((await start('maya', 50)).json()).toMatchObject({ code: 'off' });
  });

  it('offers reviews to a dev or a maintainer only, and an app put back fails the reviews waiting', async () => {
    await tray(await tokenOf('pam'), 'GET', '/api/work/starts/next?machine=desk&can=review');
    expect(await mine('pam')).toMatchObject({ pcs: ['desk'], reviewPcs: [] });
    const maya = await tokenOf('maya');
    await tray(maya, 'GET', '/api/work/starts/next?machine=desk&can=review');
    expect((await start('maya', 50)).statusCode).toBe(202);
    // The same PC asks without can=review: the review waiting can't be carried out, and is said so.
    expect((await tray(maya, 'GET', '/api/work/starts/next?machine=desk')).json()).toEqual({ starts: [] });
    expect((await mine('maya')).starts[0]).toMatchObject({ what: 'review', state: 'failed' });
    expect(await mine('maya')).toMatchObject({ reviewPcs: [] });
  });

  it('starts a review already theirs without claiming it again', async () => {
    const tom = await tokenOf('tom');
    await tray(tom, 'GET', '/api/work/starts/next?machine=desk&can=review');
    const asked = (await start('tom', 51)).json();
    await tray(tom, 'PUT', `/api/work/starts/${asked.id}`, { machine: 'desk', state: 'started' });
    expect(await rows()).toEqual([]);
    expect((await mine('tom')).starts[0]?.claim).toBeUndefined();
  });
});

describe('the review queue (PR 11b)', () => {
  it('keeps each PR’s review events from its read, and gives each reviewer their Reviews page', async () => {
    // #54: tom asked for changes, alice pushed since: a re-review, held for tom two days.
    await store(
      claimed(54, 'alice', [], {
        claimComments: {
          nodes: [
            {
              author: { login: 'tom' },
              authorAssociation: 'MEMBER',
              createdAt: hoursAgo(30),
              body: '## Changes requested',
            },
          ],
        },
        claimCommits: { nodes: [{ commit: { committedDate: hoursAgo(2), parents: { totalCount: 1 } } }] },
      }),
    );
    const [row] = await db
      .select({ e: pullRequests.reviewEvents })
      .from(pullRequests)
      .where(eq(pullRequests.number, 54));
    expect(row?.e?.map((x) => [x.kind, x.by])).toEqual([
      ['Changes', 'tom'],
      ['Commit', 'alice'],
    ]);
    const page = async (who: Who) =>
      (await app.inject({ url: '/api/reviews', cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json();
    const maya = await page('maya');
    // #50 new; #51 tom's claim and #54 his held re-review, left out; #52 her own, not listed.
    expect(maya.queue.map((e: { number: number; kind: string }) => [e.number, e.kind])).toEqual([[50, 'new']]);
    expect(maya.leftOut.map((e: { number: number; skipKind: string }) => [e.number, e.skipKind])).toEqual([
      [51, 'Taken'],
      [54, 'Taken'],
    ]);
    // Tom's: his re-review first, then the rest; his own claim on #51 first of all.
    const tom = await page('tom');
    expect(tom.queue.map((e: { number: number }) => e.number)).toEqual([51, 54, 50, 52]);

    // The My PRs page: each one's own, with its review claim.
    const mine = async (who: Who) =>
      (await app.inject({ url: '/api/my-prs', cookies: { [SESSION_COOKIE]: cookies[who] as string } })).json();
    const hers = await mine('maya');
    expect(hers.prs.map((p: { pr: { number: number } }) => p.pr.number)).toEqual([52]);
    expect(hers.prs[0].claims).toEqual([]);
    expect(hers.mergedDays).toBe(30);
    expect((await mine('tom')).prs).toEqual([]);
  });
});
