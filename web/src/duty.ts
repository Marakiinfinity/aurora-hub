// How a reviewer's weekly review duty reads (docs/priorities.md, "Review
// duty"): on Today, in their side panel on the Team page, on the roster and
// in the Control room's team load. Pure, for those pages and the tests.

import type { ReviewDuty } from '../../src/domain/priorities.js';

/** A duty's kind, or none: the toggle in a reviewer's side panel. */
export type DutyKind = ReviewDuty['kind'] | 'none';

/** The duty in a few words: "as many as they can", "at least 20", "up to 5". */
export function dutyShort(duty: ReviewDuty): string {
  if (duty.kind === 'most') return 'as many as they can';
  return `${duty.kind === 'atLeast' ? 'at least' : 'up to'} ${duty.count}`;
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

/** What the duty does, under the toggle. `count`: the number in the field. */
export function dutyHint(kind: DutyKind, count: number): string {
  switch (kind) {
    case 'most':
      return 'Their PRs to review always come before their issues in Up next.';
    case 'atLeast':
      return `Their PRs to review come before their issues until ${count} are reviewed this week, then in the team's order. Suggestions never stop.`;
    case 'upTo':
      return `Once ${count} are reviewed this week, no more PRs are suggested to them until Monday; a PR a planner highlights for them still is. Their contributors' PRs then go to every reviewer at once.`;
    default:
      return "No duty: the team's order, as for everyone.";
  }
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
