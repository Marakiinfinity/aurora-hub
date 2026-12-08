// A QA's test run (#101, PR 8): the fix PR's How to test steps as a
// checklist, each step passed, failed, blocked or skipped with a note, the
// build tested and the environment, saved as the tester goes. Pure, for the
// tests; the store is src/qa/runs.ts, the routes src/http/qa-runs.ts.

import type { TestStep } from './pr-description.js';

export const STEP_RESULTS = ['passed', 'failed', 'blocked', 'skipped'] as const;
export type StepResult = (typeof STEP_RESULTS)[number];

/** One step's outcome, in the order of the run's steps: no result until the tester gives one. */
export interface StepOutcome {
  result: StepResult | null;
  note: string;
}

export const NOTE_MAX = 2_000;
export const NOTES_MAX = 10_000;
export const BUILD_MAX = 200;
export const ENVIRONMENT_MAX = 500;

/** A fresh checklist: one empty outcome per step. */
export const emptyOutcomes = (steps: readonly TestStep[]): StepOutcome[] =>
  steps.map(() => ({ result: null, note: '' }));

/** A step as a tester reads it: its words and what to expect, spacing aside. */
export const stepKey = (s: Pick<TestStep, 'step' | 'expect'>) =>
  `${s.step.replace(/\s+/g, ' ').trim()}\n${s.expect.replace(/\s+/g, ' ').trim()}`;

/** Whether the PR's steps are no longer the ones the run started from. */
export function stepsChanged(run: readonly TestStep[], now: readonly TestStep[]): boolean {
  return run.length !== now.length || run.some((s, i) => stepKey(s) !== stepKey(now[i] as TestStep));
}

/**
 * The run moved to the PR's new steps (the owner's choice: offered, never
 * forced): a step whose words and Expect didn't change keeps its result and
 * note, wherever it moved to; any other starts empty. Each old step lends
 * its outcome once, so two identical steps keep one each.
 */
export function carryOutcomes(
  old: readonly TestStep[],
  outcomes: readonly StepOutcome[],
  now: readonly TestStep[],
): { outcomes: StepOutcome[]; kept: number; cleared: number } {
  const pool = new Map<string, StepOutcome[]>();
  old.forEach((s, i) => {
    const o = outcomes[i];
    if (!o || (o.result === null && !o.note)) return;
    const k = stepKey(s);
    pool.set(k, [...(pool.get(k) ?? []), o]);
  });
  const given = outcomes.filter((o) => o.result !== null || o.note).length;
  const carried = now.map((s) => pool.get(stepKey(s))?.shift() ?? { result: null, note: '' });
  const kept = carried.filter((o) => o.result !== null || o.note).length;
  return { outcomes: carried, kept, cleared: given - kept };
}

/** How far a run is: the steps given a result, of all of them. */
export const progressOf = (outcomes: readonly StepOutcome[]) => ({
  done: outcomes.filter((o) => o.result !== null).length,
  total: outcomes.length,
});

/** A change to a run, as the page sends it: one or more fields, each checked. */
export interface RunChange {
  /**
   * `words` and `expect`: the step as the page showed it when the change was
   * made. Another device may have moved the run to new steps meanwhile: a
   * change for a step that is no longer at `index` is refused, never put on
   * another one.
   */
  step?: { index: number; words: string; expect: string; result?: StepResult | null; note?: string };
  build?: string;
  environment?: string;
  notes?: string;
}

const text = (v: unknown, max: number, what: string): string | { error: string } =>
  typeof v !== 'string'
    ? { error: `${what} is text` }
    : v.length > max
      ? { error: `${what} is longer than ${max} characters` }
      : v;

/** A change checked against a run of `steps` steps, or what is wrong with it. */
export function runChangeOf(body: unknown, steps: number): RunChange | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'a change is an object' };
  const b = body as Record<string, unknown>;
  const out: RunChange = {};
  for (const k of Object.keys(b))
    if (!['step', 'build', 'environment', 'notes'].includes(k)) return { error: `${k} is not part of a run` };
  if (b.step !== undefined) {
    const s = b.step as Record<string, unknown> | null;
    if (!s || typeof s !== 'object') return { error: 'step is {index, words, expect, result?, note?}' };
    const index = s.index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= steps)
      return { error: `step.index is a step of this run, 0 to ${steps - 1}` };
    if (typeof s.words !== 'string' || typeof s.expect !== 'string')
      return { error: "step.words and step.expect are the step's, as the page shows it" };
    const step: NonNullable<RunChange['step']> = { index, words: s.words, expect: s.expect };
    if (s.result !== undefined) {
      if (s.result !== null && !STEP_RESULTS.includes(s.result as StepResult))
        return { error: `step.result is one of ${STEP_RESULTS.join(', ')}, or null to clear it` };
      step.result = s.result as StepResult | null;
    }
    if (s.note !== undefined) {
      const note = text(s.note, NOTE_MAX, 'step.note');
      if (typeof note !== 'string') return note;
      step.note = note;
    }
    if (step.result === undefined && step.note === undefined) return { error: 'step changes its result or its note' };
    out.step = step;
  }
  for (const [k, max, what] of [
    ['build', BUILD_MAX, 'build'],
    ['environment', ENVIRONMENT_MAX, 'environment'],
    ['notes', NOTES_MAX, 'notes'],
  ] as const) {
    if (b[k] === undefined) continue;
    const t = text(b[k], max, what);
    if (typeof t !== 'string') return t;
    out[k] = t;
  }
  if (!Object.keys(out).length) return { error: 'nothing to change' };
  return out;
}

/** The change applied to a run's outcomes: a new array, the others untouched. */
export function withStep(outcomes: readonly StepOutcome[], step: NonNullable<RunChange['step']>): StepOutcome[] {
  return outcomes.map((o, i) =>
    i === step.index
      ? {
          result: step.result === undefined ? o.result : step.result,
          note: step.note === undefined ? o.note : step.note,
        }
      : o,
  );
}
