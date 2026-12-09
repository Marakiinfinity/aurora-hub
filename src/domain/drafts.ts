// An agent's draft on an issue (#101, PR 10): agents only draft, their human
// reads it, edits it if they like, and posts it from the Hub, or discards it.
// What a draft holds, checked; pure, for the tests. The store is
// src/issues/drafts.ts, the routes src/http/issue-writes.ts and
// src/http/qa-runs.ts.

import { CLOSE_REASONS, type CloseReason } from '../github/writes.js';
import { MAX_COMMENT } from './draft-check.js';
import { VERDICTS, type Verdict, withoutMarkers } from './qa-runs.js';

export const DRAFT_KINDS = ['comment', 'close', 'reopen', 'report'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

/** How long a draft waits unread before it is dropped (the owner's choice). */
export const DRAFT_DAYS = 14;

/** A draft as it is kept: one per person and issue. */
export interface Draft {
  kind: DraftKind;
  text: string;
  /** A close's reason, and the issue a duplicate repeats. */
  reason: CloseReason | null;
  duplicateOf: number | null;
  /** A report's verdict. */
  verdict: Verdict | null;
}

/** A draft as a reader is shown it: what, and when and how it was written. */
export interface DraftView extends Draft {
  via: 'agent' | 'page';
  at: string;
}

/**
 * A draft from a request, checked, or what is wrong with it. `kinds` are the
 * ones the route takes (an issue's, or a test's report). Its text loses any
 * marker of the Hub's: only the Hub adds them, when it posts.
 */
export function draftFrom(body: unknown, kinds: readonly DraftKind[]): Draft | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'a draft is an object' };
  const b = body as Record<string, unknown>;
  if (!kinds.includes(b.kind as DraftKind)) return { error: `kind is one of ${kinds.join(', ')}` };
  const kind = b.kind as DraftKind;
  if (typeof b.text !== 'string') return { error: 'text is the words to post' };
  const text = withoutMarkers(b.text);
  if (!text) return { error: 'text is the words to post' };
  if (text.length > MAX_COMMENT) return { error: `text is at most ${MAX_COMMENT} characters` };
  let reason: CloseReason | null = null;
  let duplicateOf: number | null = null;
  let verdict: Verdict | null = null;
  if (kind === 'close') {
    reason = (b.reason ?? 'completed') as CloseReason;
    if (!(CLOSE_REASONS as readonly unknown[]).includes(reason))
      return { error: `reason is one of ${CLOSE_REASONS.join(', ')}` };
    if (reason === 'duplicate') {
      const d = typeof b.duplicateOf === 'number' || typeof b.duplicateOf === 'string' ? Number(b.duplicateOf) : NaN;
      if (!Number.isSafeInteger(d) || d < 1 || d >= 1e9)
        return { error: 'a duplicate names the issue it repeats: duplicateOf' };
      duplicateOf = d;
    }
  } else if (b.reason !== undefined || b.duplicateOf !== undefined)
    return { error: 'reason and duplicateOf are a close’s' };
  if (kind === 'report') {
    if (!(VERDICTS as readonly unknown[]).includes(b.verdict))
      return { error: `verdict is one of ${VERDICTS.join(', ')}` };
    verdict = b.verdict as Verdict;
  } else if (b.verdict !== undefined) return { error: 'verdict is a report’s' };
  return { kind, text, reason, duplicateOf, verdict };
}

/** What Today and the pages call each kind. */
export const DRAFT_WORDS: Record<DraftKind, string> = {
  comment: 'a comment',
  close: 'a close',
  reopen: 'a reopen',
  report: 'a QA report',
};
