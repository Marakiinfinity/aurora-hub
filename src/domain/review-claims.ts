// Review claims (#101, PR 11a): the port of the Aurora Viewer's
// scripts/tools/review-claim.ps1, held to it by test/parity/review-claims.
// A reviewer claims someone else's pull request before reading it, so that
// two don't review the same one, and releases it once their review hands it
// on (a ❌ or ⚠️ verdict, a "## Changes requested") or when they stop without
// a review; a ✅ keeps the claim until the merge. A claim is an assignee of
// the PR other than its author. One with no word from its reviewer for
// STALE_DAYS is stale, and still respected: the human asks the claimer.
//
// Re-review hold: once the author answers a reviewer's review (a commit of
// their own, a comment, a review reply; after an approval, only a commit),
// the next round belongs to that reviewer for HOLD_DAYS, then to anyone.
// Before the author answers, the PR waits on them and holds nothing.
//
// Pure: PowerShell compares strings, matches and sorts without regard to
// case, and so does this port.

import { net } from './dotnet-regex.js';

export const STALE_DAYS = 3;
export const HOLD_DAYS = 2;

/** A team member's association: OWNER, MEMBER, COLLABORATOR (pr-slots.ps1 Test-PrSlotTeam). */
const TEAM = ['OWNER', 'MEMBER', 'COLLABORATOR'];
export const isTeam = (association: string | null | undefined) => TEAM.includes((association ?? '').toUpperCase());
/** PowerShell's -eq on strings: case aside. */
export const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** A maintainer's review comment: its heading opens the comment ("Relecture": before English). .NET's \s and \b. */
export const REVIEW_HEADING = net(String.raw`^\s*## (Review|Relecture|Maintainer review|Changes requested)\b`);
/** A ✅ verdict line. */
export const APPROVED_VERDICT = net(String.raw`Verdict ?: ✅`);

/** A review comment's kind: Approved (a ✅ verdict), Other (anything else that hands the PR on), or null. */
export function reviewCommentKind(body: string | null | undefined): 'Approved' | 'Other' | null {
  const m = REVIEW_HEADING.exec(body ?? '');
  if (!m) return null;
  if (!same(m[1], 'Changes requested') && APPROVED_VERDICT.test(body ?? '')) return 'Approved';
  return 'Other';
}

/** A pull request as GitHub's GraphQL gives the fields the rules read (review-claim.ps1's query). */
export interface ClaimNode {
  number: number;
  title: string;
  url: string;
  state: string;
  author: { login: string } | null;
  assignees: { nodes: ({ login: string } | null)[] };
  timelineItems: { nodes: ({ createdAt?: string | null; assignee?: { login?: string | null } | null } | null)[] };
  comments: {
    nodes: ({
      author: { login: string } | null;
      authorAssociation?: string | null;
      createdAt: string | null;
      body?: string | null;
    } | null)[];
  };
  reviews: {
    nodes: ({
      author: { login: string } | null;
      authorAssociation?: string | null;
      state?: string | null;
      submittedAt: string | null;
    } | null)[];
  };
  authored: { nodes: ({ commit: { committedDate: string | null; parents: { totalCount: number } } } | null)[] };
}

export type ClaimEventKind = 'Answer' | 'Commit' | 'Approved' | 'Other';

/** What the rules need of a PR: its claims (oldest first, undated last), who said something when, and its events. */
export interface ClaimItem {
  number: number;
  title: string;
  url: string;
  author: string;
  state: string;
  claims: { login: string; since: string | null }[];
  said: { by: string; at: string }[];
  events: { kind: ClaimEventKind; by: string; at: string }[];
}

const iso = (t: string) => new Date(t).toISOString();
const ms = (t: string) => Date.parse(t);

/** A PR, from the fields read, to what the rules need (ConvertTo-ClaimItem). */
export function claimItemOf(node: ClaimNode): ClaimItem {
  const author = node.author?.login ?? '';
  const said: ClaimItem['said'] = [];
  const events: ClaimItem['events'] = [];
  for (const c of node.comments.nodes) {
    const by = c?.author?.login ?? '';
    if (!c || !by || !c.createdAt) continue;
    const at = iso(c.createdAt);
    said.push({ by, at });
    if (same(by, author)) events.push({ kind: 'Answer', by, at });
    else if (!same(by, 'github-actions') && isTeam(c.authorAssociation)) {
      const kind = reviewCommentKind(c.body);
      if (kind) events.push({ kind, by, at });
    }
  }
  for (const r of node.reviews.nodes) {
    const by = r?.author?.login ?? '';
    if (!r || !by || !r.submittedAt) continue;
    const at = iso(r.submittedAt);
    said.push({ by, at });
    if (same(by, author)) events.push({ kind: 'Answer', by, at });
    else if (isTeam(r.authorAssociation)) {
      const state = (r.state ?? '').toUpperCase();
      const kind = state === 'APPROVED' ? 'Approved' : state === 'CHANGES_REQUESTED' ? 'Other' : null;
      if (kind) events.push({ kind, by, at });
    }
  }
  // The author's own commits answer a review; a merge of main does not.
  for (const c of node.authored.nodes)
    if (c?.commit.committedDate && c.commit.parents.totalCount < 2)
      events.push({ kind: 'Commit', by: author, at: iso(c.commit.committedDate) });
  // A claim's time is its last assignment event; the PR's author assigned to it claims nothing.
  const claims: ClaimItem['claims'] = [];
  for (const a of node.assignees.nodes) {
    const login = a?.login ?? '';
    if (!login || same(login, author)) continue;
    let since: string | null = null;
    for (const e of node.timelineItems.nodes)
      if (e && same(e.assignee?.login, login) && e.createdAt) since = iso(e.createdAt);
    claims.push({ login, since });
  }
  claims.sort(
    (x, y) =>
      Number(x.since === null) - Number(y.since === null) ||
      (x.since !== null && y.since !== null ? ms(x.since) - ms(y.since) : 0) ||
      x.login.toLowerCase().localeCompare(y.login.toLowerCase()),
  );
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author,
    state: node.state,
    claims,
    said,
    // Ties keep the order read (pwsh's Sort-Object may not: no parity case has two at one time).
    events: events
      .map((e, i) => ({ e, i }))
      .sort((x, y) => ms(x.e.at) - ms(y.e.at) || x.i - y.i)
      .map((x) => x.e),
  };
}

/** The re-review hold at `now`: the last review's reviewer, the author's first answer since, and when it ends. */
export function reReviewHold(item: ClaimItem, now: Date): { reviewer: string; since: string; until: string } | null {
  const reviews = item.events.filter((e) => e.kind === 'Approved' || e.kind === 'Other');
  const last = reviews[reviews.length - 1];
  if (!last) return null;
  // After an approval only a new commit reopens the review: a "thanks" does not.
  const answer = item.events.find(
    (e) => ms(e.at) > ms(last.at) && (e.kind === 'Commit' || (e.kind === 'Answer' && last.kind !== 'Approved')),
  );
  if (!answer) return null;
  const until = ms(answer.at) + HOLD_DAYS * 86_400_000;
  if (now.getTime() >= until) return null;
  return { reviewer: last.by, since: answer.at, until: new Date(until).toISOString() };
}

/** Whether `me` holds a claim on the PR. */
export const claimedBy = (item: ClaimItem, me: string) => item.claims.some((c) => same(c.login, me));

/**
 * Why `me` may not claim the PR at `now`, or null: their own PR, one another
 * reviewer has claimed (never taken from them: the human asks them), or a
 * re-review held for its previous reviewer.
 */
export function claimRefusal(item: ClaimItem, me: string, now: Date): string | null {
  if (same(item.author, me)) return 'it is your own PR';
  if (claimedBy(item, me)) return null;
  const other = item.claims[0];
  if (other) return `claimed by ${other.login}; ask them before taking it`;
  const hold = reReviewHold(item, now);
  if (hold && !same(hold.reviewer, me)) {
    const hours = Math.ceil((ms(hold.until) - now.getTime()) / 3_600_000);
    return `re-review for ${hold.reviewer}, open to anyone in ${hours} h`;
  }
  return null;
}

/** After `me` assigned themselves: the reviewer whose claim came first, if not `me` (the later one backs off). */
export function earlierClaim(item: ClaimItem, me: string): string | null {
  const first = item.claims[0];
  return first && !same(first.login, me) ? first.login : null;
}

export interface ClaimStatus {
  login: string;
  since: string | null;
  /** Their last word on it: the claim, a comment, a review. */
  lastWord: string | null;
  days: number | null;
  stale: boolean;
}

/** Each claim with its reviewer's last word and whether it is stale. */
export function claimStatus(item: ClaimItem, now: Date): ClaimStatus[] {
  return item.claims.map((c) => {
    const times = [...item.said.filter((s) => same(s.by, c.login)).map((s) => s.at), ...(c.since ? [c.since] : [])];
    const last = times.length ? times.reduce((a, b) => (ms(b) > ms(a) ? b : a)) : null;
    const days = last === null ? null : Math.floor((now.getTime() - ms(last)) / 86_400_000);
    return { login: c.login, since: c.since, lastWord: last, days, stale: days !== null && days >= STALE_DAYS };
  });
}
