// What a reviewer of this repository must look at closely in a pull
// request, read from its diff (`git diff <merge-base> <head>`). It points at
// places to read; it never decides: a clean report doesn't make a pull
// request good. Used by scripts/review-pr.sh and by the tests;
// docs/reviewing.md explains each flag to people.
//
// Usage: git diff <base> <head> | node scripts/review-flags.mjs

import { pathToFileURL } from 'node:url';

/** @typedef {{ line: number, text: string }} AddedLine */
/** @typedef {{ path: string, oldPath: string, status: 'added' | 'deleted' | 'renamed' | 'modified', binary: boolean, added: AddedLine[], removed: number }} FileDiff */
/** @typedef {{ id: string, level: 'stop' | 'look' | 'note', title: string, where: string[] }} Flag */

/** The files of a unified diff, with their added lines and those lines' numbers in the new file. */
export function parseDiff(text) {
  /** @type {FileDiff[]} */
  const files = [];
  /** @type {FileDiff | undefined} */
  let file;
  let next = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      file = { path: header[2], oldPath: header[1], status: 'modified', binary: false, added: [], removed: 0 };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) file.status = 'renamed';
    else if (line.startsWith('Binary files ')) file.binary = true;
    else if (line.startsWith('@@')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      next = hunk ? Number(hunk[1]) : next;
    } else if (line.startsWith('+++') || line.startsWith('---')) {
      // The file names, already read from the `diff --git` line.
    } else if (line.startsWith('+')) {
      file.added.push({ line: next++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      file.removed++;
    } else if (line.startsWith(' ')) {
      next++;
    }
  }
  return files;
}

// Files that run on the reviewer's machine, or in CI with its rights, as
// soon as the pull request is installed, built or tested: read them before
// running anything.
const RUNS_EARLY = [
  /^package(-lock)?\.json$/,
  /^\.npmrc$/,
  /^scripts\//,
  /^\.github\//,
  /^Dockerfile$/,
  /^docker-compose\.ya?ml$/,
  /^\.dockerignore$/,
  /(^|\/)[\w.-]+\.config\.[cm]?[jt]s$/,
  /^web\/vite\.config\.ts$/,
  /^biome\.json$/,
  /^tsconfig\.json$|^web\/tsconfig\.json$/,
  /^test\/parity\//,
  /^test\/e2e\/serve\.ts$/,
  /^test\/helpers\//,
];

// What an attacker of a deployment goes for (SECURITY.md's scope).
const SENSITIVE = [/^src\/auth\//, /^src\/webhooks\//, /^src\/http\//, /^src\/calendar\//, /^src\/config\//];

const SECRETS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bhub_[A-Za-z0-9_-]{30,}/,
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Addresses that stand for nobody: example domains, GitHub's no-reply ones.
const PLACEHOLDER_EMAIL =
  /@(?:(?:[\w-]+\.)*example\.(?:org|com|net)|users\.noreply\.github\.com)$|^noreply@|^no-reply@/i;

// The Hub only reads GitHub: in the server's code, a GraphQL mutation, an
// Octokit route that isn't a GET (POST /graphql is how GraphQL reads; /api/
// routes are the Hub's own), or a call that bypasses the client.
const GITHUB_WRITE = [
  /^\s*mutation\b/,
  /['"`](?:POST|PUT|PATCH|DELETE) \/(?!graphql['"`]|api\/)/,
  /\boctokit\.(?:rest\.)?\w+\.(?:create|update|delete|add|remove|set|merge|lock|unlock)\w*\(/,
  /api\.github\.com/,
];

const RISKY_CODE = [
  /dangerouslySetInnerHTML/,
  /\.(?:inner|outer)HTML\s*=/,
  /\beval\(/,
  /\bnew Function\(/,
  /\bchild_process\b/,
  /\bexecSync\(|\bspawnSync\(/,
  /\bdocument\.write\(/,
];

const BIG_PR = 800;

const where = (file, line) => (line === undefined ? file.path : `${file.path}:${line}`);
const matching = (files, patterns) => files.filter((f) => patterns.some((p) => p.test(f.path)));

/** Lines added anywhere that match one of the patterns, as `file:line`. */
function addedMatching(files, patterns, skip = () => false) {
  const hits = [];
  for (const f of files) {
    if (skip(f)) continue;
    for (const a of f.added) if (patterns.some((p) => p.test(a.text))) hits.push(where(f, a.line));
  }
  return hits;
}

/** The flags of a pull request's files, most serious first. */
export function reviewFlags(files) {
  /** @type {Flag[]} */
  const flags = [];
  const add = (id, level, title, list) => {
    if (list.length) flags.push({ id, level, title, where: [...new Set(list)] });
  };
  const live = files.filter((f) => f.status !== 'deleted');
  const touched = (re) => files.some((f) => re.test(f.path) || re.test(f.oldPath));
  const isTest = (f) => /^test\//.test(f.path);

  add('secret', 'stop', 'Text that looks like a secret (a token, a key, a webhook URL)', addedMatching(live, SECRETS));
  add(
    'runs-early',
    'stop',
    'Runs at install, build or test time, or in CI: read these before running anything',
    matching(files, RUNS_EARLY).map((f) => f.path),
  );
  add(
    'github-write',
    'stop',
    'May write to GitHub (a mutation, a REST route that is not a GET, a call around the client): the Hub is read-only',
    addedMatching(live, GITHUB_WRITE, (f) => !/^src\//.test(f.path)),
  );
  add(
    'sensitive',
    'look',
    'Security-sensitive area (sign-in, webhooks, HTTP, calendar feed, settings): a code owner reviews it',
    matching(files, SENSITIVE).map((f) => f.path),
  );
  add(
    'app-permissions',
    'look',
    "The GitHub App's permissions or webhook events may change: the PR's GitHub access section says why",
    matching(files, [/^docs\/github-app\.md$/]).map((f) => f.path),
  );
  add('risky-code', 'look', 'HTML injection, eval or a child process', addedMatching(live, RISKY_CODE, isTest));

  const deps = files
    .filter((f) => f.path === 'package.json')
    .flatMap((f) =>
      f.added.filter((a) => /^\s*"(@?[\w.-]+(?:\/[\w.-]+)?)":\s*"[~^]?\d/.test(a.text)).map((a) => where(f, a.line)),
    );
  add('dependencies', 'look', 'A dependency is added or changes version: licence, upkeep, size, install scripts', deps);

  const emails = [];
  for (const f of live) {
    for (const a of f.added) {
      if ((a.text.match(EMAIL) ?? []).some((e) => !PLACEHOLDER_EMAIL.test(e))) emails.push(where(f, a.line));
    }
  }
  add('personal-data', 'look', 'An e-mail address that is not a placeholder (example.org, noreply)', emails);

  if (touched(/^src\/db\/schema\.ts$/) && !files.some((f) => f.status === 'added' && /^drizzle\//.test(f.path))) {
    add('no-migration', 'look', 'The schema changes but no migration is added (drizzle/)', ['src/db/schema.ts']);
  }
  if (touched(/^src\/domain\/pr-state\.ts$/) && !touched(/^test\/parity\//) && !touched(/^test\/fixtures\/prs\//)) {
    add(
      'pr-state',
      'look',
      "The port of prs.ps1 changes without its parity fixtures: a rule change follows prs.ps1's",
      ['src/domain/pr-state.ts'],
    );
  }
  add(
    'binary',
    'look',
    'Binary files: check what they show (fixture data only in screenshots)',
    live.filter((f) => f.binary).map((f) => f.path),
  );

  const code = live.filter((f) => /^(src|web\/src)\//.test(f.path));
  if (code.length && !files.some(isTest)) {
    add(
      'no-tests',
      'note',
      'Code changes without a test change',
      code.map((f) => f.path),
    );
  }
  if (code.length && !touched(/^(docs\/|README\.md$|CONTRIBUTING\.md$)/)) {
    add(
      'no-docs',
      'note',
      'Code changes without a docs change: check the list in AGENTS.md',
      code.map((f) => f.path),
    );
  }
  const ui = live.filter((f) => /^web\//.test(f.path));
  add(
    'ui',
    'note',
    'The web app changes: a screenshot with fixture data, and a Playwright test if a card changes',
    ui.map((f) => f.path),
  );

  const added = files.reduce((n, f) => n + f.added.length, 0);
  if (added > BIG_PR) add('big', 'note', `${added} lines added: one topic per pull request`, ['(the whole diff)']);

  return flags;
}

const LEVEL = { stop: 'STOP', look: 'LOOK', note: 'NOTE' };
const STATUS = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' };

/** The flags and the file list, in Markdown. */
export function formatReport(files, flags = reviewFlags(files)) {
  const out = ['## Flags', ''];
  if (!flags.length) out.push('None. That is not a verdict: read the whole diff.');
  for (const f of flags) {
    out.push(`- **${LEVEL[f.level]}** ${f.title} (\`${f.id}\`)`);
    const shown = f.where.slice(0, 15);
    for (const w of shown) out.push(`  - \`${w}\``);
    if (f.where.length > shown.length) out.push(`  - … and ${f.where.length - shown.length} more`);
  }
  const plus = files.reduce((n, f) => n + f.added.length, 0);
  const minus = files.reduce((n, f) => n + f.removed, 0);
  out.push('', `## Files (${files.length}, +${plus} −${minus})`, '');
  for (const f of files) {
    const name = f.status === 'renamed' ? `${f.oldPath} → ${f.path}` : f.path;
    out.push(`- ${STATUS[f.status]} \`${name}\` ${f.binary ? '(binary)' : `+${f.added.length} −${f.removed}`}`);
  }
  return `${out.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  process.stdout.write(formatReport(parseDiff(Buffer.concat(chunks).toString('utf8'))));
}
