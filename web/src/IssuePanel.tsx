// The issue side panel: any issue row opens it (Ctrl, Cmd or a middle click
// still goes to GitHub). Its board column, Priority, people, epic and
// milestone, and the PRs that close it with where each stands, from
// GET /api/issues/:number. The Hub stays read-only: changing any of it is
// GitHub's, a link away.

import { IconBrandGithubFilled, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { epicPath, follow, milestonePath, prPath, signIn, useNavigations } from './route';
import { Since } from './time';
import type { IssueDetail } from './types';

const OpenIssue = createContext<(n: number) => void>(() => {});
const ShownIssue = createContext<{ number: number | null; close: () => void }>({ number: null, close: () => {} });

/** A click on an issue link: the panel, unless the person asked for a new tab. */
export function useOpenIssue() {
  const open = useContext(OpenIssue);
  return (n: number) => (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    open(n);
  };
}

/** Which issue is open. The panel itself is drawn by IssuePanelHost, inside the PR panel's provider. */
export function IssuePanelProvider({ children }: { children: ReactNode }) {
  const [number, setNumber] = useState<number | null>(null);
  // A link in the panel (a PR, a person's page) leads away: the panel closes.
  const navigations = useNavigations();
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on each navigation, which `navigations` counts.
  useEffect(() => setNumber(null), [navigations]);
  const close = useCallback(() => setNumber(null), []);
  return (
    <OpenIssue.Provider value={setNumber}>
      <ShownIssue.Provider value={{ number, close }}>{children}</ShownIssue.Provider>
    </OpenIssue.Provider>
  );
}

/**
 * The issue panel, apart from its provider: each panel opens the other (a PR
 * for the issue, the issues of a PR), so each must be drawn
 * inside both providers.
 */
export function IssuePanelHost() {
  const { number, close } = useContext(ShownIssue);
  return <IssuePanel number={number} onClose={close} />;
}

function IssuePanel({ number, onClose }: { number: number | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (number != null && !d.open) d.showModal();
    if (number == null && d.open) d.close();
  }, [number]);
  useEffect(() => {
    const d = ref.current;
    const outside = (e: globalThis.MouseEvent) => {
      if (e.target === d) onClose();
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, [onClose]);
  const { data, error } = useQuery({
    queryKey: ['issue', number],
    enabled: number != null,
    staleTime: 10_000,
    // A 4xx (missing, hidden from them, not a number) won't change by asking again.
    retry: (n, e) => n < 2 && !/^(missing|4\d\d)$/.test((e as Error).message),
    queryFn: async () => {
      const r = await fetch(`/api/issues/${number}`);
      if (r.status === 401) signIn();
      if (r.status === 404) throw new Error('missing');
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as IssueDetail;
    },
  });

  return (
    <dialog ref={ref} className="pr-panel" aria-label={number ? `Issue #${number}` : 'Issue'} onClose={onClose}>
      {number != null ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>Issue #{number}</h2>
            {data ? (
              <a className="button" href={data.url} target="_blank" rel="noreferrer">
                <IconBrandGithubFilled size={16} />
                GitHub
              </a>
            ) : null}
            <button type="button" className="icon-button" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          {error ? (
            <p className="empty">
              {(error as Error).message === 'missing'
                ? `The Hub doesn't have issue #${number}, or it isn't yours to see.`
                : `Issue #${number} could not be read (${(error as Error).message}).`}
            </p>
          ) : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <IssueFacts d={data} /> : null}
        </div>
      ) : null}
    </dialog>
  );
}

function IssueFacts({ d }: { d: IssueDetail }) {
  const openPr = useOpenPr();
  const closed = d.state === 'closed';
  return (
    <div className="panel-content">
      <h3 className="panel-title">{d.title}</h3>
      <div className="pr-meta">
        {d.type ? <span className="tag tone-muted">{d.type}</span> : null}
        {d.priority ? (
          <span className={`tag tone-${d.priority === 'Urgent' ? 'danger' : 'muted'}`} title="Board Priority">
            {d.priority}
          </span>
        ) : null}
        {closed ? (
          <span className="tag tone-muted">{d.stateReason === 'not_planned' ? 'Closed, not planned' : 'Closed'}</span>
        ) : d.status ? (
          <span className="tag tone-muted" title="Board column">
            {d.status}
          </span>
        ) : (
          <span className="muted">Not on the board</span>
        )}
      </div>
      <dl className="facts">
        <dt>Assigned</dt>
        <dd>
          {d.assignees.length
            ? d.assignees.map((a, k) => (
                <span key={a}>
                  {k ? ', ' : ''}
                  <PersonLink login={a} />
                </span>
              ))
            : 'nobody'}
          {d.claimedBy ? <span className="muted"> (claimed in the Hub)</span> : null}
        </dd>
        {d.qa ? (
          <>
            <dt>QA</dt>
            <dd>
              <PersonLink login={d.qa} />
            </dd>
          </>
        ) : null}
        {d.epic ? (
          <>
            <dt>Epic</dt>
            <dd>
              <a href={epicPath(d.epic.number)} onClick={follow(epicPath(d.epic.number))}>
                #{d.epic.number} {d.epic.title}
              </a>
            </dd>
          </>
        ) : null}
        {d.milestone ? (
          <>
            <dt>Milestone</dt>
            <dd>
              <a href={milestonePath(d.milestone.number)} onClick={follow(milestonePath(d.milestone.number))}>
                {d.milestone.title}
              </a>
            </dd>
          </>
        ) : null}
        {d.sub ? (
          <>
            <dt>Sub-issues</dt>
            <dd>
              {d.sub.done} of {d.sub.total} closed
            </dd>
          </>
        ) : null}
        <dt>Opened</dt>
        <dd>
          {d.createdAt ? <Since at={d.createdAt} /> : 'unknown'}
          {d.author ? (
            <>
              {' '}
              by <PersonLink login={d.author} />
            </>
          ) : null}
          , updated <Since at={d.updatedAt} />
        </dd>
        {d.closedAt ? (
          <>
            <dt>Closed</dt>
            <dd>
              <Since at={d.closedAt} />
            </dd>
          </>
        ) : null}
        {d.labels.length ? (
          <>
            <dt>Labels</dt>
            <dd>
              {d.labels.map((l) => (
                <span key={l} className="tag tone-muted">
                  {l}
                </span>
              ))}
            </dd>
          </>
        ) : null}
      </dl>

      <h3>Pull requests</h3>
      {d.prs.length || d.merged.length ? (
        <ul className="checks">
          {d.prs.map((p) => (
            <li key={p.pr.number} className="check">
              <a href={prPath(p.pr.number)} onClick={openPr(p.pr.number)}>
                #{p.pr.number} {p.pr.title}
              </a>
              <span className="muted">{p.onHold ? 'on hold' : p.laneLabel}</span>
            </li>
          ))}
          {d.merged.map((m) => (
            <li key={m.number} className="check">
              <a href={prPath(m.number)} onClick={openPr(m.number)}>
                #{m.number} {m.title}
              </a>
              <span className="muted">
                merged <Since at={m.at} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">No PR closes it or refers to it yet.</p>
      )}
    </div>
  );
}
