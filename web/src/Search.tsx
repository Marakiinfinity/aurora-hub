// Search everything, from anywhere: Ctrl+K (⌘K on a Mac) or `/`. PRs,
// issues, milestones and TASKS.md lines come from GET /api/search; the cards
// are matched here. Arrows move, Enter opens, Ctrl+Enter opens in a new tab.

import {
  IconChecklist,
  IconCircleDot,
  IconFlag,
  IconGitPullRequest,
  IconLayoutGrid,
  IconSearch,
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { navigate, prPath, signIn } from './route';
import { Since } from './time';
import type { SearchAnswer } from './types';

export interface SearchCard {
  id: string;
  title: string;
  hidden: boolean;
}

interface Hit {
  key: string;
  group: string;
  icon: ReactNode;
  number?: number;
  title: string;
  meta: ReactNode;
  /** A Hub page, or a page on GitHub (opened in a new tab). */
  href: string;
  external: boolean;
  /** Instead of following href: a card is shown in place. */
  run?: () => void;
  /** From the last answer while the next is on its way: shown, but Enter waits. */
  stale?: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const SEARCH_KEY = isMac ? '⌘K' : 'Ctrl K';

/** Whether a key press was typed into a field, where `/` is just a slash. */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/** The search box and the key that opens it; `onCard` brings a card into view. */
export function Search({ cards, onCard }: { cards: SearchCard[]; onCard: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  // Focus goes back where it was once the box closes.
  const opener = useRef<HTMLElement | null>(null);
  const show = useCallback(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }, []);
  const close = () => {
    setOpen(false);
    if (opener.current?.isConnected) opener.current.focus();
  };
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      const k = e.key.toLowerCase();
      // Not over another window (the PR panel, Settings): a PR picked here
      // would open its page under it.
      if (document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === 'k') {
        e.preventDefault();
        show();
      } else if (k === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target)) {
        e.preventDefault();
        show();
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [show]);
  return (
    <>
      <button
        type="button"
        className="search-button"
        title="Search PRs, issues, milestones, tasks and cards"
        onClick={show}
      >
        <IconSearch size={16} />
        <span className="search-label">Search</span>
        <kbd>{SEARCH_KEY}</kbd>
      </button>
      {open ? <SearchDialog cards={cards} onCard={onCard} onClose={close} /> : null}
    </>
  );
}

function SearchDialog({
  cards,
  onCard,
  onClose,
}: {
  cards: SearchCard[];
  onCard: (id: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  const [at, setAt] = useState(0);
  const [pending, setPending] = useState<{ newTab: boolean } | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  // A request once typing pauses, not one per key.
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isFetching, isPlaceholderData } = useQuery({
    queryKey: ['search', asked],
    enabled: asked !== '',
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const r = await fetch(`/api/search?q=${encodeURIComponent(asked)}`, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as SearchAnswer;
    },
  });

  // The answer is for an earlier query (typing, or the next one on its way).
  const stale = asked !== q.trim() || isPlaceholderData;
  const hits = ((): Hit[] => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out: Hit[] = cards
      .filter((c) => words.every((w) => c.title.toLowerCase().includes(w)))
      .map((c) => ({
        key: `card-${c.id}`,
        group: 'Cards',
        icon: <IconLayoutGrid size={16} />,
        title: c.title,
        meta: c.hidden ? 'hidden: shows it again' : 'on the dashboard',
        href: '/',
        external: false,
        run: () => onCard(c.id),
      }));
    if (!words.length || !data) return out;
    for (const p of data.prs)
      out.push({
        key: `pr-${p.number}`,
        group: 'Pull requests',
        icon: <IconGitPullRequest size={16} className={`state-${p.state}`} />,
        number: p.number,
        title: p.title,
        meta: (
          <>
            {p.author ?? 'ghost'} · {p.draft && p.state === 'open' ? 'draft' : p.state} · <Since at={p.updatedAt} />
          </>
        ),
        href: prPath(p.number),
        external: false,
        stale,
      });
    for (const i of data.issues)
      out.push({
        key: `issue-${i.number}`,
        group: 'Issues',
        icon: <IconCircleDot size={16} className={`state-${i.state}`} />,
        number: i.number,
        title: i.title,
        meta: [i.type, i.state === 'open' ? i.status : 'closed', i.assignees.join(', ')].filter(Boolean).join(' · '),
        href: i.url,
        external: true,
        stale,
      });
    for (const m of data.milestones)
      out.push({
        key: `milestone-${m.number}`,
        group: 'Milestones',
        icon: <IconFlag size={16} />,
        title: m.title,
        meta: `${m.state} · ${m.closed} closed · ${m.open} open`,
        href: m.url,
        external: true,
        stale,
      });
    for (const t of data.tasks)
      out.push({
        key: `task-${t.line}`,
        group: 'Tasks',
        icon: <IconChecklist size={16} />,
        title: `${t.marker} ${t.text}`,
        meta: `${t.section} · line ${t.line}`,
        href: t.url,
        external: true,
        stale,
      });
    return out;
  })();

  // Fewer results than before: the last one stays chosen.
  const cur = Math.min(at, hits.length - 1);

  const go = (h: Hit, newTab: boolean) => {
    if (h.run) h.run();
    else if (h.external || newTab) window.open(h.href, '_blank', 'noopener');
    else navigate(h.href);
    onClose();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = hits.length;
      if (!n) return;
      const next = (Math.max(cur, 0) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      setAt(next);
      document.getElementById(`hit-${hits[next]?.key}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Escape') {
      // A search field would only clear its text on the first Escape.
      e.preventDefault();
      onClose();
    } else if (e.key === 'Enter') {
      const h = hits[cur];
      if (!h) return;
      e.preventDefault();
      // `4732` typed and Enter pressed at once: the answer for it, not the last one.
      if (h.stale) setPending({ newTab: e.ctrlKey || e.metaKey });
      else go(h, e.ctrlKey || e.metaKey);
    }
  };
  // An Enter that waited for the answer.
  useEffect(() => {
    if (!pending || stale) return;
    setPending(null);
    const h = hits[Math.max(cur, 0)];
    if (h) go(h, pending.newTab);
  });

  // In their kinds, each hit keeping its place in the arrow-key order.
  const groups: [string, { hit: Hit; i: number }[]][] = [];
  hits.forEach((hit, i) => {
    const last = groups.at(-1);
    if (last?.[0] === hit.group) last[1].push({ hit, i });
    else groups.push([hit.group, [{ hit, i }]]);
  });
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively; this is the backdrop click.
    <dialog
      ref={ref}
      className="dialog search-dialog"
      aria-label="Search"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="search-field">
        <IconSearch size={18} />
        <input
          autoFocus
          type="search"
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls="search-results"
          aria-activedescendant={hits[cur] ? `hit-${hits[cur].key}` : undefined}
          placeholder="A PR or issue number, words, a person, a label, a branch…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            // A new query starts at the top.
            setAt(0);
          }}
          onKeyDown={keys}
        />
        {isFetching ? <span className="muted">…</span> : null}
      </div>
      <div id="search-results" className="search-results" role="listbox" aria-label="Results">
        {groups.map(([group, items]) => (
          // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, not of form fields.
          <div key={group} role="group" aria-labelledby={`group-${group}`}>
            <h3 id={`group-${group}`}>{group}</h3>
            {items.map(({ hit: h, i }) => (
              <a
                key={h.key}
                id={`hit-${h.key}`}
                role="option"
                aria-selected={i === cur}
                // Reached with the arrows from the field, not with Tab.
                tabIndex={-1}
                className={`hit${h.stale ? ' stale' : ''}`}
                href={h.href}
                target={h.external ? '_blank' : undefined}
                rel={h.external ? 'noreferrer' : undefined}
                onMouseMove={() => setAt(i)}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  go(h, false);
                }}
              >
                {h.icon}
                {h.number != null ? <span className="pr-number">#{h.number}</span> : null}
                <span className="hit-title">{h.title}</span>
                <span className="hit-meta">{h.meta}</span>
              </a>
            ))}
          </div>
        ))}
      </div>
      {q.trim() && asked === q.trim() && data && !isFetching && hits.length === 0 ? (
        <p className="empty">Nothing matches every word.</p>
      ) : null}
      <p className="search-help">
        <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> in a new tab ·{' '}
        <kbd>Esc</kbd> to close
      </p>
    </dialog>
  );
}
