// The Reviews page (#101, PR 11b; docs/dashboard.md "Reviews"): a
// reviewer's review queue, as the Aurora Viewer's review-queue.ps1 orders it
// (the owner's choice: its tiers, not the planners' order Today keeps),
// what already waits on them, what is left out and why, and the claims gone
// stale. Pure: built from the snapshot their access scopes, each open PR
// made into the queue's item (src/domain/review-queue.ts).

import { type ClaimStatus, claimStatus, STALE_DAYS } from '../domain/review-claims.js';
import {
  isCrashIssue,
  isCrashTitle,
  isFixPr,
  orderedQueue,
  pendingReviews,
  type QueueCi,
  type QueueEntry,
  type QueueItem,
  queueCiOf,
  reviewQueue,
} from '../domain/review-queue.js';
import type { Snapshot, SnapshotPr } from './model.js';

/** A stale claim, whoever holds it: for the team to ask its claimer. */
export interface StaleClaim extends Pick<ClaimStatus, 'login' | 'since' | 'lastWord' | 'days'> {
  number: number;
  title: string;
  url: string;
  author: string | null;
}

export interface ReviewsModel {
  login: string;
  computedAt: string;
  /** Their queue, in order: tier 1 re-review, 2 crash, 3 fix, 4 new; theirs first. */
  queue: QueueEntry[];
  /** What waits on them: their ✅ not merged yet, their ⚠️ waiting on a decision. */
  pending: { merge: QueueEntry[]; decision: QueueEntry[] };
  /** The open PRs out of their queue, each with why. */
  leftOut: QueueEntry[];
  /** Claims with no word from their reviewer for STALE_DAYS, anyone's. */
  stale: StaleClaim[];
  staleDays: number;
}

/** CI as the queue says it, from the card's (prs.ps1's) and a run waiting for its approval. */
function ciOf(p: SnapshotPr): QueueCi {
  const rollup = { Fail: 'FAILURE', Run: 'PENDING', Ok: 'SUCCESS', None: '' }[p.state.ci.state];
  return queueCiOf(rollup, p.awaitingApproval.length > 0);
}

/**
 * A snapshot PR as the queue's item: its claim and review events as the
 * sync read them, the rest from the cards. A PR not read with its claims yet
 * (until its next read) has none: unreviewed, claimed by nobody.
 */
export function queueItemFromSnapshot(
  p: SnapshotPr,
  snap: Pick<Snapshot, 'issues'>,
  titles: ReadonlyMap<number, { title: string; labels: string[] }> = new Map(snap.issues.map((i) => [i.number, i])),
): QueueItem {
  const crashIssues = [...new Set([...p.closesIssues, ...(p.refsIssues ?? [])])]
    .filter((n) => {
      const i = titles.get(n);
      return !!i && isCrashIssue({ title: i.title, labels: i.labels });
    })
    .sort((a, b) => a - b);
  const claim = p.reviewClaim ?? {
    number: p.number,
    title: p.title,
    url: p.url,
    author: p.author ?? '',
    state: 'OPEN',
    claims: [],
    said: [],
    events: [],
  };
  return {
    claim,
    number: p.number,
    title: p.title,
    url: p.url,
    author: p.author ?? '',
    bot: p.isBot,
    draft: p.isDraft,
    labels: p.labels,
    queued: p.state.queue.state !== '',
    conflict: p.mergeable === 'CONFLICTING',
    ci: ciOf(p),
    created: p.createdAt ?? p.updatedAt,
    crash: crashIssues.length > 0 || isCrashTitle(p.title),
    crashIssues,
    fix: isFixPr(p.labels, p.title),
    events: p.reviewEvents ?? [],
  };
}

/** `login`'s Reviews page, from the snapshot their access scopes. */
export function buildReviews(login: string, snap: Snapshot, now = new Date(snap.computedAt)): ReviewsModel {
  const prs = snap.prs;
  const titles = new Map(snap.issues.map((i) => [i.number, i]));
  const entries = reviewQueue(
    prs.map((p) => queueItemFromSnapshot(p, snap, titles)),
    login,
    now,
  );
  const stale: StaleClaim[] = prs
    .flatMap((p) =>
      p.reviewClaim
        ? claimStatus(p.reviewClaim, now)
            .filter((c) => c.stale)
            .map((c) => ({
              number: p.number,
              title: p.title,
              url: p.url,
              author: p.author,
              login: c.login,
              since: c.since,
              lastWord: c.lastWord,
              days: c.days,
            }))
        : [],
    )
    .sort((a, b) => (b.days ?? 0) - (a.days ?? 0) || a.number - b.number);
  const all = pendingReviews(entries, login);
  // Approved, but GitHub won't merge it before a founder approves (the pipeline's founder lane):
  // nothing to merge yet, nor is it left out. Here, not in the port of the script.
  const founders = new Set(prs.filter((p) => p.founderReview === 'waiting').map((p) => p.number));
  const pending = { ...all, merge: all.merge.filter((e) => !founders.has(e.number)) };
  const waiting = new Set([...all.merge, ...all.decision].map((e) => e.number));
  return {
    login,
    computedAt: snap.computedAt,
    queue: orderedQueue(entries),
    pending,
    // Their own and the bots' aside, and what waits on them (listed above): nothing more for them there.
    leftOut: entries
      .filter((e) => e.tier === 0 && e.skipKind !== 'Own' && e.skipKind !== 'Bot' && !waiting.has(e.number))
      .sort((a, b) => a.number - b.number),
    stale,
    staleDays: STALE_DAYS,
  };
}
