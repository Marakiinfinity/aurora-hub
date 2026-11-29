// The labels this repository needs, from the PR conventions' types and
// areas (scripts/pr-conventions.mjs), with their colour and description, and
// which of them a repository lacks. Used by scripts/setup-labels.sh, which
// creates the missing ones; never edits or deletes a label.
//
// Usage: gh label list --limit 500 --json name | node scripts/labels.mjs
// prints one missing label per line: name, colour and description, by tabs.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AREAS, BREAKING, TYPES } from './pr-conventions.mjs';

/** The colour of each type label, and the description of one that several title types share. */
const TYPE_STYLES = {
  feature: { color: '8b5cf6' },
  fix: { color: 'f59e0b' },
  performance: { color: '10b981' },
  docs: { color: '0ea5e9' },
  maintenance: { color: '9ca3af', about: 'refactor, tests, CI, build, tooling, dependencies' },
};
/** Every area is grey, so the type stands out. */
const AREA_COLOUR = 'd4d4d8';
const BREAKING_COLOUR = 'dc2626';

/** The abouts of the kinds that share a label (types, or Dependabot's two areas), by label. */
function byLabel(kinds) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  for (const k of Object.values(kinds)) out.set(k.label, [...(out.get(k.label) ?? []), k.about]);
  return out;
}

/** @returns {{ name: string, color: string, description: string }[]} */
export function wantedLabels() {
  const out = [];
  for (const [name, abouts] of byLabel(TYPES)) {
    const style = TYPE_STYLES[name];
    if (!style) throw new Error(`No colour for the type label ${name}: add it to TYPE_STYLES.`);
    out.push({ name, color: style.color, description: `Type: ${style.about ?? abouts.join('; ')}` });
  }
  out.push({ name: BREAKING.label, color: BREAKING_COLOUR, description: `Breaking: ${BREAKING.about}` });
  // Areas sharing a label (Dependabot's two) take the first one's words.
  for (const [name, abouts] of byLabel(AREAS))
    out.push({ name, color: AREA_COLOUR, description: `Area: ${abouts[0]}` });
  return out;
}

/** The wanted labels a repository lacks; GitHub compares names without case. */
export function missingLabels(existing) {
  const have = new Set(existing.map((l) => l.name.toLowerCase()));
  return wantedLabels().filter((l) => !have.has(l.name.toLowerCase()));
}

const self = fileURLToPath(import.meta.url);
let main = false;
try {
  main = Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(self);
} catch {}
if (main) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  for (const l of missingLabels(JSON.parse(Buffer.concat(chunks).toString('utf8'))))
    console.log([l.name, l.color, l.description].join('\t'));
}
