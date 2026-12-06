// The role selector's Today (web/src/roleView.ts): with one role picked, its
// items alone, counted again; Act now counted by role for the buttons.

import { describe, expect, it } from 'vitest';
import type { WorkItem } from '../../src/widgets/my-work.js';
import type { TodayModel } from '../../src/widgets/today.js';
import type { NavRole } from '../../web/src/nav.js';
import { actBy, countsIn, todayIn as todayWith } from '../../web/src/roleView.js';

/** A dev, QA and planner: every role offered. */
const HATS: NavRole[] = ['planner', 'dev', 'qa'];
const todayIn = (m: TodayModel, v: Parameters<typeof todayWith>[1]) => todayWith(m, v, HATS);

const item = (key: string, role: WorkItem['role']) => ({ key, role }) as WorkItem;

const model = {
  login: 'alice',
  planner: true,
  maintainer: false,
  roles: ['dev', 'qa', 'planner'],
  focus: { team: null, areas: false },
  mainRed: null,
  groups: [
    {
      id: 'act',
      label: 'Act now',
      folded: false,
      items: [item('pr-1', 'dev'), item('triage-2', 'planner'), item('issue-3', 'qa'), item('pr-4', 'dev')],
    },
    { id: 'next', label: 'Up next', folded: false, items: [item('issue-5', 'dev')] },
    { id: 'flight', label: 'In flight', folded: true, items: [item('issue-6', 'dev')] },
    { id: 'others', label: 'Waiting on others', folded: true, items: [item('issue-7', 'qa')] },
  ],
  count: 4,
  parked: 3,
  limited: 1,
  tagRoles: true,
  parkedBy: { dev: { parked: 2, limited: 1 }, planner: { parked: 1, limited: 0 } },
} satisfies TodayModel;

const keys = (m: TodayModel) => Object.fromEntries(m.groups.map((g) => [g.id, g.items.map((i) => i.key)]));

describe('Today with one role picked', () => {
  it('All: the whole of it, untouched', () => {
    expect(todayIn(model, 'all')).toBe(model);
  });

  it("a dev's: their items alone, counted again, Parked theirs, no role tags", () => {
    const dev = todayIn(model, 'dev');
    expect(keys(dev)).toEqual({ act: ['pr-1', 'pr-4'], next: ['issue-5'], flight: ['issue-6'] });
    expect(dev).toMatchObject({ count: 2, parked: 2, limited: 1, tagRoles: false });
  });

  it("a maintainer's moves: in the Maintainer view, not the Dev one", () => {
    const hats: NavRole[] = ['dev', 'maintainer'];
    const m = {
      ...model,
      maintainer: true,
      groups: [
        { id: 'act', label: 'Act now', folded: false, items: [item('pr-1', 'dev'), item('pr-8', 'maintainer')] },
      ],
    } satisfies TodayModel;
    expect(keys(todayWith(m, 'maintainer', hats))).toEqual({ act: ['pr-8'] });
    expect(keys(todayWith(m, 'dev', hats))).toEqual({ act: ['pr-1'] });
    expect(actBy(m, hats)).toEqual({ dev: 1, maintainer: 1 });
  });

  it('a folded stage left empty is dropped; Act now and Up next stay, even empty', () => {
    expect(keys(todayIn(model, 'planner'))).toEqual({ act: ['triage-2'], next: [] });
    expect(keys(todayIn(model, 'qa'))).toEqual({ act: ['issue-3'], next: [], others: ['issue-7'] });
  });

  it('a role with nothing parked: none; a model built before parkedBy keeps the whole of Parked', () => {
    expect(todayIn(model, 'qa')).toMatchObject({ parked: 0, limited: 0 });
    const { parkedBy: _, ...older } = model;
    expect(todayIn(older, 'qa')).toMatchObject({ parked: 3, limited: 1 });
  });

  it('counts Act now by role, for the buttons, and the stages for Pulse', () => {
    expect(actBy(model, HATS)).toEqual({ dev: 2, planner: 1, qa: 1 });
    expect(actBy(undefined, HATS)).toEqual({});
    expect(countsIn(todayIn(model, 'dev'))).toEqual({ act: 2, next: 1, flight: 1 });
  });

  it("an item of a role not offered (a planner's test, off the QA team) goes to the Dev view, tagged", () => {
    const hats: NavRole[] = ['planner', 'dev'];
    const dev = todayWith(model, 'dev', hats);
    expect(keys(dev)).toEqual({
      act: ['pr-1', 'issue-3', 'pr-4'],
      next: ['issue-5'],
      flight: ['issue-6'],
      others: ['issue-7'],
    });
    expect(dev.tagRoles).toBe(true);
    expect(actBy(model, hats)).toEqual({ dev: 3, planner: 1 });
    // A planner and a QA, no dev: their first.
    expect(actBy(model, ['planner', 'qa'])).toEqual({ planner: 3, qa: 1 });
  });
});
