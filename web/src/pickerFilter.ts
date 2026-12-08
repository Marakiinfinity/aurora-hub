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
