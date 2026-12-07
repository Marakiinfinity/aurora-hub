// The write path (docs/writes.md, src/github/write-queue.ts) against a
// GitHub that a test plays: a claim queues its assignment, the worker makes
// it in order and keeps what GitHub answered, a claim let go is undone or
// never made, GitHub's refusals are recorded; the routes queue them only
// with the switch on, and the Team page's history lists them.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import { claimIssue, dropSpentOffers, loadClaims, offerIssue, releaseClaim } from '../../src/contribute/store.js';
import type { Db } from '../../src/db/client.js';
import { githubWrites, issueOffers, issues } from '../../src/db/schema.js';
import { GitHubRateLimitError } from '../../src/github/client.js';
import {
  abandonQueued,
  loadWriteLog,
  NOT_ASSIGNABLE,
  processWrite,
  requeueSending,
} from '../../src/github/write-queue.js';
import type { GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { storeIssueRest } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import type { ContributeModel } from '../../src/widgets/contribute.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
/** A queued write is due from the database's own clock: the tests run from now, in whole seconds. */
let NOW = new Date();
const later = (ms: number) => new Date(NOW.getTime() + ms);

/** An issue as GitHub's REST API gives it. */
const rest = (n: number, assignees: string[] = [], updated = NOW.toISOString()): RestIssue => ({
  id: n,
  node_id: `I_${n}`,
  number: n,
  title: `Issue ${n}`,
  html_url: `https://github.com/x/issues/${n}`,
  state: 'open',
  user: { login: 'someone', type: 'User' },
  assignees: assignees.map((login) => ({ login })),
  labels: [],
  created_at: '2026-11-01T00:00:00Z',
  updated_at: updated,
});

/** GitHub, as a test sets it up: who may be assigned, what each issue's assignees are, what fails. */
class FakeGitHub implements GitHubWriter {
  assignable = new Set(['carla', 'dana']);
  assignees = new Map<number, string[]>();
  calls: string[] = [];
  fail: Error | null = null;
  /** GitHub drops an assignee it won't take, without an error. */
  drops = false;
  /** Runs while an assign is being made: what happens in the Hub meanwhile. */
  during: (() => Promise<void>) | null = null;
  private tick = 0;
  private answer(n: number) {
    this.tick++;
    return rest(n, this.assignees.get(n) ?? [], later(this.tick * 1000).toISOString());
  }
  async canAssign(n: number, login: string) {
    this.calls.push(`can #${n} ${login}`);
    if (this.fail) throw this.fail;
    return this.assignable.has(login.toLowerCase());
  }
  async assign(n: number, login: string) {
    this.calls.push(`assign #${n} ${login}`);
    if (this.fail) throw this.fail;
    const during = this.during;
    this.during = null;
    await during?.();
    if (!this.drops) this.assignees.set(n, [...(this.assignees.get(n) ?? []), login]);
    return this.answer(n);
  }
  async labelExists(): Promise<boolean> {
    throw new Error('not in these tests');
  }
  async openIssue(): Promise<RestIssue> {
    throw new Error('not in these tests');
  }
  async unassign(n: number, login: string) {
    this.calls.push(`unassign #${n} ${login}`);
    if (this.fail) throw this.fail;
    this.assignees.set(
      n,
      (this.assignees.get(n) ?? []).filter((a) => a.toLowerCase() !== login.toLowerCase()),
    );
    return this.answer(n);
  }
}

let db: Db;
let close: () => Promise<void>;
let gh: FakeGitHub;

beforeEach(async () => {
  NOW = new Date(Math.ceil(Date.now() / 1000) * 1000 + 1000);
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  for (const n of [10, 11, 12]) await storeIssueRest(db, REPO.id, rest(n, [], '2026-11-20T00:00:00Z'));
  gh = new FakeGitHub();
});
afterEach(async () => close());

const writes = async () =>
  (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [w.kind, w.number, w.login, w.state]);
const claimOf = async (n: number) => (await loadClaims(db)).find((c) => c.number === n);
const assigneesOf = async (n: number) =>
  (await db.select({ a: issues.assignees }).from(issues).where(eq(issues.number, n)))[0]?.a;
const work = (at = NOW) => processWrite(db, gh, REPO.id, at);

describe('a claim, with the switch on', () => {
  it('queues their assignment, which the worker makes, keeping what GitHub answered', async () => {
    expect(await claimIssue(db, 10, 'Carla', true)).toBe('claimed');
    expect((await claimOf(10))?.github).toBe('queued');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'queued']]);

    expect(await work()).toMatchObject({ kind: 'assign', number: 10, state: 'done' });
    expect(gh.calls).toEqual(['can #10 Carla', 'assign #10 Carla']);
    expect(await assigneesOf(10)).toEqual(['Carla']);
    expect((await claimOf(10))?.github).toBe('assigned');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'done']]);
    // Nothing left.
    expect(await work()).toBeNull();
  });

  it('holds while they are its only assignee, and the offers of it with it; ends when GitHub says otherwise', async () => {
    await offerIssue(db, 10, 'Dana', 'pm');
    await claimIssue(db, 10, 'Carla', true);
    await work();
    await dropSpentOffers(db, REPO.id);
    expect((await claimOf(10))?.github).toBe('assigned');
    expect(await db.select().from(issueOffers)).toHaveLength(1);

    // Someone else assigned too: GitHub wins.
    await storeIssueRest(db, REPO.id, rest(10, ['Carla', 'bob'], later(60_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
    expect(await db.select().from(issueOffers)).toHaveLength(0);
  });

  it('ends when GitHub takes them off once the Hub had assigned them; a claim of the Hub alone holds unassigned', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await work();
    await claimIssue(db, 11, 'Carla', false);
    await storeIssueRest(db, REPO.id, rest(10, [], later(60_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
    expect(await claimOf(11)).toMatchObject({ github: null });
  });

  it("stays the Hub's when GitHub can't assign them yet, or drops them without a word", async () => {
    await claimIssue(db, 10, 'Eve', true);
    expect(await work()).toMatchObject({ state: 'skipped' });
    expect(gh.calls).toEqual(['can #10 Eve']);
    expect((await claimOf(10))?.github).toBe('hub-only');
    expect(await assigneesOf(10)).toEqual([]);

    gh.drops = true;
    await claimIssue(db, 11, 'Dana', true);
    expect(await work()).toMatchObject({ state: 'skipped' });
    expect((await claimOf(11))?.github).toBe('hub-only');
    const [, skipped] = await db.select().from(githubWrites).orderBy(githubWrites.id);
    expect(skipped?.error).toBe(NOT_ASSIGNABLE);
    // Still theirs in the Hub.
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(11)).toBeDefined();
  });
});

describe('a claim and GitHub at once', () => {
  it("let go while its assignment is being made: undone after, and the planners' offers kept", async () => {
    await offerIssue(db, 10, 'Dana', 'pm');
    await claimIssue(db, 10, 'Carla', true);
    // Carla lets it go while GitHub is assigning her.
    gh.during = async () => {
      await releaseClaim(db, 10, 'Carla', false, true);
      await dropSpentOffers(db, REPO.id);
    };
    expect(await work()).toMatchObject({ kind: 'assign', state: 'done' });
    expect(await assigneesOf(10)).toEqual(['Carla']);
    // Assigned, no claim, its unassign queued: the offers stay for when it is free.
    await dropSpentOffers(db, REPO.id);
    expect(await db.select().from(issueOffers)).toHaveLength(1);
    expect(await work()).toMatchObject({ kind: 'unassign', state: 'done' });
    expect(await assigneesOf(10)).toEqual([]);
    await dropSpentOffers(db, REPO.id);
    expect(await db.select().from(issueOffers)).toHaveLength(1);
  });

  it('let go and claimed again while the first is being made: the new claim waits for its own', async () => {
    await claimIssue(db, 10, 'Carla', true);
    gh.during = async () => {
      await releaseClaim(db, 10, 'Carla', false, true);
      await claimIssue(db, 10, 'Carla', true);
    };
    await work();
    // The first assign didn't mark the new claim.
    expect((await claimOf(10))?.github).toBe('queued');
    expect(await work()).toMatchObject({ kind: 'unassign', state: 'done' });
    await dropSpentOffers(db, REPO.id);
    expect((await claimOf(10))?.github).toBe('queued');
    expect(await work()).toMatchObject({ kind: 'assign', state: 'done' });
    expect((await claimOf(10))?.github).toBe('assigned');
    expect(await assigneesOf(10)).toEqual(['Carla']);
  });

  it('ended on GitHub before its assignment was sent: never sent', async () => {
    gh.fail = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 10, 'Carla', true);
    await work();
    gh.fail = null;
    // A maintainer assigns Bob meanwhile: GitHub wins.
    await storeIssueRest(db, REPO.id, rest(10, ['bob'], later(30_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'cancelled']]);
    expect(await work(later(120_000))).toBeNull();
    expect(gh.calls).toEqual(['can #10 Carla']);
  });

  it('a queued assign whose claim is gone, or whose issue closed, is cancelled by the worker', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await storeIssueRest(db, REPO.id, { ...rest(10, [], later(1000).toISOString()), state: 'closed' });
    expect(await work()).toMatchObject({ state: 'cancelled' });
    expect(gh.calls).toEqual([]);
  });
});

describe('with the switch off', () => {
  it('a claim spent by their own assignment on GitHub, as it always was', async () => {
    await claimIssue(db, 10, 'Carla', false);
    await storeIssueRest(db, REPO.id, rest(10, ['Carla'], later(1000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
  });

  it('nothing queued is ever sent, and letting go queues nothing', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await work();
    await claimIssue(db, 11, 'Dana', true);
    // The switch turned off, the Hub started again.
    await abandonQueued(db);
    await releaseClaim(db, 10, 'Carla', false, false);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'done'],
      ['assign', 11, 'Dana', 'cancelled'],
    ]);
    expect((await claimOf(11))?.github).toBeNull();
    expect(await work(later(60_000))).toBeNull();
  });
});

describe('a claim let go', () => {
  it('before its assignment was made: never made, and out of the history', async () => {
    await claimIssue(db, 10, 'Carla', true);
    expect(await releaseClaim(db, 10, 'Carla', false, true)).toBe('Carla');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'cancelled']]);
    expect(await loadWriteLog(db)).toEqual([]);
    expect(await work()).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it('once made: unassigned, by its claimer or by a planner', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await work();
    await releaseClaim(db, 10, 'pm', true, true);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'done'],
      ['unassign', 10, 'Carla', 'queued'],
    ]);
    expect(await work()).toMatchObject({ kind: 'unassign', state: 'done' });
    expect(await assigneesOf(10)).toEqual([]);
    const [unassign] = await db.select().from(githubWrites).where(eq(githubWrites.kind, 'unassign'));
    expect(unassign?.askedBy).toBe('pm');
  });

  it("never unassigns a claim the Hub didn't make on GitHub", async () => {
    await claimIssue(db, 10, 'Carla', false);
    await releaseClaim(db, 10, 'Carla', false, true);
    await claimIssue(db, 11, 'Eve', true);
    await work();
    await releaseClaim(db, 11, 'Eve', false, true);
    expect(await writes()).toEqual([['assign', 11, 'Eve', 'skipped']]);
  });
});

describe('what GitHub refuses', () => {
  it('for good (the permission not accepted): failed at once, the claim the Hub’s', async () => {
    gh.fail = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    await claimIssue(db, 10, 'Carla', true);
    expect(await work()).toMatchObject({ state: 'failed' });
    expect((await claimOf(10))?.github).toBe('failed');
    const [w] = await db.select().from(githubWrites);
    expect(w?.error).toBe('403: Resource not accessible by integration');
  });

  it("for now: tried again later, five times at most; its issue's next writes wait, other issues' don't", async () => {
    gh.fail = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 10, 'Carla', true);
    expect(await work()).toMatchObject({ number: 10, state: 'queued' });
    gh.fail = null;
    // Another issue's write goes through meanwhile.
    await claimIssue(db, 11, 'Dana', true);
    expect(await work(later(1000))).toMatchObject({ number: 11, state: 'done' });
    // #10's release waits behind its assign.
    await releaseClaim(db, 10, 'Carla', false, true);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'cancelled'],
      ['assign', 11, 'Dana', 'done'],
      ['unassign', 10, 'Carla', 'queued'],
    ]);
    // It was tried once: GitHub may have taken it before the error, so the unassign goes out.
    expect(await work(later(2000))).toMatchObject({ kind: 'unassign', number: 10, state: 'done' });

    gh.fail = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 12, 'Carla', true);
    let at = later(100_000);
    for (let i = 0; i < 4; i++) {
      expect(await work(at)).toMatchObject({ state: 'queued' });
      at = new Date(at.getTime() + 2 * 3_600_000);
    }
    expect(await work(at)).toMatchObject({ state: 'failed' });
  });

  it("a 401 is tried again: the installation's token, not a refusal", async () => {
    gh.fail = Object.assign(new Error('Bad credentials'), { status: 401 });
    await claimIssue(db, 10, 'Carla', true);
    expect(await work()).toMatchObject({ state: 'queued' });
  });

  it("a write left `sending` holds its issue's next writes until it is made", async () => {
    await claimIssue(db, 10, 'Carla', true);
    await db.update(githubWrites).set({ state: 'sending' });
    await releaseClaim(db, 10, 'Carla', false, true);
    await claimIssue(db, 11, 'Dana', true);
    // #10's unassign waits; #11 goes.
    expect(await work()).toMatchObject({ number: 11, state: 'done' });
    expect(await work()).toBeNull();
  });

  it('a rate limit: waits until GitHub said, without counting a try', async () => {
    const until = later(10 * 60_000);
    gh.fail = new GitHubRateLimitError(until, 'core quota used up');
    await claimIssue(db, 10, 'Carla', true);
    expect(await work()).toMatchObject({ state: 'queued' });
    const [w] = await db.select().from(githubWrites);
    expect(w?.attempts).toBe(0);
    expect(Date.parse(w?.nextAt ?? '')).toBe(until.getTime());
  });

  it('a write left mid-way by a crash is queued again', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await db.update(githubWrites).set({ state: 'sending' });
    expect(await work()).toBeNull();
    await requeueSending(db);
    expect(await work()).toMatchObject({ state: 'done' });
  });
});

describe('the history', () => {
  it('says what was written, at whose asking, newest first, and why one was not', async () => {
    await claimIssue(db, 10, 'Carla', true);
    await work(later(1000));
    await releaseClaim(db, 10, 'pm', true, true);
    await work(later(2000));
    await claimIssue(db, 11, 'Eve', true);
    await work(later(3000));
    expect((await loadWriteLog(db)).map(({ by, text, state }) => [by, text, state])).toEqual([
      ['Eve', `couldn't get themselves assigned to #11 on GitHub: ${NOT_ASSIGNABLE}`, 'skipped'],
      ['pm', 'got Carla unassigned from #10 on GitHub', 'done'],
      ['Carla', 'got themselves assigned to #10 on GitHub', 'done'],
    ]);
  });
});

describe('the routes', () => {
  let app: FastifyInstance;
  let widgets: WidgetService;
  let woken: number;
  const PM = { id: 1, login: 'pm', name: null, avatarUrl: null };
  const CARLA = { id: 7, login: 'Carla', name: null, avatarUrl: null };
  const cookies: Record<string, string> = {};

  const start = async (claims: boolean) => {
    woken = 0;
    const bus = localBus();
    widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
    await ownersOf(db, ['pm']).pin(PM.login, PM.id);
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      owners: ['pm'],
      repo: { owner: REPO.owner, name: REPO.name },
      writes: { claims, queued: () => woken++ },
      teamMembers: async () => [
        { login: 'pm', roles: ['dev'] },
        { login: 'Carla', roles: ['contributor'] },
      ],
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => PM },
        isMember: async (login) => ({ state: 'active', roles: login === 'Carla' ? ['contributor'] : ['dev'] }),
      },
    });
    cookies.pm = await createSession(db, PM, new Date(), ['dev']);
    cookies.carla = await createSession(db, CARLA, new Date(), ['contributor']);
  };
  afterEach(async () => {
    widgets?.stop();
    await app?.close();
  });
  const send = (who: string, method: 'PUT' | 'DELETE', url: string) =>
    app.inject({ method, url, headers: { origin: ORIGIN }, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
  const contribute = async (who: string) =>
    (
      await app.inject({ url: '/api/contribute', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
    ).json() as ContributeModel;

  it('queue the assignment of a claim and wake the worker, with the switch on', async () => {
    await start(true);
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(woken).toBe(1);
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'queued']]);
    expect((await contribute('carla')).people[0]?.claimed).toEqual([
      expect.objectContaining({ number: 10, github: 'queued' }),
    ]);

    await processWrite(db, gh, REPO.id);
    await widgets.refresh();
    const carla = (await contribute('carla')).people[0];
    // Assigned on GitHub by its claim: still a claim, not one of "theirs".
    expect(carla?.claimed).toEqual([expect.objectContaining({ number: 10, github: 'assigned' })]);
    expect(carla?.theirs).toEqual([]);

    expect((await send('carla', 'DELETE', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(woken).toBe(2);
    expect((await writes()).at(-1)).toEqual(['unassign', 10, 'Carla', 'queued']);

    // The Team page's history lists them, with the issue's address.
    await processWrite(db, gh, REPO.id);
    const access = (
      await app.inject({ url: '/api/access', cookies: { [SESSION_COOKIE]: cookies.pm as string } })
    ).json();
    expect(access.writes.map((w: { text: string; url: string }) => [w.text, w.url])).toEqual([
      ['got themselves unassigned from #10 on GitHub', 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/10'],
      ['got themselves assigned to #10 on GitHub', 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/10'],
    ]);
  });

  it("write nothing with the switch off: the claim is the Hub's alone", async () => {
    await start(false);
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(await writes()).toEqual([]);
    expect((await contribute('carla')).people[0]?.claimed).toEqual([
      expect.objectContaining({ number: 10, github: null }),
    ]);
  });
});
