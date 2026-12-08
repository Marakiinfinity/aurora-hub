// Bodies for the PR description rules (src/domain/pr-description.ts): those
// of scripts/test-pr-description.ps1 in Aurora-Viewer/Aurora-Viewer, the
// template itself, and the corners where PowerShell and JavaScript differ.
// None depends on .NET's globalization mode: with ICU (GitHub's runners),
// -eq and -like ignore characters such as U+FEFF in a heading, and without
// it (scripts/npm.sh) they don't, so such a body would pass in one only.
// The parity test runs every one through the real pr-description.ps1 too.

/** .github/pull_request_template.md at the commit the port follows (PR_DESCRIPTION_COMMIT). */
export const template =
  '<!-- Keep these headings. The PR description check asks for the issue line\n     and for text of your own under What it is for, Legacy Viewer origin,\n     What changes and Tests, and How to test when the PR closes or refers\n     to an issue ("No" or "Not applicable" is enough where it fits); a pull\n     request is reviewed once they are there.\n     One line per issue: "Closes #<n>" if this PR resolves it, "Refs #<n>"\n     if a part or a validation stays pending; "No issue" if there is none. -->\nCloses #\n\n## What it is for\n\n<!-- 2 or 3 simple sentences, from the user\'s point of view. -->\n\n## Legacy Viewer origin\n\n<!-- Yes / no. If yes: the viewer and the files and functions followed\n     (AGENTS.md section 2: the Second Life viewer\'s Default release for the\n     protocol and the rendering; the better of Firestorm and Alchemy for\n     features, and why that one), e.g. Second Life viewer,\n     indra/llcharacter/llmotioncontroller.cpp, updateMotionsByType. -->\n\n## What changes\n\n<!-- By area, in short bullets. Options added with their default value. -->\n\n- **Interface:**\n- **Rendering:**\n\n## How to test\n\n<!-- For the testers, who test it in a build: numbered steps in the viewer,\n     each followed by what they should see, for example\n     1. Open the world map.\n        Expect: the region shows within a second.\n     Required when this PR closes or refers to an issue; "Not applicable."\n     for a change a tester can\'t see (docs, CI, scripts, a refactor). -->\n\n## Screenshots\n\n<!-- Demo mode screenshots (scripts/pr-captures.ps1). -->\n\n## Tests\n\n- [ ] `scripts/check.ps1` green (fmt, clippy, tests)\n- [ ] Demo scenarios: <!-- AURORA_DEMO_* variables used -->\n- [ ] Validated by the human before the PR: <!-- date, what was tested, demo or grid; "not applicable" for a PR with no effect on the viewer (docs, CI, scripts) -->\n\n## Limits and follow-up\n\n<!-- What is not done; ⬜ lines added to TASKS.md. -->\n';

/** A filled-in template: complete. */
export const good =
  'Refs #2089\n\n## What it is for\n\nIn mouselook, a vehicle that steers toward the camera stops spinning.\n\n## Legacy Viewer origin\n\nYes: `LLAgentCamera::calcFocusPositionTargetGlobal` (indra/newview/llagentcamera.cpp).\n\n## What changes\n\n- **Camera:** the mouselook heading stays a world direction.\n- **Rendering:**\n\n## How to test\n\n1. Sit on a vehicle and enter mouselook.\n   Expect: steering toward the camera turns the vehicle without spinning.\n2. Leave mouselook. Expect: the camera returns behind the vehicle.\n\n## Screenshots\n\n## Tests\n\n- [x] `scripts/check.ps1` green (fmt, clippy, tests)\n- [ ] Demo scenarios:\n\n## Limits and follow-up\n';

export interface DescriptionCase {
  name: string;
  body: string | null;
  /** The parts it misses, in order; empty when complete. */
  parts: string[];
  /** Text each problem holds, in the same order. */
  contains?: string[];
  /** Whether the PR is asked for How to test (opened from the cut-off on); true when left out. */
  asked?: boolean;
  /** The steps of its How to test section, when the case is about them. */
  steps?: { number: number; step: string; expect: string }[];
}

const swap = (from: string | RegExp, to: string) => good.replace(from, to);
/** `good` with its How to test section's text replaced. */
const withTest = (text: string) => good.replace(/(## How to test\s*)[\s\S]*?(?=## Screenshots)/, `$1${text}\n\n`);
/** `good` with no How to test section at all. */
const noTest = good.replace(/## How to test[\s\S]*?(?=## Screenshots)/, '');
/** `good` with its first step's Expect line taken out. */
const noExpect = good.replace('   Expect: steering toward the camera turns the vehicle without spinning.\n', '');

export const cases: DescriptionCase[] = [
  { name: 'a filled-in template', body: good, parts: [] },
  {
    name: 'the empty template',
    body: template,
    parts: ['Issue line', 'What it is for', 'Legacy Viewer origin', 'What changes', 'Tests'],
    contains: [
      "still the template's `Closes #`",
      '`## What it is for`**: the heading is there',
      '`## Legacy Viewer origin`**: the heading is there',
      '`## What changes`**: it only holds',
      'still unticked',
    ],
  },
  { name: 'No issue with a note', body: swap('Refs #2089', 'No issue (follows #2063)'), parts: [] },
  { name: 'Closes', body: swap('Refs #2089', 'Closes #12'), parts: [] },
  { name: 'a cross-repository reference', body: swap('Refs #2089', 'Fixes Aurora-Viewer/Aurora-Viewer#12'), parts: [] },
  {
    name: 'an issue link',
    body: swap('Refs #2089', 'Refs https://github.com/Aurora-Viewer/Aurora-Viewer/issues/12'),
    parts: [],
  },
  { name: 'a lower-case issue line with a colon', body: swap('Refs #2089', 'closes: #12'), parts: [] },
  {
    name: 'the template issue line left as is',
    body: swap('Refs #2089', 'Closes #'),
    parts: ['Issue line'],
    contains: ["still the template's `Closes #`"],
  },
  {
    name: 'a follow-up sentence',
    body: swap('Refs #2089', 'Follow-up to #2620.'),
    parts: ['Issue line'],
    contains: ['put `Refs #2620` on the first line'],
  },
  {
    name: 'several issues mentioned, one twice',
    body: swap('Refs #2089', 'Follows #2620, after #77 and #2620 again; not a&#39;s entity nor a/#5 path.'),
    parts: ['Issue line'],
    contains: ['(and one such line for each other issue it addresses: #77)'],
  },
  {
    name: 'an issue line in a comment',
    body: swap('Refs #2089', '<!-- Refs #1 -->'),
    parts: ['Issue line'],
    contains: ['`No issue` is perfectly fine'],
  },
  { name: 'level 3 headings', body: good.replace(/^## /gm, '### '), parts: [] },
  {
    name: 'longer headings',
    body: good.replace('## Tests', '## Tests and validation').replace('## What changes', '## What changed'),
    parts: [],
  },
  { name: 'a heading with a colon and closing hashes', body: swap('## Tests', '## Tests: local ##'), parts: [] },
  { name: 'headings in another case', body: swap('## What it is for', '## WHAT IT IS FOR'), parts: [] },
  {
    name: 'a renamed section',
    body: swap('## Legacy Viewer origin', '## Origin'),
    parts: ['Legacy Viewer origin'],
    contains: [
      '`## Legacy Viewer origin`**: this heading is missing (headings found: `## What it is for`, `## Origin`',
    ],
  },
  {
    name: 'a heading met twice in two cases',
    body: swap('## Screenshots', '## what it is for'),
    parts: [],
  },
  {
    name: 'an empty purpose',
    body: swap(
      'In mouselook, a vehicle that steers toward the camera stops spinning.',
      '<!-- 2 or 3 simple sentences. -->',
    ),
    parts: ['What it is for'],
    contains: ['`## What it is for`**: the heading is there'],
  },
  {
    name: 'area placeholders only',
    body: swap('- **Camera:** the mouselook heading stays a world direction.', '- **Interface:**'),
    parts: ['What changes'],
    contains: ["it only holds the template's empty bullets (`- **Interface:**`, `- **Rendering:**`)"],
  },
  {
    name: 'Tests boxes left unticked',
    body: swap('- [x] `scripts/check.ps1`', '- [ ] `scripts/check.ps1`'),
    parts: ['Tests'],
    contains: ['still unticked'],
  },
  {
    name: 'Tests as bullets',
    body: swap(
      '- [x] `scripts/check.ps1` green (fmt, clippy, tests)',
      '- `scripts/check.ps1`: 7,956 passed, zero failures.',
    ),
    parts: [],
  },
  {
    name: 'an unticked box the author completed',
    body: swap(
      '- [x] `scripts/check.ps1` green (fmt, clippy, tests)',
      '- [ ] Validated by the human before the PR: 2026-11-08, tested on the grid.',
    ),
    parts: [],
  },
  {
    name: 'a short "no" origin',
    body: good.replace(/## Legacy Viewer origin\s+Yes:[^\n]+/, '## Legacy Viewer origin\n\nNo.'),
    parts: [],
  },
  {
    name: 'a body with no heading',
    body: 'Refs #1\n\nFixes the thing, tested in demo.',
    parts: ['Sections'],
    contains: ['no `##` heading at all'],
  },
  { name: 'only an issue line', body: 'No issue', parts: ['Sections'], contains: ['[template](TEMPLATE_URL)'] },
  { name: 'no body at all', body: null, parts: ['Issue line', 'Sections'] },
  { name: 'Windows line endings', body: good.replace(/\n/g, '\r\n'), parts: [] },
  {
    name: 'Windows line endings, template left as is',
    body: template.replace(/\n/g, '\r\n'),
    parts: ['Issue line', 'What it is for', 'Legacy Viewer origin', 'What changes', 'Tests'],
  },
  {
    name: 'an empty section between two headings, and a lone bullet',
    body: swap('In mouselook, a vehicle that steers toward the camera stops spinning.', '-'),
    parts: ['What it is for'],
    contains: ['nothing is written under it'],
  },
  // Where .NET and JavaScript regular expressions differ (the port spells .NET out).
  {
    name: 'an issue line after a lone carriage return',
    body: swap('Refs #2089', 'Intro.\rRefs #2089'),
    parts: ['Issue line'],
    contains: ['put `Refs #2089` on the first line'],
  },
  {
    name: 'an issue line after a line separator',
    body: swap('Refs #2089', 'Intro.\u2028Refs #2089'),
    parts: ['Issue line'],
  },
  {
    name: 'the template issue line before a line separator',
    body: swap('Refs #2089', 'Closes #\u2028x'),
    parts: ['Issue line'],
    contains: ['Put one on the first line'],
  },
  {
    name: 'a heading cut by a line separator',
    body: swap('## What it is for', '## What it is for\u2028more'),
    parts: ['What it is for'],
    contains: ['this heading is missing'],
  },
  {
    name: 'a byte order mark before the issue line',
    body: swap('Refs #2089', '\uFEFFRefs #2089'),
    parts: ['Issue line'],
  },
  { name: 'a next-line character before the issue line', body: swap('Refs #2089', '\u0085Refs #2089'), parts: [] },
  {
    name: 'No issue joined to a zero-width joiner',
    body: swap('Refs #2089', 'No issue\u200D'),
    parts: ['Issue line'],
    contains: ['`No issue` is perfectly fine'],
  },
  {
    name: 'a mention joined to a zero-width joiner',
    body: swap('Refs #2089', 'See #12\u200D and #13.'),
    parts: ['Issue line'],
    contains: ['The description mentions #13; if'],
  },
  {
    name: 'two headings that differ by a sharp s',
    body: good
      .replace('## Legacy Viewer origin', '## Origin')
      .replace('## Screenshots', '## Straße\n\nx\n\n## STRASSE'),
    parts: ['Legacy Viewer origin'],
    contains: ['`## Straße`, `## STRASSE`'],
  },
  // How to test: the testers' steps (scripts/test-pr-description.ps1's own, and the ways authors write them).
  {
    name: 'a PR on an issue with no How to test',
    body: noTest,
    parts: ['How to test'],
    contains: ['`## How to test`**: this pull request closes or refers to an issue'],
  },
  { name: 'no How to test, with no issue', body: noTest.replace('Refs #2089', 'No issue'), parts: [] },
  {
    name: 'an empty How to test',
    body: withTest("<!-- the template's guidance -->"),
    parts: ['How to test'],
    contains: ['`## How to test`**: the heading is there'],
  },
  {
    name: 'an empty How to test, with no issue',
    body: withTest("<!-- the template's guidance -->").replace('Refs #2089', 'No issue'),
    parts: [],
  },
  ...[
    'Not applicable: a CI change.',
    'N/A',
    'None, docs only.',
    'No.',
    '_Not applicable._',
    '- N/A',
    'Nothing to test: docs only.',
  ].map((na): DescriptionCase => ({ name: `How to test: ${na}`, body: withTest(na), parts: [], steps: [] })),
  {
    name: 'How to test without numbered steps',
    body: withTest('Open the map and look at it.'),
    parts: ['How to test'],
    contains: ['no numbered step was found'],
    steps: [],
  },
  {
    name: 'How to test without numbered steps, with no issue',
    body: withTest('Open the map and look at it.').replace('Refs #2089', 'No issue'),
    parts: [],
    steps: [],
  },
  {
    name: 'a step with no Expect',
    body: noExpect,
    parts: ['How to test'],
    contains: ['step 1 has no `Expect:` line'],
  },
  {
    name: 'two steps with no Expect',
    body: noExpect.replace(' Expect: the camera returns behind the vehicle.', ''),
    parts: ['How to test'],
    contains: ['steps 1, 2 have no `Expect:` line'],
  },
  {
    name: 'a step with no Expect, with no issue',
    body: noExpect.replace('Refs #2089', 'No issue'),
    parts: ['How to test'],
    contains: ['step 1 has no `Expect:` line'],
  },
  { name: 'an older PR is not asked for How to test', body: noTest, parts: [], asked: false },
  { name: "an older PR's steps are not checked", body: noExpect, parts: [], asked: false },
  {
    name: 'steps after a None line',
    body: withTest('None of this on Linux; on Windows:\n\n1. Open it.'),
    parts: ['How to test'],
    contains: ['step 1 has no `Expect:` line'],
  },
  { name: 'How to test?', body: good.replace('## How to test', '## How to test?'), parts: [] },
  {
    name: 'the steps of the filled-in template',
    body: good,
    parts: [],
    steps: [
      {
        number: 1,
        step: 'Sit on a vehicle and enter mouselook.',
        expect: 'steering toward the camera turns the vehicle without spinning.',
      },
      { number: 2, step: 'Leave mouselook.', expect: 'the camera returns behind the vehicle.' },
    ],
  },
  ...(
    [
      ['bold Expect on its own line', '1. Open the map.\n   **Expect:** it shows.', [['Open the map.', 'it shows.']]],
      ['bold Expect inline', '1. Open the map. **Expect**: it shows.', [['Open the map.', 'it shows.']]],
      ['italic Expected result', '1. Open the map.\n   _Expected result:_ it shows.', [['Open the map.', 'it shows.']]],
      [
        'Expect with its text on the next lines',
        '1. Open the map.\n   Expected results:\n   - it shows\n   - fast',
        [['Open the map.', 'it shows fast']],
      ],
      [
        'a quoted Expected behaviour',
        '1. Open the map.\n   > Expected behaviour: it shows.',
        [['Open the map.', 'it shows.']],
      ],
      [
        'a list numbered 1. throughout',
        '1. A.\n   Expect: a.\n1. B.\n   Expect: b.',
        [
          ['A.', 'a.'],
          ['B.', 'b.'],
        ],
      ],
      [
        'sub-steps belong to their step',
        '1. Open preferences.\n   1. Click Graphics.\n   2. Set Ultra.\n   Expect: it applies.\n2. Close them. Expect: saved.',
        [
          ['Open preferences. 1. Click Graphics. 2. Set Ultra.', 'it applies.'],
          ['Close them.', 'saved.'],
        ],
      ],
      [
        'a fenced block belongs to its step',
        '1. Run it:\n   ```\n   2. not a step\n   ```\n   Expect: it runs.',
        [['Run it: 2. not a step', 'it runs.']],
      ],
      [
        'a note after the list',
        '1. Open it. Expect: it shows.\n\nThis only applies on Windows.',
        [['Open it.', 'it shows.']],
      ],
      [
        'the text as written',
        '1. Set AURORA_DEMO=1 and *start* it. Expect: the demo_world loads.',
        [['Set AURORA_DEMO=1 and *start* it.', 'the demo_world loads.']],
      ],
      [
        "result inside a step is the step's",
        '1. Check the result: it is shown.\n   Expect: no error.',
        [['Check the result: it is shown.', 'no error.']],
      ],
      ['Result on its own line', '1. Open it.\n   Result: it opens.', [['Open it.', 'it opens.']]],
      ['Expected behavior, US spelling', '1. Open it.\n   Expected behavior: it opens.', [['Open it.', 'it opens.']]],
      [
        'indented text after a blank line continues the expectation',
        '1. Open it. Expect: it opens\n\n   and stays open.',
        [['Open it.', 'it opens and stays open.']],
      ],
      [
        'an unindented bullet after a blank line is left out',
        '1. Open it. Expect: it opens.\n\n- a note',
        [['Open it.', 'it opens.']],
      ],
      ['a tilde fence', '1. Run:\n   ~~~\n   2. no\n   ~~~\n   Expect: ok.', [['Run: 2. no', 'ok.']]],
      [
        'an unclosed fence keeps the rest in its step',
        '1. Run:\n   ```\n   2. no\n   Expect: no',
        [['Run: 2. no Expect: no', '']],
      ],
      [
        'lines before the first step',
        'Before.\n1) Open the map\n   on a busy region.\n   Expected: it shows\n   within a second.',
        [['Open the map on a busy region.', 'it shows within a second.']],
      ],
    ] as const
  ).map(
    ([name, section, steps]): DescriptionCase => ({
      name,
      body: withTest(section),
      // Flagged only when a step has no expectation (the unclosed fence).
      parts: steps.every(([, expect]) => expect) ? [] : ['How to test'],
      steps: steps.map(([step, expect], k) => ({ number: k + 1, step, expect })),
    }),
  ),
];
