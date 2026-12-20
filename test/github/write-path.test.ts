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
import { issuesFresh, releaseQuietClaims } from '../../src/contribute/release.js';
import {
  claimIssue,
  dropSpentOffers,
  loadClaims,
  offerIssue,
  releaseClaim,
  retryHubOnlyClaims,
  undoRelease,
} from '../../src/contribute/store.js';
import type { Db } from '../../src/db/client.js';
import { accessLog, githubWrites, issueClaims, issueOffers, issues, userGrants } from '../../src/db/schema.js';
import { CLAIM_NOTE, QUIET_RELEASE_DAYS, QUIET_RELEASE_NOTE } from '../../src/domain/contribute.js';
import { GitHubRateLimitError } from '../../src/github/client.js';
import {
  abandonQueued,
  CANCELLED,
  commentMarker,
  DROPPED,
  HUB,
  loadWriteLog,
  NOT_ASSIGNABLE,
  processWrite,
  requeueSending,
  SWITCHED,
} from '../../src/github/write-queue.js';
import type { BoardItem, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import { RELEASE_HOLD_MS } from '../../src/http/contribute.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { storeIssueRest } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { setMeta } from '../../src/sync/sync.js';
import type { ContributeModel } from '../../src/widgets/contribute.js';
import { WidgetService } from '../../src/widgets/service.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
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
  async setQa(): Promise<void> {
    throw new Error('not in these tests');
  }
  async addLabel(): Promise<string[]> {
    throw new Error('not in these tests');
  }
  async removeLabel(): Promise<string[] | null> {
    throw new Error('not in these tests');
  }
  assignable = new Set(['carla', 'dana']);
  assignees = new Map<number, string[]>();
  calls: string[] = [];
  fail: Error | null = null;
  /** GitHub drops an assignee it won't take, without an error. */
  drops = false;
  /** Runs while an assign is being made: what happens in the Hub meanwhile. */
  during: (() => Promise<void>) | null = null;
  private tick = 0;
  /** Each issue's last update on GitHub: an assignment it dropped leaves it as it was. */
  private updated = new Map<number, string>();
  private answer(n: number, changed = true) {
    if (changed) this.updated.set(n, later(++this.tick * 1000).toISOString());
    return rest(n, this.assignees.get(n) ?? [], this.updated.get(n) ?? '2026-11-20T00:00:00Z');
  }
  /** GitHub's check answers 404 whoever is asked about, as it did to the App for someone it would take. */
  checkSaysNo = false;
  /** GitHub's rule: someone who commented on the issue may be assigned to it. */
  private mayBeAssigned(n: number, login: string) {
    return (
      this.assignable.has(login.toLowerCase()) ||
      this.comments.some((c) => c.n === n && c.as?.toLowerCase() === login.toLowerCase())
    );
  }
  /** Only its check fails. */
  checkFails: Error | null = null;
  async canAssign(n: number, login: string) {
    this.calls.push(`can #${n} ${login}`);
    if (this.fail) throw this.fail;
    if (this.checkFails) throw this.checkFails;
    return !this.checkSaysNo && this.mayBeAssigned(n, login);
  }
  async assign(n: number, login: string) {
    this.calls.push(`assign #${n} ${login}`);
    if (this.fail) throw this.fail;
    const during = this.during;
    this.during = null;
    await during?.();
    const takes = !this.drops && this.mayBeAssigned(n, login);
    if (takes) this.assignees.set(n, [...(this.assignees.get(n) ?? []), login]);
    return this.answer(n, takes);
  }
  async labelExists(): Promise<boolean> {
    throw new Error('not in these tests');
  }
  async closeIssue(): Promise<void> {
    throw new Error('not in these tests');
  }
  async reopenIssue(): Promise<void> {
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
  /** Each issue's Status on the board; an issue not in it isn't on the board. */
  board = new Map<number, string | null>();
  comments: { n: number; body: string; url: string; as: string | null }[] = [];
  /** Who let the Hub comment as them, as the writer finds it (src/auth/user-grants.ts). */
  granted = new Set<string>();
  /** A comment is posted, then the answer is lost: the write fails after GitHub took it. */
  loseAnswer = false;
  async boardItem(n: number, project: string): Promise<BoardItem | null> {
    this.calls.push(`board #${n} ${project}`);
    if (this.fail) throw this.fail;
    if (!this.board.has(n)) return null;
    const names = ['Triage', 'Todo', 'In progress', 'Waiting Review', 'Done'];
    return {
      projectId: 'P_1',
      itemId: `PVTI_${n}`,
      fieldId: 'F_status',
      status: this.board.get(n) ?? null,
      options: Object.fromEntries(names.map((name) => [name, `O_${name}`])),
    };
  }
  async setStatus(item: BoardItem, status: string) {
    const n = Number(item.itemId.slice('PVTI_'.length));
    this.calls.push(`status #${n} ${status}`);
    if (this.fail) throw this.fail;
    this.board.set(n, status);
  }
  /** The `since` each look for a comment asked with. */
  sinces: string[] = [];
  async findComment(n: number, marker: string, since: string) {
    this.calls.push(`find #${n}`);
    this.sinces.push(since);
    return this.comments.find((c) => c.n === n && c.body.includes(marker))?.url ?? null;
  }
  async comment(n: number, body: string, as: string | null = null) {
    this.calls.push(as ? `comment #${n} as ${as}` : `comment #${n}`);
    if (this.fail) throw this.fail;
    if (as && !this.granted.has(as.toLowerCase()))
      throw Object.assign(new Error(`${as} doesn't let the Hub comment as them (Settings)`), { status: 403 });
    const url = `https://github.com/x/issues/${n}#issuecomment-${this.comments.length + 1}`;
    this.comments.push({ n, body, url, as });
    if (this.loseAnswer) {
      this.loseAnswer = false;
      throw Object.assign(new Error('socket hang up'), { status: 502 });
    }
    return url;
  }
}

/** The claims switched on, the board's Status off: PR 4a's writes. */
const ON = { claims: true };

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
/**
 * Sends the next due write; by default as of now, never before the real clock: under load a write
 * queued after NOW (its due time is the database's own) would not be due yet.
 */
const work = (at?: Date) => processWrite(db, gh, REPO.id, at ?? new Date(Math.max(NOW.getTime(), Date.now() + 1000)));

describe('a claim, with the switch on', () => {
  it('queues their assignment, which the worker makes, keeping what GitHub answered', async () => {
    expect(await claimIssue(db, 10, 'Carla', ON)).toBe('claimed');
    expect((await claimOf(10))?.github).toBe('queued');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'queued']]);

    expect(await work()).toMatchObject({ kind: 'assign', number: 10, state: 'done' });
    expect(gh.calls).toEqual(['assign #10 Carla']);
    expect(await assigneesOf(10)).toEqual(['Carla']);
    expect((await claimOf(10))?.github).toBe('assigned');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'done']]);
    // Nothing left.
    expect(await work()).toBeNull();
  });

  it('holds while they are its only assignee, and the offers of it with it; ends when GitHub says otherwise', async () => {
    await offerIssue(db, 10, 'Dana', 'pm');
    await claimIssue(db, 10, 'Carla', ON);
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
    await claimIssue(db, 10, 'Carla', ON);
    await work();
    await claimIssue(db, 11, 'Carla', {});
    await storeIssueRest(db, REPO.id, rest(10, [], later(60_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
    expect(await claimOf(11)).toMatchObject({ github: null });
  });

  it("stays the Hub's when GitHub can't assign them yet: tried, then its check says why", async () => {
    await claimIssue(db, 10, 'Eve', ON);
    expect(await work()).toMatchObject({ state: 'skipped' });
    expect(gh.calls).toEqual(['assign #10 Eve', 'can #10 Eve']);
    expect((await claimOf(10))?.github).toBe('hub-only');
    expect(await assigneesOf(10)).toEqual([]);
    const [skipped] = await db.select().from(githubWrites);
    expect(skipped?.error).toBe(NOT_ASSIGNABLE);
    // Still theirs in the Hub.
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeDefined();
  });

  it("assigns them though GitHub's check answers no: only the assignment tells", async () => {
    gh.checkSaysNo = true;
    await claimIssue(db, 10, 'Dana', ON);
    expect(await work()).toMatchObject({ state: 'done' });
    expect(gh.calls).toEqual(['assign #10 Dana']);
    expect((await claimOf(10))?.github).toBe('assigned');
    expect(await assigneesOf(10)).toEqual(['Dana']);
  });

  it('fails, naming the installation, when GitHub drops someone it says it can assign', async () => {
    gh.drops = true;
    await claimIssue(db, 11, 'Dana', ON);
    expect(await work()).toMatchObject({ state: 'failed' });
    expect((await claimOf(11))?.github).toBe('failed');
    const [failed] = await db.select().from(githubWrites);
    expect(failed?.error).toBe(DROPPED);
    // Let go: GitHub never had them, so nothing is undone there.
    gh.calls = [];
    await releaseClaim(db, 11, 'Dana', false, ON);
    await workAll();
    expect(gh.calls).toEqual([]);
  });

  it('tries again when GitHub drops them and its check then gets no answer', async () => {
    gh.drops = true;
    gh.checkFails = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 10, 'Dana', ON);
    expect(await work()).toMatchObject({ state: 'queued' });
    expect((await claimOf(10))?.github).toBe('queued');
    gh.drops = false;
    gh.checkFails = null;
    expect(await work(later(120_000))).toMatchObject({ state: 'done' });
    expect((await claimOf(10))?.github).toBe('assigned');
  });

  it('fails with what GitHub said when it refuses the App the assignment', async () => {
    gh.fail = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    await claimIssue(db, 10, 'Dana', ON);
    expect(await work()).toMatchObject({ state: 'failed' });
    expect((await claimOf(10))?.github).toBe('failed');
    const [failed] = await db.select().from(githubWrites);
    expect(failed?.error).toBe('403: Resource not accessible by integration');
  });
});

describe('a claim and GitHub at once', () => {
  it("let go while its assignment is being made: undone after, and the planners' offers kept", async () => {
    await offerIssue(db, 10, 'Dana', 'pm');
    await claimIssue(db, 10, 'Carla', ON);
    // Carla lets it go while GitHub is assigning her.
    gh.during = async () => {
      await releaseClaim(db, 10, 'Carla', false, ON);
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
    await claimIssue(db, 10, 'Carla', ON);
    gh.during = async () => {
      await releaseClaim(db, 10, 'Carla', false, ON);
      await claimIssue(db, 10, 'Carla', ON);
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
    await claimIssue(db, 10, 'Carla', ON);
    await work();
    gh.fail = null;
    // A maintainer assigns Bob meanwhile: GitHub wins.
    await storeIssueRest(db, REPO.id, rest(10, ['bob'], later(30_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'cancelled']]);
    expect(await work(later(120_000))).toBeNull();
    expect(gh.calls).toEqual(['assign #10 Carla']);
  });

  it('a queued assign whose claim is gone, or whose issue closed, is cancelled by the worker', async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await storeIssueRest(db, REPO.id, { ...rest(10, [], later(1000).toISOString()), state: 'closed' });
    expect(await work()).toMatchObject({ state: 'cancelled' });
    expect(gh.calls).toEqual([]);
  });
});

describe('with the switch off', () => {
  it('a claim spent by their own assignment on GitHub, as it always was', async () => {
    await claimIssue(db, 10, 'Carla', {});
    await storeIssueRest(db, REPO.id, rest(10, ['Carla'], later(1000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    expect(await claimOf(10)).toBeUndefined();
  });

  it('nothing queued is ever sent, and letting go queues nothing', async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await work();
    await claimIssue(db, 11, 'Dana', ON);
    // The switch turned off, the Hub started again.
    await abandonQueued(db);
    await releaseClaim(db, 10, 'Carla', false, {});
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
    await claimIssue(db, 10, 'Carla', ON);
    expect(await releaseClaim(db, 10, 'Carla', false, ON)).toBe('Carla');
    expect(await writes()).toEqual([['assign', 10, 'Carla', 'cancelled']]);
    expect(await loadWriteLog(db)).toEqual([]);
    expect(await work()).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it('once made: unassigned, by its claimer or by a planner', async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await work();
    await releaseClaim(db, 10, 'pm', true, ON);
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
    await claimIssue(db, 10, 'Carla', {});
    await releaseClaim(db, 10, 'Carla', false, ON);
    await claimIssue(db, 11, 'Eve', ON);
    await work();
    await releaseClaim(db, 11, 'Eve', false, ON);
    expect(await writes()).toEqual([['assign', 11, 'Eve', 'skipped']]);
  });
});

describe('what GitHub refuses', () => {
  it('for good (the permission not accepted): failed at once, the claim the Hub’s', async () => {
    gh.fail = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    await claimIssue(db, 10, 'Carla', ON);
    expect(await work()).toMatchObject({ state: 'failed' });
    expect((await claimOf(10))?.github).toBe('failed');
    const [w] = await db.select().from(githubWrites);
    expect(w?.error).toBe('403: Resource not accessible by integration');
  });

  it("for now: tried again later, five times at most; its issue's next writes wait, other issues' don't", async () => {
    gh.fail = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 10, 'Carla', ON);
    expect(await work()).toMatchObject({ number: 10, state: 'queued' });
    gh.fail = null;
    // Another issue's write goes through meanwhile.
    await claimIssue(db, 11, 'Dana', ON);
    expect(await work(later(1000))).toMatchObject({ number: 11, state: 'done' });
    // #10's release waits behind its assign.
    await releaseClaim(db, 10, 'Carla', false, ON);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'cancelled'],
      ['assign', 11, 'Dana', 'done'],
      ['unassign', 10, 'Carla', 'queued'],
    ]);
    // It was tried once: GitHub may have taken it before the error, so the unassign goes out.
    expect(await work(later(2000))).toMatchObject({ kind: 'unassign', number: 10, state: 'done' });

    gh.fail = Object.assign(new Error('Bad gateway'), { status: 502 });
    await claimIssue(db, 12, 'Carla', ON);
    let at = later(100_000);
    for (let i = 0; i < 4; i++) {
      expect(await work(at)).toMatchObject({ state: 'queued' });
      at = new Date(at.getTime() + 2 * 3_600_000);
    }
    expect(await work(at)).toMatchObject({ state: 'failed' });
  });

  it("a 401 is tried again: the installation's token, not a refusal", async () => {
    gh.fail = Object.assign(new Error('Bad credentials'), { status: 401 });
    await claimIssue(db, 10, 'Carla', ON);
    expect(await work()).toMatchObject({ state: 'queued' });
  });

  it("a write left `sending` holds its issue's next writes until it is made", async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await db.update(githubWrites).set({ state: 'sending' });
    await releaseClaim(db, 10, 'Carla', false, ON);
    await claimIssue(db, 11, 'Dana', ON);
    // #10's unassign waits; #11 goes.
    expect(await work()).toMatchObject({ number: 11, state: 'done' });
    expect(await work()).toBeNull();
  });

  it('a rate limit: waits until GitHub said, without counting a try', async () => {
    const until = later(10 * 60_000);
    gh.fail = new GitHubRateLimitError(until, 'core quota used up');
    await claimIssue(db, 10, 'Carla', ON);
    expect(await work()).toMatchObject({ state: 'queued' });
    const [w] = await db.select().from(githubWrites);
    expect(w?.attempts).toBe(0);
    expect(Date.parse(w?.nextAt ?? '')).toBe(until.getTime());
  });

  it('a write left mid-way by a crash is queued again', async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await db.update(githubWrites).set({ state: 'sending' });
    expect(await work()).toBeNull();
    await requeueSending(db);
    expect(await work()).toMatchObject({ state: 'done' });
  });
});

describe('the history', () => {
  it('says what was written, at whose asking, newest first, and why one was not', async () => {
    await claimIssue(db, 10, 'Carla', ON);
    await work(later(1000));
    await releaseClaim(db, 10, 'pm', true, ON);
    await work(later(2000));
    await claimIssue(db, 11, 'Eve', ON);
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

  const start = async (claims: boolean, asPerson = false) => {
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
      writes: { claims, asPerson, queued: () => woken++ },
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

  it('queue a claimer\'s "I\'m taking this one." first when the Hub keeps their leave', async () => {
    await start(true, true);
    await db.insert(userGrants).values({ userId: CARLA.id, access: 'v1.sealed' });
    await send('pm', 'PUT', '/api/contribute/offers/10/Carla');
    expect((await send('carla', 'PUT', '/api/contribute/claims/10')).statusCode).toBe(204);
    expect(await writes()).toEqual([
      ['comment', 10, 'Carla', 'queued'],
      ['assign', 10, 'Carla', 'queued'],
    ]);
  });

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

    // The Team page's history lists them, with the issue's address: the let-go once its Undo has passed.
    await processWrite(db, gh, REPO.id, later(RELEASE_HOLD_MS + 1000));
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

/** The claims and the board's Status switched on. */
const BOTH = { claims: true, status: true };
const statusOf = async (n: number) =>
  (await db.select({ s: issues.boardStatus }).from(issues).where(eq(issues.number, n)))[0]?.s;
/** Sends every write due, one at a time, as the worker does. */
const workAll = async (at?: Date) => {
  while (await work(at));
};

describe("the board's Status, with its switch on", () => {
  beforeEach(() => {
    for (const n of [10, 11, 12]) gh.board.set(n, 'Todo');
  });

  it('a claim moves its issue to In progress after the assignment, and back to Todo once let go', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'queued'],
      ['status', 10, 'Carla', 'queued'],
    ]);
    await workAll();
    expect(gh.calls).toEqual(['assign #10 Carla', 'board #10 Aurora Team Planning', 'status #10 In progress']);
    expect(gh.board.get(10)).toBe('In progress');
    // Kept at once, before the webhook.
    expect(await statusOf(10)).toBe('In progress');

    gh.calls = [];
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await workAll();
    expect(gh.calls).toEqual(['unassign #10 Carla', 'board #10 Aurora Team Planning', 'status #10 Todo']);
    expect(gh.board.get(10)).toBe('Todo');
    expect((await loadWriteLog(db)).map((w) => w.text)).toEqual([
      'got #10 moved to Todo on the board',
      'got themselves unassigned from #10 on GitHub',
      'got #10 moved to In progress on the board',
      'got themselves assigned to #10 on GitHub',
    ]);
  });

  it('moves only Todo to In progress and back: never from Triage or another, never an issue off the board', async () => {
    gh.board.set(10, 'Triage');
    gh.board.delete(11);
    await claimIssue(db, 10, 'Carla', BOTH);
    await claimIssue(db, 11, 'Dana', BOTH);
    await workAll();
    expect(gh.calls.filter((c) => c.startsWith('status'))).toEqual([]);
    expect(gh.board.get(10)).toBe('Triage');
    const cancelled = (await db.select().from(githubWrites).orderBy(githubWrites.id)).filter(
      (w) => w.kind === 'status',
    );
    expect(cancelled.map((w) => [w.number, w.state, w.error])).toEqual([
      [10, 'cancelled', CANCELLED.moved],
      [11, 'cancelled', CANCELLED.offBoard],
    ]);
    // Nothing happened on GitHub: out of the history.
    expect((await loadWriteLog(db)).map((w) => w.text)).toEqual([
      'got themselves assigned to #11 on GitHub',
      'got themselves assigned to #10 on GitHub',
    ]);

    // Moved on by someone since (Waiting Review): let go, it stays there.
    gh.board.set(12, 'Todo');
    await claimIssue(db, 12, 'Carla', BOTH);
    await workAll();
    gh.board.set(12, 'Waiting Review');
    await releaseClaim(db, 12, 'Carla', false, BOTH);
    await workAll();
    expect(gh.board.get(12)).toBe('Waiting Review');
  });

  it('let go before its In progress was sent: neither is, and nothing goes back to Todo', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await workAll();
    expect(gh.calls).toEqual([]);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'cancelled'],
      ['status', 10, 'Carla', 'cancelled'],
    ]);
  });

  it('back to Todo only once nobody holds it: not when someone else is assigned or claimed it since', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await claimIssue(db, 11, 'Carla', BOTH);
    await workAll();
    // #10: let go, and someone else assigned on GitHub before the Todo is sent.
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await work();
    await storeIssueRest(db, REPO.id, rest(10, ['bob'], later(60_000).toISOString()));
    await work();
    // #11: let go, and claimed again by Dana before the Todo is sent.
    await releaseClaim(db, 11, 'Carla', false, BOTH);
    await work();
    await claimIssue(db, 11, 'Dana', BOTH);
    await workAll();
    expect(gh.board.get(10)).toBe('In progress');
    expect(gh.board.get(11)).toBe('In progress');
    const rows = (await db.select().from(githubWrites).orderBy(githubWrites.id)).filter((w) => w.kind === 'status');
    expect(rows.map((w) => [w.number, w.login, w.value, w.state, w.error])).toEqual([
      [10, 'Carla', 'In progress', 'done', null],
      [11, 'Carla', 'In progress', 'done', null],
      [10, 'Carla', 'Todo', 'cancelled', CANCELLED.taken],
      [11, 'Carla', 'Todo', 'cancelled', CANCELLED.taken],
      // Dana's: In progress already.
      [11, 'Dana', 'In progress', 'cancelled', CANCELLED.moved],
    ]);
  });

  it('no In progress for a claim ended before it was sent', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await work();
    await storeIssueRest(db, REPO.id, rest(10, ['Carla', 'bob'], later(60_000).toISOString()));
    await dropSpentOffers(db, REPO.id);
    await workAll();
    expect(gh.board.get(10)).toBe('Todo');
    expect((await writes()).at(-1)).toEqual(['status', 10, 'Carla', 'cancelled']);
  });

  it("with the claims off, a claim moves the Status alone: the Hub's claim holds unassigned", async () => {
    await claimIssue(db, 10, 'Eve', { status: true });
    expect(await writes()).toEqual([['status', 10, 'Eve', 'queued']]);
    await workAll();
    expect(gh.board.get(10)).toBe('In progress');
    await releaseClaim(db, 10, 'Eve', false, { status: true });
    await workAll();
    expect(gh.board.get(10)).toBe('Todo');
    expect(gh.calls.filter((c) => /assign/.test(c))).toEqual([]);
  });

  it('refused by GitHub (the Projects permission not accepted): failed at once, said in the history', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await work();
    gh.fail = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
    expect(await work()).toMatchObject({ kind: 'status', state: 'failed' });
    expect((await loadWriteLog(db))[0]?.text).toBe(
      "couldn't get #10 moved to In progress on the board (403: Resource not accessible by integration)",
    );
    // The claim and its assignment stand.
    expect((await claimOf(10))?.github).toBe('assigned');
  });

  it("never moves back to Todo what the Hub didn't move: a Triage issue a person set In progress since", async () => {
    gh.board.set(10, 'Triage');
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    // The team moves it on by hand.
    gh.board.set(10, 'In progress');
    gh.calls = [];
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await workAll();
    expect(gh.board.get(10)).toBe('In progress');
    expect(gh.calls).toEqual(['unassign #10 Carla']);
    // Nor for a claim made before the Status was switched on.
    gh.board.set(11, 'In progress');
    await claimIssue(db, 11, 'Dana', ON);
    await workAll();
    await releaseClaim(db, 11, 'Dana', false, BOTH);
    await workAll();
    expect(gh.board.get(11)).toBe('In progress');
    expect((await writes()).filter(([kind]) => kind === 'status').map(([, n, , state]) => [n, state])).toEqual([
      [10, 'cancelled'],
    ]);
  });

  it('back to Todo after an In progress GitHub may have taken before its answer was lost', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await work();
    // GitHub moves it, then the answer is lost: waiting to be tried again.
    gh.board.set(10, 'In progress');
    gh.fail = Object.assign(new Error('socket hang up'), { status: 502 });
    expect(await work()).toMatchObject({ kind: 'status', state: 'queued' });
    gh.fail = null;
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await workAll(later(2 * 60_000));
    expect(gh.board.get(10)).toBe('Todo');
  });

  it('let go twice: a Todo waiting to be tried again is kept, not taken for the new In progress', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await work(); // the unassignment
    gh.fail = Object.assign(new Error('socket hang up'), { status: 502 });
    expect(await work()).toMatchObject({ kind: 'status', state: 'queued' });
    gh.fail = null;
    await claimIssue(db, 10, 'Carla', BOTH);
    await releaseClaim(db, 10, 'Carla', false, BOTH);
    await workAll(later(2 * 60_000));
    expect(gh.board.get(10)).toBe('Todo');
  });

  it('switched off, its queued writes are cancelled at start; the claims kept on keep theirs', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await abandonQueued(db, SWITCHED.claims);
    expect(await writes()).toEqual([
      ['assign', 10, 'Carla', 'queued'],
      ['status', 10, 'Carla', 'cancelled'],
    ]);
    expect((await claimOf(10))?.github).toBe('queued');
  });
});

describe('a quiet claim', () => {
  const DAY = 86_400_000;
  /** The snapshot the release reads, with the release on, the claims claimed `days` ago. */
  const snapshot = async (days: number) => {
    await db.update(issueClaims).set({ claimedAt: new Date(NOW.getTime() - days * DAY).toISOString() });
    const snap = await loadSnapshot(db, REPO.id, { bots: [] });
    return { ...snap, releaseDays: QUIET_RELEASE_DAYS };
  };
  /** Nothing moved on the issue since long before the claim. */
  const longAgo = (n: number) =>
    db
      .update(issues)
      .set({ updatedAt: new Date(NOW.getTime() - 60 * DAY).toISOString() })
      .where(eq(issues.number, n));
  beforeEach(async () => {
    gh.board.set(10, 'Todo');
    await longAgo(10);
  });

  it('is released after 14 days: the Hub says so on the issue, then unassigns them and moves it back to Todo', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    // GitHub's answer moved its last update: back to long ago, as a quiet claim's issue is.
    await longAgo(10);
    expect(await releaseQuietClaims(db, await snapshot(13), BOTH, NOW)).toEqual([]);
    expect(await releaseQuietClaims(db, await snapshot(15), BOTH, NOW)).toEqual([10]);
    expect(await claimOf(10)).toBeUndefined();
    const rows = (await db.select().from(githubWrites).orderBy(githubWrites.id)).slice(2);
    expect(rows.map((w) => [w.kind, w.askedBy, w.value])).toEqual([
      ['comment', HUB, QUIET_RELEASE_NOTE],
      ['unassign', HUB, null],
      ['status', HUB, 'Todo'],
    ]);

    gh.calls = [];
    await workAll();
    expect(gh.calls).toEqual([
      'comment #10',
      'unassign #10 Carla',
      'board #10 Aurora Team Planning',
      'status #10 Todo',
    ]);
    expect(gh.comments[0]?.body).toBe(`${QUIET_RELEASE_NOTE}\n\n${commentMarker(rows[0]?.id as number)}`);
    const log = await loadWriteLog(db);
    expect(log.slice(0, 3).map((w) => [w.by, w.text, w.url])).toEqual([
      [HUB, 'got #10 moved to Todo on the board', null],
      [HUB, 'got Carla unassigned from #10 on GitHub', null],
      [HUB, 'got a comment posted on #10 on GitHub', 'https://github.com/x/issues/10#issuecomment-1'],
    ]);
    expect((await db.select().from(accessLog)).map((l) => [l.by, l.text]).at(-1)).toEqual([
      HUB,
      `released Carla's claim of #10, quiet for ${QUIET_RELEASE_DAYS} days`,
    ]);
  });

  it('is not released while anything moves on the issue', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    // GitHub's answer to the assignment is its last update: today.
    expect(await releaseQuietClaims(db, await snapshot(20), BOTH, NOW)).toEqual([]);
    expect(await claimOf(10)).toBeDefined();
  });

  it('not on stale issues: only once they were read from GitHub in the last 30 minutes', async () => {
    expect(await issuesFresh(db, NOW)).toBe(false);
    await setMeta(db, 'issues', { count: 3, at: new Date(NOW.getTime() - 20 * 60_000).toISOString() });
    expect(await issuesFresh(db, NOW)).toBe(true);
    expect(await issuesFresh(db, new Date(NOW.getTime() + 15 * 60_000))).toBe(false);
  });

  it('claimed again by the same person since the snapshot: the new claim is not released', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    await longAgo(10);
    const snap = await snapshot(15);
    await releaseClaim(db, 10, 'Carla', false, {});
    await claimIssue(db, 10, 'Carla', {});
    expect(await releaseQuietClaims(db, snap, BOTH, NOW)).toEqual([]);
    expect(await claimOf(10)).toBeDefined();
  });

  it('its comment is not posted once the issue is closed, or claimed or assigned since', async () => {
    for (const n of [10, 11]) {
      gh.board.set(n, 'Todo');
      await claimIssue(db, n, 'Carla', BOTH);
    }
    await workAll();
    await longAgo(10);
    await longAgo(11);
    expect(await releaseQuietClaims(db, await snapshot(15), BOTH, NOW)).toEqual([10, 11]);
    // #10 closed, #11 claimed by Dana, before the comments go.
    await db.update(issues).set({ state: 'closed' }).where(eq(issues.number, 10));
    await claimIssue(db, 11, 'Dana', {});
    gh.calls = [];
    await workAll();
    expect(gh.comments).toEqual([]);
    const comments = (await db.select().from(githubWrites)).filter((w) => w.kind === 'comment');
    expect(comments.map((w) => [w.number, w.state, w.error])).toEqual([
      [10, 'cancelled', CANCELLED.ended],
      [11, 'cancelled', CANCELLED.taken],
    ]);
  });

  it("of the Hub alone (GitHub couldn't assign them, the Status off): released with nothing written on GitHub", async () => {
    await claimIssue(db, 10, 'Eve', ON);
    await workAll();
    expect(await releaseQuietClaims(db, await snapshot(15), ON, NOW)).toEqual([10]);
    expect(await writes()).toEqual([['assign', 10, 'Eve', 'skipped']]);
  });

  it('claimed again by someone else since the snapshot: theirs is not released', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    await longAgo(10);
    const snap = await snapshot(15);
    await releaseClaim(db, 10, 'Carla', false, {});
    await claimIssue(db, 10, 'Dana', {});
    expect(await releaseQuietClaims(db, snap, BOTH, NOW)).toEqual([]);
    expect((await claimOf(10))?.login).toBe('Dana');
  });

  it('its comment is posted once, when GitHub took it and the answer was lost', async () => {
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    await longAgo(10);
    await releaseQuietClaims(db, await snapshot(15), BOTH, NOW);
    gh.loseAnswer = true;
    expect(await work()).toMatchObject({ kind: 'comment', state: 'queued' });
    expect(await work(later(2 * 60_000))).toMatchObject({ kind: 'comment', state: 'done' });
    expect(gh.comments).toHaveLength(1);
    // Looked for with an hour's margin: GitHub's clock filters `since`, not ours.
    const [queued] = (await db.select().from(githubWrites)).filter((w) => w.kind === 'comment');
    expect(Date.parse(queued?.createdAt as string) - Date.parse(gh.sinces[0] as string)).toBe(3_600_000);
    const [comment] = (await db.select().from(githubWrites)).filter((w) => w.kind === 'comment');
    expect(comment?.url).toBe('https://github.com/x/issues/10#issuecomment-1');
  });
});

describe('a claimer\'s "I\'m taking this one.", as them', () => {
  /** Cleo, an outside contributor GitHub won't assign until she comments; `grant`: her leave given in Settings. */
  const cleo = async (grant = true) => {
    await createSession(db, { id: 50, login: 'Cleo', name: null, avatarUrl: null }, NOW, ['contributor']);
    // The store only asks whether there is one; the writer (here, the fake) holds what it opens.
    if (grant) await db.insert(userGrants).values({ userId: 50, access: 'v1.sealed' });
    if (grant) gh.granted.add('cleo');
  };
  /** The claims, with the Hub keeping people's leave (USER_TOKEN_KEY). */
  const AS = { claims: true, asPerson: true };
  const full = async () =>
    (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [w.kind, w.asLogin, w.value, w.state]);

  it('goes first when GitHub cannot assign them yet: then they are assigned', async () => {
    await cleo();
    await claimIssue(db, 10, 'Cleo', AS);
    expect(await full()).toEqual([
      ['comment', 'Cleo', CLAIM_NOTE, 'queued'],
      ['assign', null, null, 'queued'],
    ]);
    const said = await work();
    expect(said).toMatchObject({ kind: 'comment', state: 'done' });
    expect(gh.comments).toEqual([
      { n: 10, body: `${CLAIM_NOTE}\n\n${commentMarker(said?.id as number)}`, url: expect.any(String), as: 'Cleo' },
    ]);
    expect(await work()).toMatchObject({ kind: 'assign', state: 'done' });
    expect(gh.calls).toEqual(['can #10 Cleo', 'comment #10 as Cleo', 'assign #10 Cleo']);
    expect((await claimOf(10))?.github).toBe('assigned');
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text, l.url !== null])).toEqual([
      ['Cleo', 'got themselves assigned to #10 on GitHub', false],
      ['Cleo', 'got a comment posted as themselves on #10 on GitHub', true],
    ]);
  });

  it('is not said when GitHub can assign them without it', async () => {
    await cleo();
    gh.assignable.add('cleo');
    await claimIssue(db, 10, 'Cleo', AS);
    expect(await work()).toMatchObject({ kind: 'comment', state: 'cancelled' });
    expect(await work()).toMatchObject({ kind: 'assign', state: 'done' });
    expect(gh.comments).toEqual([]);
    expect((await db.select().from(githubWrites).orderBy(githubWrites.id))[0]?.error).toBe(CANCELLED.notNeeded);
    // Left out of the history: nothing was written.
    expect((await loadWriteLog(db)).map((l) => l.text)).toEqual(['got themselves assigned to #10 on GitHub']);
  });

  it('is not queued with the Hub keeping no leave (no key): the claim stays on the Hub', async () => {
    await cleo();
    await claimIssue(db, 10, 'Cleo', ON);
    expect(await full()).toEqual([['assign', null, null, 'queued']]);
  });

  it('is not queued without their leave: the claim stays on the Hub, as before', async () => {
    await cleo(false);
    await claimIssue(db, 10, 'Cleo', AS);
    expect(await full()).toEqual([['assign', null, null, 'queued']]);
    expect(await work()).toMatchObject({ kind: 'assign', state: 'skipped' });
    expect((await claimOf(10))?.github).toBe('hub-only');
  });

  it('is said for the claims held on the Hub once they give their leave', async () => {
    await cleo(false);
    await claimIssue(db, 10, 'Cleo', AS);
    await claimIssue(db, 11, 'Carla', AS);
    await work();
    await work();
    expect((await claimOf(10))?.github).toBe('hub-only');
    // Not before their leave.
    expect(await retryHubOnlyClaims(db, 'Cleo')).toBe(0);
    await db.insert(userGrants).values({ userId: 50, access: 'v1.sealed' });
    gh.granted.add('cleo');
    expect(await retryHubOnlyClaims(db, 'cleo')).toBe(1);
    expect((await claimOf(10))?.github).toBe('queued');
    expect(await work(later(5000))).toMatchObject({ kind: 'comment', number: 10, state: 'done' });
    expect(await work(later(5000))).toMatchObject({ kind: 'assign', number: 10, state: 'done' });
    expect((await claimOf(10))?.github).toBe('assigned');
    expect((await claimOf(11))?.github).toBe('assigned');
    // Done once: nothing left held on the Hub.
    expect(await retryHubOnlyClaims(db, 'Cleo')).toBe(0);
  });

  it('fails when their leave ended meanwhile, and the claim stays on the Hub', async () => {
    await cleo();
    gh.granted.clear();
    await claimIssue(db, 10, 'Cleo', AS);
    expect(await work()).toMatchObject({ kind: 'comment', state: 'failed' });
    expect(await work()).toMatchObject({ kind: 'assign', state: 'skipped' });
    expect((await claimOf(10))?.github).toBe('hub-only');
    expect((await loadWriteLog(db))[1]?.text).toBe(
      "couldn't get a comment posted as themselves on #10 on GitHub (403: Cleo doesn't let the Hub comment as them (Settings))",
    );
  });

  it('is never said for a claim let go first', async () => {
    await cleo();
    await claimIssue(db, 10, 'Cleo', AS);
    await releaseClaim(db, 10, 'Cleo', false, ON);
    expect(await work()).toBeNull();
    expect(gh.calls).toEqual([]);
    expect((await full()).map((w) => w[3])).toEqual(['cancelled', 'cancelled']);
  });

  it('is said once when GitHub took it but its answer was lost', async () => {
    await cleo();
    await claimIssue(db, 10, 'Cleo', AS);
    gh.loseAnswer = true;
    expect(await work()).toMatchObject({ kind: 'comment', state: 'queued' });
    expect(await work(later(120_000))).toMatchObject({ kind: 'comment', state: 'done' });
    expect(await work(later(120_000))).toMatchObject({ kind: 'assign', state: 'done' });
    expect(gh.comments).toHaveLength(1);
    expect(gh.calls).toContain('find #10');
  });
});

describe("a claimer's own let-go, held for its Undo", () => {
  const HOLD = { ...BOTH, holdMs: RELEASE_HOLD_MS };
  /** Past the hold: from the test's own clock (NOW is set before each). */
  const pastHold = () => later(RELEASE_HOLD_MS + 1000);
  beforeEach(async () => {
    for (const n of [10, 11, 12]) gh.board.set(n, 'Todo');
    await claimIssue(db, 10, 'Carla', BOTH);
    await workAll();
    gh.calls = [];
  });

  it('sends nothing while held; undone, the claim is back as it was and GitHub never hears of either', async () => {
    const before = await claimOf(10);
    await releaseClaim(db, 10, 'Carla', false, HOLD);
    expect(await claimOf(10)).toBeUndefined();
    await workAll();
    expect(gh.calls).toEqual([]);

    expect(await undoRelease(db, 10, 'carla')).toBe('undone');
    expect(await claimOf(10)).toEqual(before);
    await workAll(pastHold());
    expect(gh.calls).toEqual([]);
    expect(gh.assignees.get(10)).toEqual(['Carla']);
    expect(gh.board.get(10)).toBe('In progress');
    expect((await writes()).slice(-2)).toEqual([
      ['unassign', 10, 'Carla', 'cancelled'],
      ['status', 10, 'Carla', 'cancelled'],
    ]);
    // The history leaves out what was never sent.
    expect((await loadWriteLog(db)).map((w) => w.text)).toEqual([
      'got #10 moved to In progress on the board',
      'got themselves assigned to #10 on GitHub',
    ]);
    const log = await db.select({ text: accessLog.text }).from(accessLog);
    expect(log.map((l) => l.text).slice(-2)).toEqual(['let #10 go', 'took #10 back']);
  });

  it('goes once its Undo has passed, and is then claimed anew', async () => {
    await releaseClaim(db, 10, 'Carla', false, HOLD);
    await workAll(pastHold());
    expect(gh.calls).toEqual(['unassign #10 Carla', 'board #10 Aurora Team Planning', 'status #10 Todo']);
    expect(await undoRelease(db, 10, 'Carla', pastHold())).toBeNull();
  });

  it("queues again what the let-go cancelled unsent: the claim's In progress", async () => {
    await claimIssue(db, 11, 'Carla', BOTH);
    await work(); // its assignment made, its In progress still queued
    gh.calls = [];
    const [status] = await db.select().from(githubWrites).where(eq(githubWrites.state, 'queued'));
    await releaseClaim(db, 11, 'Carla', false, HOLD);
    expect(await undoRelease(db, 11, 'Carla')).toBe('undone');
    // The same write again: its id, and so a comment's marker, kept.
    const [again] = await db.select().from(githubWrites).where(eq(githubWrites.state, 'queued'));
    expect(again).toMatchObject({ id: status?.id, kind: 'status', error: null });
    expect(await claimOf(11)).toMatchObject({ github: 'assigned' });
    await workAll(pastHold());
    expect(gh.calls).toEqual(['board #11 Aurora Team Planning', 'status #11 In progress']);
  });

  it('stands when someone claimed the issue meanwhile, whose assignment waits for it', async () => {
    await releaseClaim(db, 10, 'Carla', false, HOLD);
    await claimIssue(db, 10, 'Dana', BOTH);
    expect(await undoRelease(db, 10, 'Carla')).toBe('taken');
    expect(await claimOf(10)).toMatchObject({ login: 'Dana' });
    await workAll();
    expect(gh.calls).toEqual([]);
    await workAll(pastHold());
    expect(gh.calls.filter((c) => c.startsWith('assign') || c.startsWith('unassign'))).toEqual([
      'unassign #10 Carla',
      'assign #10 Dana',
    ]);
  });

  it('is not undone once a held write was tried: GitHub may have it', async () => {
    await releaseClaim(db, 10, 'Carla', false, HOLD);
    // Tried, its answer lost: queued again with a wait, past the Undo.
    await db
      .update(githubWrites)
      .set({ attempts: 1, nextAt: later(60_000).toISOString() })
      .where(eq(githubWrites.kind, 'unassign'));
    expect(await undoRelease(db, 10, 'Carla')).toBeNull();
    expect(await claimOf(10)).toBeUndefined();
  });

  it('leaves their own claim made again meanwhile (Start) as it is', async () => {
    await releaseClaim(db, 10, 'Carla', false, HOLD);
    await claimIssue(db, 10, 'Carla', BOTH);
    expect(await undoRelease(db, 10, 'Carla')).toBeNull();
  });

  it("never holds a planner's release of someone else's claim, which they asked about first", async () => {
    await releaseClaim(db, 10, 'pm', true, HOLD);
    await workAll();
    expect(gh.calls).toContain('unassign #10 Carla');
    expect(await undoRelease(db, 10, 'pm')).toBeNull();
  });

  it('is undone by claiming it again through the route, with nothing new for GitHub', async () => {
    const bus = localBus();
    const widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
    const CARLA = { id: 7, login: 'Carla', name: null, avatarUrl: null };
    const app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      repo: { owner: REPO.owner, name: REPO.name },
      writes: { claims: true, status: true },
      teamMembers: async () => [{ login: 'Carla', roles: ['contributor'] }],
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => CARLA },
        isMember: async () => ({ state: 'active', roles: ['contributor'] }),
      },
    });
    try {
      const cookie = await createSession(db, CARLA, new Date(), ['contributor']);
      const send = (method: 'PUT' | 'DELETE') =>
        app.inject({
          method,
          url: '/api/contribute/claims/10',
          headers: { origin: ORIGIN },
          cookies: { [SESSION_COOKIE]: cookie },
        });
      const queued = (await writes()).length;
      expect((await send('DELETE')).statusCode).toBe(204);
      expect((await send('PUT')).statusCode).toBe(204);
      await workAll(pastHold());
      expect(gh.calls).toEqual([]);
      // Only the let-go's two, never sent: no new assignment, Status or comment.
      expect((await writes()).slice(queued).map((w) => w[3])).toEqual(['cancelled', 'cancelled']);
    } finally {
      widgets.stop();
      await app.close();
    }
  });
});
