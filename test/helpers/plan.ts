// An AV-like It's a Plan project for the tests: its setup (columns as AV
// has them, section and area labels) and issues built from short specs,
// turned into stored tasks the way src/plan/sync.ts does.

import type { PlanColumn, PlanIssue, PlanLabel, PlanTask, TaskState } from '../../src/domain/plan-tasks.js';
import { toTasks } from '../../src/domain/plan-tasks.js';

export const PLAN = { webUrl: 'https://plan.example.org', project: 'team.AV' };

export const COLUMNS: PlanColumn[] = [
  { id: 1, name: 'Backlog', stateType: 'backlog' },
  { id: 2, name: 'Todo', stateType: 'unstarted' },
  { id: 3, name: 'In Progress', stateType: 'started' },
  { id: 13, name: 'Grid check', stateType: 'started' },
  { id: 4, name: 'Done', stateType: 'completed' },
  { id: 5, name: 'Canceled', stateType: 'canceled' },
];

const COLUMN_OF: Record<TaskState, number> = { todo: 2, inProgress: 3, gridCheck: 13, done: 4, canceled: 5 };

export interface TaskSpec {
  title: string;
  section?: string;
  state?: TaskState;
  /** In the Backlog rather than Todo (both `todo`). */
  backlog?: boolean;
  description?: string;
  areas?: string[];
  priority?: string;
  /** The number of its parent task. */
  parent?: number;
  archived?: boolean;
}

/** Issues AV-1, AV-2… in the order given (the board's, within a column), with the labels they name. */
export function planProject(specs: TaskSpec[]): {
  issues: PlanIssue[];
  setup: { columns: PlanColumn[]; labels: PlanLabel[] };
} {
  const labels: PlanLabel[] = [];
  const label = (name: string) => {
    const found = labels.find((x) => x.name === name);
    if (found) return found.id;
    const l = { id: 100 + labels.length, name };
    labels.push(l);
    return l.id;
  };
  const issues = specs.map((s, i) => ({
    id: 1000 + i + 1,
    sequenceNumber: i + 1,
    identifier: `AV-${i + 1}`,
    title: s.title,
    description: s.description ?? null,
    columnId: s.backlog ? 1 : COLUMN_OF[s.state ?? 'todo'],
    parentId: s.parent ? 1000 + s.parent : null,
    labelIds: [...(s.section ? [label(s.section)] : []), ...(s.areas ?? []).map(label)],
    priority: s.priority ?? null,
    position: (i + 1) * 1000,
    initiative: null,
    archivedAt: s.archived ? '2026-12-18T00:00:00Z' : null,
    updatedAt: `2026-12-18T00:00:${String(i % 60).padStart(2, '0')}Z`,
  }));
  return { issues, setup: { columns: COLUMNS, labels } };
}

export const AREAS = ['render', 'ui', 'world'];

/** The stored tasks of a project built from `specs`. */
export function planTasksOf(specs: TaskSpec[]): PlanTask[] {
  const { issues, setup } = planProject(specs);
  return toTasks(issues, setup, { areas: AREAS, gridCheckColumn: 'Grid check' });
}
