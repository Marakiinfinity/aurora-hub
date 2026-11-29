import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ARCHIVE_HEADER, countTasks, mergeArchive, splitTasks } from '../../scripts/archive-tasks.mjs';
import { parseTasks } from '../../src/domain/tasks.js';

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
});

describe('the repository', () => {
  it('starts every task of TASKS.md with a status, so the script can read it', () => {
    const tasks = readFileSync('TASKS.md', 'utf8').split('\n');
    const unread = tasks.filter((l) => l.startsWith('- ') && !/^- (✅|🟡|🔧|⬜) \S/.test(l));
    expect(unread).toEqual([]);
  });

  it("reads like the Aurora Viewer's, so the Tasks card can show it", () => {
    const { sections } = parseTasks(readFileSync('TASKS.md', 'utf8'));
    expect(sections.length).toBeGreaterThan(0);
    expect(sections.map((s) => s.name)).not.toContain('Top of the file');
  });

  it('has an archive with its header', () => {
    const archive = readFileSync('docs/TASKS_ARCHIVE.md', 'utf8');
    expect(archive.startsWith(ARCHIVE_HEADER.join('\n'))).toBe(true);
  });
});
