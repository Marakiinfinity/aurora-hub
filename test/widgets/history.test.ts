// The Control room's history as the snapshot reads it (src/widgets/snapshot.ts
// loadHistory): the stable releases, the PRs merged since the latest or in 60
// days with their first review by someone else, the QA issues, the bugs.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues, prComments, pullRequests, releases } from '../../src/db/schema.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = new Date('2026-11-28T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
});
afterEach(async () => close());

const merged = (number: number, days: number, o: Partial<typeof pullRequests.$inferInsert> = {}) => ({
  repoId: REPO.id,
  number,
  title: `PR ${number}`,
  url: `u${number}`,
  state: 'merged' as const,
  authorLogin: 'bob',
  updatedAt: daysAgo(days),
  createdAt: daysAgo(days + 3),
  mergedAt: daysAgo(days),
  closedAt: daysAgo(days),
  ...o,
});
const issue = (number: number, o: Partial<typeof issues.$inferInsert> = {}) => ({
  repoId: REPO.id,
  number,
  title: `Issue ${number}`,
  url: `i${number}`,
  state: 'open' as const,
  updatedAt: daysAgo(1),
  createdAt: daysAgo(100),
  ...o,
});

describe("the Control room's history", () => {
  it('reads the merges back to the latest stable release, with their first review by someone else', async () => {
    await db.insert(releases).values([
      { id: 1, repoId: REPO.id, tag: 'v1.2.0', publishedAt: daysAgo(90) },
      { id: 2, repoId: REPO.id, tag: 'nightly-1', prerelease: true, publishedAt: daysAgo(2) },
      { id: 3, repoId: REPO.id, tag: 'ffmpeg-pack', publishedAt: daysAgo(10) }, // files only: not a release
    ]);
    await db.insert(pullRequests).values([
      merged(1, 5, { closesIssues: [70], refsIssues: [71] }),
      merged(2, 80), // since v1.2.0, older than 60 days
      merged(3, 100), // in v1.2.0
      merged(4, 5, { authorLogin: 'dependabot[bot]', authorType: 'Bot' }),
      { ...merged(5, 5), state: 'open' as const, mergedAt: null },
    ]);
    const c = (id: number, author: string, body: string, days: number) => ({
      id,
      repoId: REPO.id,
      prNumber: 1,
      authorLogin: author,
      body,
      createdAt: daysAgo(days),
    });
    await db.insert(prComments).values([
      c(1, 'bob', '## Review\nmy own', 7.5), // the author's: not a first review
      c(2, 'ann', 'Looks nice', 7), // no review heading
      c(3, 'ann', '## Review\n**Verdict: ✅**', 6),
      c(4, 'cy', '## Review\nagain', 5.5),
      c(5, 'dee', '## relecture\nfirst, any case', 6.5), // the Hub's French heading counts too
    ]);
    const s = await loadSnapshot(db, REPO.id, { bots: ['dependabot[bot]'] }, NOW);
    expect(s.stableReleases?.map((r) => r.tag)).toEqual(['v1.2.0']);
    expect(s.mergedRecent?.map((p) => p.number).sort()).toEqual([1, 2]);
    expect(s.mergedRecent?.find((p) => p.number === 1)).toMatchObject({
      issues: [70, 71],
      firstReviewAt: daysAgo(6.5),
    });
  });

  it('keeps the QA issues open and closed since, and the bugs of the last 30 days', async () => {
    await db.insert(issues).values([
      issue(70, { labels: ['QA-assigned'], qa: 'tess', boardStatus: 'Waiting Review' }),
      issue(71, { labels: ['QA-Assigned'], state: 'closed', closedAt: daysAgo(10) }), // labels in any case
      issue(72, { labels: ['qa-assigned'], state: 'closed', closedAt: daysAgo(70) }), // closed before the history
      issue(73, { issueType: 'Bug', createdAt: daysAgo(3) }),
      issue(74, {
        labels: ['Bug'],
        state: 'closed',
        createdAt: daysAgo(60),
        closedAt: daysAgo(4),
        stateReason: 'completed',
      }),
      issue(75, { issueType: 'Bug', createdAt: daysAgo(40) }), // nothing lately
      issue(76, { createdAt: daysAgo(2) }), // not a bug
      issue(77, { labels: ['docs'], state: 'closed', createdAt: daysAgo(5), closedAt: daysAgo(1) }), // neither
    ]);
    const s = await loadSnapshot(db, REPO.id, { bots: [] }, NOW);
    expect(s.qaIssues?.map((i) => [i.number, i.state, i.qa]).sort()).toEqual([
      [70, 'open', 'tess'],
      [71, 'closed', null],
    ]);
    expect(s.recentBugs?.map((b) => [b.number, b.stateReason]).sort()).toEqual([
      [73, null],
      [74, 'completed'],
    ]);
  });
});
