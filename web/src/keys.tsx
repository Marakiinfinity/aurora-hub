// The keyboard, from anywhere but a field or an open window: j and k move
// along a list's rows, Enter opens the row (its side panel, as a click
// does), o opens it on GitHub, g then t, s or b goes to Today, Pull requests
// (Ship's successor) or the Board, ? opens Settings at the list of keys.
// Search (Ctrl+K or /) is web/src/Search.tsx's. One table, SHORTCUTS, is
// both what the keys do and what Settings lists.

import { useEffect } from 'react';
import { navigate } from './route';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** g, then one of these, within GO_MS: where it leads. */
export const GO: Record<string, { path: string; label: string }> = {
  t: { path: '/today', label: 'Today' },
  s: { path: '/pulls', label: 'Pull requests' },
  b: { path: '/board', label: 'the Board' },
};
const GO_MS = 1500;

/** Every key the Hub answers, as Settings lists it. */
export const SHORTCUTS: { keys: string[]; what: string }[] = [
  { keys: [isMac ? '⌘K' : 'Ctrl K', '/'], what: 'Search, and the actions' },
  { keys: ['j', 'k'], what: 'The next or the previous row of a list' },
  { keys: ['Enter'], what: 'Open the row: its side panel' },
  { keys: ['o'], what: 'Open the row on GitHub' },
  ...Object.entries(GO).map(([k, g]) => ({ keys: [`g ${k}`], what: `Go to ${g.label}` })),
  { keys: ['?'], what: 'These keys, in Settings' },
  { keys: ['Esc'], what: 'Close a panel or a window' },
];

/** Whether a key press was typed into a field, where letters are just letters. */
export const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** A list's rows on the page: the work rows and the PR lists', visible ones only. */
const ROWS = 'main .row, main li.pr';
const rows = () =>
  [...document.querySelectorAll<HTMLElement>(ROWS)].filter((r) => r.offsetParent !== null || r.getClientRects().length);

/** A row's own link: its title, which opens the side panel; null for a row with none. */
const titleOf = (row: HTMLElement) => row.querySelector<HTMLAnchorElement>('a.row-title, a.pr-title');

/** The row the focus is in, if any. */
const current = () => (document.activeElement?.closest(ROWS) as HTMLElement | null) ?? null;

/** Puts the focus on `row`: its title link, or the row itself. */
function focusRow(row: HTMLElement) {
  const link = titleOf(row);
  const target = link ?? row;
  if (!link && !row.hasAttribute('tabindex')) row.tabIndex = -1;
  target.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest' });
}

/** The keys, while the app is open. `onHelp`: Settings, at the list of keys. */
export function useKeyboard(onHelp: () => void) {
  useEffect(() => {
    let goAt = 0;
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (typing(e.target) || document.querySelector('dialog[open]')) return;
      const k = e.key;
      // g, then a letter: a page.
      if (goAt && Date.now() - goAt < GO_MS) {
        goAt = 0;
        const go = GO[k.toLowerCase()];
        if (go) {
          e.preventDefault();
          navigate(go.path);
        }
        return;
      }
      goAt = 0;
      if (k === 'g') {
        goAt = Date.now();
        return;
      }
      if (k === '?') {
        e.preventDefault();
        onHelp();
        return;
      }
      if (k === 'j' || k === 'k') {
        const list = rows();
        if (!list.length) return;
        e.preventDefault();
        const at = current();
        const i = at ? list.indexOf(at) : -1;
        const next = k === 'j' ? (i < 0 ? 0 : Math.min(i + 1, list.length - 1)) : i < 0 ? 0 : Math.max(i - 1, 0);
        focusRow(list[next] as HTMLElement);
        return;
      }
      if (k === 'o') {
        const at = current();
        if (!at) return;
        // Its title when that is GitHub's address, else the first GitHub link on it.
        const title = titleOf(at);
        const href =
          title && /^https:\/\/github\.com\//.test(title.href)
            ? title.href
            : at.querySelector<HTMLAnchorElement>('a[href^="https://github.com/"]')?.href;
        if (!href) return;
        e.preventDefault();
        window.open(href, '_blank', 'noopener');
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onHelp]);
}

/** The keys as Settings lists them. */
export function Shortcuts() {
  return (
    <section className="setting" aria-labelledby="keys-label" id="keyboard">
      <h3 id="keys-label">Keyboard</h3>
      <dl className="shortcuts">
        {SHORTCUTS.map((s) => (
          <div key={s.what} className="shortcut">
            <dt>
              {s.keys.map((k, i) => (
                <span key={k}>
                  {i ? ' or ' : ''}
                  <kbd>{k}</kbd>
                </span>
              ))}
            </dt>
            <dd>{s.what}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">Not while typing in a field, nor over a window.</p>
    </section>
  );
}
