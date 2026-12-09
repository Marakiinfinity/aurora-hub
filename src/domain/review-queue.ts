// The review queue (#101, PR 11b): the port of the Aurora Viewer's
// scripts/tools/review-queue.ps1, held to it by test/parity/review-queue.
// Which open pull requests of other people a reviewer reviews next, in what
// order, and what already waits on them. It works with the review claims
// (./review-claims.ts) and changes none of their rules: what is claimed or
// held for someone else is left out, so the queue never offers a PR a claim
// would be refused on.
//
// Order, highest first: 1. re-review (reviewed, the author answered since:
// a commit of their own, a comment, a review reply; after an approval only
// a commit); 2. crash (not reviewed yet, tied to a crash); 3. fix; 4. the
// rest not reviewed yet. Inside a tier: crash, fix, the rest, then the
// longest waiting. A PR the reviewer claimed comes before all of them.
//
// What waits on them, left out of the queue: to merge (their ✅ is the last
// review, no commit since, not in the merge queue, claimed or not) and on a
// decision (their ⚠️ is the last review, nobody answered since).
//
// Pure: PowerShell compares strings, matches and sorts without regard to
// case, and so does this port.

import { net } from './dotnet-regex.js';
import {
  APPROVED_VERDICT,
  type ClaimItem,
  type ClaimNode,
  claimedBy,
  claimItemOf,
  claimRefusal,
  isTeam,
  REVIEW_HEADING,
  same,
} from './review-claims.js';

/** Labels that keep a PR out of the queue: on hold, waiting for a review slot, description incomplete. */
export const QUEUE_SKIP_LABELS = ['on-hold', 'waiting-for-slot', 'needs-description'];

const BLOCKED_VERDICT = net('Verdict ?: ❌');
// .NET's \b, \s and \d: an accented letter is a letter (Test-CrashTitle "précrash" is no crash).
const CRASH = net(String.raw`\b(crash(es|ed|ing)?|panic(s|ked)?|device lost)\b`);
const NOT_CRASH = net(String.raw`\bcrash (window|reports?|reporter|triage|handler)\b|\bpanic button`);
const FIX_TITLE = net(String.raw`^\s*fix(\([^)]*\))?!?:`);
const ISSUE_LINE = net(String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\s*:?\s+#(\d{1,9})\b`, {
  multiline: true,
  flags: 'g',
});

export type QueueEventKind = 'Approved' | 'Changes' | 'Decision' | 'Answer' | 'Commit';
export interface QueueEvent {
  kind: QueueEventKind;
  by: string;
  at: string;
}

/** What a reviewer's review comment asks: Approved (✅), Changes (the author's move), Decision (the team's), or null. */
export function queueReviewKind(body: string | null | undefined): 'Approved' | 'Changes' | 'Decision' | null {
  const m = REVIEW_HEADING.exec(body ?? '');
  if (!m) return null;
  const heading = (m[1] ?? '').toLowerCase();
  if (heading === 'changes requested') return 'Changes';
  if (APPROVED_VERDICT.test(body ?? '')) return 'Approved';
  if (heading === 'maintainer review' || BLOCKED_VERDICT.test(body ?? '')) return 'Changes';
  return 'Decision';
}

/** A crash in a title: the word, not "crashpad", the crash window, its reports and triage, nor a panic button. */
export function isCrashTitle(title: string | null | undefined): boolean {
  const t = title ?? '';
  return CRASH.test(t) && !NOT_CRASH.test(t);
}

/** A fix: the fix label, or a conventional "fix(area):" title (an outside contributor can't set labels). */
export const isFixPr = (labels: readonly string[], title: string | null | undefined) =>
  labels.some((l) => same(l, 'fix')) || FIX_TITLE.test(title ?? '');

/** An issue tied to a crash: signed by the crash triage, or a crash title. */
export const isCrashIssue = (issue: { title: string; labels: readonly string[] }) =>
  issue.labels.some((l) => same(l, 'crash-triaged')) || isCrashTitle(issue.title);

/** The issue numbers a PR body names on its issue lines (Closes #n, Refs #n, and GitHub's other closing words). */
export function bodyIssueNumbers(body: string | null | undefined): number[] {
  const out = new Set<number>();
  for (const m of (body ?? '').matchAll(ISSUE_LINE)) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

export type QueueCi = 'Fail' | 'Approval' | 'Run' | 'Ok' | 'None';

/** What the queue's rules need of a PR. */
export interface QueueItem {
  claim: ClaimItem;
  number: number;
  title: string;
  url: string;
  author: string;
  bot: boolean;
  draft: boolean;
  labels: string[];
  queued: boolean;
  conflict: boolean;
  ci: QueueCi;
  created: string;
  crash: boolean;
  crashIssues: number[];
  fix: boolean;
  events: QueueEvent[];
}

const ms = (t: string) => Date.parse(t);
const iso = (t: string) => new Date(t).toISOString();
const byAt = <T extends { at: string }>(list: T[]) =>
  list
    .map((e, i) => ({ e, i }))
    .sort((x, y) => ms(x.e.at) - ms(y.e.at) || x.i - y.i)
    .map((x) => x.e);

/**
 * A PR's review events by the queue's kinds, from its comments and reviews and
 * the claim item's answers: the part of ConvertTo-QueueItem the Hub keeps from
 * each read of the PR (src/sync/store.ts).
 */
export function queueEventsOf(node: Pick<ClaimNode, 'comments' | 'reviews'>, claim: ClaimItem): QueueEvent[] {
  const author = claim.author;
  const events: QueueEvent[] = claim.events
    .filter((e) => e.kind === 'Answer' || e.kind === 'Commit')
    .map((e) => ({ kind: e.kind as QueueEventKind, by: e.by, at: e.at }));
  for (const c of node.comments.nodes) {
    const by = c?.author?.login ?? '';
    if (!c || !by || !c.createdAt || same(by, author) || same(by, 'github-actions')) continue;
    if (!isTeam(c.authorAssociation)) continue;
    const kind = queueReviewKind(c.body);
    if (kind) events.push({ kind, by, at: iso(c.createdAt) });
  }
  for (const r of node.reviews.nodes) {
    const by = r?.author?.login ?? '';
    if (!r || !by || !r.submittedAt || same(by, author)) continue;
    if (!isTeam(r.authorAssociation)) continue;
    const state = (r.state ?? '').toUpperCase();
    const kind = state === 'APPROVED' ? 'Approved' : state === 'CHANGES_REQUESTED' ? 'Changes' : null;
    if (kind) events.push({ kind, by, at: iso(r.submittedAt) });
  }
  return byAt(events);
}

/** A pull request node as review-queue.ps1 reads it: the claims' fields and the queue's. */
export interface QueueNode extends ClaimNode {
  body?: string | null;
  isDraft?: boolean;
  createdAt: string;
  mergeable?: string | null;
  author: { login: string; __typename?: string } | null;
  labels: { nodes: ({ name: string } | null)[] };
  mergeQueueEntry?: unknown;
  autoMergeRequest?: unknown;
  closingIssuesReferences: {
    nodes: ({ number: number; title: string; labels: { nodes: ({ name: string } | null)[] } } | null)[];
  };
  commits: {
    nodes: ({
      commit: {
        statusCheckRollup?: { state?: string | null } | null;
        checkSuites?: { nodes: ({ conclusion?: string | null } | null)[] } | null;
      } | null;
    } | null)[];
  };
}

/** CI as the queue says it, from the head commit's rollup and suites. */
export function queueCiOf(rollup: string | null | undefined, waitsApproval: boolean): QueueCi {
  const r = (rollup ?? '').toUpperCase();
  if (r === 'FAILURE' || r === 'ERROR') return 'Fail';
  if (waitsApproval) return 'Approval';
  if (r === 'PENDING' || r === 'EXPECTED') return 'Run';
  if (r === 'SUCCESS') return 'Ok';
  return 'None';
}

/**
 * A PR, from the fields review-queue.ps1 reads, to what the rules need
 * (ConvertTo-QueueItem). `issues`: the issues its body names, by number.
 * The parity test's: the Hub builds its items from the snapshot
 * (src/widgets/reviews.ts queueItemFromSnapshot).
 */
export function queueItemOf(
  node: QueueNode,
  issues: ReadonlyMap<number, { title: string; labels: string[] }>,
): QueueItem {
  const claim = claimItemOf(node);
  const author = claim.author;
  const labels = node.labels.nodes.flatMap((l) => (l ? [l.name] : []));
  const commit = node.commits.nodes[0]?.commit;
  const waitsApproval = !!commit && (commit.checkSuites?.nodes ?? []).some((s) => s?.conclusion === 'ACTION_REQUIRED');
  const linked = new Map<number, { title: string; labels: string[] }>();
  for (const i of node.closingIssuesReferences.nodes)
    if (i) linked.set(i.number, { title: i.title, labels: i.labels.nodes.flatMap((l) => (l ? [l.name] : [])) });
  for (const n of bodyIssueNumbers(node.body)) {
    const i = issues.get(n);
    if (!linked.has(n) && i) linked.set(n, i);
  }
  const crashIssues = [...linked.entries()]
    .filter(([, i]) => isCrashIssue(i))
    .map(([n]) => n)
    .sort((a, b) => a - b);
  return {
    claim,
    number: claim.number,
    title: claim.title,
    url: claim.url,
    author,
    // .NET's EndsWith and StartsWith, unlike PowerShell's operators, mind the case.
    bot: same(node.author?.__typename, 'Bot') || author.endsWith('[bot]') || author.startsWith('app/'),
    draft: !!node.isDraft,
    labels,
    queued: !!node.mergeQueueEntry || !!node.autoMergeRequest,
    conflict: same(node.mergeable, 'CONFLICTING'),
    ci: queueCiOf(commit?.statusCheckRollup?.state, waitsApproval),
    created: iso(node.createdAt),
    crash: crashIssues.length > 0 || isCrashTitle(claim.title),
    crashIssues,
    fix: isFixPr(labels, claim.title),
    events: queueEventsOf(node, claim),
  };
}

export type ReviewState = 'Unreviewed' | 'ReReview' | 'WaitAuthor' | 'Decision' | 'Approved';

/** Where a PR stands in the review cycle (Get-ReviewState); `reviewer`: who wrote the last review. */
export function reviewStateOf(item: QueueItem): { state: ReviewState; reviewer: string | null; since: string } {
  const reviews = item.events.filter((e) => e.kind === 'Approved' || e.kind === 'Changes' || e.kind === 'Decision');
  const last = reviews[reviews.length - 1];
  if (!last) return { state: 'Unreviewed', reviewer: null, since: item.created };
  const answer = item.events.find(
    (e) => ms(e.at) > ms(last.at) && (e.kind === 'Commit' || (e.kind === 'Answer' && last.kind !== 'Approved')),
  );
  if (answer) return { state: 'ReReview', reviewer: last.by, since: answer.at };
  const state = last.kind === 'Approved' ? 'Approved' : last.kind === 'Changes' ? 'WaitAuthor' : 'Decision';
  return { state, reviewer: last.by, since: last.at };
}

export type SkipKind =
  | 'Own'
  | 'Taken'
  | 'Bot'
  | 'Draft'
  | 'Label'
  | 'Queued'
  | 'Approved'
  | 'WaitAuthor'
  | 'Decision'
  | 'CiRed';

export interface QueueEntry {
  number: number;
  title: string;
  url: string;
  author: string;
  /** 1 re-review, 2 crash, 3 fix, 4 new; 0 out of the queue. */
  tier: 0 | 1 | 2 | 3 | 4;
  kind: '' | 're-review' | 'crash' | 'fix' | 'new';
  rank: 0 | 1 | 2;
  since: string;
  state: ReviewState;
  reviewer: string | null;
  mine: boolean;
  queued: boolean;
  skip: string | null;
  skipKind: SkipKind | null;
  notes: string[];
  ci: QueueCi;
  conflict: boolean;
}

const KINDS = ['', 're-review', 'crash', 'fix', 'new'] as const;

/** Every PR as reviewer `me` sees it at `now`: its tier, or why it is out, and notes (Get-ReviewQueue). */
export function reviewQueue(items: readonly QueueItem[], me: string, now: Date): QueueEntry[] {
  return items.map((item) => {
    const review = reviewStateOf(item);
    const mine = claimedBy(item.claim, me);
    // Whose it is comes first, through the claims' own rule: a PR a claim would be refused on is never offered.
    const refusal = claimRefusal(item.claim, me, now);
    const held = item.labels.filter((l) => QUEUE_SKIP_LABELS.some((s) => same(s, l)));
    let kind: SkipKind | null = null;
    let skip: string | null = null;
    if (same(item.author, me)) [kind, skip] = ['Own', 'your own PR'];
    else if (refusal) [kind, skip] = ['Taken', refusal];
    else if (item.bot) [kind, skip] = ['Bot', 'bot (dependency update: AGENTS.md section 13)'];
    else if (item.draft) [kind, skip] = ['Draft', 'draft'];
    else if (held.length) [kind, skip] = ['Label', held.join(', ')];
    else if (item.queued) [kind, skip] = ['Queued', 'in the merge queue'];
    else if (review.state === 'Approved') [kind, skip] = ['Approved', `approved by ${review.reviewer}, to merge`];
    else if (review.state === 'WaitAuthor')
      [kind, skip] = ['WaitAuthor', `changes asked by ${review.reviewer}, waiting on its author`];
    else if (review.state === 'Decision')
      [kind, skip] = ['Decision', `waiting on a decision (${review.reviewer}'s review)`];
    else if (item.ci === 'Fail') [kind, skip] = ['CiRed', 'CI red: waiting on its author'];
    let tier: QueueEntry['tier'] = 0;
    const notes: string[] = [];
    if (!skip) {
      tier = review.state === 'ReReview' ? 1 : item.crash ? 2 : item.fix ? 3 : 4;
      if (mine) notes.push('claimed by you');
      if (review.state === 'ReReview' && !same(review.reviewer, me)) notes.push(`last reviewed by ${review.reviewer}`);
      if (item.ci === 'Approval') notes.push('CI waits for Approve and run');
      else if (item.ci === 'Run') notes.push('CI running');
      else if (item.ci === 'None') notes.push('no CI yet');
      if (item.conflict) notes.push('conflict with main');
      if (item.crashIssues.length) notes.push(`crash ${item.crashIssues.map((n) => `#${n}`).join(' ')}`);
    }
    return {
      number: item.number,
      title: item.title,
      url: item.url,
      author: item.author,
      tier,
      kind: KINDS[tier],
      rank: item.crash ? 0 : item.fix ? 1 : 2,
      since: review.since,
      state: review.state,
      reviewer: review.reviewer,
      mine,
      queued: item.queued,
      skip,
      skipKind: kind,
      notes,
      ci: item.ci,
      conflict: item.conflict,
    };
  });
}

/** The queue in order: theirs first, then tier, crash / fix / rest, longest waiting, oldest number. */
export function orderedQueue(entries: readonly QueueEntry[]): QueueEntry[] {
  return entries
    .filter((e) => e.tier > 0)
    .map((e, i) => ({ e, i }))
    .sort(
      (x, y) =>
        Number(!x.e.mine) - Number(!y.e.mine) ||
        x.e.tier - y.e.tier ||
        x.e.rank - y.e.rank ||
        ms(x.e.since) - ms(y.e.since) ||
        x.e.number - y.e.number ||
        x.i - y.i,
    )
    .map((x) => x.e);
}

/** What waits on `me` before anything new (Get-PendingReviews), oldest first. */
export function pendingReviews(
  entries: readonly QueueEntry[],
  me: string,
): { merge: QueueEntry[]; decision: QueueEntry[] } {
  const oldest = (a: QueueEntry, b: QueueEntry) => ms(a.since) - ms(b.since) || a.number - b.number;
  return {
    merge: entries.filter((e) => e.state === 'Approved' && same(e.reviewer, me) && !e.queued).sort(oldest),
    decision: entries.filter((e) => e.state === 'Decision' && same(e.reviewer, me)).sort(oldest),
  };
}
