// Port of the PR description check's rules: scripts/tools/pr-description.ps1
// in Aurora-Viewer/Aurora-Viewer (Get-PrDescriptionProblems and the helpers
// it uses). The workflow there labels an incomplete PR `needs-description`;
// the Hub only reads that label, and tells from these rules what is missing.
// A change of rule follows pr-description.ps1 and keeps the parity test
// (test/parity/pr-description.test.ts) green; the messages are its own,
// word for word, so the parity test compares them as they are.
//
// PowerShell's -match, -like and [ordered] keys ignore case, and .NET's
// regular expressions are not JavaScript's: \w, \d, \s and \b are Unicode
// with other sets, only \n ends a line for ^, $ and ., and Trim() has its
// own whitespace. The helpers below spell .NET's out. Two differences stay,
// where .NET itself answers differently with and without ICU: case folding
// of a few letters (the long s, the dotted I), and headings holding
// characters ICU ignores when it compares (U+FEFF, zero-width ones): with
// ICU, as on GitHub's runners, `Tests\uFEFF` is the Tests section.

/** The template's sections that must hold text of the author's own. */
export const REQUIRED_SECTIONS = ['What it is for', 'Legacy Viewer origin', 'What changes', 'Tests'] as const;

/** The label the workflow sets on a PR whose description is incomplete. */
export const DESCRIPTION_LABEL = 'needs-description';

/** What each required section is for, told to the author when it is missing or empty. */
const PURPOSE: Record<(typeof REQUIRED_SECTIONS)[number], string> = {
  'What it is for': "two or three sentences, from the user's point of view, on what this PR changes for them",
  'Legacy Viewer origin':
    'whether the change follows the Legacy Viewer, and if so which files and functions (for example `indra/newview/llagent.cpp`, `LLAgent::setFlying`); a plain `No.` is fine',
  'What changes': 'short bullets by area (interface, rendering, network...), with any new option and its default value',
  Tests:
    'what you ran and its result: `scripts/check.ps1` or its cargo steps, demo scenarios, a test on the grid; a ticked box (`- [x]`) or one line each',
};

// .NET's \w (inside a class), the characters \b counts as word ones, \d,
// and \s (inside a class): Char.IsWhiteSpace, also what Trim() removes.
const WC = String.raw`\p{L}\p{Mn}\p{Nd}\p{Pc}`;
const NOT_WORD_AFTER = `(?![${WC}\u200C\u200D])`;
const D = String.raw`\p{Nd}`;
const SC = String.raw`\f\n\r\t\v\x85\p{Z}`;

/**
 * A pattern written with .NET's meaning, for JavaScript: \s as .NET's set,
 * and with `multiline`, ^ and $ at \n only (JavaScript also stops at \r,
 * U+2028 and U+2029). Case-insensitive, as PowerShell's -match.
 */
function net(source: string, multiline = false): RegExp {
  let out = '';
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') {
      const next = source[i + 1];
      i++;
      if (next === 's') out += inClass ? SC : `[${SC}]`;
      else out += `\\${next}`;
    } else if (c === '[' && !inClass) {
      inClass = true;
      out += c;
    } else if (c === ']' && inClass) {
      inClass = false;
      out += c;
    } else if (multiline && !inClass && c === '^') {
      out += '(?<=^|\\n)';
    } else if (multiline && !inClass && c === '$') {
      out += '(?=\\n|$)';
    } else {
      out += c;
    }
  }
  return new RegExp(out, 'iu');
}

/** String.Trim(): .NET's whitespace, not JavaScript's (U+0085 in, U+FEFF out). */
const TRIM = new RegExp(`^[${SC}]+|[${SC}]+$`, 'gu');
const trim = (s: string) => s.replace(TRIM, '');

const ISSUE_LINE = net(
  String.raw`^\s*(close[sd]?|fix(e[sd])?|resolve[sd]?|refs?)\s*:?\s+(#${D}+|https://github\.com/[^\s/]+/[^\s/]+/(issues|pull)/${D}+|[${WC}.-]+/[${WC}.-]+#${D}+)`,
  true,
);
const NO_ISSUE = net(String.raw`^\s*no issue${NOT_WORD_AFTER}`, true);
const EMPTY_ISSUE = net(String.raw`^\s*(Closes|Refs)\s*#\s*$`, true);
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
 * Case-insensitive key, as an [ordered] hashtable compares them: one
 * character at a time, so that ß stays ß rather than becoming SS.
 */
const fold = (s: string) =>
  [...s]
    .map((c) => {
      const u = c.toUpperCase();
      return u.length === c.length ? u : c;
    })
    .join('');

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
      if (k === n || k.startsWith(`${n} `) || k.startsWith(`${n}:`)) return key;
    }
  }
  return null;
}

/** One thing a description misses: the part it is about, and the check's own sentence. */
export interface DescriptionProblem {
  /** 'Issue line', 'Sections', or the required section's name. */
  part: string;
  /** Markdown, as the check's comment words it; TEMPLATE_URL stands for the template's address. */
  text: string;
}

/** What a body misses, each with the check's sentence (empty when it is complete). */
export function descriptionProblems(body: string | null | undefined): DescriptionProblem[] {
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
  return problems;
}
