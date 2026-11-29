import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { ageOf, laneOf } from '../../src/domain/pipeline.js';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { buildShared, type Snapshot, type SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2, type SnapshotRelease } from '../../src/widgets/phase2.js';
import { buildShip } from '../../src/widgets/ship.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const OK = '## Review\n**Verdict: ✅ ready to merge**';
const WARN = '## Review\n**Verdict: ⚠️**';
// The fixtures' commits are at 2026-11-20T10:00:00Z.
const PUSHED = '2026-11-20T10:00:00Z';
const later = (hours: number) => new Date(Date.parse(PUSHED) + hours * 3_600_000);

function snap(node: GqlPullRequest, o: { bot?: boolean } = {}): SnapshotPr {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: o.bot ? 'dependabot[bot]' : 'alice',
    authorAssociation: 'MEMBER',
    isBot: o.bot ?? false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    state: classify(fromGraphQl(node)),
    awaitingApproval: [],
    closesIssues: [],
  };
}

const prs = [
  snap(pr(1, { rollup: 'SUCCESS' })), // to review
  snap(pr(2, { rollup: 'SUCCESS', comments: [[PUSHED, OK]] })), // ready
  snap(pr(3, { rollup: 'SUCCESS', queue: { position: 2, state: 'AWAITING_CHECKS', enqueuedAt: PUSHED } })),
  snap(pr(4, { rollup: 'SUCCESS', queue: { position: 1, state: 'MERGEABLE', enqueuedAt: PUSHED } })),
  snap(pr(5, { rollup: 'FAILURE' })), // waiting: CI FAIL
  snap(pr(6, { rollup: 'SUCCESS', comments: [[PUSHED, WARN]] })), // a decision
  snap(pr(7, { rollup: 'FAILURE', comments: [[PUSHED, WARN]] })), // a decision, but waiting first
  snap(pr(8, { labels: ['on-hold'] })), // out of the pipeline
  snap(pr(9, { draft: true })), // waiting: DRAFT
];

const numbers = (lane: { items: { pr: SnapshotPr }[] }) => lane.items.map((c) => c.pr.number);

describe('the ship pipeline', () => {
  it('puts each PR in one lane, the furthest along, and counts the ones on hold', () => {
    const m = buildShip(prs, EMPTY_PHASE2, (p) => p, later(1));
    expect(Object.fromEntries(m.lanes.map((l) => [l.id, numbers(l)]))).toEqual({
      waiting: [5, 7, 9],
      review: [1],
      decision: [6],
      ready: [2],
      queue: [4, 3],
    });
    expect(m.onHold).toBe(1);
    expect(m.lanes.find((l) => l.id === 'waiting')?.items.map((c) => c.why)).toEqual(['CI FAIL', 'CI FAIL', 'DRAFT']);
  });

  it('flags the slow and the stuck: days for people, hours for the merge queue', () => {
    const lane = (m: ReturnType<typeof buildShip<SnapshotPr>>, id: string) => m.lanes.find((l) => l.id === id);
    const soon = buildShip(prs, EMPTY_PHASE2, (p) => p, later(3));
    expect([lane(soon, 'review')?.items[0]?.age, lane(soon, 'queue')?.slow]).toEqual(['fresh', 2]);
    const week = buildShip(prs, EMPTY_PHASE2, (p) => p, later(8 * 24));
    expect([lane(week, 'review')?.stuck, lane(week, 'queue')?.stuck, lane(week, 'waiting')?.stuck]).toEqual([1, 2, 3]);
    expect([ageOf('ready', null, later(999)), ageOf('ready', PUSHED, later(30))]).toEqual(['fresh', 'slow']);
  });

  it('shows what landed on main since the last nightly', () => {
    const release = (tag: string, at: string, prerelease: boolean): SnapshotRelease => ({
      id: tag.length,
      tag,
      name: tag,
      prerelease,
      url: null,
      publishedAt: at,
      updatedAt: at,
      assets: [],
    });
    const merged = (n: number, at: string) => ({ number: n, title: `PR ${n}`, url: `u${n}`, author: 'alice', at });
    const m = buildShip(
      [],
      {
        ...EMPTY_PHASE2,
        releases: [
          release('nightly-2', '2026-11-25T02:00:00.000Z', true),
          release('v1', '2026-11-01T00:00:00.000Z', false),
        ],
        activity: {
          merged: [
            merged(10, '2026-11-24T12:00:00.000Z'),
            merged(11, '2026-11-25T09:00:00.000Z'),
            merged(12, '2026-11-26T09:00:00.000Z'),
          ],
          opened: [],
        },
      },
      (p) => p,
      later(200),
    );
    expect(m.landed.map((x) => x.number)).toEqual([12, 11]);
    expect([m.nightly?.tag, m.stable?.tag]).toEqual(['nightly-2', 'v1']);
  });

  it('is a shared widget, bots left out', () => {
    const s: Snapshot = {
      ...EMPTY_PHASE2,
      agents: [],
      staleDays: 7,
      issues: [],
      prs: [...prs, snap(pr(20, { rollup: 'SUCCESS' }), { bot: true })],
      computedAt: later(1).toISOString(),
    };
    const m = buildShared('ship', s);
    if (m.id !== 'ship') throw new Error('not the ship model');
    expect(m.lanes.flatMap((l) => l.items.map((c) => c.pr.number)).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 9,
    ]);
  });

  it('counts a decision or a ready PR from its review, not its last commit', () => {
    const reviewedNow = { ...prs[5], reviewedAt: later(8 * 24).toISOString() } as SnapshotPr;
    const m = buildShip([reviewedNow, prs[1] as SnapshotPr], EMPTY_PHASE2, (p) => p, later(8 * 24 + 1));
    expect(m.lanes.find((l) => l.id === 'decision')?.items[0]?.age).toBe('fresh');
    // No review time known (an older row): the commit, a week ago.
    expect(m.lanes.find((l) => l.id === 'ready')?.items[0]?.age).toBe('stuck');
  });

  it('times auto-merge requests in days, and says when runs wait for approval', () => {
    const auto = snap(pr(30, { rollup: 'SUCCESS', auto: true }));
    const outside = { ...snap(pr(31)), awaitingApproval: [{ id: 1, name: 'CI', url: null, createdAt: PUSHED }] };
    const m = buildShip([auto, outside], EMPTY_PHASE2, (p) => p, later(10));
    const queue = m.lanes.find((l) => l.id === 'queue');
    expect([queue?.items[0]?.why, queue?.items[0]?.age]).toEqual(['AUTO-MERGE', 'fresh']);
    expect(m.lanes.find((l) => l.id === 'review')?.items[0]?.why).toBe('runs to approve');
  });

  it('reads the lane from the state alone', () => {
    expect(laneOf(prs[6]?.state as SnapshotPr['state'])).toBe('waiting');
  });
});

// Its own block, as every database test: starting PGlite and running the
// migrations belongs in a hook (10 s), not in the test's 5 s, which a loaded
// machine can spend on them alone.
describe('the snapshot behind the Ship clock', () => {
  const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
    await upsertRepoInfo(db, REPO);
  });
  afterEach(async () => {
    await close();
  });

  it('reads when each PR was reviewed and asked to change, from the database', async () => {
    const nodes = [
      pr(42, { rollup: 'SUCCESS', comments: [['2026-11-21T09:00:00Z', WARN]] }),
      pr(43, { rollup: 'SUCCESS', comments: [['2026-11-22T09:00:00Z', '## Changes requested\n\nFix it.']] }),
      pr(44, { rollup: 'SUCCESS' }),
    ];
    for (const n of nodes) await db.transaction((tx) => storePrNode(tx, REPO.id, n, PUSHED));
    await recomputePrStates(db, REPO.id, []);
    const s = await loadSnapshot(db, REPO.id, { bots: [] }, later(100));
    const at = (n: number) => s.prs.find((p) => p.number === n);
    expect([at(42)?.reviewedAt, at(42)?.review?.body]).toEqual(['2026-11-21T09:00:00.000Z', WARN]);
    expect([at(43)?.state.waiting, at(43)?.askedAt]).toEqual(['CHANGES ASKED', '2026-11-22T09:00:00.000Z']);
    expect([at(44)?.reviewedAt, at(44)?.askedAt]).toEqual([null, null]);
  });
});
