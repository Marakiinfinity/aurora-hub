// How "Your epics" (web/src/MyEpics.tsx) sorts its rows into sections. Epics
// sharing a title's prefix ("1.0 Crashes: …") sit together under it, once,
// their names read without it; the other epics follow under "Other epics".
// The families come most to take first, the other epics last; inside each,
// the list keeps its order, most to take first (src/widgets/my-epics.ts).
// Without a prefix two epics share, the card is one list with no heading.
// Pure, for the card and the tests.

/** A title's prefix before ": ", and the rest; no prefix without one. */
export const splitTitle = (title: string): { group: string | null; name: string } => {
  const at = title.indexOf(': ');
  return at > 0 ? { group: title.slice(0, at), name: title.slice(at + 2) } : { group: null, name: title };
};

type Counted = { title: string; toTake: number };
/** A family (`group` its prefix) or the other epics (`group` null), with what they have left to take together. */
export type EpicSection<E> = { group: string | null; items: { epic: E; name: string }[]; toTake: number };

export function sectionsOf<E extends Counted>(epics: E[]): EpicSection<E>[] {
  const count = new Map<string, number>();
  for (const e of epics) {
    const g = splitTitle(e.title).group;
    if (g) count.set(g, (count.get(g) ?? 0) + 1);
  }
  const families = new Map<string, EpicSection<E>>();
  const other: EpicSection<E> = { group: null, items: [], toTake: 0 };
  for (const epic of epics) {
    const { group, name } = splitTitle(epic.title);
    const shared = group && (count.get(group) ?? 0) > 1 ? group : null;
    const s = shared ? (families.get(shared) ?? { group: shared, items: [], toTake: 0 }) : other;
    if (shared) families.set(shared, s);
    s.items.push({ epic, name: shared ? name : epic.title });
    s.toTake += epic.toTake;
  }
  // A stable sort: families with as much to take keep the order their first epic came in.
  const out = [...families.values()].sort((a, b) => b.toTake - a.toTake);
  return other.items.length ? [...out, other] : out;
}
