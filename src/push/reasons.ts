// What a person can be notified of: an item entering their Act now
// (src/widgets/my-work.ts) for one of the reasons they pick in Settings: the
// one list of them, for every way the Hub tells someone. Pure, for the tests.

import type { ReasonCode, WorkItem } from '../widgets/my-work.js';

/** The choices, in the order Settings lists them. */
export const PUSH_REASONS = [
  'session',
  'ci-failed',
  'changes-asked',
  'conflict',
  'to-test',
  'qa-failed',
  'decision',
  'collision',
] as const;
export type PushReason = (typeof PUSH_REASONS)[number];

/** Someone who never chose: a waiting session only, as before the choice existed. */
export const DEFAULT_PUSH_REASONS: readonly PushReason[] = ['session'];

/** The Act now reasons each choice covers. */
const COVERS: Record<PushReason, readonly ReasonCode[]> = {
  session: ['session'],
  'ci-failed': ['ci-failed'],
  'changes-asked': ['changes-asked'],
  conflict: ['conflict'],
  'to-test': ['to-test'],
  'qa-failed': ['qa-failed'],
  // A maintainer's decision after a review.
  decision: ['decision'],
  // A task of theirs running into someone else's work (src/widgets/collisions.ts); a seen one isn't in Act now.
  collision: ['collision'],
};

/** What Settings calls each choice. */
export const PUSH_REASON_NAMES: Record<PushReason, string> = {
  session: 'A Claude session of yours waits for you (after 3 minutes)',
  'ci-failed': 'CI failed on your PR',
  'changes-asked': 'Changes were asked on your PR',
  conflict: 'Your PR conflicts with main',
  'to-test': 'An issue is given to you to test',
  'qa-failed': "Your fix failed the QA's test",
  decision: 'A PR needs your decision, as a maintainer',
  collision: "A task of yours runs into someone else's work (the same issue or file)",
};

/** The choice that covers an Act now reason, if any. */
export function choiceOf(code: ReasonCode): PushReason | undefined {
  return PUSH_REASONS.find((r) => COVERS[r].includes(code));
}

/** Someone's choices as stored (null: never chose), each known one once, in Settings' order. */
export function reasonsOf(stored: readonly string[] | null | undefined): PushReason[] {
  if (stored == null) return [...DEFAULT_PUSH_REASONS];
  return PUSH_REASONS.filter((r) => stored.includes(r));
}

/**
 * The Act now items `reasons` announce, sessions apart: a session waits a
 * few minutes before it is announced (src/push/pusher.ts).
 */
export function announced(items: readonly WorkItem[], reasons: readonly PushReason[]): WorkItem[] {
  const codes = new Set(reasons.filter((r) => r !== 'session').flatMap((r) => COVERS[r]));
  return items.filter((i) => i.stage === 'act' && codes.has(i.reason));
}
