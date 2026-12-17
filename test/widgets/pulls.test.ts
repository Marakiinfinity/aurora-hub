import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { ageOf, LANES, laneOf, maintainerWhy, placeOf } from '../../src/domain/pipeline.js';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { buildShared, type Snapshot, type SnapshotPr } from '../../src/widgets/model.js';
import { buildBuilds, EMPTY_PHASE2, type SnapshotRelease } from '../../src/widgets/phase2.js';
import { buildPulls } from '../../src/widgets/pulls.js';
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

const none = new Map();
const lanes = (m: ReturnType<typeof buildPulls<SnapshotPr>>) => {
  const by: Record<string, number[]> = {};
  for (const r of m.rows) by[r.lane] = [...(by[r.lane] ?? []), r.pr.number];
  return by;
};
const row = (m: ReturnType<typeof buildPulls<SnapshotPr>>, n: number) => m.rows.find((r) => r.pr.number === n);

describe('the pull requests, placed in the pipeline', () => {
  it('puts each PR in one lane, the furthest along, and the held ones last', () => {
    const m = buildPulls(prs, none, (p) => p, later(1));
    expect(lanes(m)).toEqual({
      waiting: [5, 7, 9],
      review: [1],
      decision: [6],
      ready: [2],
      queue: [4, 3],
      held: [8],
    });
    // In pipeline order, held last.
    expect(m.rows.map((r) => r.lane)).toEqual([
      'waiting',
      'waiting',
      'waiting',
      'review',
      'decision',
      'ready',
      'queue',
      'queue',
      'held',
    ]);
    expect(m.lanes.map((l) => l.id)).toEqual(['waiting', 'review', 'decision', 'founder', 'ready', 'queue', 'held']);
    expect(m.rows.filter((r) => r.lane === 'waiting').map((r) => r.why)).toEqual(['CI FAIL', 'CI FAIL', 'DRAFT']);
    expect(row(m, 8)?.why).toBe('On hold');
  });

  it('says why a held PR is held: on hold, or waiting for a review slot', () => {
    const slot = snap(pr(10, { labels: ['waiting-for-slot'] }));
    expect(
      row(
        buildPulls([slot], none, (p) => p, later(1)),
        10,
      )?.why,
    ).toBe('Waiting for a review slot');
  });

  it('flags the slow and the stuck: days for people, hours for the merge queue', () => {
    const ages = (m: ReturnType<typeof buildPulls<SnapshotPr>>, lane: string) =>
      m.rows.filter((r) => r.lane === lane).map((r) => r.age);
    const soon = buildPulls(prs, none, (p) => p, later(3));
    expect([ages(soon, 'review'), ages(soon, 'queue')]).toEqual([['fresh'], ['slow', 'slow']]);
    const week = buildPulls(prs, none, (p) => p, later(8 * 24));
    expect([ages(week, 'review'), ages(week, 'queue'), ages(week, 'waiting')]).toEqual([
      ['stuck'],
      ['stuck', 'stuck'],
      ['stuck', 'stuck', 'stuck'],
    ]);
    expect([ageOf('ready', null, later(999)), ageOf('ready', PUSHED, later(30))]).toEqual(['fresh', 'slow']);
  });

  it('gives each PR the best Priority of the issues it closes', () => {
    const closing = { ...snap(pr(11, { rollup: 'SUCCESS' })), closesIssues: [70, 71, 72] };
    const linked = new Map([
      [70, { number: 70, priority: 'Low', priorityRank: 3, labels: [] }],
      [71, { number: 71, priority: 'High', priorityRank: 1, labels: [] }],
      [72, { number: 72, priority: null, priorityRank: null, labels: [] }],
    ]);
    const m = buildPulls([closing, prs[0] as SnapshotPr], linked, (p) => p, later(1));
    expect([row(m, 11)?.priority, row(m, 11)?.priorityRank]).toEqual(['High', 1]);
    expect(row(m, 1)?.priority).toBeNull();
  });

  it('is a shared widget, bots left out, held ones in', () => {
    const s: Snapshot = {
      ...EMPTY_PHASE2,
      agents: [],
      staleDays: 7,
      issues: [],
      prs: [...prs, snap(pr(20, { rollup: 'SUCCESS' }), { bot: true })],
      computedAt: later(1).toISOString(),
    };
    const m = buildShared('pulls', s);
    if (m.id !== 'pulls') throw new Error('not the pulls model');
    expect(m.rows.map((r) => r.pr.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('counts a decision or a ready PR from its review, not its last commit', () => {
    const reviewedNow = { ...prs[5], reviewedAt: later(8 * 24).toISOString() } as SnapshotPr;
    const m = buildPulls([reviewedNow, prs[1] as SnapshotPr], none, (p) => p, later(8 * 24 + 1));
    expect(row(m, 6)?.age).toBe('fresh');
    // No review time known (an older row): the commit, a week ago.
    expect(row(m, 2)?.age).toBe('stuck');
  });

  it('times auto-merge requests in days, and says when runs wait for approval', () => {
    const auto = snap(pr(30, { rollup: 'SUCCESS', auto: true }));
    const outside = { ...snap(pr(31)), awaitingApproval: [{ id: 1, name: 'CI', url: null, createdAt: PUSHED }] };
    const m = buildPulls([auto, outside], none, (p) => p, later(10));
    expect([row(m, 30)?.why, row(m, 30)?.age]).toEqual(['AUTO-MERGE', 'fresh']);
    expect(row(m, 31)?.why).toBe('runs to approve');
  });

  it('reads the lane from the state alone', () => {
    expect(laneOf(prs[6]?.state as SnapshotPr['state'])).toBe('waiting');
  });
});

describe('waiting on a founder', () => {
  const ASKED = '## Changes requested\nplease';
  const founder = (p: SnapshotPr, f: SnapshotPr['founderReview']): SnapshotPr => ({
    ...p,
    founderReview: f,
    reviewedAt: PUSHED,
  });
  const reviewed = snap(pr(20, { rollup: 'SUCCESS', comments: [[PUSHED, OK]] }));

  it('is a lane between a decision and the merge', () => {
    expect(LANES.map((l) => l.id)).toEqual(['waiting', 'review', 'decision', 'founder', 'ready', 'queue']);
    expect(LANES.find((l) => l.id === 'founder')?.label).toBe('Waiting on a founder');
  });

  it('holds a reviewed PR a founder has not approved yet, since its review', () => {
    const place = placeOf(founder(reviewed, 'waiting'), later(1));
    expect(place).toEqual({ lane: 'founder', since: PUSHED, age: 'fresh', why: 'founder review' });
  });

  it('lets an approved PR, or one no founder was asked for, be ready to merge', () => {
    expect(placeOf(founder(reviewed, 'approved'), later(1)).lane).toBe('ready');
    expect(placeOf(founder(reviewed, null), later(1)).lane).toBe('ready');
  });

  it('leaves an unreviewed PR in review and a warned one to a decision', () => {
    expect(placeOf(founder(snap(pr(21, { rollup: 'SUCCESS' })), 'waiting'), later(1)).lane).toBe('review');
    const warned = snap(pr(22, { rollup: 'SUCCESS', comments: [[PUSHED, WARN]] }));
    expect(placeOf(founder(warned, 'waiting'), later(1)).lane).toBe('decision');
  });

  it('comes after red CI, a draft, changes asked and the merge queue', () => {
    const red = snap(pr(23, { rollup: 'FAILURE', comments: [[PUSHED, OK]] }));
    const draft = snap(pr(24, { draft: true, rollup: 'SUCCESS', comments: [[PUSHED, OK]] }));
    const asked = snap(pr(25, { rollup: 'SUCCESS', comments: [['2026-11-20T11:00:00Z', ASKED]] }));
    const queued = snap(
      pr(26, {
        rollup: 'SUCCESS',
        comments: [[PUSHED, OK]],
        queue: { position: 1, state: 'MERGEABLE', enqueuedAt: PUSHED },
      }),
    );
    expect([red, draft, asked, queued].map((p) => placeOf(founder(p, 'waiting'), later(1)).lane)).toEqual([
      'waiting',
      'waiting',
      'waiting',
      'queue',
    ]);
  });

  it('is slow after 2 days and stuck after 5', () => {
    const p = founder(reviewed, 'waiting');
    expect(placeOf(p, later(47)).age).toBe('fresh');
    expect(placeOf(p, later(48)).age).toBe('slow');
    expect(placeOf(p, later(120)).age).toBe('stuck');
  });

  it('is not for a maintainer to merge while a founder is awaited', () => {
    expect(maintainerWhy(founder(reviewed, 'waiting'), later(1))).toBeNull();
    expect(maintainerWhy(founder(reviewed, 'approved'), later(1))?.move).toBe('to-merge');
  });

  it('reads the lane from the state and the founders review', () => {
    expect(laneOf(reviewed.state, 'waiting')).toBe('founder');
    expect(laneOf(reviewed.state)).toBe('ready');
  });
});

describe('Builds: what landed since the nightly', () => {
  it('lists the merges after the last nightly, newest first', () => {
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
    const m = buildBuilds(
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
      later(200),
    );
    expect(m.landed.map((x) => x.number)).toEqual([12, 11]);
    expect([m.nightly?.tag, m.stable?.tag]).toEqual(['nightly-2', 'v1']);
  });
});

// Its own block, as every database test: starting PGlite and running the
// migrations belongs in a hook (10 s), not in the test's 5 s, which a loaded
// machine can spend on them alone.
describe('the snapshot behind the pipeline clock', () => {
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

  it('carries who merged each PR into the merges, kept when a later read lacks it', async () => {
    const merged = { state: 'MERGED' as const, mergedAt: '2026-11-21T09:00:00Z' };
    await db.transaction((tx) =>
      storePrNode(tx, REPO.id, { ...pr(45), ...merged, mergedBy: { login: 'maint-a' } }, PUSHED),
    );
    // An older recording, without the field: what was stored stays.
    await db.transaction((tx) => storePrNode(tx, REPO.id, { ...pr(45), ...merged }, PUSHED));
    const s = await loadSnapshot(db, REPO.id, { bots: [] }, later(100));
    expect(s.activity.merged).toMatchObject([{ number: 45, mergedBy: 'maint-a' }]);
  });
});
