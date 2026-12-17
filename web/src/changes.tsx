// What changed since your last visit (src/domain/changes.ts): the open PRs'
// state as you last saw it, kept in this browser for each person signed in,
// compared with now. A mark on each PR that is new or moved, and a chip at
// the top that lists them with the ones merged or closed meanwhile.
//
// "Seen" is what the page showed while you could see it: stored when it is
// hidden or left (what it showed at that moment, not what a background tab
// fetched afterwards), and every 10 minutes while it stays in view (a wall
// display). The marks compare with the visit before; back after half an hour
// away, the page compares with what it showed when you left.

import { IconSparkles, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { type Changes, changesSince, parseSeen, type Seen, snapshotSeen } from '../../src/domain/changes';
import { useOpenPr } from './PrPanel';
import { follow, prPath, signIn } from './route';
import { Since } from './time';
import type { PrView, SessionUser } from './types';

/** Away this long, the page compares with what it showed when you left. */
const AWAY_MS = 30 * 60_000;
/** Kept in view this long, what it shows counts as seen. */
const IN_VIEW_MS = 10 * 60_000;

const keyOf = (login: string) => `hub-seen:${login.toLowerCase()}`;
function read(login: string): Seen | null {
  try {
    return parseSeen(localStorage.getItem(keyOf(login)));
  } catch {
    return null;
  }
}
function write(login: string, seen: Seen) {
  try {
    localStorage.setItem(keyOf(login), JSON.stringify(seen));
  } catch {
    // storage blocked: every visit is a first one
  }
}

interface ChangesState {
  seenAt: string | null;
  changes: Changes;
  byPr: Map<number, string[]>;
  prs: PrView[];
  markAllSeen: () => void;
}
const NONE: ChangesState = {
  seenAt: null,
  changes: { changed: [], gone: [] },
  byPr: new Map(),
  prs: [],
  markAllSeen: () => {},
};
const Ctx = createContext<ChangesState>(NONE);

/** Every mark reads this: one request and one comparison for the whole page. */
export function useChanges() {
  return useContext(Ctx);
}

export function ChangesProvider({ children }: { children: ReactNode }) {
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  const login = me?.login ?? null;
  // Every open PR, hidden ones included: refreshed when the Hub pushes a change (live.ts).
  const { data: prs } = useQuery<PrView[]>({
    queryKey: ['page', 'prs'],
    staleTime: 10_000,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const r = await fetch('/api/prs', { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { items: PrView[] }).items;
    },
  });
  // The visit the marks compare with; null on a first one.
  const [baseline, setBaseline] = useState<Seen | null>(null);
  const loadedFor = useRef<string | null>(null);
  const latest = useRef<PrView[] | undefined>(undefined);
  latest.current = prs;
  // What the page showed when it was last hidden, and when.
  const shown = useRef<{ seen: Seen; at: number } | null>(null);

  useEffect(() => {
    if (!login || !prs || loadedFor.current === login) return;
    loadedFor.current = login;
    const stored = read(login);
    setBaseline(stored);
    // A first visit: from now on there is something to compare with.
    if (!stored) write(login, snapshotSeen(prs, new Date().toISOString()));
  }, [login, prs]);

  useEffect(() => {
    if (!login) return;
    const now = () => (latest.current ? snapshotSeen(latest.current, new Date().toISOString()) : null);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        const seen = now();
        if (seen) {
          write(login, seen);
          shown.current = { seen, at: Date.now() };
        }
      } else if (shown.current && Date.now() - shown.current.at >= AWAY_MS) {
        // Back after a while: what changed since you left, not since the day before.
        setBaseline(shown.current.seen);
        shown.current = null;
      }
    };
    // A page closed while in view (Safari may skip visibilitychange): what it showed.
    const onHide = () => {
      if (document.visibilityState !== 'hidden') {
        const seen = now();
        if (seen) write(login, seen);
      }
    };
    const inView = setInterval(() => {
      if (document.visibilityState === 'visible') {
        const seen = now();
        if (seen) write(login, seen);
      }
    }, IN_VIEW_MS);
    addEventListener('visibilitychange', onVisibility);
    addEventListener('pagehide', onHide);
    return () => {
      clearInterval(inView);
      removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', onHide);
    };
  }, [login]);

  const changes = changesSince(baseline, prs ?? []);
  const value: ChangesState = {
    seenAt: baseline?.at ?? null,
    changes,
    byPr: new Map(changes.changed.map((c) => [c.number, c.what])),
    prs: prs ?? [],
    markAllSeen: () => {
      if (!login || !prs) return;
      const seen = snapshotSeen(prs, new Date().toISOString());
      write(login, seen);
      setBaseline(seen);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** On a PR row or card: what changed since your last visit, if anything. */
export function ChangeMark({ number }: { number: number }) {
  const what = useChanges().byPr.get(number);
  if (!what) return null;
  // A dot: what changed is in its name (a screen reader says it, a mouse shows it); the header's chip lists them all.
  const label = `Changed since your last visit: ${what.join(', ')}`;
  return <span className="change-mark" role="img" aria-label={label} title={label} />;
}

/** The header's chip: how many PRs changed, and the list of them. */
export function ChangesChip() {
  const { seenAt, changes, prs, markAllSeen } = useChanges();
  const [open, setOpen] = useState(false);
  const count = changes.changed.length + changes.gone.length;
  if (!seenAt || !count) return null;
  return (
    <>
      <button
        type="button"
        className="changes-chip"
        title="What changed since your last visit"
        aria-label={`${count} changed since your last visit`}
        onClick={() => setOpen(true)}
      >
        <IconSparkles size={15} />
        {count}
        <span className="changes-label"> changed</span>
      </button>
      {open ? (
        <ChangesDialog
          changes={changes}
          prs={prs}
          seenAt={seenAt}
          onSeen={markAllSeen}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ChangesDialog({
  changes,
  prs,
  seenAt,
  onSeen,
  onClose,
}: {
  changes: Changes;
  prs: PrView[];
  seenAt: string;
  onSeen: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively; this is the backdrop click.
    <dialog
      ref={ref}
      className="dialog"
      aria-label="Since your last visit"
      onClose={onClose}
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-body">
        <header className="dialog-head">
          <h2>
            Since your last visit, <Since at={seenAt} />
          </h2>
          <button
            type="button"
            className="button"
            onClick={() => {
              onSeen();
              ref.current?.close();
            }}
          >
            Mark all seen
          </button>
          <button type="button" className="icon-button" title="Close" onClick={() => ref.current?.close()}>
            <IconX size={18} />
          </button>
        </header>
        {changes.changed.length ? (
          <ul className="prs changes-list">
            {changes.changed.map((c) => {
              const pr = byNumber.get(c.number);
              return pr ? <ChangedRow key={c.number} pr={pr} what={c.what} /> : null;
            })}
          </ul>
        ) : null}
        {changes.gone.length ? (
          <>
            <h3 className="changes-gone">Merged or closed</h3>
            <ul className="prs changes-list">
              {changes.gone.map((n) => (
                <li key={n} className="pr">
                  <div className="pr-head">
                    <a
                      className="pr-number"
                      href={prPath(n)}
                      onClick={(e) => {
                        follow(prPath(n))(e);
                        if (e.defaultPrevented) ref.current?.close();
                      }}
                    >
                      #{n}
                    </a>
                    <span className="muted">no longer open</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </dialog>
  );
}

function ChangedRow({ pr, what }: { pr: PrView; what: string[] }) {
  const open = useOpenPr()(pr.number);
  return (
    <li className={`pr status-${pr.status}`}>
      <div className="pr-head">
        <a className="pr-number" href={prPath(pr.number)} onClick={open}>
          #{pr.number}
        </a>
        <a className="pr-title" href={prPath(pr.number)} onClick={open} title={pr.title}>
          {pr.title}
        </a>
      </div>
      <div className="pr-meta">
        {what.map((w) => (
          <span key={w} className="tag tone-violet">
            {w}
          </span>
        ))}
      </div>
    </li>
  );
}
