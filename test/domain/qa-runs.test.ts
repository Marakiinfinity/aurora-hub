import { describe, expect, it } from 'vitest';
import type { TestStep } from '../../src/domain/pr-description.js';
import {
  acceptPlan,
  carryOutcomes,
  emptyOutcomes,
  mayPass,
  NOTE_MAX,
  noPass,
  progressOf,
  type ReportSituation,
  reportDraft,
  reportMarker,
  reportPlan,
  runChangeOf,
  stepsChanged,
  verdictHead,
  waitsToClose,
  withoutMarkers,
  withStep,
  withVerdict,
} from '../../src/domain/qa-runs.js';
import { buildsFor } from '../../src/http/qa-runs.js';

const step = (number: number, s: string, e = ''): TestStep => ({ number, step: s, expect: e });
const A = step(1, 'Open the map.', 'the region shows.');
const B = step(2, 'Fly over it.', 'no fog.');
const C = step(3, 'Log out.', 'nothing breaks.');

describe('a run’s steps', () => {
  it('changed when a step’s words or Expect differ, or one comes or goes; not for spacing or numbers', () => {
    expect(stepsChanged([A, B], [A, B])).toBe(false);
    expect(
      stepsChanged(
        [A, B],
        [
          { ...A, step: 'Open  the map. ' },
          { ...B, number: 7 },
        ],
      ),
    ).toBe(false);
    expect(stepsChanged([A, B], [A, { ...B, expect: 'a little fog.' }])).toBe(true);
    expect(stepsChanged([A, B], [A])).toBe(true);
    expect(stepsChanged([], [A])).toBe(true);
  });

  it('moved to new ones keep each unchanged step’s outcome, wherever it went, and clear the rest', () => {
    const outcomes = [
      { result: 'passed' as const, note: 'ok' },
      { result: 'failed' as const, note: '' },
    ];
    // B rewritten, C added before A.
    const moved = carryOutcomes([A, B], outcomes, [C, A, { ...B, step: 'Fly low over it.' }]);
    expect(moved).toEqual({
      outcomes: [
        { result: null, note: '' },
        { result: 'passed', note: 'ok' },
        { result: null, note: '' },
      ],
      kept: 1,
      cleared: 1,
    });
  });

  it('lend each outcome once: two identical steps keep one each, a third starts empty', () => {
    const moved = carryOutcomes(
      [A, A],
      [
        { result: 'passed', note: '' },
        { result: 'failed', note: '' },
      ],
      [A, A, A],
    );
    expect(moved.outcomes.map((o) => o.result)).toEqual(['passed', 'failed', null]);
    expect(moved).toMatchObject({ kept: 2, cleared: 0 });
  });

  it('count a note with no result as given, and an empty outcome as nothing', () => {
    const moved = carryOutcomes(
      [A, B],
      [
        { result: null, note: 'later' },
        { result: null, note: '' },
      ],
      [B],
    );
    expect(moved).toMatchObject({ kept: 0, cleared: 1 });
  });

  it('progress counts the steps given a result', () => {
    expect(progressOf(emptyOutcomes([A, B]))).toEqual({ done: 0, total: 2 });
    expect(
      progressOf([
        { result: 'skipped', note: '' },
        { result: null, note: 'x' },
      ]),
    ).toEqual({ done: 1, total: 2 });
  });
});

describe('a change to a run', () => {
  it('takes a step’s result or note, the build, the environment and the notes', () => {
    expect(runChangeOf({ step: { index: 1, words: 'w', expect: '', result: 'blocked' } }, 2)).toEqual({
      step: { index: 1, words: 'w', expect: '', result: 'blocked' },
    });
    expect(runChangeOf({ step: { index: 0, words: 'w', expect: '', result: null, note: '' } }, 1)).toEqual({
      step: { index: 0, words: 'w', expect: '', result: null, note: '' },
    });
    expect(runChangeOf({ build: 'nightly', environment: 'Linux', notes: '' }, 0)).toEqual({
      build: 'nightly',
      environment: 'Linux',
      notes: '',
    });
  });

  it('refuses what is not one', () => {
    for (const [body, error] of [
      [null, 'a change is an object'],
      [[], 'a change is an object'],
      [{}, 'nothing to change'],
      [{ state: 'open' }, 'state is not part of a run'],
      [{ step: { index: 2, words: 'w', expect: '', result: 'passed' } }, 'step.index is a step of this run, 0 to 1'],
      [{ step: { index: 0.5, words: 'w', expect: '', result: 'passed' } }, 'step.index is a step of this run, 0 to 1'],
      [
        { step: { index: 0, words: 'w', expect: '', result: 'ok' } },
        'step.result is one of passed, failed, blocked, skipped, or null to clear it',
      ],
      [{ step: { index: 0, words: 'w', expect: '' } }, 'step changes its result or its note'],
      [{ step: { index: 0, result: 'passed' } }, "step.words and step.expect are the step's, as the page shows it"],
      [
        { step: { index: 0, words: 'w', expect: '', note: 'x'.repeat(NOTE_MAX + 1) } },
        `step.note is longer than ${NOTE_MAX} characters`,
      ],
      [{ build: 1 }, 'build is text'],
    ] as const)
      expect(runChangeOf(body, 2)).toEqual({ error });
  });

  it('changes only its step', () => {
    const before = emptyOutcomes([A, B]);
    const after = withStep(before, { index: 1, words: 'w', expect: '', note: 'slow' });
    expect(after).toEqual([
      { result: null, note: '' },
      { result: null, note: 'slow' },
    ]);
    expect(withStep(after, { index: 1, words: 'w', expect: '', result: 'passed' })[1]).toEqual({
      result: 'passed',
      note: 'slow',
    });
    expect(before[1]).toEqual({ result: null, note: '' });
  });
});

describe('the builds offered', () => {
  const rel = (tag: string, publishedAt: string, prerelease: boolean) => ({
    tag,
    name: null,
    url: null,
    publishedAt,
    prerelease,
  });
  const releases = [
    rel('v0.9.0', '2026-12-01T00:00:00Z', false),
    rel('nightly-1', '2026-12-02T00:00:00Z', true),
    rel('nightly-2', '2026-12-04T00:00:00Z', true),
    rel('ffmpeg-1', '2026-12-05T00:00:00Z', false),
    rel('v0.9.1', '2026-12-06T00:00:00Z', false),
  ];

  it('are those published after the fix merged, nightlies and versions, newest first', () => {
    const fix = { fix: { mergedAt: '2026-12-03T00:00:00Z' } } as never;
    expect(buildsFor(fix, releases).map((b) => [b.tag, b.kind])).toEqual([
      ['v0.9.1', 'stable'],
      ['nightly-2', 'nightly'],
    ]);
  });

  it('with no merged fix, the latest nightly and the latest stable', () => {
    expect(buildsFor(null, releases).map((b) => b.tag)).toEqual(['nightly-2', 'v0.9.1']);
  });
});

describe('the report', () => {
  const o = (result: 'passed' | 'failed' | 'blocked' | 'skipped' | null, note = '') => ({ result, note });

  it('offers Pass only on a clean checklist, and says what keeps it back', () => {
    expect(mayPass([o('passed'), o('skipped')])).toBe(true);
    expect(mayPass([])).toBe(true);
    expect(noPass([o('passed'), o('skipped')])).toBeNull();
    expect(noPass([o('failed'), o('blocked'), o(null), o(null, 'later')])).toBe(
      'Pass needs every step passed or skipped: 1 failed, 1 blocked, 2 not done',
    );
  });

  it('is drafted with the verdict, the build, the environment, the fixes, every step and the notes', () => {
    expect(
      reportDraft({
        verdict: 'fail',
        build: 'nightly-`2`',
        environment: 'Windows 11,\nAditi',
        fixes: [60, 61],
        steps: [A, { ...B, step: 'Fly over it.\n   - low', expect: '' }, C],
        outcomes: [o('passed'), o('failed', 'Fog came back.\nTwice.'), o(null)],
        notes: 'Tried twice.',
      }),
    ).toBe(
      [
        '**QA: ❌ Fail** on `nightly-2`',
        'Environment: Windows 11, Aditi',
        'Fix: #60, #61',
        '',
        '1. ✅ Passed: Open the map.',
        '   Expect: the region shows.',
        '2. ❌ Failed: Fly over it.',
        '      - low',
        '   Note: Fog came back.',
        '   Twice.',
        '3. ⬜ Not done: Log out.',
        '   Expect: nothing breaks.',
        '',
        'Notes: Tried twice.',
      ].join('\n'),
    );
    expect(
      reportDraft({ verdict: 'pass', build: '', environment: '', fixes: [], steps: [], outcomes: [], notes: '' }),
    ).toBe('**QA: ✅ Pass**\n\nNo How to test steps in the fix PR.');
    // The Hub's drafted steps are said to be drafted: no one takes them for the PR's.
    expect(
      reportDraft({
        verdict: 'pass',
        build: '',
        environment: '',
        fixes: [60],
        steps: [A],
        drafted: true,
        outcomes: [o('passed')],
        notes: '',
      }),
    ).toBe(
      "**QA: ✅ Pass**\nFix: #60\nSteps: drafted from the issue and the fix's changes, the fix PR having no How to test\n\n1. ✅ Passed: Open the map.\n   Expect: the region shows.",
    );
  });

  it('keeps only the marker the Hub adds: any other is taken out of the text', () => {
    expect(withoutMarkers(`Looks fine.\n${reportMarker('pass')}\n<!-- aurora-hub write 3 -->`)).toBe('Looks fine.');
    // An ordinary comment stays, and so does the text between it and a marker.
    expect(withoutMarkers('<!-- mine --> kept <!-- aurora-hub qa-report fail --> end')).toBe('<!-- mine --> kept  end');
    // Nested, or in capitals: taken out all the same.
    expect(withoutMarkers('a <!-<!-- aurora-hub -->- aurora-hub qa-report pass --> b')).toBe('a  b');
    expect(withoutMarkers('a <!-- AURORA-HUB qa-report pass --> b')).toBe('a  b');
  });

  it('shows a comment opener from the PR’s steps as text: it would hide the rest on GitHub', () => {
    const text = reportDraft({
      verdict: 'fail',
      build: '',
      environment: '',
      fixes: [],
      steps: [{ number: 1, step: 'Type <!-- in chat.', expect: '' }],
      outcomes: [o('failed')],
      notes: '',
    });
    expect(text).toContain('1. ❌ Failed: Type &lt;!-- in chat.');
    expect(text).not.toContain('<!--');
  });

  it('swaps the verdict line of a text the tester changed', () => {
    expect(withVerdict(`${verdictHead('pass')} on \`n1\`\n\nAll good.`, 'fail')).toBe(
      `${verdictHead('fail')} on \`n1\`\n\nAll good.`,
    );
    expect(withVerdict('No verdict line.', 'fail')).toBe('No verdict line.');
  });

  describe('plan', () => {
    const at = (s: Partial<ReportSituation> = {}): ReportSituation => ({
      state: 'open',
      epic: false,
      merged: [60],
      openPr: false,
      board: true,
      status: 'Waiting Review',
      ...s,
    });

    it('Pass closes nothing: the issue waits in the closing queue while it waits for its test', () => {
      expect(reportPlan(at()).pass).toEqual({
        queue: true,
        says: 'Your report is posted; the issue waits in the closing queue for a planner to close it.',
      });
      // Off the board the Hub can't tell: it waits. A merged fix, an open PR or the switch don't matter.
      for (const s of [{ status: null }, { merged: [] }, { openPr: true }, { board: false }])
        expect(reportPlan(at(s)).pass.queue).toBe(true);
      // Moved on since (a Refs part merged while In progress), or an epic: nothing for a planner.
      expect(reportPlan(at({ status: 'In progress' })).pass).toMatchObject({ queue: false });
      expect(reportPlan(at({ status: 'In progress' })).pass.says).toMatch(/not in Waiting Review/);
      expect(reportPlan(at({ epic: true })).pass).toMatchObject({ queue: false });
    });

    it('Pass on a closed issue still waiting for its test waits for a planner to set it Done', () => {
      expect(reportPlan(at({ state: 'closed' })).pass).toMatchObject({ queue: true });
      expect(reportPlan(at({ state: 'closed' })).pass.says).toMatch(/sets the closed issue Done/);
      expect(reportPlan(at({ state: 'closed', status: 'Done' })).pass).toMatchObject({ queue: false });
    });

    it('waitsToClose: an open issue in Waiting Review or off the board, not an epic; a closed one in Waiting Review', () => {
      expect(waitsToClose(at())).toBe(true);
      expect(waitsToClose(at({ status: null }))).toBe(true);
      expect(waitsToClose(at({ status: 'Todo' }))).toBe(false);
      expect(waitsToClose(at({ epic: true }))).toBe(false);
      expect(waitsToClose(at({ state: 'closed' }))).toBe(true);
      expect(waitsToClose(at({ state: 'closed', status: null }))).toBe(false);
    });

    it('Accept closes an open issue, or sets a closed one Done; not past an open PR, an epic, or with the board off', () => {
      expect(acceptPlan(at())).toEqual({ close: true, done: false, blocked: null, note: null });
      // A planner may close with no merged fix: said, not stopped.
      expect(acceptPlan(at({ merged: [] }))).toMatchObject({
        close: true,
        note: expect.stringMatching(/No merged PR/),
      });
      expect(acceptPlan(at({ openPr: true }))).toMatchObject({
        close: false,
        blocked: expect.stringMatching(/open PR/),
      });
      expect(acceptPlan(at({ epic: true }))).toMatchObject({ close: false, blocked: expect.stringMatching(/epic/) });
      expect(acceptPlan(at({ state: 'closed' }))).toEqual({ close: false, done: true, blocked: null, note: null });
      expect(acceptPlan(at({ state: 'closed', board: false }))).toMatchObject({
        done: false,
        blocked: expect.stringMatching(/writes\.status/),
      });
      expect(acceptPlan(at({ state: 'closed', status: 'Done' }))).toMatchObject({
        blocked: expect.stringMatching(/closed already/),
      });
    });

    it('Fail reopens a closed issue, and sends an open one in Waiting Review back to Todo', () => {
      expect(reportPlan(at({ state: 'closed' })).fail).toMatchObject({ reopen: true, todo: true });
      expect(reportPlan(at()).fail).toMatchObject({ reopen: false, todo: true });
      // Moved on since, or with the board switched off: the board stays.
      expect(reportPlan(at({ status: 'In progress' })).fail).toMatchObject({ reopen: false, todo: false });
      expect(reportPlan(at({ board: false })).fail).toMatchObject({ reopen: false, todo: false });
      expect(reportPlan(at({ state: 'closed', board: false })).fail).toMatchObject({ reopen: true, todo: false });
    });
  });
});
