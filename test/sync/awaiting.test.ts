import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { pullRequests } from '../../src/db/schema.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { handlers } from '../../src/webhooks/handlers.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
});
afterEach(async () => close());

const row = async (n: number) =>
  (
    await db
      .select()
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, REPO.id), eq(pullRequests.number, n)))
  )[0];

describe('runs awaiting approval', () => {
  it('keeps the head commit suites that are ACTION_REQUIRED', async () => {
    const node = pr(5, { rollup: 'SUCCESS' });
    node.commits.nodes[0].commit.checkSuites = {
      nodes: [
        { conclusion: 'SUCCESS', workflowRun: null },
        {
          conclusion: 'ACTION_REQUIRED',
          workflowRun: {
            databaseId: 77,
            url: 'https://run/77',
            createdAt: '2026-11-23T10:00:00Z',
            workflow: { name: 'CI' },
          },
        },
      ],
    };
    await db.transaction((tx) => storePrNode(tx, REPO.id, node, '2026-11-23T11:00:00Z'));
    expect((await row(5)).awaitingApproval).toEqual([
      { id: 77, name: 'CI', url: 'https://run/77', createdAt: '2026-11-23T10:00:00Z' },
    ]);
  });

  it('asks for a refresh of the PR a workflow_run belongs to, by head commit for forks', async () => {
    await db.transaction((tx) => storePrNode(tx, REPO.id, pr(6), '2026-11-23T09:00:00Z'));
    const payload = {
      action: 'completed',
      repository: { id: REPO.id, name: REPO.name, owner: { login: REPO.owner } },
      workflow_run: {
        id: 1,
        event: 'pull_request',
        conclusion: 'action_required',
        head_sha: 'head-6',
        pull_requests: [],
      },
    };
    const touched = await db.transaction((tx) => handlers.workflow_run(tx, payload));
    expect(touched).toEqual([6]);
    expect((await row(6)).refreshRequestedAt).not.toBeNull();
    // A push to main is not a PR's run.
    const push = { ...payload, workflow_run: { ...payload.workflow_run, event: 'push' } };
    expect(await db.transaction((tx) => handlers.workflow_run(tx, push))).toEqual([]);
  });
});
