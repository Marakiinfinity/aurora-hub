// Search everything, from anywhere: Ctrl+K (⌘K on a Mac) or `/`. PRs,
// issues, milestones and TASKS.md lines come from GET /api/search; the cards
// are matched here. Arrows move, Enter opens, Ctrl+Enter opens in a new tab.
// Qualifiers (`author:me label:render -is:draft`) narrow the results: the box
// suggests them and their values as they are typed, and shows each one the
// Hub understood as a chip to take it out again.

import {
  IconChecklist,
  IconCircleDot,
  IconFilter,
  IconFlag,
  IconGitPullRequest,
  IconHandFinger,
  IconLayoutGrid,
  IconRocket,
  IconSearch,
  IconSunHigh,
  IconUser,
  IconUserCheck,
  IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ALL_KINDS, FILTER_KEYS, type FilterKey, IS_STATES } from '../../src/domain/search-query';
import { epicPath, milestonePath, navigate, personPath, prPath, signIn } from './route';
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
  /** Instead of following href: a card is shown in place, a filter completed. */
  run?: () => void;
  /** The box stays open after `run` (a filter being typed). */
  keep?: boolean;
  /** From the last answer while the next is on its way: shown, but Enter waits. */
  stale?: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const SEARCH_KEY = isMac ? '⌘K' : 'Ctrl K';

// The qualifiers the Hub reads, from its own parser (a pure module, bundled
// here too), with a hint each: a new qualifier fails the typecheck until it
// has one.
const KEYS: Record<FilterKey | 'is' | 'pr' | 'issue', string> = {
  author: 'who opened it; me for you',
  assignee: "an issue's assignee",
  label: 'a label',
  is: 'open, closed, merged, draft; or pr, issue, milestone, task',
  status: "an issue's board column",
  type: 'Bug, Feature, Task, Epic',
  priority: 'Urgent, High, Medium, Low',
  milestone: "an issue's milestone",
  branch: "a PR's branch",
  pr: 'PRs only',
  issue: 'issues only',
};
/** The Hub's views, besides a PR's page. */
const PAGES = [
  { path: '/today', title: 'Today', hint: 'what needs you now', icon: <IconSunHigh size={16} /> },
  { path: '/ship', title: 'Ship', hint: 'the PR pipeline, lane by lane', icon: <IconRocket size={16} /> },
  {
    path: '/qa',
    title: 'QA',
    hint: "the issues given to a QA, each QA's done ones",
    icon: <IconUserCheck size={16} />,
  },
  {
    path: '/contribute',
    title: 'Contribute',
    hint: 'the issues offered to take, and yours',
    icon: <IconHandFinger size={16} />,
  },
  { path: '/', title: 'Dashboard', hint: 'the cards', icon: <IconLayoutGrid size={16} /> },
];

type Key = keyof typeof KEYS;
const isKey = (k: string): k is Key => k in KEYS;
/** Qualifiers whose values the Hub suggests (GET /api/search/values). */
const VALUE_KEYS: readonly string[] = FILTER_KEYS;
const IS_VALUES: string[] = [...IS_STATES, ...ALL_KINDS];
const QUALIFIER = new RegExp(`(^|\\s)-?(${Object.keys(KEYS).join('|')}):`, 'i');

/** The token being typed at the end: a qualifier and its value so far, or a word. */
function lastToken(q: string): { start: number; not: string; key?: Key; value?: string; word?: string } | null {
  // Inside an open quote (`label:"needs a`): a value with spaces, nothing to suggest.
  if ((q.match(/"/g)?.length ?? 0) % 2 === 1 && !/(^|\s)-?[a-z]+:"[^"\s]*$/i.test(q)) return null;
  const qual = /(^|\s)(-?)([a-z]+):"?([^"\s]*)$/i.exec(q);
  const key = (qual?.[3] ?? '').toLowerCase();
  if (qual && isKey(key))
    return { start: qual.index + (qual[1] ?? '').length, not: qual[2] ?? '', key, value: qual[4] ?? '' };
  const word = /(^|\s)(-?)([a-z]+)$/i.exec(q);
  if (word)
    return { start: word.index + (word[1] ?? '').length, not: word[2] ?? '', word: (word[3] ?? '').toLowerCase() };
  return null;
}

/** A value as the query needs it: quoted when it has a space. */
const quote = (v: string) => (/\s/.test(v) ? `"${v}"` : v);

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
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  // The query as typed once typing pauses: what value suggestions are asked for.
  const [settled, setSettled] = useState('');
  const [at, setAt] = useState(0);
  const [pending, setPending] = useState<{ newTab: boolean } | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  // A request once typing pauses, not one per key.
  useEffect(() => {
    const t = setTimeout(() => {
      setAsked(q.trim());
      setSettled(q);
    }, 150);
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

  // A qualifier being typed: its values to suggest, asked once typing pauses.
  const tok = lastToken(q);
  const valueKey = tok?.key && VALUE_KEYS.includes(tok.key) ? tok.key : null;
  const settledTok = lastToken(settled);
  const askedKey = settledTok?.key && VALUE_KEYS.includes(settledTok.key) ? settledTok.key : null;
  const { data: values } = useQuery<string[]>({
    queryKey: ['search-values', askedKey, settledTok?.value ?? ''],
    enabled: askedKey != null,
    placeholderData: (previous, query) => (query?.queryKey[1] === askedKey ? previous : undefined),
    staleTime: 30_000,
    queryFn: async ({ signal }) => {
      const r = await fetch(`/api/search/values?key=${askedKey}&q=${encodeURIComponent(settledTok?.value ?? '')}`, {
        signal,
      });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { values: string[] }).values;
    },
  });
  /** Puts `text` in place of the token being typed, and keeps typing. */
  const complete = (text: string) => {
    setQ(`${q.slice(0, tok?.start ?? q.length)}${text}`);
    setAt(0);
    input.current?.focus();
  };

  // The answer is for an earlier query (typing, or the next one on its way).
  const stale = asked !== q.trim() || isPlaceholderData;
  const hits = ((): Hit[] => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out: Hit[] = [];
    // The values of the qualifier being typed come first: Enter completes one.
    if (tok?.key) {
      const typed = (tok.value ?? '').toLowerCase();
      const person = tok.key === 'author' || tok.key === 'assignee';
      const options =
        tok.key === 'is'
          ? IS_VALUES.filter((v) => v.startsWith(typed))
          : [
              // You, whoever is signed in: the most asked.
              ...(person && 'me'.startsWith(typed) ? ['me'] : []),
              ...(valueKey && valueKey === askedKey ? (values ?? []) : []),
            ];
      // A value typed out in full is done: Enter then opens a result, not a longer value.
      if (!options.some((v) => v.toLowerCase() === typed))
        for (const v of options)
          out.push({
            key: `value-${tok.key}-${v}`,
            group: 'Filters',
            icon: <IconFilter size={16} />,
            title: `${tok.not}${tok.key}:${quote(v)}`,
            meta: KEYS[tok.key],
            href: '#',
            external: false,
            run: () => complete(`${tok.not}${tok.key}:${quote(v)} `),
            keep: true,
          });
    }
    // Pages and cards match words only: with qualifiers, it is about PRs and issues.
    const pageHits: Hit[] = QUALIFIER.test(q)
      ? []
      : PAGES.filter((pg) => words.every((w) => `${pg.title} ${pg.hint}`.toLowerCase().includes(w))).map((pg) => ({
          key: `page-${pg.path}`,
          group: 'Pages',
          icon: pg.icon,
          title: pg.title,
          meta: pg.hint,
          href: pg.path,
          external: false,
        }));
    // A page named by what was typed comes first; any other after the results.
    const named = (h: Hit) => !!words.length && h.title.toLowerCase().startsWith(words.join(' '));
    out.push(...pageHits.filter(named));
    if (!QUALIFIER.test(q))
      for (const c of cards.filter((c) => words.every((w) => c.title.toLowerCase().includes(w))))
        out.push({
          key: `card-${c.id}`,
          group: 'Cards',
          icon: <IconLayoutGrid size={16} />,
          title: c.title,
          meta: c.hidden ? 'hidden: shows it again' : 'on the dashboard',
          href: '/',
          external: false,
          run: () => onCard(c.id),
        });
    const filterKeys = (): Hit[] => {
      // Every qualifier on an empty box; those starting with the word being typed.
      const keys = (Object.keys(KEYS) as Key[]).filter((k) =>
        q.trim() ? tok?.word && tok.word.length >= 2 && k.startsWith(tok.word) : true,
      );
      return keys.map((k) => ({
        key: `key-${k}`,
        group: 'Filters',
        icon: <IconFilter size={16} />,
        title: `${tok?.not ?? ''}${k}:`,
        meta: KEYS[k],
        href: '#',
        external: false,
        run: () => complete(`${tok?.not ?? ''}${k}:`),
        keep: true,
      }));
    };
    const otherPages = pageHits.filter((h) => !named(h));
    if (!words.length || !data) return [...out, ...otherPages, ...(tok?.key ? [] : filterKeys())];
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
        // An epic has its page in the Hub; other issues open on GitHub.
        href: i.type === 'Epic' ? epicPath(i.number) : i.url,
        external: i.type !== 'Epic',
        stale,
      });
    for (const login of data.people)
      out.push({
        key: `person-${login}`,
        group: 'People',
        icon: <IconUser size={16} />,
        title: login,
        meta: 'their PRs, reviews and issues',
        href: personPath(login),
        external: false,
        stale,
      });
    for (const m of data.milestones)
      out.push({
        key: `milestone-${m.number}`,
        group: 'Milestones',
        icon: <IconFlag size={16} />,
        title: m.title,
        meta: `${m.state} · ${m.closed} closed · ${m.open} open`,
        href: milestonePath(m.number),
        external: false,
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
    out.push(...otherPages);
    // Qualifiers last: a word that starts like one (`lab`) is still a word.
    if (!tok?.key) out.push(...filterKeys());
    return out;
  })();

  // Fewer results than before: the last one stays chosen.
  const cur = Math.min(at, hits.length - 1);

  const go = (h: Hit, newTab: boolean) => {
    if (h.run && h.keep) return h.run();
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
    // Enter on the first line meant the first result, not a suggestion that arrived meanwhile.
    const h = cur <= 0 ? (hits.find((x) => !x.keep) ?? hits[0]) : hits[cur];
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
          ref={input}
          autoFocus
          type="search"
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls="search-results"
          aria-activedescendant={hits[cur] ? `hit-${hits[cur].key}` : undefined}
          placeholder="Words, a #number, or filters: author:me label:render is:open…"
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
      {/* The filters of this very query, so each chip knows where its text is. */}
      {!stale && q.trim() && data?.query.filters.length ? (
        <div className="search-chips">
          {data.query.filters.map((f) => (
            <button
              key={f.at}
              type="button"
              className={`chip${f.not ? ' not' : ''}`}
              aria-label={`Remove the filter ${f.raw}`}
              title="Take it out"
              onClick={() => {
                // The answer's positions are in the trimmed query.
                const at = q.length - q.trimStart().length + f.at;
                const rest = `${q.slice(0, at)}${q.slice(at + f.raw.length)}`;
                setQ(`${rest.replace(/\s+/g, ' ').trim()} `.trimStart());
                setAt(0);
                input.current?.focus();
              }}
            >
              {f.raw} <IconX size={12} />
            </button>
          ))}
        </div>
      ) : null}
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
        <p className="empty">Nothing matches every word and filter.</p>
      ) : null}
      <p className="search-help">
        <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> in a new tab ·{' '}
        <kbd>Esc</kbd> to close
      </p>
    </dialog>
  );
}
