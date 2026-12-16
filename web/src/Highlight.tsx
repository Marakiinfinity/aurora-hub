// The planners' highlights (docs/priorities.md, "Highlights"): an issue or PR
// goes to the top of its Priority, for everyone or the people named. Here:
// the green star a highlighted row's reason ends with, the planner's star
// button with its popup (a note, everyone or some people, Remove), and the
// Team page's Highlighted card with its list.

import {
  IconChevronRight,
  IconLock,
  IconMessage,
  IconSearch,
  IconStar,
  IconStarFilled,
  IconTrash,
  IconUserCheck,
  IconUsers,
  IconX,
} from '@tabler/icons-react';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { byDay, forWhom, HIGHLIGHT_TABS, type HighlightTab, inTab, startingAudience, viewedFirst } from './highlighted';
import { useProfiles } from './names';
import { api, put } from './Priorities';
import { Since } from './time';
import type { Access, HighlightPeopleAnswer, HighlightsAnswer } from './types';
import { UndoLine } from './UndoLine';
import { useViewAs } from './viewAs';
import { AvatarDot } from './WorkRow';
import { useWidget } from './widgets';

type Highlight = HighlightsAnswer['highlights'][number];

const ROLE_TITLES: Record<string, string> = {
  dev: 'Dev',
  planner: 'Planner',
  qa: 'QA',
  community: 'Community',
  contributor: 'Contributor',
  maintainer: 'Maintainer',
};

/** A highlight changed: the lists, and the people answers Who sees it and the pickers read. */
export const highlightChanged = (qc: QueryClient) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: ['highlights'] }),
    qc.invalidateQueries({ queryKey: ['highlight-people'] }),
  ]);

/**
 * Who can see issue or PR `n`, and where it stands in each person's queue (Who
 * sees it): asked again with each new snapshot, which a highlight's change only
 * reaches once the Hub recomputes. The answer for another item never stands in.
 */
export function useHighlightPeople(n: number, enabled: boolean) {
  const { data: today } = useWidget<{ computedAt: string }>('today');
  return useQuery({
    queryKey: ['highlight-people', n, today?.computedAt],
    queryFn: () => api<HighlightPeopleAnswer>(`/api/highlights/${n}/people`),
    placeholderData: (previous, query) => (query?.queryKey[1] === n ? previous : undefined),
    enabled,
  });
}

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
 * for anyone else. Under View as too, so a planner can nudge someone from
 * their queue: the star is the signed-in planner's (`me`, never the person
 * viewed, who gets no star), the highlight is written as the planner's own
 * (the server takes it from planners only), and a new one starts on that
 * person. Every row shares the one list of highlights.
 */
export function useStars(): (n: number | null | undefined, title: string) => ReactNode {
  const { data: me } = useQuery<{ roles: string[]; access: Access | null }>({ queryKey: ['me'], enabled: false });
  const viewing = useViewAs()?.login ?? null;
  const on = me?.access?.from === 'planner' && me.roles.includes('planner');
  const highlights = useHighlights(on);
  return (n, title) =>
    on && n ? <HighlightButton n={n} title={title} highlights={highlights} viewing={viewing} /> : null;
}

/** The planner's star on a row: filled when highlighted; it opens the popup under it. */
export function HighlightButton({
  n,
  title,
  highlights,
  viewing = null,
}: {
  n: number;
  title: string;
  highlights: ReadonlyMap<number, Highlight>;
  /** The person viewed as, or null on the planner's own pages. */
  viewing?: string | null;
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
        // Its label says whether it is highlighted; the button opens the highlight's popup.
        aria-haspopup="dialog"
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
          viewing={viewing}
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
  viewing,
  onClose,
}: {
  n: number;
  title: string;
  current: Highlight | undefined;
  count: number;
  star: RefObject<HTMLButtonElement | null>;
  viewing: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState(current?.note ?? '');
  // Starred from someone's View as, a new highlight starts on them: Some people, with them picked.
  const [some, setSome] = useState(() => startingAudience(current, viewing).length > 0);
  const [picked, setPicked] = useState<string[]>(() => startingAudience(current, viewing));
  const { nameOf } = useProfiles();
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const people = useHighlightPeople(n, some);
  const done = () => {
    void highlightChanged(qc);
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
  // The person viewed as heads the list, should they be taken off and picked again.
  const offered = viewedFirst(
    (people.data?.people ?? []).filter(
      (p) =>
        !picked.includes(p.login.toLowerCase()) &&
        (!q || p.login.toLowerCase().includes(q) || nameOf(p.login).toLowerCase().includes(q)),
    ),
    viewing,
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
          <span className="segmented hp-seg">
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
              <span key={login} className="hp-person" title={`@${login}`}>
                <AvatarDot login={login} />
                {nameOf(login)}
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
                        <b>{nameOf(p.login)}</b> <small>{p.roles.map((r) => ROLE_TITLES[r] ?? r).join(' · ')}</small>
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
                        <b>{nameOf(p.login)}</b> <small>{p.roles.map((r) => ROLE_TITLES[r] ?? r).join(' · ')}</small>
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
            <IconTrash size={15} />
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

/**
 * The Team page's Highlighted card: how many, and how many for the reader; a
 * click opens the list, newest first and grouped by day, with tabs for whom
 * each is for, its note, who set it, and Remove.
 */
export function HighlightedCard({ me }: { me: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<HighlightTab>('all');
  const { nameOf } = useProfiles();
  const ref = useRef<HTMLDialogElement>(null);
  const { data, error } = useQuery({
    queryKey: ['highlights'],
    queryFn: () => api<HighlightsAnswer>('/api/highlights'),
  });
  // Just taken off the list: Undo for a few seconds, as the star's bar offers.
  const [removed, setRemoved] = useState<HighlightsAnswer['highlights'][number] | null>(null);
  const remove = useMutation({
    mutationFn: (h: HighlightsAnswer['highlights'][number]) =>
      api<null>(`/api/highlights/${h.number}`, { method: 'DELETE' }).then(() => h),
    onSuccess: (h) => {
      setRemoved(h);
      return highlightChanged(qc);
    },
  });
  const restore = useMutation({
    mutationFn: (h: HighlightsAnswer['highlights'][number]) =>
      put(`/api/highlights/${h.number}`, { note: h.note, for: h.for }),
    onSuccess: () => {
      setRemoved(null);
      return highlightChanged(qc);
    },
  });
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    // Its Undo goes with the dialog: reopened later, it would bring back a highlight long gone.
    if (!open) setRemoved(null);
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    // A click beside the list, on its backdrop, closes it.
    const outside = (e: MouseEvent) => {
      if (e.target === d) setOpen(false);
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, []);
  const list = data?.highlights ?? [];
  const count = (t: HighlightTab) => inTab(list, t, me).length;
  const groups = byDay(inTab(list, tab, me), new Date());
  return (
    <>
      <button
        type="button"
        // Its rail only when it says something: green once something is highlighted.
        className={`card team-tile${list.length ? ' team-tile-green' : ''}`}
        aria-haspopup="dialog"
        onClick={() => {
          setTab('all');
          setOpen(true);
        }}
      >
        <span className="team-tile-head">
          Highlighted
          <IconChevronRight size={16} aria-hidden />
        </span>
        <span className="team-tile-number">{error ? '–' : list.length}</span>
        <span className="team-tile-line">
          {error
            ? (error as Error).message
            : list.length
              ? `${count('you')} for you · ${count('everyone')} for everyone`
              : 'Nothing highlighted'}
        </span>
      </button>
      <dialog
        ref={ref}
        className="dialog highlighted-dialog"
        aria-labelledby="highlighted-title"
        onClose={() => setOpen(false)}
        // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
        onCancel={() => setOpen(false)}
      >
        {open ? (
          <div className="dialog-body">
            <header className="team-dialog-head">
              <h2 id="highlighted-title">
                Highlighted <span className="muted">{list.length}</span>
              </h2>
              <button type="button" className="button" onClick={() => setOpen(false)}>
                Done
              </button>
            </header>
            {/* Filters of one list, pressed as the Hub's other chips: not tabs without panels. */}
            <fieldset className="segmented quiet team-dialog-tabs">
              <legend className="visually-hidden">Whom it is for</legend>
              {HIGHLIGHT_TABS.map((t) => (
                <button
                  key={t.tab}
                  type="button"
                  aria-pressed={tab === t.tab}
                  className={tab === t.tab ? 'active' : ''}
                  onClick={() => setTab(t.tab)}
                >
                  {t.name} <span className="segmented-count">{count(t.tab)}</span>
                </button>
              ))}
            </fieldset>
            <div className="team-dialog-list">
              {groups.map((g) => (
                <section key={g.name} aria-label={g.name}>
                  <h3>{g.name}</h3>
                  <ul className="highlighted-list" aria-label={g.name}>
                    {g.items.map((h) => (
                      <li key={h.number} className="highlighted-item">
                        <IconStarFilled size={18} className="hl-mark" aria-hidden />
                        <span className="highlighted-what">
                          <span className="highlighted-title">
                            {h.item ? (
                              <a href={h.item.url} target="_blank" rel="noreferrer">
                                {h.item.title}
                              </a>
                            ) : null}
                            <span className="muted">
                              {h.item?.kind === 'pr' ? 'PR ' : ''}#{h.number}
                            </span>
                            {forWhom(h, me) === 'you' ? <span className="tag tone-muted">For you</span> : null}
                          </span>
                          {h.note ? <span className="highlighted-note">{h.note}</span> : null}
                        </span>
                        <span className="highlighted-meta muted">
                          {h.for.length ? `For ${h.for.map(nameOf).join(', ')}` : 'For everyone'}
                          <br />
                          by {nameOf(h.setBy)} · <Since at={h.setAt} />
                        </span>
                        <button
                          type="button"
                          className="icon-button"
                          title="Remove the highlight"
                          aria-label={`Remove the highlight of #${h.number}`}
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(h)}
                        >
                          <IconTrash size={16} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {groups.length ? null : (
                <p className="empty">
                  Nothing highlighted. The star at the end of a row of Today, Pull requests or the Board highlights it.
                </p>
              )}
              {removed ? (
                <UndoLine
                  key={removed.number}
                  text={`Highlight of #${removed.number} removed.`}
                  busy={restore.isPending}
                  onUndo={() => restore.mutate(removed)}
                  onGone={() => setRemoved(null)}
                />
              ) : null}
              {(remove.error ?? restore.error) ? (
                <p className="hint tone-danger">{(remove.error ?? restore.error)?.message}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
