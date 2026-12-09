// The My PRs page's model (src/widgets/my-prs.ts): a dev's open PRs as
// Contribute explains them, each with its review claim; and the ones merged
// in the last 30 days, by whom, with the builds that carry them.

import { describe, expect, it } from 'vitest';
import { fromGraphQl, type GqlPullRequest } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import type { ClaimItem } from '../../src/domain/review-claims.js';
import type { MergedPr, Snapshot, SnapshotPr } from '../../src/widgets/model.js';
import { buildMyPrs } from '../../src/widgets/my-prs.js';
import { EMPTY_PHASE2, type SnapshotRelease } from '../../src/widgets/phase2.js';
import { pr } from '../fixtures/prs/cases.js';

const NOW = '2026-11-28T10:00:00.000Z';
const daysAgo = (d: number) => new Date(Date.parse(NOW) - d * 86_400_000).toISOString();

function snapPr(node: GqlPullRequest, o: Partial<SnapshotPr> & { claims?: ClaimItem['claims'] } = {}): SnapshotPr {
  const { claims, ...rest } = o;
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: 'maya',
    authorAssociation: 'MEMBER',
    isBot: false,
    isDraft: node.isDraft,
    additions: 1,
    deletions: 1,
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    headSha: `head-${node.number}`,
    headRef: `branch-${node.number}`,
    headRepoFullName: 'Aurora-Viewer/Aurora-Viewer',
    updatedAt: node.updatedAt,
    createdAt: daysAgo(10),
    state: classify(fromGraphQl(node)),
    awaitingApproval: [],
    closesIssues: [],
    reviewing: [],
    mergeable: 'MERGEABLE',
    reviewClaim: {
      number: node.number,
      title: node.title,
      url: node.url,
      author: 'maya',
      state: 'OPEN',
      claims: claims ?? [],
      said: [],
      events: [],
    },
    reviewEvents: [],
    ...rest,
  };
}

const merged = (n: number, o: Partial<MergedPr> = {}): MergedPr => ({
  number: n,
  title: `PR ${n}`,
  url: `p${n}`,
  author: 'maya',
  authorAssociation: 'MEMBER',
  isBot: false,
  labels: [],
  issues: [],
  createdAt: daysAgo(40),
  mergedAt: daysAgo(5),
  firstReviewAt: null,
  mergedBy: 'tom',
  ...o,
});

const release = (tag: string, at: string, prerelease: boolean): SnapshotRelease => ({
  id: tag.length,
  tag,
  name: tag,
  prerelease,
  url: `r/${tag}`,
  publishedAt: at,
  updatedAt: at,
  assets: [],
});

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  issues: [],
  board: [],
  prs: [],
  computedAt: NOW,
  ...o,
});

describe('the My PRs page', () => {
  it('lists their open PRs by whose move it is, each with who claimed its review', () => {
    const m = buildMyPrs(
      'Maya',
      snap({
        prs: [
          snapPr(pr(40, { rollup: 'FAILURE' })),
          snapPr(pr(41, { rollup: 'SUCCESS' }), { claims: [{ login: 'tom', since: daysAgo(1) }] }),
          snapPr(pr(42, { rollup: 'SUCCESS' }), { claims: [{ login: 'river', since: daysAgo(6) }] }),
          // Someone else's: not hers.
          snapPr(pr(43, { rollup: 'SUCCESS' }), { author: 'tom' }),
          // Not read with its claims yet: claimed by nobody.
          { ...snapPr(pr(44, { rollup: 'SUCCESS' })), reviewClaim: null },
        ],
      }),
    );
    expect(m.prs.map((p) => p.pr.number).sort()).toEqual([40, 41, 42, 44]);
    const of = (n: number) => m.prs.find((p) => p.pr.number === n);
    // Red CI: back with her.
    expect(of(40)?.group).toBe('you');
    expect(of(41)?.claims).toEqual([{ login: 'tom', since: daysAgo(1), stale: false }]);
    // No word from river for six days: stale.
    expect(of(42)?.claims).toEqual([{ login: 'river', since: daysAgo(6), stale: true }]);
    expect(of(44)).toMatchObject({ claims: [], claimRead: false });
    expect(of(41)?.claimRead).toBe(true);
    expect(of(41)?.hold).toBeNull();
  });

  it('names the reviewer a re-review is held for', () => {
    const held = snapPr(pr(41, { rollup: 'SUCCESS' }));
    const m = buildMyPrs(
      'maya',
      snap({
        prs: [
          {
            ...held,
            reviewClaim: {
              ...(held.reviewClaim as ClaimItem),
              events: [
                { kind: 'Other', by: 'tom', at: daysAgo(3) },
                { kind: 'Commit', by: 'maya', at: daysAgo(1) },
              ],
            },
          },
        ],
      }),
    );
    expect(m.prs[0]?.hold).toMatchObject({ reviewer: 'tom' });
  });

  it('folds in what they merged in the last 30 days, the latest first, with the builds that carry it', () => {
    const m = buildMyPrs(
      'maya',
      snap({
        mergedRecent: [
          merged(50, { mergedAt: daysAgo(20) }),
          merged(51, { mergedAt: daysAgo(3), mergedBy: 'maya' }),
          merged(52, { mergedAt: daysAgo(1), mergedBy: undefined }),
          // Too old, someone else's, a bot's: left out.
          merged(53, { mergedAt: daysAgo(31) }),
          merged(54, { author: 'tom' }),
          merged(55, { isBot: true }),
        ],
        releases: [
          release('v1.0.0', daysAgo(10), false),
          release('nightly-2', daysAgo(2), true),
          release('nightly-1', daysAgo(15), true),
        ],
      }),
    );
    expect(m.mergedDays).toBe(30);
    expect(m.merged.map((p) => p.number)).toEqual([52, 51, 50]);
    const [n52, n51, n50] = m.merged;
    // Merged a day ago: no build after it yet.
    expect(n52).toMatchObject({ mergedBy: null, nightly: null, stable: null });
    // In last night's nightly, no stable release since.
    expect(n51).toMatchObject({ mergedBy: 'maya', nightly: { tag: 'nightly-2', url: 'r/nightly-2' }, stable: null });
    // The first nightly and the first stable release after it.
    expect(n50).toMatchObject({ mergedBy: 'tom', nightly: { tag: 'nightly-1' }, stable: { tag: 'v1.0.0' } });
  });

  it('finds the stable release among every stable one, past the 20 latest releases', () => {
    const nightlies = Array.from({ length: 20 }, (_, i) => release(`nightly-${i}`, daysAgo(1 + i * 0.5), true));
    const m = buildMyPrs(
      'maya',
      snap({
        mergedRecent: [merged(60, { mergedAt: daysAgo(25) })],
        releases: nightlies,
        stableReleases: [
          { tag: 'v1.2.0', name: 'v1.2.0', url: 'r/v1.2.0', prerelease: false, publishedAt: daysAgo(22) },
          { tag: 'v1.1.0', name: 'v1.1.0', url: 'r/v1.1.0', prerelease: false, publishedAt: daysAgo(40) },
        ],
      }),
    );
    expect(m.merged[0]?.stable).toEqual({ tag: 'v1.2.0', name: 'v1.2.0', url: 'r/v1.2.0' });
  });
});
