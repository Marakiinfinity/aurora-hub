import { describe, expect, it } from 'vitest';
import { parseTasks, plainTask } from '../../src/domain/tasks.js';

const md = `# Aurora Viewer — task tracking
- ✅ Recent thing
  - ⬜ Later: more
- 🟡 Waiting for the grid

## Priority

- 🔧 **Colour picker**: a [window](https://x) like the Legacy one
  - ⬜ a sub-line, not listed
- ⬜ Second priority

## Rendering
- ✅ Fog
- ✅ Rain
* ⬜ Snow
### A sub-heading stays in Rendering
- 🟡 Wind

## Empty section
Just text.
`;

describe('TASKS.md summary', () => {
  it('counts each marker per section, sub-lines included, and lists the Priority items', () => {
    const s = parseTasks(md);
    expect(s.sections).toEqual([
      { name: 'Top of the file', open: 1, inProgress: 0, toVerify: 1, done: 1 },
      { name: 'Priority', open: 2, inProgress: 1, toVerify: 0, done: 0 },
      { name: 'Rendering', open: 1, inProgress: 0, toVerify: 1, done: 2 },
    ]);
    expect(s.priority).toEqual([
      { marker: '🔧', text: 'Colour picker: a window like the Legacy one' },
      { marker: '⬜', text: 'Second priority' },
    ]);
  });

  it('shortens long items at a word', () => {
    const t = plainTask(`${'word '.repeat(60)}end`, 50);
    expect(t.length).toBeLessThanOrEqual(51);
    expect(t.endsWith('…')).toBe(true);
  });
});
