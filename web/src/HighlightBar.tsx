// The highlight bar of the issue and PR pages and side panels (docs/priorities.md,
// "Highlights"): the planner's star and whom it is for, as one line that reads
// as a sentence (★ Highlighted · for these people · with this note · by whom),
// edited in place. Planners only, like the row star (Highlight.tsx), and only
// on an open item, the one kind the server highlights. Four states: not
// highlighted (a quiet dashed bar), editing (people picked as you type, the
// note, Save), highlighted (each person a chip with ×, + Add, the note's
// pencil) and just removed (Undo for a few seconds instead of a confirm).

import { IconPencil, IconPlus, IconStar, IconStarFilled, IconX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { MAX_HIGHLIGHT_NOTE } from '../../src/domain/priorities';
import { highlightChanged, useHighlightPeople, useHighlights } from './Highlight';
import { startingAudience, suggested, UNDO_SECONDS, withoutPerson } from './highlighted';
import { useProfiles } from './names';
import { api, put } from './Priorities';
import type { Access, HighlightsAnswer } from './types';
import { useViewAs } from './viewAs';
import { queueWords } from './whoSees';

type Highlight = HighlightsAnswer['highlights'][number];

const ROLE_TITLES: Record<string, string> = {
  dev: 'Dev',
  planner: 'Planner',
  qa: 'QA',
  community: 'Community',
  contributor: 'Contributor',
  maintainer: 'Maintainer',
};

/** What the editor opens on: the people it starts with, and which field has the cursor. */
interface Editing {
  people: string[];
  focus: 'people' | 'note';
}

type Me = { login: string; roles: string[]; access: Access | null };

/** The signed-in person when they are a planner, with a planner's access: the bar and Who sees it are theirs alone. */
export function usePlanner(): Me | null {
  const { data: me } = useQuery<Me>({ queryKey: ['me'], enabled: false });
  return me?.access?.from === 'planner' && me.roles.includes('planner') ? me : null;
}

/** The bar for issue or PR `n`: nothing for anyone but a planner, nor on a closed or merged item. */
export function HighlightBar({ n, open }: { n: number; open: boolean }) {
  const me = usePlanner();
  const planner = !!me;
  const highlights = useHighlights(planner);
  const viewing = useViewAs()?.login ?? null;
  const { nameOf } = useProfiles();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removed, setRemoved] = useState<Highlight | null>(null);
  const h = highlights.get(n);
  const refresh = () => highlightChanged(qc);
  const remove = useMutation({
    mutationFn: (was: Highlight) => api<null>(`/api/highlights/${n}`, { method: 'DELETE' }).then(() => was),
    onSuccess: async (was) => {
      setRemoved(was);
      await refresh();
    },
  });
  const change = useMutation({
    mutationFn: (to: { note: string | null; for: string[] }) => put(`/api/highlights/${n}`, to),
    onSuccess: async () => {
      setRemoved(null);
      await refresh();
    },
  });
  // Another item in the same panel: nothing of this one's state carries over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets on each new number.
  useEffect(() => {
    setEditing(null);
    setRemoved(null);
    remove.reset();
    change.reset();
  }, [n]);
  if (!planner || !open) return null;
  const error = (remove.error ?? change.error)?.message;
  const errorLine = error ? <p className="hlb-error tone-danger">{error}</p> : null;

  if (removed && !h) {
    return (
      <div className="hlb-wrap">
        <Removed
          busy={change.isPending}
          onUndo={() => change.mutate({ note: removed.note, for: removed.for })}
          onGone={() => setRemoved(null)}
        />
        {errorLine}
      </div>
    );
  }
  if (editing) {
    return (
      <div className="hlb-wrap">
        <Editor n={n} current={h} start={editing} viewing={viewing} onDone={() => setEditing(null)} />
      </div>
    );
  }
  if (!h) {
    return (
      <div className="hlb-wrap">
        <button
          type="button"
          className="hlb hlb-none"
          aria-label={`Highlight #${n}`}
          onClick={() => setEditing({ people: startingAudience(undefined, viewing), focus: 'people' })}
        >
          <span className="hlb-tog">
            <IconStar size={16} aria-hidden />
            Highlight
          </span>
          <span className="hlb-body hlb-hint">for someone, with a note. Click to pick people.</span>
        </button>
        {errorLine}
      </div>
    );
  }
  return (
    <div className="hlb-wrap">
      <section className="hlb hlb-on" aria-label={`Highlight of #${n}`}>
        <button
          type="button"
          className="hlb-tog"
          aria-pressed="true"
          aria-label={`Remove the highlight of #${n}`}
          title="Remove the highlight"
          disabled={remove.isPending}
          onClick={() => remove.mutate(h)}
        >
          <IconStarFilled size={18} aria-hidden />
          Highlighted
        </button>
        <div className="hlb-body">
          <div className="hlb-line">
            <span className="muted">for</span>
            {h.for.length ? (
              h.for.map((login) => (
                <span key={login} className="hlb-chip" title={`@${login}`}>
                  {nameOf(login)}
                  <button
                    type="button"
                    aria-label={`Take ${nameOf(login)} off the highlight`}
                    disabled={change.isPending}
                    onClick={() => {
                      const rest = withoutPerson(h.for, login);
                      if (rest === 'edit') setEditing({ people: [], focus: 'people' });
                      else change.mutate({ note: h.note, for: rest });
                    }}
                  >
                    <IconX size={12} />
                  </button>
                </span>
              ))
            ) : (
              <span className="hlb-everyone">everyone</span>
            )}
            <button
              type="button"
              className="hlb-chip hlb-add"
              onClick={() => setEditing({ people: h.for, focus: 'people' })}
            >
              <IconPlus size={12} aria-hidden />
              Add
            </button>
            <span className="hlb-meta">
              by {me && h.setBy.toLowerCase() === me.login.toLowerCase() ? 'you' : nameOf(h.setBy)} ·{' '}
              <time dateTime={h.setAt} title={new Date(h.setAt).toLocaleString()}>
                {new Date(h.setAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
              </time>
            </span>
          </div>
          <div className="hlb-line">
            <button
              type="button"
              className={`hlb-note${h.note ? '' : ' empty'}`}
              aria-label={h.note ? 'Edit the note' : 'Add a note'}
              onClick={() => setEditing({ people: h.for, focus: 'note' })}
            >
              {h.note ? `“${h.note}”` : 'Add a note'}
              <IconPencil size={13} className="hlb-pencil" aria-hidden />
            </button>
          </div>
        </div>
      </section>
      {errorLine}
    </div>
  );
}

/** Just removed: Undo for a few seconds, then the dashed bar again. */
export function Removed({ busy, onUndo, onGone }: { busy: boolean; onUndo: () => void; onGone: () => void }) {
  const [left, setLeft] = useState(UNDO_SECONDS);
  useEffect(() => {
    const t = setInterval(() => setLeft((s) => s - 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) onGone();
  }, [left, onGone]);
  return (
    <div className="hlb hlb-removed" role="status">
      <span className="hlb-tog">
        <IconStar size={16} aria-hidden />
        Highlight
      </span>
      <div className="hlb-body hlb-row">
        <span className="muted">Highlight removed.</span>
        <button type="button" className="button" disabled={busy} onClick={onUndo}>
          Undo
        </button>
        <span className="hlb-meta">{Math.max(0, left)} s</span>
      </div>
    </div>
  );
}

/**
 * The bar in edit: people picked as you type (only those who can see the
 * item; none picked means everyone), the note, Cancel and Save. Escape
 * cancels without closing the side panel around it; Ctrl+Enter saves.
 */
function Editor({
  n,
  current,
  start,
  viewing,
  onDone,
}: {
  n: number;
  current: Highlight | undefined;
  start: Editing;
  viewing: string | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const { nameOf } = useProfiles();
  const [picked, setPicked] = useState<string[]>(start.people.map((l) => l.toLowerCase()));
  const [note, setNote] = useState(current?.note ?? '');
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(start.focus === 'people');
  const search = useRef<HTMLInputElement>(null);
  const noteBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    (start.focus === 'note' ? noteBox : search).current?.focus();
  }, [start.focus]);
  const people = useHighlightPeople(n, true);
  const save = useMutation({
    mutationFn: () => put(`/api/highlights/${n}`, { note: note.trim() || null, for: picked }),
    onSuccess: async () => {
      await highlightChanged(qc);
      onDone();
    },
  });
  const offered = suggested(people.data?.people ?? [], picked, query, nameOf, viewing);
  const first = offered[0];
  const canSave = !save.isPending && note.length <= MAX_HIGHLIGHT_NOTE;
  const add = (login: string) => {
    setPicked([...picked, login.toLowerCase()]);
    setQuery('');
    search.current?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // The side panel is a dialog: Escape would close it too.
      e.preventDefault();
      e.stopPropagation();
      onDone();
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSave) save.mutate();
  };
  const rolesOf = (roles: string[]) => roles.map((r) => ROLE_TITLES[r] ?? r).join(' · ');
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches Escape and Ctrl+Enter from the fields inside.
    <div className="hlb hlb-edit" onKeyDown={keys}>
      <div className="hlb-top">
        <span className="hlb-tog">
          <IconStarFilled size={18} aria-hidden />
          Highlight
        </span>
        <div className="hlb-body">
          <div className="hlb-line">
            <span className="muted">for</span>
            {picked.map((login) => (
              <span key={login} className="hlb-chip" title={`@${login}`}>
                {nameOf(login)}
                <button
                  type="button"
                  aria-label={`Remove ${nameOf(login)}`}
                  onClick={() => setPicked(picked.filter((x) => x !== login))}
                >
                  <IconX size={12} />
                </button>
              </span>
            ))}
            <input
              ref={search}
              className="hlb-search"
              role="combobox"
              aria-expanded={menu}
              aria-controls={`hlb-people-${n}`}
              aria-label="Add a person"
              placeholder={picked.length ? 'Add a person' : 'everyone · type a name to pick people'}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setMenu(true);
              }}
              onFocus={() => setMenu(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && first) {
                  e.preventDefault();
                  add(first.login);
                }
                if (e.key === 'Backspace' && !query && picked.length) setPicked(picked.slice(0, -1));
              }}
            />
          </div>
        </div>
      </div>
      {menu ? (
        <div className="hlb-menu" id={`hlb-people-${n}`} role="listbox" aria-label={`People who can see #${n}`}>
          {people.isLoading ? <div className="hlb-menu-h">Reading the team…</div> : null}
          {offered.map((p) => (
            <button
              type="button"
              key={p.login}
              role="option"
              aria-selected={p === first}
              className={`hlb-opt${p === first ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(p.login)}
            >
              <span>
                {nameOf(p.login)} <small>{rolesOf(p.roles)}</small>
              </span>
              <span className="hlb-where">{queueWords(p.queue)}</span>
              {p === first ? <kbd>↵</kbd> : null}
            </button>
          ))}
          {!people.isLoading && !offered.length ? (
            <div className="hlb-menu-h">{query.trim() ? 'Nobody who can see it' : 'Nobody else can see it'}</div>
          ) : null}
        </div>
      ) : null}
      <div className="hlb-foot">
        <input
          ref={noteBox}
          className="hlb-note-field"
          aria-label="Note"
          placeholder="A note, optional"
          maxLength={MAX_HIGHLIGHT_NOTE}
          value={note}
          onFocus={() => setMenu(false)}
          onChange={(e) => setNote(e.target.value)}
        />
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={!canSave} onClick={() => save.mutate()}>
          {picked.length ? 'Save' : 'Save for everyone'}
        </button>
      </div>
      {save.error ? <p className="hlb-error tone-danger">{save.error.message}</p> : null}
    </div>
  );
}
