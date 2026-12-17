// The keyboard, from anywhere but a field or an open window: j and k move
// along a list's rows, Enter opens the row as a click on its title does (a
// work row's side panel), o opens it on GitHub, g then t, s or b goes to
// Today, Pull requests (Ship's successor) or the Board, ? opens Settings at
// the list of keys. Search (Ctrl+K or /) is web/src/Search.tsx's. One table,
// SHORTCUTS, is both what the keys do and what Settings lists. The letters
// alone can be turned off in Settings (WCAG 2.1.4): speech input and other
// tools type letters outside fields too.

import { useEffect, useState } from 'react';
import { navigate } from './route';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const SEARCH_KEY = isMac ? '⌘K' : 'Ctrl K';

/** g, then one of these, within GO_MS: where it leads. */
export const GO: Record<string, { path: string; label: string }> = {
  t: { path: '/today', label: 'Today' },
  s: { path: '/pulls', label: 'Pull requests' },
  b: { path: '/board', label: 'the Board' },
};
const GO_MS = 1500;

/** Every key the Hub answers, as Settings lists it; `letter`: off with the single-letter keys. */
export const SHORTCUTS: { keys: string[]; what: string; letter?: true }[] = [
  { keys: [SEARCH_KEY, '/'], what: 'Search, and the actions' },
  { keys: ['j', 'k'], what: 'The next or the previous row of a list', letter: true },
  { keys: ['Enter'], what: "Open the row, as a click on its title: a work row's side panel" },
  { keys: ['o'], what: 'Open the row on GitHub', letter: true },
  ...Object.entries(GO).map(([k, g]) => ({ keys: [`g ${k}`], what: `Go to ${g.label}`, letter: true as const })),
  { keys: ['?'], what: 'These keys, in Settings', letter: true },
  { keys: ['Esc'], what: 'Close a panel or a window' },
];

const LETTERS_KEY = 'hub-letter-keys';
/** Whether the single-letter keys are on (the default), in this browser. */
export function lettersOn(): boolean {
  try {
    return localStorage.getItem(LETTERS_KEY) !== 'off';
  } catch {
    return true;
  }
}
function setLetters(on: boolean) {
  try {
    if (on) localStorage.removeItem(LETTERS_KEY);
    else localStorage.setItem(LETTERS_KEY, 'off');
  } catch {
    // Storage blocked: the keys stay as they are.
  }
}

/** Inputs that take letters: a checkbox or a button doesn't, and j/k still move from it. */
const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time']);

/** Whether a key press was typed into a field, where letters are just letters. */
export const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable ||
    t.tagName === 'TEXTAREA' ||
    t.tagName === 'SELECT' ||
    (t instanceof HTMLInputElement && TEXT_INPUTS.has(t.getAttribute('type')?.toLowerCase() ?? '')));

/** A list's rows on the page: Today's next action first, the work rows, the PR lists' and Today's own PRs, visible ones only. */
const ROWS = 'main .next-action, main .row, main li.pr, main li.my-pr';
const rows = () =>
  [...document.querySelectorAll<HTMLElement>(ROWS)].filter(
    (r) => r.getClientRects().length && getComputedStyle(r).visibility !== 'hidden',
  );

/** A row's own link: its title; null for a row with none. */
const titleOf = (row: HTMLElement) =>
  row.querySelector<HTMLAnchorElement>('a.row-title, a.pr-title, a.my-pr-title, .next-action > a.button');

/** The row the focus is in, if any. */
const current = () => (document.activeElement?.closest(ROWS) as HTMLElement | null) ?? null;

/** Puts the focus on `row`: its title link, or the row itself (made focusable until it loses the focus). */
function focusRow(row: HTMLElement) {
  const link = titleOf(row);
  if (link) link.focus({ preventScroll: true });
  else {
    if (!row.hasAttribute('tabindex')) {
      row.tabIndex = -1;
      row.addEventListener('blur', () => row.removeAttribute('tabindex'), { once: true });
    }
    row.focus({ preventScroll: true });
  }
  // The rows' scroll-margin keeps it clear of the sticky header and the phone's tab bar (style.css).
  row.scrollIntoView({ block: 'nearest' });
}

/** With the focus in no row: the first row in view going down, the last going up. */
function fromView(list: HTMLElement[], down: boolean): number {
  const inView = list.map((r) => r.getBoundingClientRect()).map((b) => b.bottom > 0 && b.top < innerHeight);
  const i = down ? inView.indexOf(true) : inView.lastIndexOf(true);
  return i >= 0 ? i : down ? 0 : list.length - 1;
}

/** The keys, while the app is open. `onHelp`: Settings, at the list of keys. */
export function useKeyboard(onHelp: () => void) {
  useEffect(() => {
    let goAt = 0;
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
      if (typing(e.target) || document.querySelector('dialog[open]') || !lettersOn()) return;
      // Shift on its way to a capital or `?`: the sequence waits for the key itself.
      if (e.key === 'Shift') return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      // g, then a letter: a page. Any other key ends the wait and does what it does.
      if (goAt && Date.now() - goAt < GO_MS && GO[k]) {
        goAt = 0;
        e.preventDefault();
        navigate((GO[k] as { path: string }).path);
        return;
      }
      goAt = 0;
      if (e.repeat && k !== 'j' && k !== 'k') return;
      if (k === 'g' && e.key !== 'G') {
        e.preventDefault();
        goAt = Date.now();
        return;
      }
      if (e.key === '?') {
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
        const next =
          i < 0 ? fromView(list, k === 'j') : k === 'j' ? Math.min(i + 1, list.length - 1) : Math.max(i - 1, 0);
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
        // As the rows' links: no opener, and the Hub's address not sent along.
        window.open(href, '_blank', 'noopener,noreferrer');
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onHelp]);
}

/** The keys as Settings lists them, with the switch for the single letters. */
export function Shortcuts() {
  const [on, setOn] = useState(lettersOn);
  return (
    <section className="setting" aria-labelledby="keys-label" id="keyboard">
      <h4 id="keys-label">Keyboard</h4>
      <label className="keys-switch">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setLetters(e.target.checked);
            setOn(e.target.checked);
          }}
        />
        Single-letter keys (j, k, o, g, ?), in this browser
      </label>
      <dl className="shortcuts">
        {SHORTCUTS.map((s) => (
          <div key={s.what} className={`shortcut${s.letter && !on ? ' off' : ''}`}>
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
