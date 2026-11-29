// The rules for a pull request of this repository: its title, its
// description and the labels they give. Used by
// .github/workflows/pr-conventions.yml (which sets the labels) and by the
// tests; CONTRIBUTING.md explains them to people.
//
// Title: `type(area): summary`, or `type(area, area): summary` (an area is
// required); `type(area)!` marks a breaking change (settings, database,
// deployment). GitHub's Revert button gives `Revert "<title>"` and a body
// `Reverts owner/repo#n`: accepted as they are.
//
// A draft, before `gh pr create` (writes nothing anywhere; exit 1 when it
// misses something):
//   scripts/npm.sh run --silent check-pr -- --title "<title>" --body-file .scratch/pr.md

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Title types, and the label each one gives (the release notes group by it). */
export const TYPES = {
  feat: { label: 'feature', about: 'a new feature or card' },
  fix: { label: 'fix', about: 'a bug fix' },
  perf: { label: 'performance', about: 'faster or lighter, same behaviour' },
  refactor: { label: 'maintenance', about: 'code changed, behaviour the same' },
  test: { label: 'maintenance', about: 'tests only' },
  ci: { label: 'maintenance', about: 'CI workflows' },
  build: { label: 'maintenance', about: 'the build or the image' },
  chore: { label: 'maintenance', about: 'tooling, dependencies, housekeeping' },
  docs: { label: 'docs', about: 'documentation only' },
  revert: { label: 'maintenance', about: 'undoes an earlier change' },
};

/** Areas of the Hub, and the label each one gives. */
export const AREAS = {
  web: { label: 'web', about: 'the web app (web/)' },
  server: { label: 'server', about: 'the HTTP API and the websocket (src/http)' },
  auth: { label: 'auth', about: 'sign-in, sessions and API tokens (src/auth)' },
  sync: { label: 'sync', about: 'reading GitHub: webhooks, GraphQL, reconcile (src/sync, src/github, src/webhooks)' },
  widgets: { label: 'widgets', about: 'the cards and their rules (src/widgets, src/domain)' },
  priorities: { label: 'priorities', about: "My queue's order and profiles" },
  notify: { label: 'notify', about: 'Discord, Web Push and the calendar feed' },
  reporter: { label: 'reporter', about: 'the agent task reporter (src/work, web/public/reporter)' },
  db: { label: 'db', about: 'the schema and migrations (src/db, drizzle/)' },
  deploy: { label: 'deploy', about: 'Dockerfile, compose, releases and the deploy guide' },
  tooling: { label: 'tooling', about: 'CI, scripts and repository settings' },
  deps: { label: 'dependencies', about: 'dependencies (Dependabot)' },
  'deps-dev': { label: 'dependencies', about: 'development dependencies (Dependabot)' },
};

export const BREAKING = { label: 'breaking', about: 'needs a step when updating (settings, database, deployment)' };

const TITLE = /^([a-z]+)\(([a-z-]+(?:, ?[a-z-]+)*)\)(!)?: (\S.*)$/;
const MAX_TITLE = 100;
const REVERT = /^Revert "(.+)"$/;
const ISSUE_LINE = /^(?:(?:Closes|Refs) #\d+|No issue)\b/i;
const REVERTS_LINE = /^Reverts \S*#\d+/;

/** The labels this script manages: any other label on a PR is left alone. */
export const MANAGED_LABELS = [
  ...new Set([...Object.values(TYPES), ...Object.values(AREAS), BREAKING].map((x) => x.label)),
];

/** A section's text, without HTML comments; '' when missing or empty. */
function section(body, name) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${name.toLowerCase()}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return (end < 0 ? rest : rest.slice(0, end))
    .join('\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

/** The labels a title gives, or the problems with it. */
function titleLabels(title) {
  const errors = [];
  const labels = new Set();
  const m = TITLE.exec(title);
  if (!m) {
    errors.push(
      `The title is \`type(area): summary\`, for example \`fix(web): the merge queue timer stops at zero\`. Types: ${Object.keys(TYPES).join(', ')}. Areas: ${Object.keys(AREAS).join(', ')}.`,
    );
    return { errors, labels };
  }
  const [, type, areas, bang] = m;
  const t = TYPES[type];
  if (!t) errors.push(`\`${type}\` is not a type: use one of ${Object.keys(TYPES).join(', ')}.`);
  else labels.add(t.label);
  for (const a of areas.split(/, ?/)) {
    const area = AREAS[a];
    if (!area) errors.push(`\`${a}\` is not an area: use one of ${Object.keys(AREAS).join(', ')}.`);
    else labels.add(area.label);
  }
  if (bang) labels.add(BREAKING.label);
  return { errors, labels };
}

/**
 * Checks a pull request. `errors` says what to fix (empty when it is fine);
 * `labels` are the managed labels it should carry, or null when the title
 * gives none to trust (the labels on the PR are then left as they are).
 */
export function checkPr({ title, body, author }) {
  const t = title.trim();
  const bot = /\[bot\]$/.test(author ?? '');
  const revert = REVERT.exec(t);
  const { errors, labels } = titleLabels(revert ? revert[1] : t);
  const titleOk = !errors.length;
  // A revert is filed as maintenance, under the areas it touches.
  if (revert && titleOk) {
    for (const l of Object.values(TYPES).map((x) => x.label)) labels.delete(l);
    labels.add(TYPES.revert.label);
  }
  // Bots' titles (Dependabot's package names) can run long and are rewritten by them.
  if (!bot && !revert && t.length > MAX_TITLE)
    errors.push(`The title is at most ${MAX_TITLE} characters (it has ${t.length}).`);

  // Bots write their own description; a revert's is GitHub's `Reverts owner/repo#n`.
  if (!bot) {
    const text = (body ?? '').replace(/<!--[\s\S]*?-->/g, '');
    const first = text
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim();
    if (revert) {
      if (!first || !(REVERTS_LINE.test(first) || ISSUE_LINE.test(first)))
        errors.push("A revert's description starts with `Reverts owner/repo#n` (as GitHub writes it), or `Refs #n`.");
    } else {
      if (!first || !ISSUE_LINE.test(first))
        errors.push('The description starts with `Closes #n`, `Refs #n` or `No issue`.');
      const what = section(text, 'What it is for');
      if (!what) errors.push('`## What it is for` says, in 2 or 3 sentences, what the change does for the user.');
      if (section(text, 'What changes') === null) errors.push('`## What changes` is missing.');
      if (section(text, 'Tests') === null) errors.push('`## Tests` is missing.');
    }
  }
  return { errors, labels: titleOk ? [...labels].sort() : null };
}

/** `--title`, `--body-file` and `--author` of the command line; null when one is missing or unknown. */
export function cliArgs(argv) {
  const out = { title: null, bodyFile: null, author: null };
  const keys = { '--title': 'title', '--body-file': 'bodyFile', '--author': 'author' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = keys[argv[i]];
    if (!key || argv[i + 1] === undefined) return null;
    out[key] = argv[i + 1];
  }
  return out.title === null || out.bodyFile === null ? null : out;
}

// The workflow imports this file from github-script, where argv[1] is not it.
const self = fileURLToPath(import.meta.url);
let main = false;
try {
  main = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(self);
} catch {}
if (main) {
  const args = cliArgs(process.argv.slice(2));
  if (!args) {
    console.error(
      'Usage: scripts/npm.sh run --silent check-pr -- --title "<title>" --body-file <file> [--author <login>]',
    );
    process.exit(2);
  }
  let body;
  try {
    body = readFileSync(args.bodyFile, 'utf8');
  } catch {
    // scripts/npm.sh runs this in a container that sees only the repository.
    console.error(`No file ${args.bodyFile}: give one inside the repository, such as .scratch/pr.md.`);
    process.exit(2);
  }
  const { errors, labels } = checkPr({ title: args.title, body, author: args.author });
  if (errors.length) {
    console.log(['The pull request misses:', ...errors.map((e) => `- ${e}`)].join('\n'));
    process.exit(1);
  }
  console.log(`Title and description pass. Labels the check will set: ${labels?.join(', ') || 'none'}.`);
}
