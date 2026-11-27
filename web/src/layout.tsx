// Your own layout: cards hidden, moved, or folded to their title. Kept in
// this browser, so a phone and a desktop can each have theirs.

import { createContext, type ReactNode, useContext, useState } from 'react';

export interface Layout {
  order: string[];
  hidden: string[];
  collapsed: string[];
}

const KEY = 'hub-layout';

function load(): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Layout> | null;
    return { order: v?.order ?? [], hidden: v?.hidden ?? [], collapsed: v?.collapsed ?? [] };
  } catch {
    return { order: [], hidden: [], collapsed: [] };
  }
}

/** The cards in their saved order: new cards (not in the saved order) keep their default place. */
export function arrange(ids: string[], order: string[]): string[] {
  const known = order.filter((id) => ids.includes(id));
  const out = [...known];
  ids.forEach((id, i) => {
    if (out.includes(id)) return;
    // After the default card before it, or first.
    const before = ids
      .slice(0, i)
      .reverse()
      .find((x) => out.includes(x));
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, id);
  });
  return out;
}

export function useLayout(ids: string[]) {
  const [layout, setLayout] = useState<Layout>(load);
  const save = (next: Layout) => {
    setLayout(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // storage blocked: kept until the page closes
    }
  };
  const order = arrange(ids, layout.order);
  const visible = order.filter((id) => !layout.hidden.includes(id));
  return {
    visible,
    hidden: order.filter((id) => layout.hidden.includes(id)),
    collapsed: (id: string) => layout.collapsed.includes(id),
    toggle: (id: string) =>
      save({
        ...layout,
        collapsed: layout.collapsed.includes(id) ? layout.collapsed.filter((x) => x !== id) : [...layout.collapsed, id],
      }),
    /** Moves a card one place among the visible ones. */
    move: (id: string, by: -1 | 1) => {
      const i = visible.indexOf(id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= visible.length) return;
      const target = visible[j] as string;
      const next = [...order];
      next.splice(next.indexOf(id), 1);
      next.splice(next.indexOf(target) + (by > 0 ? 1 : 0), 0, id);
      save({ ...layout, order: next });
    },
    hide: (id: string) => save({ ...layout, order, hidden: [...layout.hidden, id] }),
    show: (id: string) => save({ ...layout, hidden: layout.hidden.filter((x) => x !== id) }),
    /** Shown and unfolded in one change (two saves in a row would keep only the second). */
    reveal: (id: string) =>
      save({
        ...layout,
        hidden: layout.hidden.filter((x) => x !== id),
        collapsed: layout.collapsed.filter((x) => x !== id),
      }),
    reset: () => save({ order: [], hidden: [], collapsed: [] }),
  };
}

export interface CardSlot {
  id: string;
  editing: boolean;
  collapsed: boolean;
  first: boolean;
  last: boolean;
  toggle: () => void;
  move: (by: -1 | 1) => void;
  hide: () => void;
}

export const CardSlotContext = createContext<CardSlot | null>(null);

export function useCardSlot() {
  return useContext(CardSlotContext);
}

export function CardSlotProvider({ slot, children }: { slot: CardSlot; children: ReactNode }) {
  return <CardSlotContext.Provider value={slot}>{children}</CardSlotContext.Provider>;
}
