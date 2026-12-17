// One filter bar for the list pages (Pull requests, People, Builds, Board,
// Tasks): the page's search, its views (each with a count), its sort, and
// the views you saved. All of it is in the
// address (web/src/route.ts setParams), so a filtered list can be shared,
// kept as a link, and gone back to; a saved view is that address under a
// name, kept in this browser for this page.

import { IconBookmark, IconFilter, IconHelpCircle, IconX } from '@tabler/icons-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { setParams, usePath, useSearchString, VIEW_APPLIED } from './route';

export interface BarView {
  id: string;
  label: string;
  /** What it holds, when the label is short (a task marker). */
  title?: string;
  /** Shown after the label; none for the view of everything. */
  count?: number;
}

export interface SavedView {
  name: string;
  /** The page's address parameters, as `?a=b&c=d`. */
  search: string;
}

const storeKey = (path: string) => `hub-views:${path}`;

function readSaved(path: string): SavedView[] {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(path)) ?? '[]') as unknown;
    return Array.isArray(v)
      ? v.filter((x): x is SavedView => typeof x?.name === 'string' && typeof x?.search === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeSaved(path: string, views: SavedView[]) {
  try {
    if (views.length) localStorage.setItem(storeKey(path), JSON.stringify(views));
    else localStorage.removeItem(storeKey(path));
  } catch {
    // Storage blocked: the saved views last until the page closes.
  }
}

/** The page's address parameters in one order, to tell a saved view's from the current. */
const normal = (search: string) => {
  const p = new URLSearchParams(search);
  p.sort();
  // An empty parameter is no parameter: `?f=` is no filter.
  for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
  return p.toString();
};

/** The views saved for the page at `path`, and what changes them. */
export function useSavedViews(path: string) {
  const [saved, setSaved] = useState(() => readSaved(path));
  useEffect(() => setSaved(readSaved(path)), [path]);
  // Another tab saved or removed one.
  useEffect(() => {
    const again = (e: StorageEvent) => {
      if (e.key === storeKey(path)) setSaved(readSaved(path));
    };
    addEventListener('storage', again);
    return () => removeEventListener('storage', again);
  }, [path]);
  const save = (name: string, search: string) => {
    const next = [...saved.filter((v) => v.name !== name), { name, search: normal(search) }];
    writeSaved(path, next);
    setSaved(next);
  };
  const remove = (name: string) => {
    const next = saved.filter((v) => v.name !== name);
    writeSaved(path, next);
    setSaved(next);
  };
  return { saved, save, remove };
}

export function FilterBar({
  label,
  text,
  onText,
  placeholder,
  views,
  viewsLabel = 'Views',
  view,
  onView,
  sort,
  note,
  help,
  results,
  children,
}: {
  /** What the bar narrows, for its landmark: "Filter the PRs". */
  label: string;
  /** The search field's text, as typed, and where it goes. */
  text: string;
  onText: (v: string) => void;
  placeholder: string;
  views?: BarView[];
  /** The views' group name, read by a screen reader: "Board list", "Task state". */
  viewsLabel?: string;
  view?: string;
  onView?: (id: string) => void;
  /** The sort's control, when the list has one. */
  sort?: ReactNode;
  /** Under the field: what the filter left out, or what it didn't use. */
  note?: ReactNode;
  /** The filter's words, opened by the field's ?: its syntax in a line. */
  help?: ReactNode;
  /** How many the list shows now ("5 PRs"), said to screen readers as it changes. */
  results?: string;
  /** Controls of the page's own between the field and the sort (Mine, a section). */
  children?: ReactNode;
}) {
  const path = usePath();
  const search = useSearchString();
  const { saved, save, remove } = useSavedViews(path);
  const [naming, setNaming] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  // Where the focus goes once the name is given or given up: the new chip, or Save this view again.
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusAfter == null) return;
    const el =
      bar.current?.querySelector<HTMLElement>(`[data-view-name="${CSS.escape(focusAfter)}"]`) ??
      bar.current?.querySelector<HTMLElement>('.save-view-open');
    el?.focus();
    setFocusAfter(null);
  }, [focusAfter]);
  const current = normal(search);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = naming?.trim();
    if (name) save(name, search);
    setNaming(null);
    setFocusAfter(name ?? '');
  };
  return (
    <section className="filter-bar" aria-label={label} ref={bar}>
      <div className="filter-row">
        <div className="search">
          <IconFilter size={15} aria-hidden />
          <input
            type="search"
            // Its name is what it narrows, not its placeholder's syntax.
            aria-label={label}
            placeholder={placeholder}
            value={text}
            onChange={(e) => onText(e.target.value)}
          />
          {help ? (
            <button
              type="button"
              className="icon-button bare"
              aria-label="How to filter"
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen(!helpOpen)}
            >
              <IconHelpCircle size={15} />
            </button>
          ) : null}
        </div>
        {children}
        <span className="spacer" />
        {sort}
      </div>
      {views?.length || saved.length || current ? (
        <div className="filter-row">
          {views?.length ? (
            <fieldset className="chips">
              <legend className="visually-hidden">{viewsLabel}</legend>
              {views.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  // An empty one stays reachable, quieter.
                  className={`chip${v.count === 0 ? ' chip-empty' : ''}`}
                  aria-pressed={view === v.id}
                  title={v.title}
                  onClick={() => onView?.(v.id)}
                >
                  {v.label}
                  {v.count != null ? (
                    <span className="chip-count">
                      <span className="visually-hidden">, </span>
                      {v.count}
                    </span>
                  ) : null}
                </button>
              ))}
            </fieldset>
          ) : null}
          {/* On a phone the views are a menu: chips would push the list half a screen down. */}
          {views?.length ? (
            <select
              className="chips-menu"
              aria-label={viewsLabel}
              value={view}
              onChange={(e) => onView?.(e.target.value)}
            >
              {views.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                  {v.count != null ? ` (${v.count})` : ''}
                </option>
              ))}
            </select>
          ) : null}
          {saved.length ? (
            <fieldset className="chips saved-views">
              <legend className="visually-hidden">Saved views</legend>
              {saved.map((v) => (
                <span key={v.name} className="chip saved" data-on={normal(v.search) === current || undefined}>
                  <button
                    type="button"
                    className="chip-name"
                    data-view-name={v.name}
                    aria-pressed={normal(v.search) === current}
                    title={`?${v.search}`}
                    onClick={() => applySaved(v.search)}
                  >
                    <IconBookmark size={13} aria-hidden />
                    {v.name}
                  </button>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={`Remove the saved view ${v.name}`}
                    title="Remove this saved view"
                    onClick={() => remove(v.name)}
                  >
                    <IconX size={12} />
                  </button>
                </span>
              ))}
            </fieldset>
          ) : null}
          <span className="spacer" />
          {naming == null ? (
            current && !saved.some((v) => normal(v.search) === current) ? (
              <button type="button" className="button small save-view-open" onClick={() => setNaming('')}>
                <IconBookmark size={14} aria-hidden />
                {/* On a phone the bookmark alone: its words for screen readers only. */}
                <span className="save-view-word">Save this view</span>
              </button>
            ) : null
          ) : (
            <form className="save-view" onSubmit={submit}>
              <input
                // biome-ignore lint/a11y/noAutofocus: opened to be typed into.
                autoFocus
                className="field"
                aria-label="The saved view's name"
                placeholder="Name it"
                maxLength={40}
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setNaming(null);
                    setFocusAfter('');
                  }
                }}
              />
              <button type="submit" className="button small" disabled={!naming.trim()}>
                Save
              </button>
            </form>
          )}
        </div>
      ) : null}
      {helpOpen && help ? <p className="hint filter-help">{help}</p> : null}
      {note ? <p className="muted filter-note">{note}</p> : null}
      {results != null ? (
        <p className="visually-hidden" role="status">
          {results}
        </p>
      ) : null}
    </section>
  );
}

/** A filtered list with nothing left: says so, and the way out. */
export function FilterEmpty({ text, onClear }: { text: string; onClear: () => void }) {
  return (
    <p className="empty filter-empty">
      Nothing matches “{text.trim()}”.{' '}
      <button type="button" className="link-button" onClick={onClear}>
        Clear the filter
      </button>
    </p>
  );
}

/** A saved view: this page's parameters as saved, every other one of them taken out (`f` included). */
function applySaved(search: string) {
  const want = new URLSearchParams(search);
  const now = new URLSearchParams(location.search);
  const changes: Record<string, string | null> = {};
  for (const k of new Set([...want.keys(), ...now.keys()])) changes[k] = want.get(k);
  setParams(changes);
  dispatchEvent(new Event(VIEW_APPLIED));
}
