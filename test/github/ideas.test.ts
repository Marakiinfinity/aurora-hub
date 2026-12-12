// The team's feature ideas (docs/ideas.md) against a GitHub a test plays:
// proposed and voted up or down, approved by a planner (never by votes),
// their issue queued with the switch on and opened by the write queue, then
// followed through its PRs; and the routes, which only the team writes
// through.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { featureIdeas, githubWrites, issues, pullRequests } from '../../src/db/schema.js';
import { GitHubRateLimitError } from '../../src/github/client.js';
import {
  abandonQueued,
  INTERRUPTED,
  loadWriteLog,
  NO_AREA_LABEL,
  processWrite,
  requeueSending,
  SWITCHED,
} from '../../src/github/write-queue.js';
import type { BoardItem, GitHubWriter, RestIssue } from '../../src/github/writes.js';
import type { IdeasAnswer } from '../../src/http/ideas.js';
import { buildServer } from '../../src/http/server.js';
import {
  approveIdea,
  declineIdea,
  editIdea,
  loadIdeas,
  proposeIdea,
  queueApproved,
  retryIdeaIssue,
  voteOnIdea,
  withdrawIdea,
} from '../../src/ideas/store.js';
import { localBus } from '../../src/redis.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
let NOW = new Date();

/** GitHub opening issues: numbered from 200, or failing as a test says. */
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
  opened: { title: string; body: string; labels: string[]; type: string | null }[] = [];
  fail: Error | null = null;
  /** The repository's labels. */
  labels = new Set(['ui', 'render', 'chat']);
  async labelExists(name: string) {
    return this.labels.has(name);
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
  async boardItem(): Promise<BoardItem | null> {
    throw new Error('not in these tests');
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
  async openIssue(issue: { title: string; body: string; labels: string[]; type: string | null }): Promise<RestIssue> {
    if (this.fail) throw this.fail;
    this.opened.push(issue);
    const { title } = issue;
    const number = 199 + this.opened.length;
    return {
      id: number,
      node_id: `I_${number}`,
      number,
      title,
      html_url: `https://github.com/Aurora-Viewer/Aurora-Viewer/issues/${number}`,
      state: 'open',
      user: { login: 'aurora-hub[bot]', type: 'Bot' },
      assignees: [],
      labels: [],
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    };
  }
}

let db: Db;
let close: () => Promise<void>;
let gh: FakeGitHub;

beforeEach(async () => {
  NOW = new Date(Math.ceil(Date.now() / 1000) * 1000 + 1000);
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  gh = new FakeGitHub();
});
afterEach(async () => close());

const DRAFT = { title: 'Dark mode', body: 'A dark theme for the viewer.', areas: ['ui', 'render'] };
const url = (id: number) => `https://hub.example.org/ideas#idea-${id}`;
const work = (at = NOW) => processWrite(db, gh, REPO.id, at, undefined, { url, issueType: 'Feature' });
const ideaOf = async (id: number, reader = 'carla') => (await loadIdeas(db, REPO.id, reader)).find((i) => i.id === id);
const writes = async () =>
  (await db.select().from(githubWrites).orderBy(githubWrites.id)).map((w) => [w.kind, w.ideaId, w.number, w.state]);

describe('an idea', () => {
  it('starts with its author’s vote up, and counts the others up and down', async () => {
    const { id } = await proposeIdea(db, DRAFT, 'Carla');
    expect(await ideaOf(id)).toMatchObject({ state: 'voting', score: { up: 1, down: 0, net: 1 }, mine: 1 });

    expect(await voteOnIdea(db, id, 'bob', -1)).toBe('voted');
    expect(await voteOnIdea(db, id, 'Dana', 1)).toBe('voted');
    // A vote changed, then taken back: one vote each.
    expect(await voteOnIdea(db, id, 'BOB', 1)).toBe('voted');
    expect(await voteOnIdea(db, id, 'bob', 0)).toBe('voted');
    expect(await ideaOf(id, 'bob')).toMatchObject({ score: { up: 2, down: 0, net: 2 }, mine: 0 });
    expect(await writes()).toEqual([]);
  });

  it('is never approved by its votes: a planner approves it, named on it, its issue queued, and its votes stop', async () => {
    const { id } = await proposeIdea(db, DRAFT, 'Carla');
    for (const who of ['bob', 'dana', 'frank', 'gus', 'hana', 'ivo'])
      expect(await voteOnIdea(db, id, who, 1)).toBe('voted');
    expect(await ideaOf(id)).toMatchObject({ state: 'voting', score: { net: 7 }, approvedBy: null, approvedAt: null });
    expect(await writes()).toEqual([]);

    expect(await approveIdea(db, id, 'pm', true)).toBe('done');
    expect(await ideaOf(id)).toMatchObject({
      state: 'approved',
      stage: 'approved',
      approvedBy: 'pm',
      write: { state: 'queued' },
    });
    expect((await ideaOf(id))?.approvedAt).toEqual(expect.any(String));
    expect(await writes()).toEqual([['open-issue', id, null, 'queued']]);
    // Asked for by the planner who approved it.
    expect((await db.select().from(githubWrites))[0]?.askedBy).toBe('pm');
    expect(await approveIdea(db, id, 'other-pm', true)).toBe('closed');
    expect((await ideaOf(id))?.approvedBy).toBe('pm');
    expect(await approveIdea(db, 999, 'pm', true)).toBe('missing');
    expect(await voteOnIdea(db, id, 'jo', -1)).toBe('closed');
    expect(await editIdea(db, id, DRAFT, 'Carla', false)).toBe('closed');
    expect(await withdrawIdea(db, id, 'Carla', false)).toBe('closed');
  });

  it('is changed by its author or a planner only, while voting; declined by a planner with why', async () => {
    const { id } = await proposeIdea(db, DRAFT, 'Carla');
    expect(await editIdea(db, id, { title: 'Night mode', body: '', areas: ['ui'] }, 'bob', false)).toBe('forbidden');
    expect(await editIdea(db, id, { title: 'Night mode', body: '', areas: ['ui'] }, 'carla', false)).toBe('done');
    expect(await editIdea(db, id, { title: 'Night theme', body: 'x', areas: ['ui'] }, 'pm', true)).toBe('done');
    expect(await ideaOf(id)).toMatchObject({ title: 'Night theme', body: 'x', areas: ['ui'] });
    expect(await declineIdea(db, id, 'pm', 'The theme follows the OS already')).toBe('done');
    expect(await ideaOf(id)).toMatchObject({
      stage: 'declined',
      declined: { by: 'pm', reason: 'The theme follows the OS already' },
    });
    expect(await voteOnIdea(db, id, 'bob', 1)).toBe('closed');
    // Declined is final: no planner approves it then.
    expect(await approveIdea(db, id, 'pm', true)).toBe('closed');

    const other = await proposeIdea(db, DRAFT, 'Carla');
    expect(await withdrawIdea(db, other.id, 'bob', false)).toBe('forbidden');
    expect(await withdrawIdea(db, other.id, 'Carla', false)).toBe('done');
    expect(await ideaOf(other.id)).toBeUndefined();
  });

  it('approved with the switch off waits for its issue, named on it all the same', async () => {
    const { id } = await proposeIdea(db, DRAFT, 'Carla');
    expect(await approveIdea(db, id, 'pm', false)).toBe('done');
    expect(await ideaOf(id)).toMatchObject({ state: 'approved', approvedBy: 'pm', write: null });
    expect(await writes()).toEqual([]);
  });
});

describe('its issue', () => {
  const approve = async (write = true) => {
    const { id } = await proposeIdea(db, DRAFT, 'Carla');
    expect(await voteOnIdea(db, id, 'bob', 1)).toBe('voted');
    expect(await approveIdea(db, id, 'pm', write)).toBe('done');
    return id;
  };

  it('is opened by the queue as the App, crediting the author, the planner and the votes, and kept', async () => {
    const id = await approve();
    expect(await work()).toMatchObject({ kind: 'open-issue', number: 200, state: 'done' });
    expect(gh.opened).toEqual([
      {
        title: 'Dark mode',
        body: [
          'A dark theme for the viewer.',
          '',
          '---',
          'Feature idea proposed by @Carla and approved by @pm on the Aurora Hub. Votes: 2 up, 0 down (net 2).',
          `Idea: ${url(id)}`,
        ].join('\n'),
        // Its areas as labels, the Feature type: the repository's issue rules.
        labels: ['ui', 'render'],
        type: 'Feature',
      },
    ]);
    expect(await writes()).toEqual([['open-issue', id, 200, 'done']]);
    const [stored] = await db.select().from(issues).where(eq(issues.number, 200));
    expect(stored).toMatchObject({ state: 'open', labels: [], assignees: [] });
    expect(await ideaOf(id)).toMatchObject({
      state: 'issued',
      stage: 'issue-open',
      issue: { number: 200, url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/200', state: 'open' },
      write: null,
    });
    expect(await work()).toBeNull();
    expect((await loadWriteLog(db)).map((l) => [l.by, l.text, l.number])).toEqual([
      ['pm', "got #200 opened on GitHub for Carla's idea", 200],
    ]);
  });

  it('is followed through the PRs that close or refer to it', async () => {
    const id = await approve();
    await work();
    const pr = (number: number, state: 'open' | 'merged', o: { closes?: number[]; refs?: number[] }) => ({
      repoId: REPO.id,
      number,
      title: `PR ${number}`,
      url: `https://github.com/x/pull/${number}`,
      state,
      closesIssues: o.closes ?? [],
      refsIssues: o.refs ?? [],
      updatedAt: NOW.toISOString(),
    });
    await db.insert(pullRequests).values([pr(300, 'open', { refs: [200] }), pr(301, 'open', { closes: [12] })]);
    expect(await ideaOf(id)).toMatchObject({ stage: 'in-pr', prs: [{ number: 300, state: 'open' }] });
    await db.insert(pullRequests).values(pr(302, 'merged', { closes: [200] }));
    expect(await ideaOf(id)).toMatchObject({
      stage: 'merged',
      prs: [
        { number: 302, state: 'merged' },
        { number: 300, state: 'open' },
      ],
    });
  });

  it('is never tried twice after an unknown failure: a planner tries again; a rate limit just waits', async () => {
    const id = await approve();
    gh.fail = new GitHubRateLimitError(new Date(NOW.getTime() + 60_000), 'core quota used up');
    expect(await work()).toMatchObject({ state: 'queued' });
    gh.fail = new Error('socket hang up');
    expect(await work(new Date(NOW.getTime() + 61_000))).toMatchObject({ state: 'failed', number: null });
    expect(await ideaOf(id)).toMatchObject({ state: 'approved', write: { state: 'failed', error: 'socket hang up' } });
    expect((await loadWriteLog(db))[0]).toMatchObject({
      text: "couldn't get the issue of Carla's idea opened on GitHub (socket hang up)",
      number: null,
    });

    gh.fail = null;
    expect(await retryIdeaIssue(db, id, 'pm')).toBe(true);
    expect(await retryIdeaIssue(db, id, 'pm')).toBe(false);
    expect(await work(new Date(NOW.getTime() + 62_000))).toMatchObject({ state: 'done', number: 200 });
    expect(await retryIdeaIssue(db, id, 'pm')).toBe(false);
  });

  it('waits while the switch is off, and is queued once it is on', async () => {
    const id = await approve(false);
    expect(await writes()).toEqual([]);
    expect(await ideaOf(id)).toMatchObject({ state: 'approved', write: null });
    expect(await queueApproved(db)).toEqual([id]);
    expect(await queueApproved(db)).toEqual([]);
    // Asked for by the planner who approved it, not the Hub.
    expect((await db.select().from(githubWrites)).map((w) => w.askedBy)).toEqual(['pm']);
    // Turned off again before it was sent: cancelled, then queued again at the next start with it on.
    await abandonQueued(db, [...SWITCHED.claims, ...SWITCHED.status], NOW);
    expect(await writes()).toEqual([['open-issue', id, null, 'cancelled']]);
    expect(await queueApproved(db)).toEqual([id]);
    expect(await work()).toMatchObject({ state: 'done' });
  });

  it('is never sent again by itself when it was left mid-way: GitHub may have opened it', async () => {
    const id = await approve();
    const sending = () =>
      db.update(githubWrites).set({ state: 'sending', attempts: 1 }).where(eq(githubWrites.ideaId, id));
    // A restart while it was being opened.
    await sending();
    await requeueSending(db, NOW);
    expect(await writes()).toEqual([['open-issue', id, null, 'failed']]);
    expect(await ideaOf(id)).toMatchObject({ state: 'approved', write: { state: 'failed', error: INTERRUPTED } });
    expect(await work()).toBeNull();
    expect(gh.opened).toEqual([]);

    // The same when the switch was turned off meanwhile: not cancelled, so the next start with it on doesn't queue it.
    expect(await retryIdeaIssue(db, id, 'pm')).toBe(true);
    await db.update(githubWrites).set({ state: 'sending' }).where(eq(githubWrites.state, 'queued'));
    await abandonQueued(db, [...SWITCHED.claims, ...SWITCHED.status], NOW);
    expect((await writes()).at(-1)?.[3]).toBe('failed');
    expect(await queueApproved(db)).toEqual([]);
  });

  it('is left alone when only the claims are switched off', async () => {
    await approve();
    await abandonQueued(db, [...SWITCHED.status, ...SWITCHED.ideas], NOW);
    expect((await writes())[0]?.[3]).toBe('queued');
  });

  it('names only labels the repository has, and is not opened with none: the Hub never creates a label', async () => {
    gh.labels = new Set(['ui']);
    const id = await approve();
    await work();
    expect(gh.opened[0]?.labels).toEqual(['ui']);
    expect((await ideaOf(id))?.state).toBe('issued');

    gh.labels = new Set();
    const { id: other } = await proposeIdea(db, { ...DRAFT, title: 'Other' }, 'Carla');
    await approveIdea(db, other, 'pm', true);
    expect(await work()).toMatchObject({ state: 'failed' });
    expect(gh.opened).toHaveLength(1);
    expect(await ideaOf(other)).toMatchObject({ state: 'approved', write: { state: 'failed', error: NO_AREA_LABEL } });
  });

  it('is cancelled when the idea no longer waits for it', async () => {
    const id = await approve();
    await db.update(featureIdeas).set({ state: 'declined' }).where(eq(featureIdeas.id, id));
    expect(await work()).toMatchObject({ state: 'cancelled' });
    expect(gh.opened).toEqual([]);
  });
});

describe('the routes', () => {
  let app: FastifyInstance;
  let widgets: WidgetService;
  let woken: number;
  const cookies: Record<string, string> = {};
  const PEOPLE = {
    pm: { id: 1, login: 'pm', roles: ['planner'] },
    bob: { id: 2, login: 'bob', roles: ['dev'] },
    quinn: { id: 3, login: 'quinn', roles: ['qa'] },
    carla: { id: 7, login: 'Carla', roles: ['contributor'] },
  };

  const start = async (ideas: boolean) => {
    woken = 0;
    const bus = localBus();
    widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
    await ownersOf(db, ['pm']).pin('pm', 1);
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      owners: ['pm'],
      repo: { owner: REPO.owner, name: REPO.name },
      writes: { claims: false, ideas, queued: () => woken++ },
      auth: {
        publicUrl: ORIGIN,
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => ({ ...PEOPLE.pm, name: null, avatarUrl: null }) },
        isMember: async (login) => ({
          state: 'active',
          roles: Object.values(PEOPLE).find((p) => p.login === login)?.roles ?? ['dev'],
        }),
      },
    });
    for (const [k, p] of Object.entries(PEOPLE))
      cookies[k] = await createSession(
        db,
        { id: p.id, login: p.login, name: null, avatarUrl: null },
        new Date(),
        p.roles,
      );
  };
  afterEach(async () => {
    widgets?.stop();
    await app?.close();
  });
  const send = (who: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      payload,
      headers: { origin: ORIGIN },
      cookies: { [SESSION_COOKIE]: cookies[who] as string },
    });
  const read = async (who: string) =>
    (
      await app.inject({ url: '/api/ideas', cookies: { [SESSION_COOKIE]: cookies[who] as string } })
    ).json() as IdeasAnswer;

  it('let the team propose and vote, and a contributor read only', async () => {
    await start(true);
    const made = await send('bob', 'POST', '/api/ideas', DRAFT);
    expect(made.statusCode).toBe(201);
    const { id } = made.json() as { id: number };
    expect((await send('quinn', 'PUT', `/api/ideas/${id}/vote`, { value: -1 })).statusCode).toBe(204);
    expect((await send('carla', 'PUT', `/api/ideas/${id}/vote`, { value: 1 })).statusCode).toBe(403);
    expect((await send('carla', 'POST', '/api/ideas', DRAFT)).statusCode).toBe(403);
    expect((await send('bob', 'PUT', `/api/ideas/${id}/vote`, { value: 2 })).statusCode).toBe(400);
    expect((await send('bob', 'POST', '/api/ideas', { title: '' })).statusCode).toBe(400);

    const carla = await read('carla');
    expect(carla).toMatchObject({ canVote: false, planner: false, opensIssues: true });
    expect(carla).not.toHaveProperty('threshold');
    expect(carla.ideas).toEqual([expect.objectContaining({ id, author: 'bob', score: { up: 1, down: 1, net: 0 } })]);
    expect((await read('quinn')).ideas[0]?.mine).toBe(-1);
    // Another origin is refused, as every write of the Hub.
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: `/api/ideas/${id}/vote`,
          payload: { value: 1 },
          headers: { origin: 'https://evil.example' },
          cookies: { [SESSION_COOKIE]: cookies.bob as string },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('let only a planner approve an idea, naming them, queue its issue and wake the worker', async () => {
    await start(true);
    const { id } = (await send('bob', 'POST', '/api/ideas', DRAFT)).json() as { id: number };
    // Votes never approve it, however many.
    expect((await send('quinn', 'PUT', `/api/ideas/${id}/vote`, { value: 1 })).statusCode).toBe(204);
    expect((await send('pm', 'PUT', `/api/ideas/${id}/vote`, { value: 1 })).statusCode).toBe(204);
    expect(woken).toBe(0);
    expect(await writes()).toEqual([]);
    // The threshold is gone.
    expect((await send('pm', 'PUT', '/api/ideas/threshold', { threshold: 1 })).statusCode).toBe(404);

    expect((await send('bob', 'POST', `/api/ideas/${id}/approve`)).statusCode).toBe(403);
    expect((await send('carla', 'POST', `/api/ideas/${id}/approve`)).statusCode).toBe(403);
    expect((await send('pm', 'POST', `/api/ideas/${id}/approve`)).statusCode).toBe(204);
    expect(woken).toBe(1);
    expect(await writes()).toEqual([['open-issue', id, null, 'queued']]);
    expect((await send('pm', 'POST', `/api/ideas/${id}/approve`)).statusCode).toBe(409);
    expect((await send('pm', 'POST', '/api/ideas/999/approve')).statusCode).toBe(404);
    expect((await send('pm', 'PUT', `/api/ideas/${id}/vote`, { value: -1 })).statusCode).toBe(409);
    expect((await read('bob')).ideas[0]).toMatchObject({
      stage: 'approved',
      approvedBy: 'pm',
      write: { state: 'queued' },
    });
  });

  it('queue nothing with the switch off', async () => {
    await start(false);
    const { id } = (await send('bob', 'POST', '/api/ideas', DRAFT)).json() as { id: number };
    expect((await send('pm', 'POST', `/api/ideas/${id}/approve`)).statusCode).toBe(204);
    expect((await read('bob')).ideas[0]).toMatchObject({ state: 'approved', approvedBy: 'pm' });
    expect(await writes()).toEqual([]);
    expect(woken).toBe(0);
    expect((await read('bob')).opensIssues).toBe(false);
    expect((await send('pm', 'POST', `/api/ideas/${id}/retry`)).statusCode).toBe(409);
  });

  it("leave out a linked PR the reader's access doesn't show", async () => {
    await start(true);
    const [idea] = await db
      .insert(featureIdeas)
      .values({ title: 'Dark mode', author: 'bob', state: 'issued', issueNumber: 200 })
      .returning({ id: featureIdeas.id });
    await db.insert(pullRequests).values({
      repoId: REPO.id,
      number: 300,
      title: 'feat: a dark theme',
      url: 'https://github.com/x/pull/300',
      state: 'open',
      authorLogin: 'erin',
      refsIssues: [200],
      updatedAt: NOW.toISOString(),
    });
    const prsOf = async (who: string) =>
      (await read(who)).ideas.find((i) => i.id === idea?.id)?.prs.map((p) => p.number);
    expect(await prsOf('pm')).toEqual([300]);
    // A dev sees their own PRs and their areas': not erin's.
    expect(await prsOf('bob')).toEqual([]);
  });

  it('let a planner decline an idea with why, and its author or a planner change it', async () => {
    await start(true);
    const { id } = (await send('bob', 'POST', '/api/ideas', DRAFT)).json() as { id: number };
    expect((await send('quinn', 'PATCH', `/api/ideas/${id}`, { title: 'Mine now', areas: ['ui'] })).statusCode).toBe(
      403,
    );
    expect((await send('bob', 'PATCH', `/api/ideas/${id}`, { title: 'Dark theme', areas: ['ui'] })).statusCode).toBe(
      204,
    );
    expect((await send('bob', 'POST', `/api/ideas/${id}/decline`, { reason: 'no' })).statusCode).toBe(403);
    expect((await send('pm', 'POST', `/api/ideas/${id}/decline`, { reason: ' ' })).statusCode).toBe(400);
    expect((await send('pm', 'POST', `/api/ideas/${id}/decline`, { reason: 'Out of scope' })).statusCode).toBe(204);
    expect((await read('bob')).ideas[0]).toMatchObject({
      title: 'Dark theme',
      stage: 'declined',
      declined: { by: 'pm', reason: 'Out of scope' },
    });
    expect((await send('bob', 'DELETE', `/api/ideas/${id}`)).statusCode).toBe(409);
    expect((await send('bob', 'DELETE', '/api/ideas/999')).statusCode).toBe(404);
  });
});
