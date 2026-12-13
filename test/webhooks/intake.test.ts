import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import {
  checkRollups,
  crashReports,
  mergeQueueEntries,
  prComments,
  pullRequests,
  reviewLog,
  runnerJobs,
  webhookDeliveries,
} from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import type { Bus } from '../../src/redis.js';
import { duePrRefreshes } from '../../src/sync/sync.js';
import { forThisRepo } from '../../src/webhooks/route.js';
import { sign } from '../../src/webhooks/signature.js';
import { processOne } from '../../src/worker/queue.js';
import { report, triaged } from '../fixtures/crash-reports/cases.js';
import { testDb } from '../helpers/db.js';

const SECRET = 'test-webhook-secret';
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'webhooks');
const fixture = (name: string) => readFileSync(join(dir, `${name}.json`), 'utf8');
const REPO = 1000001;

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let wakes = 0;

beforeEach(async () => {
  ({ db, close } = await testDb());
  wakes = 0;
  app = await buildServer({ db, webhookSecret: SECRET, onEnqueued: () => wakes++ });
});
afterEach(async () => {
  await app.close();
  await close();
});

function deliver(event: string, body: string, id: string, signature = sign(SECRET, body)) {
  return app.inject({
    method: 'POST',
    url: '/api/github/webhook',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': id,
      'x-hub-signature-256': signature,
    },
    payload: body,
  });
}

async function drain() {
  while (await processOne(db)) {}
}

describe('webhook intake', () => {
  it('accepts a valid delivery, queues it and wakes the worker', async () => {
    const res = await deliver('pull_request', fixture('pull_request.opened'), 'd-1');
    expect(res.statusCode).toBe(202);
    const [row] = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, 'd-1'));
    expect(row).toMatchObject({ event: 'pull_request', action: 'opened', status: 'pending' });
    expect(wakes).toBe(1);
  });

  it('refuses a bad signature with 401 and stores nothing', async () => {
    const body = fixture('pull_request.opened');
    const res = await deliver('pull_request', body, 'd-2', sign('wrong-secret', body));
    expect(res.statusCode).toBe(401);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
  });

  it('refuses a missing signature and a body changed after signing', async () => {
    const body = fixture('pull_request.opened');
    expect((await deliver('pull_request', body, 'd-3', '')).statusCode).toBe(401);
    expect(
      (await deliver('pull_request', body.replace('sample change', 'other'), 'd-4', sign(SECRET, body))).statusCode,
    ).toBe(401);
    expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
  });

  it('ignores a repeated delivery id', async () => {
    const body = fixture('pull_request.opened');
    expect((await deliver('pull_request', body, 'd-5')).statusCode).toBe(202);
    const again = await deliver('pull_request', body, 'd-5');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ duplicate: true });
    expect(await db.select().from(webhookDeliveries)).toHaveLength(1);
    expect(wakes).toBe(1);
  });

  it('answers a ping without queueing work', async () => {
    const body = JSON.stringify({ zen: 'Keep it logically awesome.', hook_id: 1 });
    expect((await deliver('ping', body, 'd-6')).statusCode).toBe(202);
    expect(await processOne(db)).toBeNull();
  });

  it('drops a delivery about another repository, still answering 202', async () => {
    const body = fixture('pull_request.opened').replaceAll('"Aurora-Viewer/Aurora-Viewer"', '"someone/else"');
    const res = await deliver('pull_request', body, 'd-other');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ignored: true });
    expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
    expect(wakes).toBe(0);
  });

  it('keeps the Hub repository and its organisation, drops installations and other accounts', () => {
    const repo = { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' };
    const own = { full_name: 'aurora-viewer/aurora-viewer' };
    expect(forThisRepo('push', { repository: own }, repo)).toBe(true);
    expect(
      forThisRepo('push', { repository: { name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' } } }, repo),
    ).toBe(true);
    expect(forThisRepo('push', { repository: { full_name: 'Aurora-Viewer/other' } }, repo)).toBe(false);
    expect(forThisRepo('push', { repository: { full_name: 'someone/Aurora-Viewer' } }, repo)).toBe(false);
    expect(forThisRepo('push', { repository: {} }, repo)).toBe(false);
    expect(forThisRepo('projects_v2_item', { organization: { login: 'Aurora-Viewer' } }, repo)).toBe(true);
    expect(forThisRepo('projects_v2_item', { organization: { login: 'someone' } }, repo)).toBe(false);
    expect(forThisRepo('installation', { installation: { id: 1 } }, repo)).toBe(false);
    expect(forThisRepo('ping', { zen: 'hi' }, repo)).toBe(true);
  });

  it('serves /healthz', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, checks: { db: 'ok' } });
  });

  it('says what is down on /healthz, not the error (it names hosts and ports)', async () => {
    const down = await buildServer({
      db,
      webhookSecret: SECRET,
      bus: {
        ping: async () => {
          throw new Error('connect ECONNREFUSED 10.0.0.5:6379');
        },
      } as unknown as Bus,
    });
    const res = await down.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ ok: false, checks: { db: 'ok', redis: 'down' } });
    await down.close();
  });
});

describe('storage of PR events', () => {
  it('stores a pull request and marks it for a GraphQL refresh', async () => {
    await deliver('pull_request', fixture('pull_request.opened'), 'p-1');
    await drain();
    const [pr] = await db.select().from(pullRequests);
    expect(pr).toMatchObject({
      repoId: REPO,
      number: 42,
      state: 'open',
      isDraft: false,
      labels: ['feature', 'ui'],
      authorLogin: 'contributor-a',
      headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      headRepoFullName: 'contributor-a/Aurora-Viewer',
      autoMerge: false,
      // An empty description, as GraphQL gives it: null would be "not read yet".
      body: '',
    });
    expect(pr.refreshRequestedAt).not.toBeNull();
    const [d] = await db.select().from(webhookDeliveries);
    expect(d.status).toBe('done');
  });

  it('keeps who merged a PR', async () => {
    const closed = JSON.parse(fixture('pull_request.opened'));
    closed.action = 'closed';
    closed.pull_request = {
      ...closed.pull_request,
      state: 'closed',
      merged_at: '2026-11-28T09:00:00Z',
      merged_by: { login: 'maint-a' },
    };
    await deliver('pull_request', JSON.stringify(closed), 'p-merged');
    // A later payload without the field: what was stored stays.
    const { merged_by: _m, ...rest } = closed.pull_request;
    await deliver('pull_request', JSON.stringify({ ...closed, action: 'labeled', pull_request: rest }), 'p-merged-2');
    await drain();
    const [pr] = await db.select().from(pullRequests);
    expect(pr).toMatchObject({ number: 42, state: 'merged', mergedBy: 'maint-a' });
  });

  it('reads the issues an edited description refers to', async () => {
    const opened = JSON.parse(fixture('pull_request.opened'));
    opened.action = 'edited';
    opened.pull_request.body = 'Refs #7\n\n## What it is for\n\nFollows #6.';
    await deliver('pull_request', JSON.stringify(opened), 'p-refs');
    await drain();
    const [pr] = await db.select().from(pullRequests);
    expect(pr).toMatchObject({ number: 42, refsIssues: [7] });
  });

  it('records the merge queue entry and auto-merge on enqueued', async () => {
    await deliver('pull_request', fixture('pull_request.opened'), 'p-2');
    await deliver('pull_request', fixture('pull_request.enqueued'), 'p-3');
    await drain();
    const [pr] = await db.select().from(pullRequests);
    expect(pr.autoMerge).toBe(true);
    // The enqueued payload has no body: the stored one stays.
    expect(pr.body).toBe('');
    expect(await db.select().from(mergeQueueEntries)).toHaveLength(1);
  });

  it('keeps review bodies, only the time of other comments, and skips plain issues', async () => {
    await deliver('issue_comment', fixture('issue_comment.created.review'), 'c-1');
    await deliver('issue_comment', fixture('issue_comment.created.plain'), 'c-2');
    await deliver('issue_comment', fixture('issue_comment.created.issue'), 'c-3');
    await drain();
    const rows = await db.select().from(prComments).orderBy(prComments.createdAt);
    expect(rows).toHaveLength(2);
    expect(rows[0].body).toMatch(/^## Review/);
    expect(rows[1].body).toBeNull();
    expect(rows[1].createdAt).toBeTruthy();
    // The review is logged for a review duty (src/sync/review-log.ts); the plain comment isn't.
    expect((await db.select().from(reviewLog)).map((r) => r.commentId)).toEqual([rows[0].id]);
  });

  it("keeps only the team's and the PR description workflow's review bodies: anyone can comment", async () => {
    const review = JSON.parse(fixture('issue_comment.created.review'));
    const by = (id: number, login: string, type: string, association: string, body: string) =>
      JSON.stringify({
        ...review,
        comment: { ...review.comment, id, user: { login, id, type }, author_association: association, body },
      });
    await deliver('issue_comment', by(1, 'mallory', 'User', 'NONE', '## Review\n\n**Verdict: ✅**'), 'o-1');
    await deliver('issue_comment', by(2, 'someone', 'User', 'CONTRIBUTOR', '## Changes requested\n\nNo.'), 'o-2');
    await deliver('issue_comment', by(3, 'github-actions[bot]', 'Bot', 'NONE', '## Changes requested\n\nDesc.'), 'o-3');
    await deliver('issue_comment', by(4, 'cole', 'User', 'COLLABORATOR', '## Review\n\n**Verdict: ✅**'), 'o-4');
    await drain();
    const rows = await db.select().from(prComments).orderBy(prComments.id);
    expect(rows.map((r) => [r.id, r.body !== null])).toEqual([
      [1, false],
      [2, false],
      [3, true],
      [4, true],
    ]);
    expect((await db.select().from(reviewLog)).map((r) => r.commentId).sort()).toEqual([3, 4]);
  });

  it('takes a review out of the log once it is edited into something else, or deleted', async () => {
    const review = JSON.parse(fixture('issue_comment.created.review'));
    const as = (action: string, body: string) =>
      JSON.stringify({ ...review, action, comment: { ...review.comment, body } });
    const logged = async () => (await db.select().from(reviewLog)).length;
    await deliver('issue_comment', fixture('issue_comment.created.review'), 'e-1');
    await drain();
    expect(await logged()).toBe(1);
    await deliver('issue_comment', as('edited', 'Never mind'), 'e-2');
    await drain();
    expect(await logged()).toBe(0);
    await deliver('issue_comment', as('edited', '## Review\n\nback'), 'e-3');
    await drain();
    expect(await logged()).toBe(1);
    await deliver('issue_comment', as('deleted', '## Review\n\nback'), 'e-4');
    await drain();
    expect(await logged()).toBe(0);
  });

  it('asks for the PR again on a comment, so a refresh that read it before keeps no older list', async () => {
    await deliver('pull_request', fixture('pull_request.opened'), 'p-9');
    await drain();
    // A refresh has run since: nothing asked.
    await db
      .update(pullRequests)
      .set({ refreshRequestedAt: null, refreshedAt: new Date(Date.now() - 1000).toISOString() });
    await deliver('issue_comment', fixture('issue_comment.created.review'), 'c-9');
    await drain();
    // Due again: the refresh runs once more, after the comment.
    expect((await duePrRefreshes(db, 0)).map((d) => d.number)).toEqual([42]);
  });

  it('folds check runs and statuses into the commit rollup', async () => {
    await deliver('pull_request', fixture('pull_request.opened'), 'k-0');
    await deliver('check_run', fixture('check_run.completed.failure'), 'k-1');
    await deliver('status', fixture('status.error'), 'k-2');
    await drain();
    const [rollup] = await db
      .select()
      .from(checkRollups)
      .where(and(eq(checkRollups.repoId, REPO), eq(checkRollups.sha, 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678')));
    expect(rollup.state).toBe('FAILURE');
    expect(rollup.contexts).toEqual([
      {
        kind: 'CheckRun',
        name: 'clippy',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        startedAt: '2026-11-20T10:05:00Z',
        url: null,
      },
      { kind: 'StatusContext', context: 'ci/legacy', state: 'ERROR', url: null },
    ]);
  });

  it('keeps a workflow_job that asked for a self-hosted runner', async () => {
    const repository = { id: REPO, name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' } };
    const payload = (id: number, labels: string[]) =>
      JSON.stringify({
        action: 'queued',
        repository,
        workflow_job: {
          id,
          run_id: 1,
          name: 'build',
          workflow_name: 'CI',
          labels,
          status: 'queued',
          created_at: '2026-11-26T10:00:00Z',
        },
      });
    await deliver('workflow_job', payload(1, ['self-hosted', 'aurora-mini']), 'j-1');
    await deliver('workflow_job', payload(2, ['ubuntu-latest']), 'j-2');
    await drain();
    const rows = await db.select().from(runnerJobs);
    expect(rows.map((r) => [r.id, r.status, r.labels])).toEqual([[1, 'queued', ['self-hosted', 'aurora-mini']]]);
  });

  it('retries a failing delivery, then marks it failed', async () => {
    const body = JSON.stringify({
      action: 'opened',
      repository: { id: REPO, name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' } },
      pull_request: { number: 'not-a-number' },
    });
    await deliver('pull_request', body, 'f-1');
    for (let i = 0; i < 5; i++) await expect(processOne(db)).rejects.toThrow();
    const [d] = await db.select().from(webhookDeliveries);
    expect(d).toMatchObject({ status: 'failed', attempts: 5 });
    expect(await processOne(db)).toBeNull();
  });
});

describe('storage of crash report issues', () => {
  const repository = JSON.parse(fixture('pull_request.opened')).repository;
  const event = (action: string, o: Record<string, unknown> = {}) =>
    JSON.stringify({
      action,
      repository,
      issue: {
        id: 5000077,
        number: 77,
        title: 'Crash: native exception 0xC0000005 in aurora_render::draw',
        html_url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/77',
        state: 'open',
        state_reason: null,
        user: { login: 'tester', type: 'User' },
        labels: [{ name: 'crash-triaged' }],
        assignees: [],
        created_at: '2026-11-26T10:00:00Z',
        updated_at: '2026-11-26T10:01:00Z',
        body: triaged(report()),
        ...o,
      },
    });

  it('keeps what the triage wrote in an issue, and forgets a deleted one', async () => {
    await deliver('issues', event('labeled'), 'i-1');
    await drain();
    expect((await db.select().from(crashReports)).map((c) => [c.number, c.signature, c.version])).toEqual([
      [77, '0123456789abcdef', '0.8.0'],
    ]);
    await deliver('issues', event('deleted', { updated_at: '2026-11-26T10:02:00Z' }), 'i-2');
    await drain();
    expect(await db.select().from(crashReports)).toEqual([]);
  });
});
