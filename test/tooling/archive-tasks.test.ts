import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARCHIVE_HEADER, countTasks, mergeArchive, splitTasks } from '../../scripts/archive-tasks.mjs';
import { parseTasks } from '../../src/domain/tasks.js';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const TASKS = [
  '# Aurora Hub: tasks',
  '',
  '- ✅ Before any heading',
  '',
  '## Widgets',
  '',
  '- ✅ A finished card',
  '  - Checked on a deployment.',
  '',
  '  - A note after an empty line.',
  '- 🟡 Merged, not checked yet',
  '- ✅ Finished, with a point left',
  '  - ⬜ Later: the phone layout',
  '- ⬜ To do',
  '',
  '## Sync',
  '',
  '- 🔧 In progress',
  '- ✅ A sync fix',
  '',
].join('\n');

describe('splitTasks', () => {
  const { kept, moved, held } = splitTasks(TASKS);

  it('moves the finished tasks with their indented lines, by section', () => {
    expect([...moved.keys()]).toEqual(['## General', '## Widgets', '## Sync']);
    expect(moved.get('## Widgets')).toEqual([
      '- ✅ A finished card',
      '  - Checked on a deployment.',
      '  - A note after an empty line.',
    ]);
    expect(moved.get('## Sync')).toEqual(['- ✅ A sync fix']);
  });

  it('keeps open work, 🟡 tasks and finished tasks that list an open point', () => {
    expect(kept).toBe(
      [
        '# Aurora Hub: tasks',
        '',
        '## Widgets',
        '',
        '- 🟡 Merged, not checked yet',
        '- ✅ Finished, with a point left',
        '  - ⬜ Later: the phone layout',
        '- ⬜ To do',
        '',
        '## Sync',
        '',
        '- 🔧 In progress',
        '',
      ].join('\n'),
    );
    expect(held).toBe(1);
  });

  it('keeps Windows line ends', () => {
    const { kept: crlf, eol } = splitTasks(TASKS.replaceAll('\n', '\r\n'));
    expect(eol).toBe('\r\n');
    expect(crlf).toBe(kept.replaceAll('\n', '\r\n'));
  });

  it('counts tasks, not their lines', () => {
    expect(countTasks(moved.get('## Widgets') ?? [])).toBe(1);
  });
});

describe('mergeArchive', () => {
  const moved = new Map([
    ['## Widgets', ['- ✅ New card', '  - A note']],
    ['## Desktop', ['- ✅ New tray']],
  ]);

  it('starts an archive with its header', () => {
    expect(mergeArchive(null, moved, '\n')).toBe(
      [
        ...ARCHIVE_HEADER,
        '',
        '## Widgets',
        '',
        '- ✅ New card',
        '  - A note',
        '',
        '## Desktop',
        '',
        '- ✅ New tray',
        '',
      ].join('\n'),
    );
  });

  it('puts the newest first in a section, and new sections last', () => {
    const archive = [
      '# Archive',
      '',
      'Intro.',
      '',
      '## Sync',
      '',
      '- ✅ Old sync',
      '',
      '## Widgets',
      '',
      '- ✅ Old card',
      '',
    ].join('\n');
    expect(mergeArchive(archive, moved, '\n')).toBe(
      [
        '# Archive',
        '',
        'Intro.',
        '',
        '## Sync',
        '',
        '- ✅ Old sync',
        '',
        '## Widgets',
        '',
        '- ✅ New card',
        '  - A note',
        '- ✅ Old card',
        '',
        '## Desktop',
        '',
        '- ✅ New tray',
        '',
      ].join('\n'),
    );
  });

  it('takes an empty archive for a new one', () => {
    expect(mergeArchive('', moved, '\n')).toBe(mergeArchive(null, moved, '\n'));
  });

  it('writes Windows line ends when TASKS.md has them', () => {
    expect(mergeArchive(null, moved, '\r\n')).toBe(mergeArchive(null, moved, '\n').replaceAll('\n', '\r\n'));
  });
});

describe('the command', () => {
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'archive-tasks-'));
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'docs'));
    copyFileSync(join(ROOT, 'scripts/archive-tasks.mjs'), join(dir, 'scripts/archive-tasks.mjs'));
    writeFileSync(join(dir, 'TASKS.md'), TASKS);
    return dir;
  }
  const run = (dir: string, ...args: string[]) =>
    execFileSync(process.execPath, [join(dir, 'scripts/archive-tasks.mjs'), ...args], { encoding: 'utf8' });

  it('only says what would move without --apply', () => {
    const dir = repo();
    expect(run(dir)).toContain('3 task(s) would move');
    expect(readFileSync(join(dir, 'TASKS.md'), 'utf8')).toBe(TASKS);
  });

  it('moves the tasks with --apply', () => {
    const dir = repo();
    expect(run(dir, '--apply')).toContain('3 task(s) moved');
    expect(readFileSync(join(dir, 'TASKS.md'), 'utf8')).toBe(splitTasks(TASKS).kept);
    expect(readFileSync(join(dir, 'docs/TASKS_ARCHIVE.md'), 'utf8')).toContain('- ✅ A sync fix');
  });
});

describe('the repository', () => {
  it('writes every task of TASKS.md the way the script reads it', () => {
    const lines = read('TASKS.md').split('\n');
    // A `* ` bullet or a variation selector would be counted by the Tasks
    // card but never archived; a `### ` heading would be left behind empty.
    const unread = lines.filter(
      (l) =>
        /^\s*[-*] (✅|🟡|🔧|⬜)/.test(l) !== /^( {2})*- (✅|🟡|🔧|⬜) \S/.test(l) ||
        (/^- /.test(l) && !/^- (✅|🟡|🔧|⬜) \S/.test(l)) ||
        l.startsWith('### '),
    );
    expect(unread).toEqual([]);
  });

  it("reads like the Aurora Viewer's, so the Tasks card can show it", () => {
    const { sections } = parseTasks(read('TASKS.md'));
    expect(sections.length).toBeGreaterThan(0);
    expect(sections.map((s) => s.name)).not.toContain('Top of the file');
  });

  it('has an archive with its header', () => {
    const archive = read('docs/TASKS_ARCHIVE.md');
    expect(archive.startsWith(ARCHIVE_HEADER.join('\n'))).toBe(true);
  });
});
