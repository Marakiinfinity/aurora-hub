// Search everything, from anywhere: Ctrl+K (⌘K on a Mac) or `/`. PRs,
// issues, milestones and the Viewer's tasks (It's a Plan) come from GET /api/search; the Hub's
// pages (web/src/nav.ts) and its actions (web/src/actions.tsx) are matched here. Arrows move, Enter opens, Ctrl+Enter opens in a new tab.
// Qualifiers (`author:me label:render -is:draft`) narrow the results: the box
// suggests them and their values as they are typed, and shows each one the
// Hub understood as a chip to take it out again.

import {
  IconBolt,
  IconChecklist,
  IconCircleDot,
  IconFilter,
  IconFlag,
  IconGitPullRequest,
  IconLayoutGrid,
  IconSearch,
  IconUser,
  IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { TASK_STATE_WORDS } from '../../src/domain/plan-tasks';
import { ALL_KINDS, FILTER_KEYS, type FilterKey, IS_STATES } from '../../src/domain/search-query';
import type { Action } from './actions';
import { SEARCH_KEY, typing } from './keys';
import { useProfiles } from './names';
import type { NavPage } from './nav';
import { PAGE_ICONS } from './navIcons';
import { epicPath, milestonePath, navigate, personPath, prPath, signIn } from './route';
import { Since } from './time';
import type { SearchAnswer } from './types';

interface Hit {
  key: string;
  /** What it is, to offer it again once opened (Recent); none for a filter or an action. */
  kind?: Recent['kind'];
  group: string;
  icon: ReactNode;
  number?: number;
  title: string;
  meta: ReactNode;
  /** A Hub page, or a page on GitHub (opened in a new tab). */
  href: string;
  external: boolean;
  /** Instead of following href: a filter completed, or an action (web/src/actions.tsx). */
  run?: () => void;
  /** The box stays open after `run` (a filter being typed). */
  keep?: boolean;
  /** Run only when chosen (arrows, a click), never by a bare Enter: an action matched by part of its name. */
  chosen?: boolean;
  /** From the last answer while the next is on its way: shown, but Enter waits. */
  stale?: boolean;
}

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

/** What was last opened from the box, newest first: an empty box offers them again. */
interface Recent {
  key: string;
  title: string;
  number?: number;
  kind: 'pr' | 'issue' | 'person' | 'milestone' | 'task' | 'page';
  href: string;
  external: boolean;
}
const RECENT_KEY = 'hub-search-recent';
const RECENT_COUNT = 5;
/** Your pages an empty box offers: the role in view's first ones, its home first. */
const YOUR_PAGES = 6;

function readRecent(): Recent[] {
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(r) ? (r as Recent[]).slice(0, RECENT_COUNT) : [];
  } catch {
    return [];
  }
}
function remember(r: Recent) {
  try {
    const rest = readRecent().filter((x) => x.key !== r.key);
    localStorage.setItem(RECENT_KEY, JSON.stringify([r, ...rest].slice(0, RECENT_COUNT)));
  } catch {
    // No storage (a private window): nothing is remembered, the box still works.
  }
}
const RECENT_ICON: Record<Recent['kind'], (size: number) => ReactNode> = {
  pr: (n) => <IconGitPullRequest size={n} />,
  issue: (n) => <IconCircleDot size={n} />,
  person: (n) => <IconUser size={n} />,
  milestone: (n) => <IconFlag size={n} />,
  task: (n) => <IconChecklist size={n} />,
  page: (n) => <IconLayoutGrid size={n} />,
};

const OPEN = 'hub-search';
/** Opens the search box from elsewhere: the phone's tab bar. */
export const openSearch = () => dispatchEvent(new Event(OPEN));

/** The search box and the key that opens it. */
export function Search({
  pages,
  actions = [],
}: {
  /** The Hub's pages, besides a PR's: all their access leaves something in, offered in the sidebar or not. */
  pages: NavPage[];
  /** What it can do, besides opening: Settings, the theme, signing out (web/src/actions.tsx). */
  actions?: Action[];
}) {
  const [open, setOpen] = useState(false);
  // Focus goes back where it was once the box closes.
  const opener = useRef<HTMLElement | null>(null);
  const show = useCallback(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }, []);
  const close = () => setOpen(false);
  // Once the box is gone: while the modal is open, the page under it is inert and takes no focus.
  useEffect(() => {
    if (open || !opener.current) return;
    if (opener.current.isConnected) opener.current.focus();
    opener.current = null;
  }, [open]);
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
    addEventListener(OPEN, show);
    return () => {
      removeEventListener('keydown', key);
      removeEventListener(OPEN, show);
    };
  }, [show]);
  return (
    <>
      <button
        type="button"
        className="search-button"
        aria-label="Search"
        title={`Search PRs, issues, milestones, tasks and pages (${SEARCH_KEY} or /)`}
        onClick={show}
      >
        <IconSearch size={16} />
        <span className="search-label">Search</span>
        <kbd>{SEARCH_KEY}</kbd>
      </button>
      {open ? <SearchDialog pages={pages} actions={actions} onClose={close} /> : null}
    </>
  );
}

function SearchDialog({ pages, actions, onClose }: { pages: NavPage[]; actions: Action[]; onClose: () => void }) {
  const { nameOf } = useProfiles();
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  // The query as typed once typing pauses: what value suggestions are asked for.
  const [settled, setSettled] = useState('');
  const [at, setAt] = useState(0);
  const [pending, setPending] = useState<{ newTab: boolean } | null>(null);
  const [recent] = useState(readRecent);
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
    // Pages match words only: with qualifiers, it is about PRs and issues.
    const pageHits: Hit[] = QUALIFIER.test(q)
      ? []
      : pages
          .filter((pg) => words.every((w) => `${pg.label} ${pg.hint}`.toLowerCase().includes(w)))
          .map((pg) => {
            const Icon = PAGE_ICONS[pg.id] ?? IconLayoutGrid;
            return {
              key: `page-${pg.id}`,
              kind: 'page' as const,
              group: 'Pages',
              icon: <Icon size={16} />,
              title: pg.label,
              meta: pg.hint,
              href: pg.path,
              external: false,
            };
          });
    // The actions match once something is typed, each word the start of one of theirs; with qualifiers, none.
    const actionHits: Hit[] =
      QUALIFIER.test(q) || !words.length
        ? []
        : actions
            .filter((a) => {
              const theirs = `${a.label} ${a.hint}`.toLowerCase().split(/[^a-z0-9']+/);
              return words.every((w) => theirs.some((t) => t.startsWith(w)));
            })
            .map((a) => ({
              key: `action-${a.id}`,
              group: 'Actions',
              icon: <IconBolt size={16} />,
              title: a.label,
              meta: a.hint,
              href: '#',
              external: false,
              run: a.run,
            }));
    // A page named by what was typed comes first, an action only when named in full (Enter on
    // `sign` or `light` searches, it doesn't sign out); the others after the results.
    const named = (h: Hit) => !!words.length && h.title.toLowerCase().startsWith(words.join(' '));
    const namedAction = (h: Hit) => h.title.toLowerCase() === words.join(' ');
    // The page named goes first, as where to go.
    out.push(...pageHits.filter(named).map((h) => ({ ...h, group: 'Go to' })), ...actionHits.filter(namedAction));
    for (const h of actionHits) if (!namedAction(h)) h.chosen = true;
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
    const otherPages = [...pageHits.filter((h) => !named(h)), ...actionHits.filter((h) => !namedAction(h))];
    // An empty box: what you opened last, then your pages; every page and filter once you type.
    if (!q.trim())
      return [
        ...recent.map(
          (r): Hit => ({
            key: `recent-${r.key}`,
            kind: r.kind,
            group: 'Recent',
            icon: RECENT_ICON[r.kind](16),
            number: r.number,
            title: r.title,
            meta: '',
            href: r.href,
            external: r.external,
          }),
        ),
        ...pageHits.slice(0, YOUR_PAGES).map((h) => ({ ...h, group: 'Your pages' })),
      ];
    if (!words.length || !data) return [...out, ...otherPages, ...(tok?.key ? [] : filterKeys())];
    for (const p of data.prs)
      out.push({
        key: `pr-${p.number}`,
        kind: 'pr',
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
        kind: 'issue',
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
        kind: 'person',
        group: 'People',
        icon: <IconUser size={16} />,
        title: nameOf(login),
        meta: nameOf(login) === login ? 'their PRs, reviews and issues' : `@${login} · their PRs, reviews and issues`,
        href: personPath(login),
        external: false,
        stale,
      });
    for (const m of data.milestones)
      out.push({
        key: `milestone-${m.number}`,
        kind: 'milestone',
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
        key: `task-${t.identifier}`,
        kind: 'task',
        group: 'Tasks',
        icon: <IconChecklist size={16} />,
        title: `${t.identifier} ${t.title}`,
        meta: `${TASK_STATE_WORDS[t.state]} · ${t.section}`,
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
    if (h.kind)
      remember({
        key: h.key.replace(/^recent-/, ''),
        title: h.title,
        number: h.number,
        kind: h.kind,
        href: h.href,
        external: h.external,
      });
    if (h.run) h.run();
    else if (h.external || newTab) window.open(h.href, '_blank', 'noopener,noreferrer');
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
    // Nor an action only part of whose name was typed: `sign` then Enter doesn't sign out.
    const h =
      cur <= 0 ? (hits.find((x) => !x.keep && !x.chosen) ?? (hits[0]?.chosen ? undefined : hits[0])) : hits[cur];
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
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
      onCancel={onClose}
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
          aria-label="Search"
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
        {groups.map(([group, items], n) => (
          // A group's name may come twice (the page named first, the other pages after): its id by place.
          // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, not of form fields.
          <div key={items[0]?.hit.key ?? group} role="group" aria-labelledby={`search-group-${n}`}>
            <h3 id={`search-group-${n}`}>{group}</h3>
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
        {q.trim() ? null : (
          <>
            Narrow with <code>author:me</code> <code>is:open</code> <code>label:</code> <code>type:</code> and more ·{' '}
          </>
        )}
        <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> in a new tab ·{' '}
        <kbd>Esc</kbd> to close · <kbd>?</kbd> every key
      </p>
    </dialog>
  );
}
