// The planners' highlights (docs/priorities.md, "Highlights"): an issue or PR
// goes to the top of its Priority, for everyone or the people named. Here:
// the green star a highlighted row's reason ends with, which rows of the
// page move (only the highest Priority with a highlight), and the planner's
// star button with its popup (a note, everyone or some people, Remove).

import {
  IconLock,
  IconMessage,
  IconSearch,
  IconStar,
  IconStarFilled,
  IconTrashFilled,
  IconUserCheck,
  IconUsers,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { MAX_HIGHLIGHT_NOTE } from '../../src/domain/priorities';
import { api, put } from './Priorities';
import { Ago } from './time';
import type { Access, HighlightPeopleAnswer, HighlightsAnswer, RankWhy } from './types';
import { useViewAs } from './viewAs';
import { AvatarDot } from './WorkRow';

type Highlight = HighlightsAnswer['highlights'][number];

const ROLE_TITLES: Record<string, string> = {
  dev: 'Dev',
  planner: 'Planner',
  qa: 'QA',
  contributor: 'Contributor',
  maintainer: 'Maintainer',
};

/** Every highlight, by number: the planners' alone (the server refuses anyone else), so asked only for them. */
export function useHighlights(planner: boolean) {
  const { data } = useQuery({
    queryKey: ['highlights'],
    queryFn: () => api<HighlightsAnswer>('/api/highlights'),
    enabled: planner,
  });
  return useMemo(() => new Map((data?.highlights ?? []).map((h) => [h.number, h])), [data]);
}

/**
 * The planner's star for a row, as a function of its number and title: nothing
 * for anyone else, nor under View as (the page is someone else's). Every row
 * shares the one list of highlights.
 */
export function useStars(): (n: number | null | undefined, title: string) => ReactNode {
  const { data: me } = useQuery<{ roles: string[]; access: Access | null }>({ queryKey: ['me'], enabled: false });
  const viewAs = !!useViewAs();
  const on = !viewAs && me?.access?.from === 'planner' && me.roles.includes('planner');
  const highlights = useHighlights(on);
  return (n, title) => (on && n ? <HighlightButton n={n} title={title} highlights={highlights} /> : null);
}

const PRIORITIES = ['Urgent', 'High', 'Medium', 'Low'];
/** A Priority's place: the known ones in order, an unknown one after, none last. */
const placeOf = (p: string | null | undefined) =>
  p ? (PRIORITIES.includes(p) ? PRIORITIES.indexOf(p) : PRIORITIES.length) : PRIORITIES.length + 1;

/**
 * Which highlighted rows move: those of the highest Priority among the
 * highlighted ones given (a page's Act now and Up next together). The
 * others show only their star.
 */
export function movingOf(items: { rank?: Pick<RankWhy, 'priority' | 'highlight'> | null }[]) {
  const lit = items.filter((i) => i.rank?.highlight);
  if (!lit.length) return () => false;
  const top = Math.min(...lit.map((i) => placeOf(i.rank?.priority)));
  return (i: { rank?: Pick<RankWhy, 'priority' | 'highlight'> | null }) =>
    !!i.rank?.highlight && placeOf(i.rank.priority) === top;
}

/** The planner's star on a row: filled when highlighted; it opens the popup under it. */
export function HighlightButton({
  n,
  title,
  highlights,
}: {
  n: number;
  title: string;
  highlights: ReadonlyMap<number, Highlight>;
}) {
  const [open, setOpen] = useState(false);
  const star = useRef<HTMLButtonElement>(null);
  const h = highlights.get(n);
  return (
    <span className="hl-host">
      <button
        ref={star}
        type="button"
        className={`icon-button bare hl-star${h ? ' on' : ''}`}
        aria-label={h ? `Edit the highlight of #${n}` : `Highlight #${n}`}
        title={h ? 'Edit the highlight' : 'Highlight'}
        aria-pressed={!!h}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {h ? <IconStarFilled size={16} /> : <IconStar size={16} />}
      </button>
      {open ? (
        <HighlightPopup
          n={n}
          title={title}
          current={h}
          count={highlights.size}
          star={star}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </span>
  );
}

function HighlightPopup({
  n,
  title,
  current,
  count,
  star,
  onClose,
}: {
  n: number;
  title: string;
  current: Highlight | undefined;
  count: number;
  star: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState(current?.note ?? '');
  const [some, setSome] = useState(!!current?.for.length);
  const [picked, setPicked] = useState<string[]>(current?.for ?? []);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const people = useQuery({
    queryKey: ['highlight-people', n],
    queryFn: () => api<HighlightPeopleAnswer>(`/api/highlights/${n}/people`),
    enabled: some,
  });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['highlights'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => put(`/api/highlights/${n}`, { note: note.trim() || null, for: some ? picked : [] }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => api<null>(`/api/highlights/${n}`, { method: 'DELETE' }),
    onSuccess: done,
  });
  // Laid over the page, so no card's overflow cuts it: under the star, or
  // over it when the window has no room below; placed again as the page
  // scrolls, the window resizes or the popup grows.
  const [at, setAt] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const place = () => {
      const a = star.current?.getBoundingClientRect();
      if (!a) return;
      const gap = 8;
      const h = box.offsetHeight;
      const below = a.bottom + gap + h <= window.innerHeight - gap || a.top - gap - h < gap;
      setAt({
        top: below ? a.bottom + gap : a.top - gap - h,
        right: Math.max(gap, window.innerWidth - a.right),
      });
    };
    place();
    const grows = new ResizeObserver(place);
    grows.observe(box);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      grows.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [star]);
  // Closed by a click outside it, as a menu is; the star toggles it itself.
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !star.current?.contains(t)) onClose();
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [onClose, star]);
  const canSave = !save.isPending && (!some || picked.length > 0) && note.length <= MAX_HIGHLIGHT_NOTE;
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSave) save.mutate();
  };
  const q = query.trim().toLowerCase();
  const offered = (people.data?.people ?? []).filter(
    (p) => !picked.includes(p.login.toLowerCase()) && (!q || p.login.toLowerCase().includes(q)),
  );
  const add = (login: string) => {
    setPicked([...picked, login.toLowerCase()]);
    setQuery('');
    // Closed after a pick, so the list never sits over Save; typing or a click opens it again.
    setMenu(false);
  };
  const rolesOf = (login: string) =>
    (people.data?.people.find((p) => p.login.toLowerCase() === login)?.roles ?? [])
      .map((r) => ROLE_TITLES[r] ?? r)
      .join(' · ');
  const firstSeen = offered.find((p) => p.sees);
  return createPortal(
    <div className="hp" role="dialog" aria-label={`Highlight #${n}`} ref={ref} style={at} onKeyDown={keys}>
      <header className="hp-head">
        <span className="hp-star">
          <IconStarFilled size={18} aria-hidden />
        </span>
        <div className="hp-name">
          <div className="hp-title">Highlight</div>
          <div className="hp-sub">
            #{n} · {title}
          </div>
        </div>
        <span className="hp-count" title="Issues and PRs highlighted now">
          {count} highlighted
        </span>
        <button type="button" className="icon-button bare" aria-label="Close" onClick={onClose}>
          <IconX size={14} />
        </button>
      </header>
      <div className="hp-sec">
        <div className="hp-label">
          Note <em>optional</em>
        </div>
        <div className="hp-note">
          <IconMessage size={16} aria-hidden />
          <textarea
            rows={2}
            aria-label="Note"
            maxLength={MAX_HIGHLIGHT_NOTE}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <span className="hp-chars">
            {note.length} / {MAX_HIGHLIGHT_NOTE}
          </span>
        </div>
      </div>
      <div className="hp-sec">
        <div className="hp-who">
          <span className="hp-label" id={`hp-who-${n}`}>
            Who gets it
          </span>
          <span className="hp-seg">
            <button type="button" aria-pressed={!some} className={some ? '' : 'on'} onClick={() => setSome(false)}>
              <IconUsers size={15} aria-hidden />
              Everyone
            </button>
            <button type="button" aria-pressed={some} className={some ? 'on' : ''} onClick={() => setSome(true)}>
              <IconUserCheck size={15} aria-hidden />
              Some people
            </button>
          </span>
        </div>
        {some ? (
          <div className={`hp-people${menu ? ' focus' : ''}`}>
            {picked.map((login) => (
              <span key={login} className="hp-person">
                <AvatarDot login={login} />
                {login}
                <span className="hp-role">{rolesOf(login)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${login}`}
                  onClick={() => setPicked(picked.filter((x) => x !== login))}
                >
                  <IconX size={14} />
                </button>
              </span>
            ))}
            <span className="hp-search">
              <IconSearch size={15} aria-hidden />
              <input
                aria-label="Add a person"
                placeholder="Add a person"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setMenu(true);
                }}
                onFocus={() => setMenu(true)}
                onClick={() => setMenu(true)}
                onBlur={() => setTimeout(() => setMenu(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && menu && firstSeen) {
                    e.preventDefault();
                    add(firstSeen.login);
                  }
                }}
              />
            </span>
            {menu ? (
              <div className="hp-menu" role="listbox" aria-label={`People who can see #${n}`}>
                {people.isLoading ? <div className="hp-menu-h">Reading the team…</div> : null}
                {offered
                  .filter((p) => p.sees)
                  .map((p) => (
                    <button
                      type="button"
                      key={p.login}
                      role="option"
                      aria-selected={p === firstSeen}
                      className={`hp-opt${p === firstSeen ? ' active' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => add(p.login)}
                    >
                      <AvatarDot login={p.login} />
                      <span>
                        <b>{p.login}</b> <small>{p.roles.map((r) => ROLE_TITLES[r] ?? r).join(' · ')}</small>
                      </span>
                      <span className="hp-opt-end">{p === firstSeen ? <kbd>↵</kbd> : null}</span>
                    </button>
                  ))}
                {offered.some((p) => !p.sees) ? <div className="hp-menu-h">Can't see #{n}</div> : null}
                {offered
                  .filter((p) => !p.sees)
                  .map((p) => (
                    <div
                      key={p.login}
                      role="option"
                      tabIndex={-1}
                      aria-selected={false}
                      aria-disabled="true"
                      className="hp-opt off"
                    >
                      <AvatarDot login={p.login} />
                      <span>
                        <b>{p.login}</b> <small>{p.roles.map((r) => ROLE_TITLES[r] ?? r).join(' · ')}</small>
                      </span>
                      <span className="hp-opt-end">
                        <IconLock size={15} aria-label="can't see it" />
                      </span>
                    </div>
                  ))}
                {!people.isLoading && !offered.length ? <div className="hp-menu-h">Nobody else</div> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {save.error || remove.error ? (
        <p className="hp-error tone-danger">{(save.error ?? remove.error)?.message}</p>
      ) : null}
      <footer className="hp-foot">
        {current ? (
          <button
            type="button"
            className="button hp-remove"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <IconTrashFilled size={15} />
            Remove
          </button>
        ) : null}
        <span className="spacer" />
        <button type="button" className="button" onClick={onClose}>
          Cancel<kbd>Esc</kbd>
        </button>
        <button type="button" className="button primary" disabled={!canSave} onClick={() => save.mutate()}>
          Save<kbd>Ctrl ↵</kbd>
        </button>
      </footer>
    </div>,
    document.body,
  );
}

/** The Team page's list: every highlight, newest first, with its note, whom it is for, who set it, and Remove. */
export function HighlightedList() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['highlights'],
    queryFn: () => api<HighlightsAnswer>('/api/highlights'),
  });
  const remove = useMutation({
    mutationFn: (n: number) => api<null>(`/api/highlights/${n}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['highlights'] }),
  });
  if (error) return <p className="hint tone-danger">{(error as Error).message}</p>;
  const list = data?.highlights ?? [];
  return (
    <div className="setting highlighted">
      {list.length ? (
        <ul className="highlighted-list" aria-label="Highlighted">
          {list.map((h) => (
            <li key={h.number} className="highlighted-item">
              <IconStarFilled size={15} className="hl-mark" aria-hidden />
              <span className="highlighted-what">
                {h.item ? (
                  <a href={h.item.url} target="_blank" rel="noreferrer">
                    {h.item.kind === 'pr' ? 'PR ' : ''}#{h.number} {h.item.title}
                  </a>
                ) : (
                  <span>#{h.number}</span>
                )}
                <span className="muted">
                  {h.note ? ` · ${h.note}` : ''} · {h.for.length ? `for ${h.for.join(', ')}` : 'for everyone'} · by{' '}
                  {h.setBy}, <Ago at={h.setAt} />
                </span>
              </span>
              <button
                type="button"
                className="icon-button"
                title="Remove the highlight"
                aria-label={`Remove the highlight of #${h.number}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(h.number)}
              >
                <IconTrashFilled size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          Nothing highlighted. The star at the end of a row of Today, Pull requests or the Board highlights it.
        </p>
      )}
      {remove.error ? <p className="hint tone-danger">{remove.error.message}</p> : null}
      <p className="hint">
        {list.length} highlighted. Each goes to the top of its Priority, for everyone who sees it or only the people it
        names, until its issue closes or its PR merges or closes.
      </p>
    </div>
  );
}
