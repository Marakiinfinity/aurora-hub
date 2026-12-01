// The role selector (the buttons under the logo): someone with several roles
// picks the one the views show, or All. Kept per browser, as the theme is.
// It narrows what the web app draws, never what the server sends: the
// sidebar and the homes follow the role picked (web/src/nav.ts viewRoles),
// Today and Pulse its items (todayIn below). The Act now count on the tab's
// title and the app's icon stays the whole of it: a role not picked still
// counts, on its button.

import { createContext, useContext, useSyncExternalStore } from 'react';
import type { NavRole, RoleView } from './nav.js';
import type { TodayModel } from './types.js';

const KEY = 'hub-role-view';
const EVENT = 'hub-role-view';

/** The role picked in this browser, as stored: checked against the roles held by roleViewOf. */
export function savedRoleView(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return memory;
  }
}

/** Storage blocked: the choice lasts until the page closes. */
let memory: string | null = null;

export function saveRoleView(view: RoleView) {
  try {
    if (view === 'all') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, view);
  } catch {
    memory = view === 'all' ? null : view;
  }
  dispatchEvent(new Event(EVENT));
}

function subscribe(change: () => void) {
  // Another tab of the Hub picking a role changes this one too.
  addEventListener(EVENT, change);
  addEventListener('storage', change);
  return () => {
    removeEventListener(EVENT, change);
    removeEventListener('storage', change);
  };
}

/** The role picked, as stored, kept current. */
export const useSavedRoleView = () => useSyncExternalStore(subscribe, savedRoleView, () => null);

/** The role the views show, and the roles offered, for the pages that narrow their items (Today, Pulse). */
export const RoleViewContext = createContext<{ view: RoleView; hats: readonly NavRole[] }>({ view: 'all', hats: [] });
export const useRoleView = () => useContext(RoleViewContext);

/**
 * Which view an item of `role` shows in: its own, or, for a role the
 * selector doesn't offer them (an issue to test given to a dev planner who
 * isn't on the QA team), the Dev view, else their first.
 */
export function viewOfRole(role: NavRole, hats: readonly NavRole[]): NavRole | undefined {
  return hats.includes(role) ? role : hats.includes('dev') ? 'dev' : hats[0];
}

/** Act now's count of each view, as Today shows it with that role picked. */
export function actBy(
  model: Pick<TodayModel, 'groups'> | undefined,
  hats: readonly NavRole[],
): Partial<Record<NavRole, number>> {
  const out: Partial<Record<NavRole, number>> = {};
  for (const i of model?.groups.find((g) => g.id === 'act')?.items ?? []) {
    const v = viewOfRole(i.role, hats);
    if (v) out[v] = (out[v] ?? 0) + 1;
  }
  return out;
}

/**
 * Today with one role picked: its items alone, the stages counted again (a
 * folded stage left empty is dropped, as the server drops it), Parked that
 * role's; role tags only when an item of another role came along (viewOfRole).
 */
export function todayIn(model: TodayModel, view: RoleView, hats: readonly NavRole[]): TodayModel {
  if (view === 'all') return model;
  const mine = (role: NavRole) => viewOfRole(role, hats) === view;
  const groups = model.groups
    .map((g) => ({ ...g, items: g.items.filter((i) => mine(i.role)) }))
    .filter((g) => !g.folded || g.items.length);
  // A model built before parkedBy: the whole of Parked, as before.
  const parked = { parked: 0, limited: 0 };
  for (const [role, n] of Object.entries(model.parkedBy ?? { [view]: model }) as [NavRole, typeof parked][])
    if (mine(role)) {
      parked.parked += n.parked;
      parked.limited += n.limited;
    }
  return {
    ...model,
    groups,
    count: groups.find((g) => g.id === 'act')?.items.length ?? 0,
    parked: parked.parked,
    limited: parked.limited,
    tagRoles: groups.some((g) => g.items.some((i) => i.role !== view)),
  };
}

/** Today's stages counted, as the You tile of Pulse says them. */
export function countsIn(model: Pick<TodayModel, 'groups'>): { act: number; next: number; flight: number } {
  const n = (id: string) => model.groups.find((g) => g.id === id)?.items.length ?? 0;
  return { act: n('act'), next: n('next'), flight: n('flight') };
}
