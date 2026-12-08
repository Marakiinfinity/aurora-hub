/**
 * A text box that picks from a list: every choice shows as soon as it has the focus, typing filters them (a
 * number or any words of the name), and a click or Enter picks one at once. The list is as wide as the box,
 * so a long name can never push the box, or what follows it, out of a narrow sheet. With `free`, what is typed
 * can be picked too, though no choice has it (a label nothing carries yet).
 */
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { filterOptions, type PickerOption, typedExtra } from './pickerFilter';

export type { PickerOption };

export function Picker({
  label,
  placeholder = label,
  options,
  onPick,
  free = false,
  maxLength,
  none = 'Nothing to pick',
  taken = [],
}: {
  /** The box's name, and its placeholder unless one is given: "Add an epic". */
  label: string;
  placeholder?: string;
  options: PickerOption[];
  onPick: (value: string) => void;
  /** What is typed can be picked as it is. */
  free?: boolean;
  maxLength?: number;
  /** Said in the list when there is no choice at all. */
  none?: string;
  /** With `free`, the names already added, left out of `options`: typed again, they are said so, not offered. */
  taken?: readonly string[];
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = filterOptions(options, query);
  // A typed name no choice has exactly: offered last, so Enter on a partial name still takes the first match.
  const more = free ? typedExtra(options, query, taken) : null;
  const extra = more && 'add' in more ? more.add : null;
  const all: PickerOption[] = extra ? [...shown, extra] : shown;
  const cur = Math.min(active, all.length - 1);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, cur]);

  const pick = (o: PickerOption) => {
    onPick(o.value);
    setQuery('');
    setActive(0);
    setOpen(false);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      const by = e.key === 'ArrowDown' ? 1 : -1;
      setActive((cur + by + all.length) % Math.max(all.length, 1));
    } else if (e.key === 'Enter') {
      // Never the form's submit: Enter picks, or does nothing.
      e.preventDefault();
      const o = all[cur];
      if (open && o) pick(o);
      else setOpen(true);
    } else if (e.key === 'Escape' && open) {
      // Closes the list only, not the sheet or dialog it sits in.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <span className="picker">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && all[cur] ? `${id}-${cur}` : undefined}
        placeholder={placeholder}
        maxLength={maxLength}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={keys}
      />
      {open ? (
        <div ref={list} id={`${id}-list`} className="picker-list" role="listbox" aria-label={label}>
          {all.map((o, i) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the box's arrows and Enter pick, as in any combobox.
            <div
              key={o === extra ? `extra-${o.value}` : o.value}
              id={`${id}-${i}`}
              data-i={i}
              role="option"
              aria-selected={i === cur}
              // Reached with the arrows from the box, which keeps the focus, not with Tab.
              tabIndex={-1}
              className={`picker-option${i === cur ? ' active' : ''}`}
              title={o.prefix ? `${o.prefix} ${o.label}` : o.label}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== cur && setActive(i)}
              onClick={() => pick(o)}
            >
              {/* The space keeps "#903 1.0 HUDs" one name for screen readers; the flex gap lays them out. */}
              {o.prefix ? (
                <>
                  <span className="picker-prefix">{o.prefix}</span>{' '}
                </>
              ) : null}
              <span className="picker-label">{o === extra ? `Add “${o.label}”` : o.label}</span>
              {o === extra ? <span className="picker-note">not on anything yet</span> : null}
            </div>
          ))}
          {more && 'taken' in more ? (
            <div className="picker-empty">“{more.taken}” is already added</div>
          ) : !all.length ? (
            <div className="picker-empty">{options.length ? 'No match' : none}</div>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
