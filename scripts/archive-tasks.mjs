// Moves the finished tasks of TASKS.md to docs/TASKS_ARCHIVE.md, so that
// TASKS.md holds the open work and stays quick to read. Run in a docs task
// after a release (AGENTS.md, "TASKS.md"), then open the pull request.
//
// Usage: scripts/npm.sh run archive-tasks               what would move, nothing written
//        scripts/npm.sh run archive-tasks -- --apply    moves the finished tasks
//
// A task is a top-level line `- <status> …` with the indented lines under
// it. A ✅ task leaves TASKS.md for the top of the same `## ` section of the
// archive, unless one of its indented lines is still open (⬜, 🔧 or 🟡):
// then it stays, with the open point it lists. Nothing else moves, so a 🟡
// task waits in TASKS.md until it is checked on a deployment. Port of the
// Aurora Viewer's scripts/archive-tasks.ps1, with one difference: a heading
// found twice in the archive keeps both lists, where the .ps1 keeps the
// last. Tasks are `- ` lines with a bare status, no `* ` and no variation
// selector: the repository's test holds TASKS.md to that.

import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DONE = '- ✅ ';
const OPEN_POINT = /^\s+- (⬜|🔧|🟡)/;
/** Where the tasks listed before the first heading of TASKS.md go. */
const FIRST_SECTION = '## General';

export const ARCHIVE_HEADER = [
  '# Aurora Hub: archived tasks',
  '',
  'Finished tasks moved out of [TASKS.md](../TASKS.md) by',
  '`scripts/archive-tasks.mjs`, under the same headings, most recently archived',
  'first. Search this file for the history of a feature; open work is in',
  'TASKS.md.',
];

/**
 * Splits TASKS.md into what stays and the finished tasks, by section.
 * @param {string} tasks the text of TASKS.md
 */
export function splitTasks(tasks) {
  const eol = tasks.includes('\r\n') ? '\r\n' : '\n';
  const lines = tasks.replaceAll('\r\n', '\n').split('\n');
  /** @type {string[]} */
  const kept = [];
  /** @type {Map<string, string[]>} */
  const moved = new Map();
  let held = 0;
  let section = FIRST_SECTION;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('## ')) section = line;
    if (line.startsWith(DONE)) {
      // The task and its indented lines, which an empty line may separate.
      let end = i + 1;
      let last = i;
      while (end < lines.length && (lines[end] === '' || /^\s+\S/.test(lines[end]))) {
        if (lines[end] !== '') last = end;
        end++;
      }
      const block = lines.slice(i, last + 1).filter((l) => l !== '');
      if (!block.some((l) => OPEN_POINT.test(l))) {
        const list = moved.get(section) ?? [];
        list.push(...block);
        moved.set(section, list);
        i = last + 1;
        continue;
      }
      held++;
    }
    // No run of empty lines where tasks were taken out.
    if (line !== '' || kept.length === 0 || kept[kept.length - 1] !== '') kept.push(line);
    i++;
  }
  return { kept: kept.join(eol), moved, held, eol };
}

/**
 * The archive with the moved tasks at the top of their sections; sections
 * keep the order in which they first appeared, new ones go last.
 * @param {string | null} archive the text of docs/TASKS_ARCHIVE.md, or null (or empty) when there is none
 * @param {Map<string, string[]>} moved
 * @param {string} eol
 */
export function mergeArchive(archive, moved, eol) {
  /** @type {string[]} */
  let header = [];
  /** @type {Map<string, string[]>} */
  const sections = new Map();
  if (archive === null || archive.trim() === '') {
    header = [...ARCHIVE_HEADER];
  } else {
    let current = null;
    for (const line of archive.replaceAll('\r\n', '\n').split('\n')) {
      if (line.startsWith('## ')) {
        current = line;
        if (!sections.has(current)) sections.set(current, []);
      } else if (current === null) header.push(line);
      else if (line !== '') sections.get(current)?.push(line);
    }
    while (header.length && header[header.length - 1] === '') header.pop();
  }
  for (const [s, block] of moved) sections.set(s, [...block, ...(sections.get(s) ?? [])]);
  const out = [...header];
  for (const [s, block] of sections) out.push('', s, '', ...block);
  out.push('');
  return out.join(eol);
}

/** How many tasks (not their indented lines) a block holds. */
export function countTasks(block) {
  return block.filter((l) => l.startsWith(DONE)).length;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(self)) {
  const apply = process.argv.slice(2).includes('--apply');
  const repo = join(dirname(self), '..');
  const tasksPath = join(repo, 'TASKS.md');
  const archivePath = join(repo, 'docs', 'TASKS_ARCHIVE.md');
  const { kept, moved, held, eol } = splitTasks(readFileSync(tasksPath, 'utf8'));
  let count = 0;
  for (const [s, block] of moved) {
    const n = countTasks(block);
    count += n;
    console.log(`${String(n).padStart(4)} finished task(s)  ${s}`);
  }
  if (held) console.log(`${held} finished task(s) kept: they still list open points.`);
  if (count === 0) console.log('No finished task to archive.');
  else if (!apply) console.log(`${count} task(s) would move to docs/TASKS_ARCHIVE.md. Run again with --apply.`);
  else {
    const archive = existsSync(archivePath) ? readFileSync(archivePath, 'utf8') : null;
    writeFileSync(archivePath, mergeArchive(archive, moved, eol));
    writeFileSync(tasksPath, kept);
    console.log(`${count} task(s) moved to docs/TASKS_ARCHIVE.md.`);
  }
}
