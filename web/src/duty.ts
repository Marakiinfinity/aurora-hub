// How a reviewer's weekly review duty reads (docs/priorities.md, "Review
// duty"): on Today, in their side panel on the Team page, on the roster and
// in the Control room's team load. Pure, for those pages and the tests.

import type { ReviewDuty } from '../../src/domain/priorities.js';

/** A duty's kind, or none: the toggle in a reviewer's side panel. */
export type DutyKind = ReviewDuty['kind'] | 'none';

/** A duty's kind as the Team page names it: Off, Always First, Goal, Limit. */
export const DUTY_NAMES: Record<DutyKind, string> = {
  none: 'Off',
  most: 'Always First',
  atLeast: 'Goal',
  upTo: 'Limit',
};

/** The duty in a few words: "always first", "goal of 20", "limit of 5". */
export function dutyShort(duty: ReviewDuty): string {
  if (duty.kind === 'most') return 'always first';
  return `${duty.kind === 'atLeast' ? 'goal of' : 'limit of'} ${duty.count}`;
}

/** Where the week stands, for a header: "12 of 20 this week", "21 this week · 20 reached", "34 this week". */
export function weekWords(duty: ReviewDuty | null, done: number): string {
  if (!duty || duty.kind === 'most') return `${done} this week`;
  // Past an "up to" cap (reviews nobody suggested still count): no "7 of 5".
  if (duty.kind === 'atLeast' ? done >= duty.count : done > duty.count)
    return `${done} this week · ${duty.count} reached`;
  return `${done} of ${duty.count} this week`;
}

/** The same in a table whose column says "this week": "12 of 20", "34". */
export function weekCount(duty: ReviewDuty | null, done: number): string {
  return !duty || duty.kind === 'most' ? String(done) : `${done} of ${duty.count}`;
}

/** What the duty does, in a line under the choice. `count`: the number in the field. */
export function dutyHint(kind: DutyKind, count: number): string {
  switch (kind) {
    case 'most':
      return 'PRs to review always come first.';
    case 'atLeast':
      return `PRs to review come first until ${count} are done.`;
    case 'upTo':
      return `No new PRs after ${count}, unless a planner highlights one for them. Their contributors' PRs go to other reviewers.`;
    default:
      return 'Same order as the rest of the team.';
  }
}

/** Where the week stands against the duty, under the count: "8 to go", "Goal reached", "2 left", "Limit reached". */
export function weekLeft(duty: ReviewDuty | null, done: number): string {
  if (!duty || duty.kind === 'most') return 'Each PR counts once.';
  const left = Math.max(0, duty.count - done);
  if (duty.kind === 'atLeast') return left ? `${left} to go` : 'Goal reached';
  return left ? `${left} left` : 'Limit reached';
}

/** The issues Today shows at first under a duty's Issues heading, and how many more each "Show more" adds. */
export const ISSUES_FIRST = 10;
export const ISSUES_MORE = 10;

/**
 * Of `total` issues with `shown` asked for: how many to show, how many are
 * left, and the button's words ("Show 10 more issues (14 not shown)"); null
 * when every one shows.
 */
export function issueFold(total: number, shown: number): { visible: number; hidden: number; more: string | null } {
  const visible = Math.min(total, Math.max(shown, ISSUES_FIRST));
  const hidden = total - visible;
  if (!hidden) return { visible, hidden, more: null };
  const next = Math.min(hidden, ISSUES_MORE);
  return {
    visible,
    hidden,
    more: `Show ${next} more ${next === 1 ? 'issue' : 'issues'}${hidden > next ? ` (${hidden} not shown)` : ''}`,
  };
}
