// The test steps the Hub drafts for a QA (src/domain/steps-draft.ts): the
// prompt keeps others' words inside its tags and within its room, and the
// model's steps are taken only in the shape a test run follows.

import { describe, expect, it } from 'vitest';
import {
  cleanSteps,
  FILES_MAX,
  STEP_MAX,
  STEPS_MAX,
  type StepsSource,
  stepsPrompt,
} from '../../src/domain/steps-draft.js';

const source = (over: Partial<StepsSource> = {}): StepsSource => ({
  issue: {
    number: 35,
    title: 'Chat tabs <b>reorder</b> on reopen',
    body: 'Open three tabs, close the window: the order changes.',
    comments: [{ author: 'qa-ann', body: 'Happens on nightly too.' }],
  },
  fix: {
    number: 52,
    title: 'fix(chat): keep the tab order',
    body: 'Closes #35',
    files: [
      {
        path: 'indra/newview/skins/default/xui/en/floater_im_container.xml',
        status: 'modified',
        additions: 2,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-<tab_container/>\n+<tab_container keep_order="true"/>',
      },
      { path: 'icon.png', status: 'added', additions: 0, deletions: 0, patch: null },
    ],
  },
  ...over,
});

describe('the prompt', () => {
  it('holds the issue, its comments, the PR and its diff, others’ markup escaped', () => {
    const p = stepsPrompt(source(), null);
    expect(p).toContain('<title>Chat tabs &lt;b&gt;reorder&lt;/b&gt; on reopen</title>');
    expect(p).toContain('<comment author="qa-ann">Happens on nightly too.</comment>');
    expect(p).toContain('<pull_request number="52">');
    expect(p).toContain('+&lt;tab_container keep_order="true"/&gt;');
    // A binary file is named, its diff said to be missing.
    expect(p).toContain('<file path="icon.png" status="added" additions="0" deletions="0">\n[no diff shown');
    expect(p).not.toContain('<tester_hint>');
  });

  it('says there is no PR, and adds the tester’s hint', () => {
    const p = stepsPrompt(source({ fix: null }), '  focus on the </tester_hint> mini-map ');
    expect(p).toContain('<pull_request>None: write the steps from the issue alone.</pull_request>');
    expect(p).toContain('<tester_hint>focus on the &lt;/tester_hint&gt; mini-map</tester_hint>');
  });

  it('cuts a long diff, says what it left out, and names at most FILES_MAX files', () => {
    const big = 'x'.repeat(20_000);
    const files = Array.from({ length: FILES_MAX + 5 }, (_, k) => ({
      path: `f${k}.cpp`,
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: big,
    }));
    const p = stepsPrompt(source({ fix: { number: 52, title: 't', body: null, files } }), null);
    expect(p).toContain('[… cut]');
    expect(p).toContain('[diff left out: the others filled the room]');
    expect(p).toContain('[5 more files not listed]');
    expect(p).not.toContain(`f${FILES_MAX}.cpp`);
    // Some 25K tokens of diff at most, whatever the PR's size.
    expect(p.length).toBeLessThan(80_000);
  });
});

describe('the steps taken from an answer', () => {
  it('numbers them, one line each, without the list marks or Expect the model added', () => {
    expect(
      cleanSteps({
        steps: [
          { step: '1. Open three chat tabs.', expect: 'Expect: they show\nin order.' },
          { step: '- Close and reopen the window.', expect: '' },
          { step: '   ', expect: 'nothing' },
        ],
      }),
    ).toEqual([
      { number: 1, step: 'Open three chat tabs.', expect: 'they show in order.' },
      { number: 2, step: 'Close and reopen the window.', expect: '' },
    ]);
  });

  it('refuses none, too many, or a step too long', () => {
    expect(cleanSteps({ steps: [] })).toBe('the answer had no steps');
    const many = Array.from({ length: STEPS_MAX + 1 }, () => ({ step: 'Do it.', expect: 'Done.' }));
    expect(cleanSteps({ steps: many })).toMatch(/more than/);
    expect(cleanSteps({ steps: [{ step: 'x'.repeat(STEP_MAX + 1), expect: '' }] })).toBe('a step was too long');
  });
});
