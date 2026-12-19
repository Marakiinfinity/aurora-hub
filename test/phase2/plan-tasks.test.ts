import { describe, expect, it } from 'vitest';
import { plainText, stateOf, summarize, taskUrl } from '../../src/domain/plan-tasks.js';
import { COLUMNS, planTasksOf } from '../helpers/plan.js';

describe("the Viewer's tasks from It's a Plan", () => {
  it('reads a state from each column: Backlog and Todo to do, the grid check column by its name', () => {
    expect(COLUMNS.map((c) => stateOf(c, 'Grid check'))).toEqual([
      'todo',
      'todo',
      'inProgress',
      'gridCheck',
      'done',
      'canceled',
    ]);
    expect(stateOf({ id: 9, name: 'grid CHECK', stateType: 'started' }, 'Grid check')).toBe('gridCheck');
    expect(stateOf({ id: 9, name: 'Review', stateType: 'started' }, 'Grid check')).toBe('inProgress');
  });

  it('takes the first label that is not an area as the section, archived issues left out, in board order', () => {
    const tasks = planTasksOf([
      { title: 'Fog', section: 'Rendering', areas: ['render'], state: 'inProgress' },
      { title: 'An area only', areas: ['ui'] },
      { title: 'Gone', section: 'Rendering', archived: true },
      { title: 'Rain', section: 'Rendering', backlog: true },
      { title: 'Fog density', section: 'Rendering', state: 'inProgress', parent: 1 },
    ]);
    expect(tasks.map((t) => [t.identifier, t.section, t.state, t.column, t.depth, t.labels])).toEqual([
      // Backlog, then Todo, then In Progress: the board's columns.
      ['AV-4', 'Rendering', 'todo', 'Backlog', 0, ['Rendering']],
      ['AV-2', 'No section', 'todo', 'Todo', 0, ['ui']],
      ['AV-1', 'Rendering', 'inProgress', 'In Progress', 0, ['Rendering', 'render']],
      ['AV-5', 'Rendering', 'inProgress', 'In Progress', 1, ['Rendering']],
    ]);
    expect(tasks.map((t) => t.rank)).toEqual([0, 1, 2, 3]);
  });

  it("keeps a description's text, links as their text, without the importer's trailer", () => {
    const md =
      '**GitHub**\n- [#3740 Crash: GPU](https://github.com/o/r/issues/3740)\n\nThe **renderer** says so.\n\n' +
      'Imported from TASKS.md, section "Network and protocol", commit 131f7e0d';
    expect(plainText(md, 4000)).toBe('GitHub - #3740 Crash: GPU The renderer says so.');
    const long = plainText(`${'word '.repeat(60)}end`, 50);
    expect(long.length).toBeLessThanOrEqual(51);
    expect(long.endsWith('…')).toBe(true);
  });

  it("counts each section's tasks per state, subtasks included, canceled left out, and lists Priority's open ones", () => {
    const s = summarize(
      planTasksOf([
        { title: 'Water', section: 'Rendering', state: 'done' },
        { title: 'Colour **picker**', section: 'Priority', state: 'inProgress' },
        { title: 'a subtask, not listed', section: 'Priority', parent: 2 },
        { title: 'Done, not listed', section: 'Priority', state: 'done' },
        { title: 'Wind', section: 'Rendering', state: 'gridCheck' },
        { title: 'Dropped', section: 'Rendering', state: 'canceled' },
        { title: 'Loose end' },
      ]),
    );
    expect(s.sections).toEqual([
      { name: 'Priority', todo: 1, inProgress: 1, gridCheck: 0, done: 1 },
      { name: 'Rendering', todo: 0, inProgress: 0, gridCheck: 1, done: 1 },
      { name: 'No section', todo: 1, inProgress: 0, gridCheck: 0, done: 0 },
    ]);
    expect(s.priority).toEqual([{ identifier: 'AV-2', state: 'inProgress', title: 'Colour picker' }]);
  });

  it("links a task to its page in It's a Plan's web app", () => {
    expect(taskUrl({ webUrl: 'https://plan.example.org/', project: 'team.AV' }, 42)).toBe(
      'https://plan.example.org/projects/team.AV/issues/42',
    );
  });
});
