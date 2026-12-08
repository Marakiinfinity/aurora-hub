// The merged PRs still naming a held issue (src/widgets/snapshot.ts
// loadAssignedMerged): a `Refs #n` PR merged leaves its issue open, and the
// issue's holder still has a PR for it on Contribute.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues, pullRequests } from '../../src/db/schema.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { contributePerson } from '../../src/widgets/contribute.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000002, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-12-07T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
});
afterEach(async () => close());

const merged = (number: number, o: Partial<typeof pullRequests.$inferInsert> = {}) => ({
  repoId: REPO.id,
  number,
  title: `PR ${number}`,
  url: `u${number}`,
  state: 'merged' as const,
  authorLogin: 'kim',
  updatedAt: daysAgo(6),
  createdAt: daysAgo(8),
  mergedAt: daysAgo(6),
  closedAt: daysAgo(6),
  ...o,
});
const issue = (number: number, o: Partial<typeof issues.$inferInsert> = {}) => ({
  repoId: REPO.id,
  number,
  title: `Issue ${number}`,
  url: `i${number}`,
  state: 'open' as const,
  assignees: ['kim'],
  boardStatus: 'Waiting Review',
  updatedAt: daysAgo(5),
  createdAt: daysAgo(100),
  ...o,
});

describe('the merged PRs of a held issue', () => {
  it('reads those naming an open, held issue, by Closes or Refs, bots’ left out', async () => {
    await db.insert(issues).values([
      issue(10),
      issue(11),
      issue(12, { assignees: [] }), // nobody holds it
      issue(13, { state: 'closed', closedAt: daysAgo(1) }),
    ]);
    await db.insert(pullRequests).values([
      merged(1, { refsIssues: [10, 12] }),
      merged(2, { closesIssues: [11] }),
      merged(3, { refsIssues: [12] }),
      merged(4, { refsIssues: [13] }),
      merged(5, { refsIssues: [10], authorLogin: 'dependabot[bot]', authorType: 'Bot' }),
      { ...merged(6, { refsIssues: [10] }), state: 'closed' as const, mergedAt: null }, // closed unmerged
    ]);
    const s = await loadSnapshot(db, REPO.id, { bots: ['dependabot[bot]'] }, NOW);
    expect(s.assignedMerged?.map((p) => [p.number, p.issues, p.mergedAt])).toEqual([
      [1, [10], daysAgo(6)],
      [2, [11], daysAgo(6)],
    ]);
    // On Contribute, under the issue, after its open PRs.
    const own = contributePerson('kim', ['contributor'], s).theirs;
    expect(own.map((i) => [i.number, i.prs.map((p) => [p.number, p.merged])])).toEqual([
      [10, [[1, true]]],
      [11, [[2, true]]],
    ]);
  });

  it('reads none when nobody holds an issue', async () => {
    await db.insert(issues).values([issue(10, { assignees: [] })]);
    await db.insert(pullRequests).values([merged(1, { refsIssues: [10] })]);
    const s = await loadSnapshot(db, REPO.id, { bots: [] }, NOW);
    expect(s.assignedMerged).toEqual([]);
  });
});
