// The Aurora Viewer's tasks, as its It's a Plan project holds them (AV; the
// Viewer's TASKS.md before it): each issue's state from its column, its
// section from its labels, and a summary for the Tasks widget. Pure: the
// project's setup and its issues in, the rows and the summary out
// (src/plan/sync.ts reads them).

/**
 * What a task's column says: `todo` (Backlog, Todo), `inProgress`,
 * `gridCheck` (done, to verify on the grid: TASKS.md's 🟡), `done`, `canceled`.
 */
export type TaskState = 'todo' | 'inProgress' | 'gridCheck' | 'done' | 'canceled';

export const TASK_STATES: TaskState[] = ['todo', 'inProgress', 'gridCheck', 'done', 'canceled'];
/** The states of work still to do: every one but done and canceled. */
export const OPEN_STATES: TaskState[] = ['todo', 'inProgress', 'gridCheck'];

/** A state in words, for text (the MCP tools' Markdown). */
export const TASK_STATE_WORDS: Record<TaskState, string> = {
  todo: 'to do',
  inProgress: 'in progress',
  gridCheck: 'grid check',
  done: 'done',
  canceled: 'canceled',
};

/** The section label whose top-level open tasks the widget lists, as TASKS.md's `## Priority`. */
export const PRIORITY_SECTION = 'Priority';
/** A task with no section label. */
export const NO_SECTION = 'No section';

export interface PlanColumn {
  id: number;
  name: string;
  /** It's a Plan's kind of column: backlog, unstarted, started, completed, canceled. */
  stateType: string;
}

export interface PlanLabel {
  id: number;
  name: string;
}

/** An issue as the project's board route gives it (the fields read). */
export interface PlanIssue {
  id: number;
  sequenceNumber: number;
  identifier: string;
  title: string;
  description: string | null;
  columnId: number;
  parentId: number | null;
  labelIds: number[];
  priority: string | null;
  position: number;
  initiative: { title: string } | null;
  archivedAt: string | null;
  updatedAt: string;
}

export interface PlanTask {
  /** The issue's id in It's a Plan. */
  id: number;
  /** AV-123. */
  identifier: string;
  /** 123: its place in the web app's address. */
  number: number;
  title: string;
  /** The description, plain, for the search. */
  text: string;
  state: TaskState;
  /** The column's own name (Backlog, Todo…). */
  column: string;
  section: string;
  labels: string[];
  priority: string | null;
  initiative: string | null;
  parentId: number | null;
  /** 0 for a task, 1 and more for its subtasks. */
  depth: number;
  /** The board's order: column by column, top first. */
  rank: number;
  updatedAt: string;
}

export interface TaskSection {
  name: string;
  todo: number;
  inProgress: number;
  gridCheck: number;
  done: number;
}

export interface TasksSummary {
  sections: TaskSection[];
  /** The Priority section's open top-level tasks, in the board's order. */
  priority: { identifier: string; state: TaskState; title: string }[];
}

export interface TaskRules {
  /** Labels that are areas (render, ui…), not sections: hub.config.yaml `ideas.areas`. */
  areas: readonly string[];
  /** The column that holds what waits for its check on the grid. */
  gridCheckColumn: string;
}

/** A column's state: by its kind, and the grid check column by its name. */
export function stateOf(column: PlanColumn, gridCheckColumn: string): TaskState {
  if (column.name.toLowerCase() === gridCheckColumn.toLowerCase()) return 'gridCheck';
  switch (column.stateType) {
    case 'started':
      return 'inProgress';
    case 'completed':
      return 'done';
    case 'canceled':
      return 'canceled';
    default:
      return 'todo';
  }
}

/** Plain text of a description: links to their text, no bold, one line, at most `max` characters. */
export function plainText(text: string, max = 200): string {
  const plain = text
    // The importer's trailer says where the line came from: nothing to search.
    .replace(/\n*Imported from TASKS\.md[^\n]*\s*$/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20))}…`;
}

/**
 * The project's issues as tasks, archived ones left out, in the board's
 * order: column by column, then each column top first. A task's section is
 * its first label that is not an area (the project's label order).
 */
export function toTasks(
  issues: PlanIssue[],
  setup: { columns: PlanColumn[]; labels: PlanLabel[] },
  rules: TaskRules,
): PlanTask[] {
  const columns = new Map(setup.columns.map((c, i) => [c.id, { ...c, order: i }]));
  const labelOrder = new Map(setup.labels.map((l, i) => [l.id, i]));
  const labelName = new Map(setup.labels.map((l) => [l.id, l.name]));
  const areas = new Set(rules.areas.map((a) => a.toLowerCase()));
  const live = issues.filter((i) => !i.archivedAt);
  const parents = new Map(live.map((i) => [i.id, i.parentId]));
  const depth = (i: PlanIssue) => {
    let d = 0;
    // A loop in bad data stops at 10 levels.
    for (let p = i.parentId; p != null && parents.has(p) && d < 10; p = parents.get(p) ?? null) d++;
    return d;
  };
  const sorted = [...live].sort(
    (a, b) =>
      (columns.get(a.columnId)?.order ?? 99) - (columns.get(b.columnId)?.order ?? 99) ||
      a.position - b.position ||
      a.sequenceNumber - b.sequenceNumber,
  );
  return sorted.map((i, rank) => {
    const column = columns.get(i.columnId) ?? { id: i.columnId, name: 'Unknown', stateType: 'backlog', order: 99 };
    const labelIds = [...i.labelIds].sort((a, b) => (labelOrder.get(a) ?? 999) - (labelOrder.get(b) ?? 999));
    const labels = labelIds.map((id) => labelName.get(id)).filter((n): n is string => !!n);
    return {
      id: i.id,
      identifier: i.identifier,
      number: i.sequenceNumber,
      title: i.title,
      text: plainText(i.description ?? '', 4000),
      state: stateOf(column, rules.gridCheckColumn),
      column: column.name,
      section: labels.find((l) => !areas.has(l.toLowerCase())) ?? NO_SECTION,
      labels,
      priority: i.priority,
      initiative: i.initiative?.title ?? null,
      parentId: i.parentId,
      depth: depth(i),
      rank,
      updatedAt: i.updatedAt,
    };
  });
}

/** Sections in the list's order: Priority first, then by name, the tasks with none last. */
export function sectionOrder(a: string, b: string): number {
  const weight = (s: string) => (s === PRIORITY_SECTION ? 0 : s === NO_SECTION ? 2 : 1);
  return weight(a) - weight(b) || a.localeCompare(b);
}

/** Per section, how many tasks are in each state, subtasks included; and the Priority list. Canceled ones are left out. */
export function summarize(tasks: PlanTask[]): TasksSummary {
  const sections = new Map<string, TaskSection>();
  for (const t of tasks) {
    if (t.state === 'canceled') continue;
    const s = sections.get(t.section) ?? { name: t.section, todo: 0, inProgress: 0, gridCheck: 0, done: 0 };
    sections.set(t.section, s);
    s[t.state]++;
  }
  return {
    sections: [...sections.values()].sort((a, b) => sectionOrder(a.name, b.name)),
    priority: tasks
      .filter((t) => t.section === PRIORITY_SECTION && t.depth === 0 && OPEN_STATES.includes(t.state))
      .map((t) => ({ identifier: t.identifier, state: t.state, title: plainText(t.title) })),
  };
}

/** A task in It's a Plan's web app: `<webUrl>/projects/<team>.<KEY>/issues/<number>`. */
export function taskUrl(plan: { webUrl: string; project: string }, number: number): string {
  return `${plan.webUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(plan.project)}/issues/${number}`;
}
