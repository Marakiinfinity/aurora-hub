// The test steps the Hub drafts for a QA (src/domain/steps-draft.ts): the
// prompt keeps others' words inside its tags and within its room, and the
// model's steps are taken only in the shape a test run follows.

import { describe, expect, it } from 'vitest';
import {
  cleanSteps,
  FILES_MAX,
  LINK_REMOVED,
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
    changedFiles: 2,
  },
  ...over,
});

describe('the prompt', () => {
  it('holds the issue, its comments, the PR and its diff, others’ markup escaped', () => {
    const p = stepsPrompt(source(), null);
    expect(p).toContain('<title>Chat tabs &lt;b&gt;reorder&lt;/b&gt; on reopen</title>');
    expect(p).toContain('<comment author="qa-ann">Happens on nightly too.</comment>');
    expect(p).toContain('<pull_request number="52">');
    expect(p).toContain('+&lt;tab_container keep_order=&quot;true&quot;/&gt;');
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
    // GitHub listed 155 of the PR's 2,000 files.
    const p = stepsPrompt(source({ fix: { number: 52, title: 't', body: null, files, changedFiles: 2_000 } }), null);
    expect(p).toContain('[… cut]');
    expect(p).toContain('[diff left out: the others filled the room]');
    expect(p).toContain(`[${2_000 - FILES_MAX} more files not listed]`);
    expect(p).not.toContain(`f${FILES_MAX}.cpp`);
    // Some 25K tokens of diff at most, whatever the PR's size.
    expect(p.length).toBeLessThan(80_000);
  });

  it('escapes a quote in a file’s path or a comment’s author: no attribute is closed', () => {
    const p = stepsPrompt(
      source({
        fix: {
          number: 52,
          title: 't',
          body: null,
          files: [{ path: 'a" evil="1', status: 'added', additions: 0, deletions: 0, patch: null }],
          changedFiles: 1,
        },
      }),
      null,
    );
    expect(p).toContain('<file path="a&quot; evil=&quot;1"');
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

  it('keeps a paid answer when it can: the first STEPS_MAX steps, a step too long cut; refuses none', () => {
    expect(cleanSteps({ steps: [] })).toBe('the answer had no steps');
    const many = Array.from({ length: STEPS_MAX + 3 }, (_, k) => ({ step: `Do ${k}.`, expect: 'Done.' }));
    const kept = cleanSteps({ steps: many }) as { number: number }[];
    expect(kept.map((s) => s.number)).toEqual(Array.from({ length: STEPS_MAX }, (_, k) => k + 1));
    const [long] = cleanSteps({ steps: [{ step: 'x'.repeat(STEP_MAX + 50), expect: '' }] }) as { step: string }[];
    expect(long?.step).toHaveLength(STEP_MAX);
    expect(long?.step.endsWith('…')).toBe(true);
  });

  it('takes out any address the material may have slipped in', () => {
    expect(
      cleanSteps({
        steps: [
          {
            step: 'Set the grid to https://grid.example.test:8002/ and log in at www.example.test.',
            expect: 'See secondlife://Region/1/2/3 load.',
          },
        ],
      }),
    ).toEqual([
      {
        number: 1,
        step: `Set the grid to ${LINK_REMOVED} and log in at ${LINK_REMOVED}`,
        expect: `See ${LINK_REMOVED} load.`,
      },
    ]);
  });
});
