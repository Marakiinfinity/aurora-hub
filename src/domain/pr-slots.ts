// Port of the review slots' rules: Get-PrSlotPlan of
// scripts/tools/pr-slots.ps1 in Aurora-Viewer/Aurora-Viewer. An outside
// contributor has at most PR_SLOT_LIMIT pull requests in review at a time;
// the Review slots workflow there labels the others `waiting-for-slot` and
// gives them back, oldest first, as slots free up. The Hub only reads the
// labels, and tells from these rules where each contributor stands and what
// the workflow has yet to do. A change of rule follows pr-slots.ps1 and
// keeps the parity test (test/parity/pr-slots.test.ts) green.

export const PR_SLOT_LIMIT = 10;
export const PR_SLOT_LABEL = 'waiting-for-slot';

/** One open pull request of an author, as the plan reads it. */
export interface SlotItem {
  number: number;
  draft: boolean;
  /** Carries the waiting-for-slot label. */
  waiting: boolean;
  onHold: boolean;
  /** In the merge queue, or set to merge automatically: never waits. */
  protected: boolean;
  /** A maintainer started reviewing it: keeps its slot before the others. */
  reviewed: boolean;
  /** When it was opened, sortable. */
  created: string;
}

/** What the workflow would do for one author (PR numbers). */
export interface SlotPlan {
  /** To label: past the limit, the lowest ranked. */
  wait: number[];
  /** To give back: free slots, the oldest waiting. */
  back: number[];
  /** Drafts and PRs on hold that still carry the label. */
  unlabel: number[];
}

// Sort-Object ascending: false before true, so `-not $_.Protected` puts the
// protected ones first.
const flag = (b: boolean) => (b ? 0 : 1);
const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One author's open pull requests -> what to do (Get-PrSlotPlan).
 * `preferred`: the PR whose label a maintainer has just removed.
 *
 * - Drafts and PRs on hold take no slot; a draft that still carries the label
 *   only loses it.
 * - Too many in review: the lowest ranked wait. Rank: protected, the
 *   preferred one, those a maintainer started reviewing, then the oldest.
 *   Protected ones never wait.
 * - Free slots: the oldest waiting ones come back.
 * - Nothing is swapped while the count stays at the limit.
 */
export function slotPlan(items: SlotItem[], limit = PR_SLOT_LIMIT, preferred: number | null = null): SlotPlan {
  const active = items.filter((i) => !i.onHold && !i.draft);
  const ready = active
    .filter((i) => !i.waiting)
    .sort(
      (a, b) =>
        flag(a.protected) - flag(b.protected) ||
        flag(a.number === preferred) - flag(b.number === preferred) ||
        flag(a.reviewed) - flag(b.reviewed) ||
        text(a.created, b.created) ||
        a.number - b.number,
    );
  const waiting = active.filter((i) => i.waiting).sort((a, b) => text(a.created, b.created) || a.number - b.number);
  let wait: number[] = [];
  let back: number[] = [];
  if (ready.length > limit) {
    wait = ready
      .slice(limit)
      .filter((i) => !i.protected)
      .map((i) => i.number);
  } else if (ready.length < limit) {
    back = waiting.slice(0, limit - ready.length).map((i) => i.number);
  }
  const unlabel = items.filter((i) => i.waiting && (i.draft || i.onHold)).map((i) => i.number);
  return { wait, back, unlabel };
}
