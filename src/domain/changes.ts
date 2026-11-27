// What changed since your last visit: each open PR's state as you last saw
// it, compared with now. The page keeps the last one in the browser
// (web/src/changes.tsx); this says what moved, in words.
//
// A PR's "seen" state is the part of it that says where it stands: CI, the
// review's verdict, the merge queue, what it waits on, a conflict, draft or
// not, on hold or not. Its title or its update time moving (a comment, a bot)
// is no change worth a mark.

export interface SeenPr {
  ci: string;
  review: string;
  queue: string;
  waiting: string;
  conflicting: boolean;
  draft: boolean;
  hidden: boolean;
}

/** The fields of a PR row this reads. */
export interface ChangesPr {
  number: number;
  draft: boolean;
  hidden: boolean;
  conflicting: boolean;
  waiting: string;
  ci: { state: string };
  review: { state: string };
  queue: { state: string };
}

export interface Seen {
  /** When the page last stored what you saw. */
  at: string;
  prs: Record<string, SeenPr>;
}

export function seenOf(pr: ChangesPr): SeenPr {
  return {
    ci: pr.ci.state,
    review: pr.review.state,
    queue: pr.queue.state,
    waiting: pr.waiting,
    conflicting: pr.conflicting,
    draft: pr.draft,
    hidden: pr.hidden,
  };
}

export function snapshotSeen(prs: ChangesPr[], at: string): Seen {
  return { at, prs: Object.fromEntries(prs.map((p) => [String(p.number), seenOf(p)])) };
}

const VERDICT: Record<string, string> = {
  Ok: 'reviewed ✅',
  Warn: 'reviewed ⚠️',
  Fail: 'reviewed ❌',
  Done: 'reviewed',
};

/**
 * What changed for one PR, in words; empty when nothing worth a mark did. A
 * field the stored state hasn't (stored by an older page) counts as unchanged.
 */
export function describeChange(before: SeenPr | undefined, now: SeenPr): string[] {
  if (!before) return ['new'];
  const moved = <K extends keyof SeenPr>(k: K) => before[k] !== undefined && before[k] !== now[k];
  const out: string[] = [];
  if (moved('ci')) {
    if (now.ci === 'Fail') out.push('CI turned red');
    else if (now.ci === 'Ok') out.push(before.ci === 'Fail' ? 'CI green again' : 'CI green');
  }
  if (moved('review') && VERDICT[now.review]) out.push(VERDICT[now.review] as string);
  if (moved('queue')) {
    if (now.queue === 'Blocked') out.push('blocked in the merge queue');
    else if (now.queue === 'Queued')
      out.push(before.queue === 'Blocked' ? 'unblocked in the merge queue' : 'joined the merge queue');
    else if (now.queue === 'Auto') out.push('auto-merge on');
    else out.push(before.queue === 'Auto' ? 'auto-merge off' : 'left the merge queue');
  }
  if (moved('waiting')) {
    // Changes asked long ago come back into view when red CI, a draft or the
    // queue stop hiding them: news only when nothing hid them before.
    if (now.waiting === 'CHANGES ASKED' && !before.waiting && !before.queue) out.push('changes asked');
    else if (before.waiting === 'CHANGES ASKED' && !now.waiting && !now.queue) out.push('answered the changes asked');
  }
  if (moved('conflicting')) out.push(now.conflicting ? 'needs a rebase' : 'conflict solved');
  if (moved('draft')) out.push(now.draft ? 'back to draft' : 'ready for review');
  if (moved('hidden')) out.push(now.hidden ? 'put on hold' : 'off hold');
  return out;
}

export interface Changes {
  /** Open PRs that are new or moved, with what changed. */
  changed: { number: number; what: string[] }[];
  /** PRs you saw open that no longer are (merged or closed). */
  gone: number[];
}

/** Everything that changed since `seen`; nothing at all on a first visit. */
export function changesSince(seen: Seen | null, prs: ChangesPr[]): Changes {
  if (!seen) return { changed: [], gone: [] };
  const open = new Set(prs.map((p) => String(p.number)));
  return {
    changed: prs
      .map((p) => ({ number: p.number, what: describeChange(seen.prs[String(p.number)], seenOf(p)) }))
      .filter((c) => c.what.length),
    gone: Object.keys(seen.prs)
      .filter((n) => !open.has(n))
      .map(Number)
      .sort((a, b) => a - b),
  };
}

/** A stored value, or null when it isn't one (an older format, a hand edit). */
export function parseSeen(raw: string | null): Seen | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Seen>;
    return typeof v.at === 'string' && v.prs && typeof v.prs === 'object' ? (v as Seen) : null;
  } catch {
    return null;
  }
}
