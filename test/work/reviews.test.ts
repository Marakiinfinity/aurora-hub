import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { prComments, pullRequests, reviewLog } from '../../src/db/schema.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { upsertRepoInfo } from '../../src/sync/store.js';
import type { SnapshotPr } from '../../src/widgets/model.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import {
  buildWork,
  type ReviewPosted,
  reviewBranchPr,
  reviewedPr,
  reviewersByPr,
  type SnapshotAgentRow,
} from '../../src/widgets/work.js';
import { reportSchema } from '../../src/work/report.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const NOW = '2026-11-26T12:00:00Z';
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

const snapPr = (n: number, author: string, headSha: string | null = null): SnapshotPr => ({
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/x/pull/${n}`,
  author,
  authorAssociation: 'MEMBER',
  isBot: false,
  isDraft: false,
  additions: 1,
  deletions: 1,
  labels: [],
  headSha,
  headRef: `feat/x${n}`,
  headRepoFullName: null,
  updatedAt: NOW,
  state: classify(fromGraphQl(pr(n, { rollup: 'SUCCESS' }))),
  awaitingApproval: [],
  closesIssues: [],
});

function task(name: string, o: { branch?: string; head?: string; parents?: string[]; changed?: string } = {}) {
  return {
    name,
    branch: o.branch ?? `feat/${name}`,
    lastCommitAt: null,
    lastCommit: null,
    lastChangeAt: o.changed ?? ago(5),
    agentAt: null,
    changedFiles: 0,
    ahead: 0,
    firstSeenAt: ago(120),
    head: o.head ?? null,
    parents: o.parents ?? [],
    sessions: [],
  };
}
const row = (
  login: string,
  t: ReturnType<typeof task> | null,
  extra: Partial<SnapshotAgentRow> = {},
): SnapshotAgentRow => ({
  login,
  machine: 'desk',
  reportedAt: ago(0.5),
  sessions: [],
  task: t,
  ...extra,
});
const work = (prs: SnapshotPr[], agents: SnapshotAgentRow[], reviewsPosted: ReviewPosted[] = []) => ({
  computedAt: NOW,
  prs,
  board: [],
  agents,
  staleDays: 7,
  reviewsPosted,
});

describe('review checkouts', () => {
  it('read a review branch name', () => {
    expect(['review/4058', 'heads/review/4058', 'pr-4058', 'review-4058-fix', 'pr/4058'].map(reviewBranchPr)).toEqual([
      4058, 4058, 4058, 4058, 4058,
    ]);
    expect(['feat/review-panel', 'fix/pr123x', null, 'main'].map(reviewBranchPr)).toEqual([null, null, null, null]);
  });

  it("find someone else's PR by branch or by commit, never the person's own", () => {
    const open = [snapPr(10, 'bob', HEAD_A), snapPr(11, 'alice', HEAD_B)];
    expect(reviewedPr(task('r', { branch: 'review/10' }), 'alice', open)?.number).toBe(10);
    // A review merge commit: the PR's head is a parent.
    expect(
      reviewedPr(task('r', { head: 'c'.repeat(40), parents: ['d'.repeat(40), HEAD_A] }), 'alice', open)?.number,
    ).toBe(10);
    expect(reviewedPr(task('r', { head: HEAD_B }), 'alice', open)).toBeUndefined();
    expect(reviewedPr(task('r', { branch: 'review/11' }), 'alice', open)).toBeUndefined();
  });
});

describe('who is reviewing what', () => {
  it('shows the review on the task, the PR on the session, and the reviewers on the PR', () => {
    const t = task('review-10', { branch: 'review/10' });
    t.sessions = [{ id: 'aa11', state: 'working', startedAt: ago(30), lastAt: ago(1), pr: 12 }] as never;
    const s = work([snapPr(10, 'bob'), snapPr(12, 'carol')], [row('alice', t)]);
    const model = buildWork(s);
    const alice = model.people.find((p) => p.login === 'alice');
    expect(alice?.tasks[0]?.review).toMatchObject({ number: 10, postedAt: null });
    expect(alice?.tasks[0]?.sessions[0]?.reviewing).toMatchObject({ number: 12, postedAt: null });
    expect([...reviewersByPr(s)]).toEqual([
      [12, ['alice']],
      [10, ['alice']],
    ]);
  });

  it('marks a review posted, and then no longer counts it as going on', () => {
    const s = work(
      [snapPr(10, 'bob')],
      [row('alice', task('review-10', { branch: 'review/10' }))],
      [{ pr: 10, author: 'Alice', at: ago(10) }],
    );
    expect(buildWork(s).people.find((p) => p.login === 'alice')?.tasks[0]?.review?.postedAt).toBe(ago(10));
    expect(reviewersByPr(s).size).toBe(0);
    // A review posted before the work started is an older one.
    const older = work(
      [snapPr(10, 'bob')],
      [row('alice', task('review-10', { branch: 'review/10' }))],
      [{ pr: 10, author: 'alice', at: ago(500) }],
    );
    expect(reviewersByPr(older).get(10)).toEqual(['alice']);
  });

  it('forgets stale work and offline reporters', () => {
    const quiet = row('alice', task('review-10', { branch: 'review/10', changed: ago(2 * 24 * 60) }));
    const offline = row('dave', task('review-10', { branch: 'review/10' }), { reportedAt: ago(60) });
    const oldSession = row('erin', null, {
      sessions: [{ id: 'bb22', state: 'idle', startedAt: ago(300), lastAt: ago(180), pr: 10 }],
    });
    expect(reviewersByPr(work([snapPr(10, 'bob')], [quiet, offline, oldSession])).size).toBe(0);
  });
});

describe('the report', () => {
  it('takes commits and a session PR, and refuses anything else there', () => {
    const ok = reportSchema.safeParse({
      machine: 'desk',
      tasks: [{ name: 'r', head: HEAD_A, parents: [HEAD_B], sessions: [{ id: 'ab12', state: 'idle', pr: 4058 }] }],
      sessions: [{ id: 'cd34', state: 'working', pr: null }],
    });
    expect(ok.success).toBe(true);
    for (const bad of [
      { head: 'not-a-sha' },
      { parents: [HEAD_A, HEAD_A, HEAD_A, HEAD_A, HEAD_A] },
      { sessions: [{ id: 'ab12', state: 'idle', pr: -1 }] },
    ])
      expect(reportSchema.safeParse({ machine: 'd', tasks: [{ name: 'r', ...bad }] }).success).toBe(false);
  });
});

describe('posted reviews', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
  });
  afterEach(async () => close());

  it('are the latest review comment per PR and author, and whether it asks for changes', async () => {
    const REPO = { id: 1, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
    await upsertRepoInfo(db, REPO);
    const c = (id: number, prNumber: number, authorLogin: string, body: string, createdAt: string) =>
      db.insert(prComments).values({ id, repoId: 1, prNumber, authorLogin, body, createdAt });
    await c(1, 10, 'alice', '## Review\n\n**Verdict: ✅**', '2026-11-26T10:00:00Z');
    await c(2, 10, 'alice', '\n## Review\n\nAgain', '2026-11-26T11:00:00Z');
    await c(3, 10, 'bob', 'Thanks!', '2026-11-26T11:30:00Z');
    await c(4, 11, 'carol', '## Changes requested\n\n…', '2026-11-26T09:00:00Z');
    await c(5, 12, 'dave', '## Review\n\nold', '2026-10-01T00:00:00Z');
    // Whether the latest asks for changes: a review after an ask, an ask after a review.
    await c(6, 13, 'erin', '## Changes requested\n\nfirst', '2026-11-25T09:00:00Z');
    await c(7, 13, 'erin', '## Review\n\n**Verdict: ✅**', '2026-11-26T09:00:00Z');
    await c(8, 14, 'erin', '## Review\n\n**Verdict: ⚠️**', '2026-11-25T09:00:00Z');
    await c(9, 14, 'erin', '  ## Maintainer review\n\nplease', '2026-11-26T09:00:00Z');
    const snap = await loadSnapshot(db, 1, { bots: [] }, new Date(NOW));
    expect(snap.reviewsPosted?.sort((a, b) => a.pr - b.pr)).toEqual([
      { pr: 10, author: 'alice', at: '2026-11-26T11:00:00.000Z', askedChanges: false },
      { pr: 11, author: 'carol', at: '2026-11-26T09:00:00.000Z', askedChanges: true },
      { pr: 13, author: 'erin', at: '2026-11-26T09:00:00.000Z', askedChanges: false },
      { pr: 14, author: 'erin', at: '2026-11-26T09:00:00.000Z', askedChanges: true },
    ]);
  });

  it("say which were posted on the reviewer's own PR, and count each reviewer's week without those", async () => {
    await upsertRepoInfo(db, { id: 1, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' });
    const pr = (number: number, authorLogin: string, state: 'open' | 'merged') =>
      db.insert(pullRequests).values({
        repoId: 1,
        number,
        title: `PR ${number}`,
        url: `u${number}`,
        authorLogin,
        state,
        createdAt: '2026-11-20T00:00:00Z',
        updatedAt: '2026-11-24T00:00:00Z',
      });
    await pr(20, 'Frank', 'merged');
    await pr(21, 'gina', 'open');
    const c = (id: number, prNumber: number, authorLogin: string, createdAt: string) =>
      db.insert(prComments).values({ id, repoId: 1, prNumber, authorLogin, body: '## Review\n\nok', createdAt });
    // frank's own review on his merged PR, and on gina's; gina on frank's; frank last week on gina's.
    await c(1, 20, 'frank', '2026-11-24T10:00:00Z');
    await c(2, 21, 'frank', '2026-11-25T10:00:00Z');
    await c(3, 20, 'gina', '2026-11-25T11:00:00Z');
    await c(4, 21, 'gina', '2026-11-22T11:00:00Z');
    const snap = await loadSnapshot(db, 1, { bots: [] }, new Date(NOW));
    expect(snap.reviewsPosted?.sort((a, b) => a.pr - b.pr || a.author.localeCompare(b.author))).toEqual([
      { pr: 20, author: 'frank', at: '2026-11-24T10:00:00.000Z', askedChanges: false, own: true },
      { pr: 20, author: 'gina', at: '2026-11-25T11:00:00.000Z', askedChanges: false },
      { pr: 21, author: 'frank', at: '2026-11-25T10:00:00.000Z', askedChanges: false },
      { pr: 21, author: 'gina', at: '2026-11-22T11:00:00.000Z', askedChanges: false, own: true },
    ]);
    // The week from Monday 23 November: frank reviewed gina's PR, gina frank's; their own don't count.
    expect(snap.reviewWeeks).toEqual({ frank: 1, gina: 1 });
  });

  it("count the week from the review log too: a review gone from a PR's last 10 comments still counts", async () => {
    await upsertRepoInfo(db, { id: 1, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' });
    await db.insert(pullRequests).values({
      repoId: 1,
      number: 30,
      title: 'PR 30',
      url: 'u30',
      authorLogin: 'gina',
      state: 'open',
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-24T00:00:00Z',
    });
    const logged = (commentId: number, prNumber: number, authorLogin: string, postedAt: string) => ({
      commentId,
      repoId: 1,
      prNumber,
      authorLogin,
      postedAt,
    });
    await db.insert(reviewLog).values([
      logged(1, 30, 'frank', '2026-11-24T10:00:00Z'),
      // Same PR again: once.
      logged(2, 30, 'frank', '2026-11-25T10:00:00Z'),
      logged(3, 31, 'frank', '2026-11-25T11:00:00Z'),
      // Last week; and gina on her own PR.
      logged(4, 32, 'frank', '2026-11-22T10:00:00Z'),
      logged(5, 30, 'gina', '2026-11-24T10:00:00Z'),
    ]);
    const snap = await loadSnapshot(db, 1, { bots: [] }, new Date(NOW));
    expect(snap.reviewsPosted).toEqual([]);
    expect(snap.reviewWeeks).toEqual({ frank: 2 });
  });
});
