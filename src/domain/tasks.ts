// TASKS.md of Aurora Viewer, summed up for the Tasks widget: per `## `
// section, how many lines carry each marker (⬜ to do, 🔧 in progress,
// 🟡 done but not verified on the grid, ✅ done), sub-lines included; and
// the top-level items of `## Priority`. Pure: the text in, the summary out.

export type TaskMarker = '⬜' | '🔧' | '🟡' | '✅';

export interface TaskSection {
  name: string;
  open: number;
  inProgress: number;
  toVerify: number;
  done: number;
}

export interface TasksSummary {
  sections: TaskSection[];
  priority: { marker: TaskMarker; text: string }[];
}

const SECTION = /^## (.+?)\s*$/;
const MARKED = /^(\s*)[-*] (⬜|🔧|🟡|✅)️?\s*(.*)$/;
const KEY: Record<TaskMarker, Exclude<keyof TaskSection, 'name'>> = {
  '⬜': 'open',
  '🔧': 'inProgress',
  '🟡': 'toVerify',
  '✅': 'done',
};

/** Plain text of a task line: links to their text, no bold, at most `max` characters. */
export function plainTask(text: string, max = 200): string {
  const plain = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20))}…`;
}

export function parseTasks(md: string): TasksSummary {
  const sections: TaskSection[] = [];
  const priority: TasksSummary['priority'] = [];
  // Lines above the first section: the newest tasks, added at the top.
  let current: TaskSection = { name: 'Top of the file', open: 0, inProgress: 0, toVerify: 0, done: 0 };
  sections.push(current);
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = SECTION.exec(line);
    if (heading) {
      current = { name: heading[1], open: 0, inProgress: 0, toVerify: 0, done: 0 };
      sections.push(current);
      continue;
    }
    const m = MARKED.exec(line);
    if (!m) continue;
    const marker = m[2] as TaskMarker;
    current[KEY[marker]]++;
    if (/^priority$/i.test(current.name) && m[1] === '') priority.push({ marker, text: plainTask(m[3]) });
  }
  return { sections: sections.filter((s) => s.open + s.inProgress + s.toVerify + s.done > 0), priority };
}
