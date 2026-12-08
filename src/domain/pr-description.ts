// Port of the PR description check's rules: scripts/tools/pr-description.ps1
// in Aurora-Viewer/Aurora-Viewer (Get-PrDescriptionProblems and the helpers
// it uses). The workflow there labels an incomplete PR `needs-description`;
// the Hub only reads that label, and tells from these rules what is missing.
// A change of rule follows pr-description.ps1 and keeps the parity test
// (test/parity/pr-description.test.ts) green; the messages are its own,
// word for word, so the parity test compares them as they are.
//
// The patterns keep .NET's meaning (./dotnet-regex.ts). One more difference
// where .NET answers differently with and without ICU: with ICU, as on
// GitHub's runners, -like and -eq ignore characters such as U+FEFF, so a
// heading `Tests\uFEFF` is the Tests section; the port calls it missing.

import { foldCase as fold, net, trim, trimEnd, trimStart, WC } from './dotnet-regex.js';

/** The template's sections that must hold text of the author's own. */
export const REQUIRED_SECTIONS = ['What it is for', 'Legacy Viewer origin', 'What changes', 'Tests'] as const;

/** The label the workflow sets on a PR whose description is incomplete. */
export const DESCRIPTION_LABEL = 'needs-description';

/** What each required section is for, told to the author when it is missing or empty. */
const PURPOSE: Record<(typeof REQUIRED_SECTIONS)[number], string> = {
  'What it is for': "two or three sentences, from the user's point of view, on what this PR changes for them",
  'Legacy Viewer origin':
    'whether the change follows a reference viewer (the Second Life viewer, Firestorm or Alchemy), and if so which one, which files and functions (for example Second Life viewer, `indra/newview/llagent.cpp`, `LLAgent::setFlying`); a plain `No.` is fine',
  'What changes': 'short bullets by area (interface, rendering, network...), with any new option and its default value',
  Tests:
    'what you ran and its result: `scripts/check.ps1` or its cargo steps, demo scenarios, a test on the grid; a ticked box (`- [x]`) or one line each',
};

const NOT_WORD_AFTER = `(?![${WC}\\u200C\\u200D])`;
const D = String.raw`\p{Nd}`;

const ISSUE_LINE = net(
  String.raw`^\s*(close[sd]?|fix(e[sd])?|resolve[sd]?|refs?)\s*:?\s+(#${D}+|https://github\.com/[^\s/]+/[^\s/]+/(issues|pull)/${D}+|[${WC}.-]+/[${WC}.-]+#${D}+)`,
  { multiline: true },
);
const NO_ISSUE = net(String.raw`^\s*no issue${NOT_WORD_AFTER}`, { multiline: true });
const EMPTY_ISSUE = net(String.raw`^\s*(Closes|Refs)\s*#\s*$`, { multiline: true });
// [regex]::Matches is case-sensitive, which digits don't mind.
const MENTION = new RegExp(`(?<![${WC}/&])#(${D}+)${NOT_WORD_AFTER}`, 'gu');
// Lines are split at \n, so ^ and $ are the line's ends; . is anything but \n.
const HEADING = net(String.raw`^\s{0,3}#{2,3}\s+([^\n]+?)\s*#*\s*$`);
const PLACEHOLDERS = [
  '^[-*+]$',
  String.raw`^[-*+]\s*\*\*[^*]+:\*\*\s*$`,
  String.raw`^[-*+]\s*\[\s\]\s*[^:]*:$`,
  '^[-*+]\\s*\\[\\s\\]\\s*`scripts/check\\.ps1` green \\(fmt, clippy, tests\\)$',
  String.raw`^(Closes|Refs)\s*#\s*$`,
].map((p) => net(p));
const UNTICKED = net(String.raw`^[-*+]\s*\[\s\]`);
const AREA_BULLET = net(String.raw`^[-*+]\s*\*\*[^*]+:\*\*$`);

/** The body without its HTML comments (the template's guidance). */
export function removeComments(text: string | null | undefined): string {
  return text ? text.replace(/<!--[\s\S]*?-->/g, '') : '';
}

/**
 * The "## " (or "### ") sections of a body, in order: heading as first
 * written -> text below it, up to the next such heading. Text before the
 * first heading is under ''. A heading met again adds to the first one.
 */
export function prSections(body: string | null | undefined): Map<string, string> {
  const keys = new Map<string, string>([['', '']]);
  const texts = new Map<string, string>([['', '']]);
  let current = '';
  for (const line of removeComments(body).split(/\r?\n/)) {
    const m = HEADING.exec(line);
    if (m) {
      const name = trim(m[1] ?? '');
      current = fold(name);
      if (!keys.has(current)) {
        keys.set(current, name);
        texts.set(current, '');
      }
      continue;
    }
    texts.set(current, `${texts.get(current)}${line}\n`);
  }
  return new Map([...keys].map(([k, name]) => [name, texts.get(k) ?? '']));
}

/** The lines of a section the author wrote, without the template's placeholders. */
export function ownLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => {
    const l = trim(line);
    return l !== '' && !PLACEHOLDERS.some((p) => p.test(l));
  });
}

/**
 * The heading of a required section: the template's own, a longer one that
 * starts with it ("Tests and validation"), or the past tense of "What changes".
 */
export function findSection(sections: Map<string, string>, name: string): string | null {
  const names = [name];
  if (fold(name) === fold('What changes')) names.push('What changed');
  for (const key of sections.keys()) {
    const k = fold(key);
    for (const n of names.map(fold)) {
      if (k === n || k.startsWith(`${n} `) || k.startsWith(`${n}:`) || k.startsWith(`${n}?`)) return key;
    }
  }
  return null;
}

/**
 * The testers' section (`$PrTestSection`): required on a PR that closes or
 * refers to an issue; numbered steps, each followed by an `Expect:` line.
 */
export const TEST_SECTION = 'How to test';
const TEST_PURPOSE =
  "numbered steps in the viewer, each followed by an `Expect:` line saying what the tester should see (for example `1. Open the world map.` then `   Expect: the region shows within a second.`); `Not applicable.` is fine for a change a tester can't see (docs, CI, scripts, a refactor)";
/** The PRs opened from this moment on are asked for their test steps (`$PrTestStepsSince`). */
export const TEST_STEPS_SINCE = Date.parse('2026-12-09T00:00:00Z');
/** Whether a PR opened at `createdAt` is asked for its test steps (Test-PrTestStepsDue). */
export const testStepsDue = (createdAt: string) => Date.parse(createdAt) >= TEST_STEPS_SINCE;
/** As the workflow asks a stored PR: by its creation; one whose creation the Hub lacks is not asked. */
export const askedForSteps = (createdAt: string | null | undefined) => !!createdAt && testStepsDue(createdAt);

/** One step a tester follows, from a PR's How to test: its place in the list, the step, what to expect. */
export interface TestStep {
  number: number;
  step: string;
  /** Empty when the author wrote none. */
  expect: string;
}

// `$PrExpectWord`: Expect and the ways authors write it, bold or italic around it; the colon is required.
const EXPECT_WORD = String.raw`[*_]{0,2}(?:expect(?:ed)?(?:\s+(?:results?|behaviou?r))?|expectation|results?)(?::[*_]{0,2}|[*_]{0,2}\s*:)`;
const FENCE = net('^(```|~~~)');
const STEP_LINE = net(String.raw`^\d+[.)]\s+(.+)$`);
// `$PrInlineExpectWord`: within a step's own line, only the Expect words ("Check the result: it shows" is a step).
const INLINE_EXPECT_WORD = String.raw`[*_]{0,2}(?:expect(?:ed)?(?:\s+(?:results?|behaviou?r))?|expectation)(?::[*_]{0,2}|[*_]{0,2}\s*:)`;
const INLINE_EXPECT = net(String.raw`^(.*?)\s*(?<![\w*_])${INLINE_EXPECT_WORD}\s*(.*)$`);
const EXPECT_LINE = net(String.raw`^${EXPECT_WORD}\s*(.*)$`);
const QUOTE = net(String.raw`^>\s*`);
const BULLET = net(String.raw`^[-*+]\s+`);
const NOT_APPLICABLE = net(String.raw`^(not applicable|n/?a|none|no|nothing to test)\b`);

/** A line without its quote mark or list bullet, its text as written (ConvertTo-PrPlain). */
const plain = (line: string) => trim(line).replace(QUOTE, '').replace(BULLET, '');

/**
 * The steps of a How to test section, as Get-PrTestSteps reads them: in
 * order, numbered by position; a numbered line indented under a step, and a
 * fenced block, belong to it; lines before the first step are left out, and
 * so is unindented text after a blank line once the step has its
 * expectation.
 */
export function testSteps(text: string | null | undefined): TestStep[] {
  const steps: (TestStep & { expecting: boolean })[] = [];
  let current: (TestStep & { expecting: boolean }) | null = null;
  let fence = false;
  let gap = false;
  for (const raw of removeComments(text).split(/\r?\n/)) {
    const line = trimEnd(raw);
    if (FENCE.test(trim(line))) {
      fence = !fence;
      continue;
    }
    if (!trim(line)) {
      gap = true;
      continue;
    }
    const indent = line.length - trimStart(line).length;
    const p = plain(line);
    const numbered = !fence && indent < 3 ? STEP_LINE.exec(trim(line)) : null;
    if (numbered) {
      current = { number: steps.length + 1, step: plain(numbered[1] ?? ''), expect: '', expecting: false };
      const inline = INLINE_EXPECT.exec(current.step);
      if (inline) {
        current.step = trim(inline[1] ?? '');
        current.expect = trim(inline[2] ?? '');
        current.expecting = true;
      }
      steps.push(current);
      gap = false;
      continue;
    }
    if (!current) continue;
    const expect = fence ? null : EXPECT_LINE.exec(p);
    if (expect) {
      current.expect = trim(`${current.expect} ${expect[1] ?? ''}`);
      current.expecting = true;
    } else if (!fence && gap && indent < 2 && current.expecting) {
      current = null;
      continue;
    } else if (current.expecting) {
      current.expect = trim(`${current.expect} ${p}`);
    } else {
      current.step = trim(`${current.step} ${p}`);
    }
    gap = false;
  }
  return steps.map(({ number, step, expect }) => ({ number, step, expect }));
}

/** The steps of a PR's How to test section, as the testers follow them; empty when it has none. */
export function prTestSteps(body: string | null | undefined): TestStep[] {
  return prTests(body).steps;
}

/**
 * A PR's How to test for its testers: its steps, or, when it has none, the
 * author's word that there is nothing to test ("Not applicable: a CI
 * change."), as the check accepts it; null otherwise.
 */
export function prTests(body: string | null | undefined): { steps: TestStep[]; notApplicable: string | null } {
  const sections = prSections(body);
  const key = findSection(sections, TEST_SECTION);
  if (key === null) return { steps: [], notApplicable: null };
  const steps = testSteps(sections.get(key));
  const first = ownLines(sections.get(key) ?? '')[0];
  const notApplicable =
    !steps.length && first !== undefined && NOT_APPLICABLE.test(plain(first).replace(/[*_]/g, ''))
      ? plain(first)
      : null;
  return { steps, notApplicable };
}

/** One thing a description misses: the part it is about, and the check's own sentence. */
export interface DescriptionProblem {
  /** 'Issue line', 'Sections', or the required section's name. */
  part: string;
  /** Markdown, as the check's comment words it; TEMPLATE_URL stands for the template's address. */
  text: string;
}

/**
 * What a body misses, each with the check's sentence (empty when it is
 * complete). `asked`: whether the PR is asked for How to test
 * (`testStepsDue` of its creation; a draft is, as a PR opened now).
 */
export function descriptionProblems(body: string | null | undefined, asked = true): DescriptionProblem[] {
  const problems: DescriptionProblem[] = [];
  const clean = removeComments(body);
  if (!ISSUE_LINE.test(clean) && !NO_ISSUE.test(clean)) {
    const mentioned = [...new Set([...clean.matchAll(MENTION)].map((m) => m[1] ?? ''))];
    let text: string;
    if (EMPTY_ISSUE.test(clean)) {
      text =
        "**Issue line**: the first line is still the template's `Closes #`, without a number. Write the issue's number (`Closes #123` if this PR resolves it, `Refs #123` if part of it stays open), or replace the line with `No issue`.";
    } else if (mentioned.length) {
      const [n, ...rest] = mentioned;
      const also = rest.length ? ` (and one such line for each other issue it addresses: #${rest.join(', #')})` : '';
      text = `**Issue line**: no line starts with \`Closes #<n>\`, \`Refs #<n>\` or \`No issue\`. The description mentions #${n}; if this PR addresses that issue, put \`Refs #${n}\` on the first line (\`Closes #${n}\` if it resolves it fully)${also}. If it is not an issue this PR works on, write \`No issue\`.`;
    } else {
      text =
        '**Issue line**: no line starts with `Closes #<n>`, `Refs #<n>` or `No issue`. Put one on the first line; `No issue` is perfectly fine when there is none.';
    }
    problems.push({ part: 'Issue line', text });
  }

  const sections = prSections(body);
  const found = [...sections.keys()].filter((k) => k !== '');
  let missing: string[] = REQUIRED_SECTIONS.filter((n) => findSection(sections, n) === null);
  if (!found.length) {
    problems.push({
      part: 'Sections',
      text: "**Sections**: the description has no `##` heading at all, so none of the template's sections can be found. The quickest fix is to paste the [template](TEMPLATE_URL) into the description and fill in `## What it is for`, `## Legacy Viewer origin`, `## What changes` and `## Tests`; your current text can go under the first one.",
    });
    missing = [];
  }
  for (const name of REQUIRED_SECTIONS) {
    if (missing.includes(name)) {
      const seen = found.map((k) => `\`## ${k}\``).join(', ');
      problems.push({
        part: name,
        text: `**\`## ${name}\`**: this heading is missing (headings found: ${seen}). Add it with this exact wording, followed by ${PURPOSE[name]}.`,
      });
      continue;
    }
    const key = findSection(sections, name);
    if (key === null || ownLines(sections.get(key) ?? '').length) continue;
    const lines = (sections.get(key) ?? '')
      .split(/\r?\n/)
      .map(trim)
      .filter((l) => l !== '');
    let text: string;
    if (name === 'Tests' && lines.some((l) => UNTICKED.test(l))) {
      text = `**\`## ${key}\`**: every box is still unticked, as in the template, so a reviewer cannot tell what was run. Tick (\`- [x]\`) the checks you ran and add their result, or write one line per check (for example \`- cargo test --workspace: all passed\`).`;
    } else if (lines.some((l) => AREA_BULLET.test(l))) {
      const bullets = lines.map((l) => `\`${l}\``).join(', ');
      text = `**\`## ${key}\`**: it only holds the template's empty bullets (${bullets}). Complete them, or replace them with ${PURPOSE[name]}.`;
    } else {
      text = `**\`## ${key}\`**: the heading is there, but nothing is written under it (the template's guidance is a hidden comment and does not count). Please add ${PURPOSE[name]}.`;
    }
    problems.push({ part: name, text });
  }

  // The testers' steps: on a PR that closes or refers to an issue, the section must be there;
  // wherever it is, its steps must say what to expect.
  if (asked && found.length) {
    const needed = ISSUE_LINE.test(clean);
    const key = findSection(sections, TEST_SECTION);
    const add = (text: string) => problems.push({ part: TEST_SECTION, text });
    if (key === null) {
      if (needed)
        add(
          `**\`## ${TEST_SECTION}\`**: this pull request closes or refers to an issue, so the testers need its steps, but this heading is missing. Add it with this exact wording, followed by ${TEST_PURPOSE}.`,
        );
    } else {
      const own = ownLines(sections.get(key) ?? '');
      if (!own.length) {
        if (needed)
          add(
            `**\`## ${key}\`**: the heading is there, but nothing is written under it (the template's guidance is a hidden comment and does not count). Please add ${TEST_PURPOSE}.`,
          );
      } else {
        const steps = testSteps(sections.get(key));
        if (!steps.length) {
          // With no issue the section is optional: text without steps is left as written.
          if (needed && !NOT_APPLICABLE.test(plain(own[0] ?? '').replace(/[*_]/g, '')))
            add(
              `**\`## ${key}\`**: no numbered step was found (a line starting with \`1.\`), so the testers can't follow it step by step. Write ${TEST_PURPOSE}.`,
            );
        } else {
          const noExpect = steps.filter((x) => !x.expect).map((x) => x.number);
          if (noExpect.length === 1)
            add(
              `**\`## ${key}\`**: step ${noExpect[0]} has no \`Expect:\` line, so the tester can't tell whether it passed. Add one under it saying what they should see (\`Expect:\`, \`Expected:\` or \`Expected result:\`).`,
            );
          else if (noExpect.length)
            add(
              `**\`## ${key}\`**: steps ${noExpect.join(', ')} have no \`Expect:\` line, so the tester can't tell whether they passed. Add one under each saying what they should see (\`Expect:\`, \`Expected:\` or \`Expected result:\`).`,
            );
        }
      }
    }
  }
  return problems;
}
