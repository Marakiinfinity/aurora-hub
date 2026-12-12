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

// The report (#101, PR 9a): the tester's verdict, posted as their comment on
// the issue; Pass puts it in the planners' closing queue (#183), Fail sends it
// back to Todo (docs/writes.md).

export const VERDICTS = ['pass', 'fail'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Pass needs a clean checklist (the owner's choice): every step passed or skipped. */
export const mayPass = (outcomes: readonly StepOutcome[]) =>
  outcomes.every((o) => o.result === 'passed' || o.result === 'skipped');

/** Why Pass isn't offered, or null when it is. */
export function noPass(outcomes: readonly StepOutcome[]): string | null {
  if (mayPass(outcomes)) return null;
  const count = (r: StepResult | null) => outcomes.filter((o) => o.result === r).length;
  const parts = [
    count('failed') && `${count('failed')} failed`,
    count('blocked') && `${count('blocked')} blocked`,
    count(null) && `${count(null)} not done`,
  ].filter(Boolean);
  return `Pass needs every step passed or skipped: ${parts.join(', ')}`;
}

/**
 * The hidden line that carries the verdict, added under the tester's text when
 * it is posted: what the Hub reads back from the comment (PR 9b).
 */
export const reportMarker = (verdict: Verdict) => `<!-- aurora-hub qa-report ${verdict} -->`;

/** A tester's text with any marker of the Hub's taken out: only the one the Hub adds carries a verdict. */
export function withoutMarkers(text: string): string {
  // Again until nothing is left: one taken out may close up another around it.
  let out = text;
  for (let before = ''; before !== out; ) {
    before = out;
    out = out.replace(/<!--(?:(?!-->)[\s\S])*?aurora-hub(?:(?!-->)[\s\S])*?-->/gi, '');
  }
  return out.trim();
}

const MARK: Record<StepResult, string> = {
  passed: '✅ Passed',
  failed: '❌ Failed',
  blocked: '⛔ Blocked',
  skipped: '⏭️ Skipped',
};

/**
 * Text kept inside its list item: the lines after the first indented under it.
 * A comment opener from a PR's steps is shown as text: on GitHub it would hide
 * the rest of the report, or carry a marker of the Hub's.
 */
const inItem = (t: string) => t.trim().replace(/<!--/g, '&lt;!--').replace(/\n/g, '\n   ');

/** The report's verdict, as its first line starts: what the tester's text must still say. */
export const verdictHead = (v: Verdict) => (v === 'pass' ? '**QA: ✅ Pass**' : '**QA: ❌ Fail**');

/** The text with its verdict line made `v`'s: a tester's own text, when they switch verdicts. */
export const withVerdict = (text: string, v: Verdict) =>
  text.replace(/\*\*QA: (?:✅ Pass|❌ Fail)\*\*/, verdictHead(v));

/**
 * The report the Hub drafts from the run, for the tester to edit before
 * posting: the verdict and the build, the environment, the fix PRs, every
 * step with its result and note (the owner's choice), then their notes.
 */
export function reportDraft(r: {
  verdict: Verdict;
  build: string;
  environment: string;
  fixes: readonly number[];
  steps: readonly TestStep[];
  /** The steps are the Hub's draft, the fix PR giving none: said, so no one takes them for the PR's. */
  drafted?: boolean;
  outcomes: readonly StepOutcome[];
  notes: string;
}): string {
  const build = r.build.replace(/`/g, '').trim();
  const lines = [`${verdictHead(r.verdict)}${build ? ` on \`${build}\`` : ''}`];
  if (r.environment.trim()) lines.push(`Environment: ${r.environment.trim().replace(/\s*\n\s*/g, ' ')}`);
  if (r.fixes.length) lines.push(`Fix: ${r.fixes.map((n) => `#${n}`).join(', ')}`);
  if (r.drafted && r.steps.length)
    lines.push("Steps: drafted from the issue and the fix's changes, the fix PR having no How to test");
  const out = [lines.join('\n')];
  if (r.steps.length)
    out.push(
      r.steps
        .map((s, i) => {
          const o = r.outcomes[i];
          const head = `${i + 1}. ${o?.result ? MARK[o.result] : '⬜ Not done'}: ${inItem(s.step)}`;
          const expect = s.expect.trim() ? `\n   Expect: ${inItem(s.expect)}` : '';
          const note = o?.note.trim() ? `\n   Note: ${inItem(o.note)}` : '';
          return head + expect + note;
        })
        .join('\n'),
    );
  else out.push('No How to test steps in the fix PR.');
  if (r.notes.trim()) out.push(`Notes: ${r.notes.trim()}`);
  return out.join('\n\n');
}

/** What the issue is like when the report is posted, for what each verdict will do. */
export interface ReportSituation {
  state: 'open' | 'closed';
  epic: boolean;
  /** The merged PRs that close it or refer to it. */
  merged: readonly number[];
  /** An open PR still closes it or refers to it. */
  openPr: boolean;
  /** `writes.status`: the board's Status moves with it. */
  board: boolean;
  /** Its board Status now. */
  status: string | null;
}

export interface ReportPlan {
  /** `queue`: the issue waits in the planners' closing queue (#183); a planner closes it, not the Pass. */
  pass: { queue: boolean; says: string };
  fail: { reopen: boolean; todo: boolean; says: string };
}

/** The board Status of an issue waiting for its test, which a Fail moves back to Todo. */
export const TO_TEST = 'Waiting Review';
/** Where an accepted Pass sends a closed one still waiting for its test. */
export const DONE_STATUS = 'Done';

/**
 * Whether a Pass on the issue waits for a planner (#183): an open issue still
 * waiting for its test (Waiting Review, or off the board: the Hub can't tell),
 * not an epic (closed by its sub-issues); or one the Viewer closed at release
 * with its Status still Waiting Review, for a planner to set Done. One moved
 * on since (back to Todo, Done) has nothing left for a planner.
 */
export const waitsToClose = (s: Pick<ReportSituation, 'state' | 'epic' | 'status'>) =>
  s.state === 'closed' ? s.status === TO_TEST : !s.epic && (s.status === TO_TEST || s.status === null);

/** What a planner's Accept does (#183): the close, or Done on the board; or why it can't now. */
export interface AcceptPlan {
  close: boolean;
  done: boolean;
  /** Why it can't be accepted now; null when it can. */
  blocked: string | null;
  /** Worth knowing first, not stopping it: no merged fix. */
  note: string | null;
}

/**
 * What accepting a Pass does: an open issue is closed as completed (Done on
 * the board with `writes.status`), unless an open PR still names it (its
 * merge closes it, and the write path would cancel the close); a closed one
 * still in Waiting Review goes to Done, which needs `writes.status`.
 */
export function acceptPlan(s: ReportSituation): AcceptPlan {
  const no = (why: string): AcceptPlan => ({ close: false, done: false, blocked: why, note: null });
  if (s.state === 'closed')
    return s.status !== TO_TEST
      ? no('The issue is closed already')
      : s.board
        ? { close: false, done: true, blocked: null, note: null }
        : no('Done on the board needs the board writes (writes.status)');
  if (s.epic) return no('An epic is closed by its sub-issues');
  if (s.openPr) return no('An open PR still names the issue: its merge closes it');
  return {
    close: true,
    done: false,
    blocked: null,
    note: s.merged.length ? null : 'No merged PR closes the issue or refers to it',
  };
}

/**
 * What a Pass and a Fail do after the comment: Pass puts the issue in the
 * planners' closing queue (#183) when it still waits for its test, and
 * closes nothing itself; Fail reopens a closed one, and the board goes back
 * to Todo (#101). The assignment always stays, so the dev who made the fix
 * finds it.
 */
export function reportPlan(s: ReportSituation): ReportPlan {
  const pass = waitsToClose(s)
    ? {
        queue: true,
        says:
          s.state === 'closed'
            ? 'Your report is posted; a planner sets the closed issue Done from the closing queue.'
            : 'Your report is posted; the issue waits in the closing queue for a planner to close it.',
      }
    : {
        queue: false,
        says:
          s.state === 'closed'
            ? 'The issue is closed already: your report is posted on it.'
            : s.epic
              ? 'An epic is closed by its sub-issues: your report is posted, the issue stays open.'
              : 'The issue is not in Waiting Review: your report is posted, the issue stays as it is.',
      };
  const fail =
    s.state === 'closed'
      ? {
          reopen: true,
          todo: s.board,
          says: `Reopens the issue${s.board ? ', back to Todo on the board' : ''}; the assignment stays.`,
        }
      : s.board && s.status === TO_TEST
        ? { reopen: false, todo: true, says: 'Moves the issue back to Todo on the board; the assignment stays.' }
        : {
            reopen: false,
            todo: false,
            says: 'Your report is posted; the issue and its board Status stay as they are.',
          };
  return { pass, fail };
}
