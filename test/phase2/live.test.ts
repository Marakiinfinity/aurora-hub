// Step 7 acceptance, in one process: a milestone change shows in the
// calendar feed, and a red main reaches the chat within a minute. Plus the
// new webhooks: releases, pushes to main, board changes.

import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues, releases, repos, syncMeta } from '../../src/db/schema.js';
import { buildServer } from '../../src/http/server.js';
import { Notifier } from '../../src/notify/notifier.js';
import { localBus } from '../../src/redis.js';
import { storeHead, storeIssueNode } from '../../src/sync/repo-store.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { sign } from '../../src/webhooks/signature.js';
import { WidgetService } from '../../src/widgets/service.js';
import { processOne } from '../../src/worker/queue.js';
import { testDb } from '../helpers/db.js';

const SECRET = 'webhook-secret';
const TOKEN = 'calendar-token-calendar-token-calendar-token';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const repository = { id: REPO.id, name: REPO.name, owner: { login: REPO.owner }, default_branch: 'main' };

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let notifier: Notifier;
let posted: { url: string; body: { embeds: { title: string; description: string }[] } }[];

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  await storeHead(db, REPO.id, {
    oid: 'main-1',
    committedDate: '2026-11-23T10:00:00Z',
    messageHeadline: 'feat: x',
    statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } },
  });
  await db.insert(syncMeta).values({ key: 'backfill', value: { at: 'x' } });
  posted = [];
  notifier = new Notifier({
    db,
    urls: ['https://discord.com/api/webhooks/1/abc'],
    rules: ['main-ci-red', 'main-ci-recovered', 'release-published'],
    hubUrl: 'https://hub.example.test',
    fetch: (async (url: string, init: RequestInit) => {
      posted.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });
  const bus = localBus();
  widgets = new WidgetService({
    db,
    bus,
    config: { repo: REPO, bots: [] },
    debounceMs: 10,
    onSnapshot: (s) => notifier.onSnapshot(s),
  });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: SECRET,
    calendar: { token: TOKEN, repo: REPO, publicUrl: 'https://hub.example.test', includeNightlies: false },
  });
  // The first states are recorded without a message.
  await widgets.refresh();
  await notifier.idle();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

async function deliver(event: string, payload: unknown, id: string) {
  const body = JSON.stringify(payload);
  const res = await app.inject({
    method: 'POST',
    url: '/api/github/webhook',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': id,
      'x-hub-signature-256': sign(SECRET, body),
    },
    payload: body,
  });
  expect(res.statusCode).toBe(202);
  await processOne(db);
  await widgets.refresh();
  await notifier.idle();
}

describe('step 7 acceptance', () => {
  it('a failed check on main posts to the chat at once', async () => {
    expect(posted).toEqual([]);
    const started = Date.now();
    await deliver(
      'check_run',
      {
        action: 'completed',
        repository,
        check_run: { name: 'clippy', head_sha: 'main-1', status: 'completed', conclusion: 'failure', started_at: null },
      },
      'red-1',
    );
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(posted).toHaveLength(1);
    expect(posted[0].body.embeds[0].title).toBe('🔴 main CI is red');
    expect(posted[0].body.embeds[0].description).toContain('Failed: clippy');
    expect(posted[0].body.embeds[0].description).toContain('[Aurora Hub](https://hub.example.test)');
    // The check also asked for GitHub's own rollup of main.
    const [repo] = await db.select().from(repos);
    expect(repo.headRefreshRequestedAt).not.toBeNull();

    // The same red again: no second message.
    await deliver(
      'check_run',
      {
        action: 'completed',
        repository,
        check_run: { name: 'tests', head_sha: 'main-1', status: 'completed', conclusion: 'failure', started_at: null },
      },
      'red-2',
    );
    expect(posted).toHaveLength(1);
  });

  it('a milestone change shows in the calendar feed', async () => {
    const milestone = (due: string, updated: string) => ({
      number: 1,
      title: '1.0 Release',
      state: 'open',
      html_url: 'https://github.com/x/milestone/1',
      due_on: due,
      open_issues: 3,
      closed_issues: 1,
      updated_at: updated,
    });
    await deliver(
      'milestone',
      { action: 'created', repository, milestone: milestone('2026-12-31T08:00:00Z', '2026-11-23T10:00:00Z') },
      'm-1',
    );
    const feed = () => app.inject({ method: 'GET', url: `/calendar/${TOKEN}.ics` });
    const before = await feed();
    expect(before.statusCode).toBe(200);
    expect(before.headers['content-type']).toContain('text/calendar');
    expect(before.body).toContain('DTSTART;VALUE=DATE:20261231');

    await deliver(
      'milestone',
      { action: 'edited', repository, milestone: milestone('2027-01-15T08:00:00Z', '2026-11-24T09:00:00Z') },
      'm-2',
    );
    const after = (await feed()).body;
    expect(after).toContain('DTSTART;VALUE=DATE:20270115');
    expect(after.match(/UID:milestone-/g)).toHaveLength(1);

    expect((await app.inject({ method: 'GET', url: '/calendar/wrong.ics' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/calendar/${TOKEN}` })).statusCode).toBe(404);
  });

  it('a release published now is announced; the webhook stores it', async () => {
    await deliver(
      'release',
      {
        action: 'published',
        repository,
        release: {
          id: 99,
          tag_name: 'v1.0.0',
          name: 'Aurora Viewer 1.0.0',
          prerelease: false,
          draft: false,
          html_url: 'https://github.com/x/releases/99',
          published_at: new Date().toISOString(),
          assets: [{ name: 'a.zip', size: 5, download_count: 0, browser_download_url: 'd' }],
        },
      },
      'rel-1',
    );
    expect((await db.select().from(releases))[0]).toMatchObject({ tag: 'v1.0.0', assets: [{ name: 'a.zip' }] });
    expect(posted.map((p) => p.body.embeds[0].title)).toEqual(['🚀 Released: Aurora Viewer 1.0.0']);
  });
});

describe('new webhooks', () => {
  it('a push to main moves its head', async () => {
    await deliver(
      'push',
      {
        ref: 'refs/heads/main',
        after: 'main-2',
        repository,
        head_commit: { message: 'docs: tasks\n\nbody', timestamp: '2026-11-23T11:00:00Z' },
        commits: [{ added: [], modified: ['TASKS.md'], removed: [] }],
      },
      'push-1',
    );
    const [repo] = await db.select().from(repos);
    expect(repo).toMatchObject({ headSha: 'main-2', headMessage: 'docs: tasks' });
    // TASKS.md is read no more: the tasks come from It's a Plan.
    expect(await db.select().from(syncMeta).where(eq(syncMeta.key, 'tasks-requested'))).toEqual([]);

    await deliver('push', { ref: 'refs/heads/feature', after: 'x', repository, commits: [] }, 'push-2');
    expect((await db.select().from(repos))[0].headSha).toBe('main-2');
  });

  it('a board change asks for its issue again, or remembers an issue not seen yet', async () => {
    await storeIssueNode(
      db,
      REPO.id,
      { id: 'I_1', number: 7, title: 'Crash', url: 'u', state: 'OPEN', updatedAt: '2026-11-23T00:00:00Z' },
      'Aurora Team Planning',
    );
    const item = (node: string) => ({
      action: 'edited',
      projects_v2_item: { content_type: 'Issue', content_node_id: node },
      organization: { login: 'Aurora-Viewer' },
    });
    await deliver('projects_v2_item', item('I_1'), 'board-1');
    expect((await db.select().from(issues))[0].refreshRequestedAt).not.toBeNull();
    await deliver('projects_v2_item', item('I_new'), 'board-2');
    await deliver('projects_v2_item', item('I_new'), 'board-3');
    expect((await db.select().from(syncMeta).where(eq(syncMeta.key, 'issue-nodes')))[0].value).toEqual(['I_new']);
  });
});
