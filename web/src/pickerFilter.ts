// What Picker.tsx offers for what is typed: a pure rule, so the unit tests read it without React.

export type PickerOption = {
  /** What onPick gets. */
  value: string;
  /** The name shown, and searched. */
  label: string;
  /** Shown before the name and searched with it: an epic's #number. */
  prefix?: string;
};

/** The choices that match every word typed: the name in full, then those whose number or name starts with it. */
export function filterOptions(options: PickerOption[], query: string): PickerOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  const words = q.split(/\s+/);
  const text = (o: PickerOption) => `${o.prefix ?? ''} ${o.label}`.toLowerCase();
  const bare = q.replace(/^#/, '');
  // The name typed in full first, so Enter on it never takes a longer one.
  const rank = (o: PickerOption) => {
    const name = o.label.toLowerCase();
    if (name === q) return 0;
    if (o.prefix?.toLowerCase().replace(/^#/, '').startsWith(bare)) return 1;
    return name.startsWith(q) ? 2 : 3;
  };
  return options
    .filter((o) => words.every((w) => text(o).includes(w)))
    .map((o, i) => ({ o, i, r: rank(o) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ o }) => o);
}

/**
 * What a free picker offers beyond its choices for what is typed: the name itself, to add as it is, unless a
 * choice has it already (then that choice is the one to pick) or it is among `taken`, the names already added,
 * which the callers leave out of the choices: then it is said so, and nothing can be picked for it.
 */
export function typedExtra(
  options: PickerOption[],
  query: string,
  taken: readonly string[] = [],
): { add: PickerOption } | { taken: string } | null {
  const typed = query.trim();
  if (!typed) return null;
  const same = (name: string) => name.toLowerCase() === typed.toLowerCase();
  if (options.some((o) => same(o.label))) return null;
  const had = taken.find(same);
  return had !== undefined ? { taken: had } : { add: { value: typed, label: typed } };
}
