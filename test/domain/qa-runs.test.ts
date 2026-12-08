import { describe, expect, it } from 'vitest';
import type { TestStep } from '../../src/domain/pr-description.js';
import {
  carryOutcomes,
  emptyOutcomes,
  NOTE_MAX,
  progressOf,
  runChangeOf,
  stepsChanged,
  withStep,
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
