// What the sync stores and only grows otherwise: comments and check rollups
// go once nothing reads them; what the dashboard reads stays.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { checkRollups, prComments, pullRequests, repos, reviewLog } from '../../src/db/schema.js';
import { pruneSyncData, upsertRepoInfo } from '../../src/sync/store.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-11-27T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
});
afterEach(async () => close());

const pr = (number: number, state: 'open' | 'closed' | 'merged', headSha: string, closedDaysAgo?: number) => ({
  repoId: REPO.id,
  number,
  title: `PR ${number}`,
  url: `u${number}`,
  state,
  headSha,
  updatedAt: daysAgo(1),
  ...(closedDaysAgo === undefined
    ? {}
    : state === 'merged'
      ? { mergedAt: daysAgo(closedDaysAgo), closedAt: daysAgo(closedDaysAgo) }
      : { closedAt: daysAgo(closedDaysAgo) }),
});
let nextId = 1;
const comment = (prNumber: number, days: number) => ({
  id: nextId++,
  repoId: REPO.id,
  prNumber,
  createdAt: daysAgo(days),
});

describe('pruning sync data', () => {
  it("keeps each PR's newest 10 comments, and drops those of PRs closed over 30 days ago", async () => {
    await db
      .insert(pullRequests)
      .values([pr(1, 'open', 'a'), pr(2, 'merged', 'b', 40), pr(3, 'closed', 'c', 31), pr(4, 'merged', 'd', 1)]);
    await db.insert(prComments).values([
      ...Array.from({ length: 12 }, (_, i) => comment(1, 40 + i)), // open, old: the newest 10 stay
      comment(2, 45), // merged 40 days ago: goes
      comment(3, 35), // closed 31 days ago: goes
      comment(4, 35), // reviewed long ago, merged yesterday: its page still shows the review
      comment(9, 31), // a PR the Hub doesn't have: by the comment's own age, goes
    ]);
    expect((await pruneSyncData(db, NOW)).comments).toBe(5);
    const left = await db.select().from(prComments);
    expect(left.filter((c) => c.prNumber === 1)).toHaveLength(10);
    const kept = left.filter((c) => c.prNumber === 1).map((c) => Date.parse(c.createdAt));
    expect(Math.min(...kept)).toBeGreaterThan(Date.parse(daysAgo(50)));
    expect(left.filter((c) => c.prNumber !== 1).map((c) => c.prNumber)).toEqual([4]);
  });

  it('keeps the review log two weeks', async () => {
    const logged = (commentId: number, days: number) => ({
      commentId,
      repoId: REPO.id,
      prNumber: 1,
      authorLogin: 'meme',
      postedAt: daysAgo(days),
    });
    await db.insert(reviewLog).values([logged(1, 13), logged(2, 15)]);
    await pruneSyncData(db, NOW);
    expect((await db.select().from(reviewLog)).map((r) => r.commentId)).toEqual([1]);
  });

  it("drops a rollup nothing points to after a week; an open or recently closed PR's head and main's stay", async () => {
    await db
      .insert(pullRequests)
      .values([pr(1, 'open', 'open-head'), pr(2, 'merged', 'merged-head', 40), pr(3, 'merged', 'just-merged', 2)]);
    await db.update(repos).set({ headSha: 'main-head' });
    const rollup = (sha: string, days: number) => ({
      repoId: REPO.id,
      sha,
      state: 'SUCCESS',
      updatedAt: daysAgo(days),
    });
    await db
      .insert(checkRollups)
      .values([
        rollup('open-head', 30),
        rollup('main-head', 30),
        rollup('merged-head', 30),
        rollup('just-merged', 10),
        rollup('force-pushed', 8),
        rollup('recent', 2),
      ]);
    expect((await pruneSyncData(db, NOW)).rollups).toBe(2);
    expect((await db.select().from(checkRollups)).map((r) => r.sha).sort()).toEqual([
      'just-merged',
      'main-head',
      'open-head',
      'recent',
    ]);
  });
});
