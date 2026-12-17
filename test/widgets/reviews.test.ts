// The Reviews page's model (#101, PR 11b): each open PR of the snapshot made
// into the review queue's item, and the page built from them: the queue in
// the script's order, what waits on the reviewer, stale claims, what is left
// out and why.

import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { ClaimItem } from '../../src/domain/review-claims.js';
import type { QueueEvent } from '../../src/domain/review-queue.js';
import type { Snapshot, SnapshotIssue, SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { buildReviews, queueItemFromSnapshot } from '../../src/widgets/reviews.js';
import { pr } from '../fixtures/prs/cases.js';

const NOW = '2026-11-28T10:00:00.000Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

function snapPr(
  node: GqlPullRequest,
  o: Partial<SnapshotPr> & { claims?: ClaimItem['claims']; events?: QueueEvent[] } = {},
): SnapshotPr {
  const { claims, events, ...rest } = o;
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: 'alice',
    authorAssociation: 'CONTRIBUTOR',
    isBot: false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    createdAt: hoursAgo(300),
    state: classify(fromGraphQl(node)),
    awaitingApproval: [],
    closesIssues: [],
    reviewing: [],
    mergeable: 'MERGEABLE',
    reviewClaim: {
      number: node.number,
      title: node.title,
      url: node.url,
      author: 'alice',
      state: 'OPEN',
      claims: claims ?? [],
      said: [],
      events: [],
    },
    reviewEvents: events ?? [],
    ...rest,
  };
}

const issue = (n: number, title: string, labels: string[] = []): SnapshotIssue => ({
  number: n,
  title,
  url: `u${n}`,
  assignees: [],
  labels,
  updatedAt: NOW,
  createdAt: NOW,
  priority: null,
  priorityRank: null,
});

const snap = (prs: SnapshotPr[], issues: SnapshotIssue[] = []): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues,
  board: [],
  prs,
  computedAt: NOW,
});

describe('a snapshot PR as the queue’s item', () => {
  it('takes CI, the merge queue, a conflict and crash links from the cards', () => {
    const failing = snapPr(pr(1, { rollup: 'FAILURE' }));
    expect(queueItemFromSnapshot(failing, snap([])).ci).toBe('Fail');
    const waits = snapPr(pr(2, { rollup: 'SUCCESS' }), {
      awaitingApproval: [{ id: 1, name: 'CI', url: null, createdAt: NOW }],
    });
    expect(queueItemFromSnapshot(waits, snap([])).ci).toBe('Approval');
    const queued = snapPr(pr(3, { rollup: 'SUCCESS', queue: { position: 1, state: 'QUEUED' } }));
    expect(queueItemFromSnapshot(queued, snap([])).queued).toBe(true);
    const crash = snapPr(pr(4, { rollup: 'SUCCESS' }), { closesIssues: [900], refsIssues: [901] });
    expect(
      queueItemFromSnapshot(crash, snap([], [issue(900, 'Login is slow'), issue(901, 'Fog', ['crash-triaged'])])),
    ).toMatchObject({ crash: true, crashIssues: [901] });
    // Not read with its claims yet: claimed by nobody, unreviewed.
    const unread = { ...snapPr(pr(5)), reviewClaim: null, reviewEvents: null };
    expect(queueItemFromSnapshot(unread, snap([]))).toMatchObject({ claim: { claims: [] }, events: [] });
  });
});

describe('the Reviews page', () => {
  it('lists the queue in the script’s order, what waits on you, stale claims and what is left out', () => {
    const s = snap(
      [
        snapPr(pr(40, { rollup: 'SUCCESS' }), { createdAt: hoursAgo(500) }),
        snapPr({ ...pr(41, { rollup: 'SUCCESS' }), title: 'fix(ui): keep the tab' }),
        snapPr(pr(42, { rollup: 'SUCCESS' }), {
          events: [
            { kind: 'Changes', by: 'maya', at: hoursAgo(100) },
            { kind: 'Commit', by: 'alice', at: hoursAgo(5) },
          ],
        }),
        snapPr(pr(43, { rollup: 'SUCCESS' }), { events: [{ kind: 'Approved', by: 'maya', at: hoursAgo(50) }] }),
        snapPr(pr(44, { rollup: 'SUCCESS' }), { claims: [{ login: 'tom', since: hoursAgo(100) }] }),
        snapPr(pr(45, { rollup: 'FAILURE' })),
        snapPr(pr(46, { rollup: 'SUCCESS' }), { author: 'maya' }),
        snapPr(pr(47, { rollup: 'SUCCESS' }), { isBot: true, author: 'dependabot[bot]' }),
      ],
      [],
    );
    const m = buildReviews('maya', s);
    expect(m.queue.map((e) => [e.number, e.kind])).toEqual([
      [42, 're-review'],
      [41, 'fix'],
      [40, 'new'],
    ]);
    expect(m.pending.merge.map((e) => [e.number, e.mine])).toEqual([[43, false]]);
    // What waits on her isn't left out again; her own and the bots' aren't listed.
    expect(m.leftOut.map((e) => [e.number, e.skipKind])).toEqual([
      [44, 'Taken'],
      [45, 'CiRed'],
    ]);
    expect(m.stale).toEqual([expect.objectContaining({ number: 44, login: 'tom', days: 4 })]);
    expect(m.staleDays).toBe(3);
  });

  it('leaves a PR waiting on a founder out of those to merge, without calling it left out', () => {
    const s = snap(
      [
        snapPr(pr(43, { rollup: 'SUCCESS' }), {
          events: [{ kind: 'Approved', by: 'maya', at: hoursAgo(50) }],
          founderReview: 'waiting',
        }),
      ],
      [],
    );
    const m = buildReviews('maya', s);
    expect(m.pending.merge).toEqual([]);
    expect(m.leftOut).toEqual([]);
  });
});
