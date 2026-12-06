import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { setAccessRule } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { checkRollups, pullRequests, syncMeta, webhookDeliveries } from '../../src/db/schema.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { checkState, checksOf } from '../../src/http/pr-detail.js';
import { buildServer } from '../../src/http/server.js';
import { judge } from '../../src/http/status.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { NEXT_COUNT, nextToReview, type Snapshot, type SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const ALICE = { id: 101, login: 'alice', name: null, avatarUrl: null };
const NOW = new Date('2026-11-26T12:00:00Z');

describe('checks', () => {
  it('read each check as one state, failed first', () => {
    const list = checksOf([
      {
        kind: 'CheckRun',
        name: 'lint',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        startedAt: null,
        url: 'https://x/1',
      },
      { kind: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: null },
      { kind: 'CheckRun', name: 'build', status: 'IN_PROGRESS', conclusion: null, startedAt: null },
      { kind: 'CheckRun', name: 'macos', status: 'COMPLETED', conclusion: 'SKIPPED', startedAt: null },
      { kind: 'StatusContext', context: 'deploy', state: 'ERROR' },
    ]);
    expect(list.map((c) => [c.name, c.state])).toEqual([
      ['deploy', 'failure'],
      ['tests', 'failure'],
      ['build', 'pending'],
      ['lint', 'success'],
      ['macos', 'neutral'],
    ]);
    expect(list.find((c) => c.name === 'lint')?.url).toBe('https://x/1');
    expect(checkState({ kind: 'StatusContext', context: 'x', state: 'PENDING' })).toBe('pending');
  });
});

describe('next to review', () => {
  const snapPr = (n: number, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/x/pull/${n}`,
    author: 'bob',
    authorAssociation: 'MEMBER',
    isBot: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    labels: [],
    headSha: null,
    headRef: null,
    headRepoFullName: null,
    updatedAt: '2026-11-25T00:00:00Z',
    createdAt: `2026-11-${String(10 + (n % 10)).padStart(2, '0')}T00:00:00Z`,
    state: classify(fromGraphQl(pr(n, { rollup: 'SUCCESS' }))),
    awaitingApproval: [],
    closesIssues: [],
    ...extra,
  });
  const snap = (prs: SnapshotPr[], reviewsPosted: Snapshot['reviewsPosted'] = []): Snapshot => ({
    ...EMPTY_PHASE2,
    prs,
    issues: [],
    computedAt: NOW.toISOString(),
    agents: [],
    staleDays: 7,
    reviewsPosted,
  });

  it('suggests ready PRs that are not mine, not taken, not conflicting, the oldest first', () => {
    const list = nextToReview(
      'alice',
      snap([
        snapPr(1),
        snapPr(2, { author: 'alice' }),
        snapPr(3, { reviewing: ['carol'] }),
        snapPr(4, { mergeable: 'CONFLICTING' }),
        snapPr(5, { isDraft: true }),
        // One more ready PR than the places: the newest is left for later.
        ...Array.from({ length: NEXT_COUNT }, (_, i) =>
          snapPr(6 + i, { createdAt: new Date(Date.UTC(2026, 10, 12 + i)).toISOString() }),
        ),
      ]),
    );
    expect(list.map((p) => p.item.number)).toEqual([1, ...Array.from({ length: NEXT_COUNT - 1 }, (_, i) => 6 + i)]);
  });

  it('leaves out a PR I reviewed since its last update', () => {
    const prs = [snapPr(1), snapPr(6)];
    expect(
      nextToReview('alice', snap(prs, [{ pr: 1, author: 'Alice', at: '2026-11-25T10:00:00Z' }])).map(
        (p) => p.item.number,
      ),
    ).toEqual([6]);
    // Updated after my review: back on the list.
    expect(
      nextToReview('alice', snap(prs, [{ pr: 1, author: 'alice', at: '2026-11-24T10:00:00Z' }])).map(
        (p) => p.item.number,
      ),
    ).toEqual([1, 6]);
  });
});

describe('the status health', () => {
  const base = {
    access: 'token',
    startedAt: NOW.toISOString(),
    sync: {
      backfillAt: '2026-11-26T08:00:00Z',
      reconcileAt: '2026-11-26T11:55:00Z',
      issuesAt: null,
      tasksAt: null,
      quota: { remaining: 4000, at: NOW.toISOString() },
    },
    webhooks: { lastAt: null, lastEvent: null, day: { done: 0, pending: 0, failed: 0 }, failures: [] },
    reporters: [],
    discord: null,
    push: { devices: 0 },
  };
  it('is ok when GitHub was read lately and nothing failed', () => {
    expect(judge(base, NOW, 10)).toEqual({ health: 'ok', notes: [] });
  });
  it('warns, then is down, as reads fall behind; warns on failures and a low quota', () => {
    expect(judge({ ...base, sync: { ...base.sync, reconcileAt: '2026-11-26T11:30:00Z' } }, NOW, 10).health).toBe(
      'warn',
    );
    expect(judge({ ...base, sync: { ...base.sync, reconcileAt: '2026-11-26T10:00:00Z' } }, NOW, 10).health).toBe(
      'down',
    );
    expect(judge({ ...base, access: 'none' }, NOW, 10).health).toBe('down');
    const many = judge(
      {
        ...base,
        sync: { ...base.sync, quota: { remaining: 120, at: NOW.toISOString() } },
        webhooks: { ...base.webhooks, day: { done: 3, pending: 0, failed: 2 } },
        discord: { lastOkAt: '2026-11-26T09:00:00Z', lastErrorAt: '2026-11-26T10:00:00Z' },
        push: { devices: 1, lastOkAt: '2026-11-26T11:00:00Z', lastErrorAt: '2026-11-26T10:00:00Z' },
      },
      NOW,
      10,
    );
    expect(many.health).toBe('warn');
    expect(many.notes).toEqual([
      'Only 120 GitHub points left this hour.',
      '2 webhook deliveries failed in the last day.',
      'The last Discord message failed.',
    ]);
  });
});

describe('the panel and status routes', () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: FastifyInstance;
  let token: string;
  beforeEach(async () => {
    ({ db, close } = await testDb());
    // Read as a dev who sees every PR and issue and no QA work, as a planner can set the role: the rule itself is tested in test/access.
    await setAccessRule(db, { role: 'dev' }, { ...EVERYTHING, qa: 'none' }, 'pm');
    await upsertRepoInfo(db, REPO);
    const node = {
      ...pr(42, {
        rollup: 'FAILURE',
        comments: [
          [
            '2026-11-26T09:00:00Z',
            '## Review\n\n**Verdict: ⚠️ needs a decision**: pick.\n### Findings\n- For the human to decide: A or B',
          ],
        ],
      }),
      headRefOid: 'a'.repeat(40),
      mergeable: 'CONFLICTING' as const,
      body: 'Refs #1\n\nNo heading at all.',
    };
    await db.transaction((tx) => storePrNode(tx, REPO.id, node, NOW.toISOString()));
    await recomputePrStates(db, REPO.id, []);
    await db
      .insert(checkRollups)
      .values({
        repoId: REPO.id,
        sha: 'a'.repeat(40),
        state: 'FAILURE',
        contexts: [
          {
            kind: 'CheckRun',
            name: 'tests',
            status: 'COMPLETED',
            conclusion: 'FAILURE',
            startedAt: null,
            url: 'https://github.com/x/runs/1',
          },
        ],
      })
      .onConflictDoUpdate({
        target: [checkRollups.repoId, checkRollups.sha],
        set: {
          contexts: [
            {
              kind: 'CheckRun',
              name: 'tests',
              status: 'COMPLETED',
              conclusion: 'FAILURE',
              startedAt: null,
              url: 'https://github.com/x/runs/1',
            },
          ],
        },
      });
    await db.insert(syncMeta).values([
      { key: 'backfill', value: { at: '2026-11-26T08:00:00Z' } },
      { key: 'reconcile', value: { at: '2026-11-26T11:58:00Z' } },
      { key: 'quota', value: { remaining: 4321, at: '2026-11-26T11:58:00Z' } },
    ]);
    await db.insert(webhookDeliveries).values({
      id: 'd1',
      event: 'issue_comment',
      status: 'failed',
      error: 'Error: boom\n    at handler (/app/dist/index.js:1:2)',
      receivedAt: '2026-11-26T11:00:00Z',
    });
    const bus = localBus();
    const widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
    app = await buildServer({
      db,
      bus,
      widgets,
      webhookSecret: 'x',
      status: { access: 'token', startedAt: '2026-11-26T07:00:00Z' },
      auth: {
        publicUrl: 'https://hub.example.test',
        org: 'Aurora-Viewer',
        teams: ['Devs'],
        sessionSecret: 'a-session-secret-of-at-least-32-characters',
        oauth: { authorizeUrl: () => '', userFromCode: async () => ALICE },
        isMember: async () => ({ state: 'active', roles: ['dev'] }),
        now: () => NOW,
      },
    });
    await createSession(db, ALICE, NOW, ['dev']);
    token = (await createApiToken(db, ALICE.id, 'read', NOW))?.token as string;
  });
  afterEach(async () => {
    await app.close();
    await close();
  });
  const get = (url: string) => app.inject({ url, headers: { authorization: `Bearer ${token}` } });

  it('give one PR in full: checks with links, the review findings, the conflict', async () => {
    const res = await get('/api/prs/42');
    expect(res.statusCode).toBe(200);
    const d = res.json();
    expect(d.pr).toMatchObject({ number: 42, conflicting: true });
    expect(d.checks).toEqual([
      { name: 'tests', state: 'failure', url: 'https://github.com/x/runs/1', startedAt: null },
    ]);
    expect(d.review).toMatchObject({ note: 'pick.', decisions: ['For the human to decide: A or B'] });
    expect(d.review.url).toMatch(/#issuecomment-\d+$/);
    // The description check's sentence, with the template's address filled in.
    expect(d.description.templateUrl).toBe(
      'https://github.com/Aurora-Viewer/Aurora-Viewer/blob/HEAD/.github/pull_request_template.md',
    );
    expect(d.description.problems.map((p: { part: string }) => p.part)).toEqual(['Sections']);
    expect(d.description.problems[0].text).toContain(
      '[template](https://github.com/Aurora-Viewer/Aurora-Viewer/blob/HEAD/.github/pull_request_template.md)',
    );
    expect((await get('/api/prs/999')).statusCode).toBe(404);
    expect((await get('/api/prs/abc')).statusCode).toBe(400);
    expect((await db.select({ m: pullRequests.mergeable }).from(pullRequests))[0]?.m).toBe('CONFLICTING');
  });

  it('give a merged PR too, without its card view, and never a bot PR', async () => {
    const merged = { ...pr(43), state: 'MERGED' as const, title: 'fix(ui): merged', mergedAt: '2026-11-25T10:00:00Z' };
    const bot = { ...pr(44), state: 'MERGED' as const, author: { login: 'renovate[bot]', __typename: 'Bot' } };
    for (const n of [merged, bot]) await db.transaction((tx) => storePrNode(tx, REPO.id, n, NOW.toISOString()));
    const d = (await get('/api/prs/43')).json();
    expect(d).toMatchObject({
      pr: null,
      state: 'merged',
      mergedAt: '2026-11-25T10:00:00.000Z',
      summary: { title: 'fix(ui): merged', author: 'someone' },
      // The check only reads open PRs.
      description: null,
    });
    expect((await get('/api/prs/44')).statusCode).toBe(404);
    // An open PR keeps its card view and gets the summary as well.
    expect((await get('/api/prs/42')).json()).toMatchObject({ state: 'open', summary: { title: 'PR 42' } });
  });

  it('give the Hub status', async () => {
    const s = (await get('/api/status')).json();
    expect(s).toMatchObject({
      health: 'warn',
      access: 'token',
      sync: { reconcileAt: '2026-11-26T11:58:00Z', quota: { remaining: 4321 } },
      webhooks: { day: { failed: 1 }, failures: [{ event: 'issue_comment', error: 'Error: boom' }] }, // no stack trace
    });
    expect(s.notes).toEqual(['1 webhook deliveries failed in the last day.']);
    expect((await app.inject({ url: '/api/status' })).statusCode).toBe(401);
  });
});
