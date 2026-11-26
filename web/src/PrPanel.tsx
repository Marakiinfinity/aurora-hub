// The PR side panel: any PR row opens it (Ctrl, Cmd or middle click still
// goes to GitHub). Its checks, the last review's findings, who is reviewing
// it and what it closes, without leaving the Hub.

import {
  IconBrandGithubFilled,
  IconCircleCheckFilled,
  IconCircleDashed,
  IconCircleXFilled,
  IconClockFilled,
  IconX,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { createContext, type MouseEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { PrTags } from './PrRow';
import { Ago, Since } from './time';
import type { PrCheck, PrDetail } from './types';
import { InlineCode } from './widgets';

const OpenPr = createContext<(n: number) => void>(() => {});

/** A click on a PR link: the panel, unless the person asked for a new tab. */
export function useOpenPr() {
  const open = useContext(OpenPr);
  return (n: number) => (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    open(n);
  };
}

export function PrPanelProvider({ children }: { children: ReactNode }) {
  const [number, setNumber] = useState<number | null>(null);
  return (
    <OpenPr.Provider value={setNumber}>
      {children}
      <PrPanel number={number} onClose={() => setNumber(null)} />
    </OpenPr.Provider>
  );
}

const checkIcon: Record<PrCheck['state'], ReactNode> = {
  failure: <IconCircleXFilled size={15} className="tone-danger" />,
  pending: <IconClockFilled size={15} className="tone-amber" />,
  success: <IconCircleCheckFilled size={15} className="tone-success" />,
  neutral: <IconCircleDashed size={15} className="muted" />,
};

function PrPanel({ number, onClose }: { number: number | null; onClose: () => void }) {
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
    queryKey: ['pr', number],
    enabled: number != null,
    staleTime: 10_000,
    queryFn: async () => {
      const r = await fetch(`/api/prs/${number}`);
      if (r.status === 401) location.assign('/signin');
      if (!r.ok) throw new Error(r.status === 404 ? 'This PR is no longer open.' : `${r.status}`);
      return (await r.json()) as PrDetail;
    },
  });

  return (
    <dialog ref={ref} className="pr-panel" aria-label={number ? `PR #${number}` : 'PR'} onClose={onClose}>
      {number != null ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>PR #{number}</h2>
            {data ? (
              <a className="button" href={data.pr.url} target="_blank" rel="noreferrer">
                <IconBrandGithubFilled size={16} />
                GitHub
              </a>
            ) : null}
            <button type="button" className="icon-button" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          {error ? <p className="empty">{(error as Error).message}</p> : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <Detail d={data} /> : null}
        </div>
      ) : null}
    </dialog>
  );
}

function Detail({ d }: { d: PrDetail }) {
  const p = d.pr;
  const failed = d.checks.filter((c) => c.state === 'failure').length;
  return (
    <div className="panel-content">
      <h3 className="panel-title">{p.title}</h3>
      <div className="pr-meta">
        <span className="author">
          {p.author ?? 'ghost'}
          {p.outside ? ' · outside' : ''}
          {p.draft ? ' · draft' : ''}
        </span>
        <PrTags pr={p} />
        {p.conflicting ? <span className="tag tone-danger">needs rebase</span> : null}
        {p.additions != null ? (
          <span className="diff">
            <span className="add">+{p.additions}</span> <span className="del">−{p.deletions ?? 0}</span>
          </span>
        ) : null}
      </div>
      <dl className="facts">
        <dt>Branch</dt>
        <dd>
          <code>
            {d.headRepo && !d.headRepo.startsWith('Aurora-Viewer/') ? `${d.headRepo}:` : ''}
            {d.headRef}
          </code>{' '}
          → <code>{d.baseRef}</code>
        </dd>
        <dt>Opened</dt>
        <dd>
          <Since at={d.createdAt} />, updated <Since at={p.updatedAt} />
        </dd>
        {p.labels.length ? (
          <>
            <dt>Labels</dt>
            <dd>
              {p.labels.map((l) => (
                <span key={l} className="tag tone-muted">
                  {l}
                </span>
              ))}
            </dd>
          </>
        ) : null}
        {p.reviewing.length ? (
          <>
            <dt>Reviewing</dt>
            <dd className="tone-teal">{p.reviewing.join(', ')}, now</dd>
          </>
        ) : null}
        {d.autoMerge ? (
          <>
            <dt>Auto-merge</dt>
            <dd>on</dd>
          </>
        ) : null}
        {d.closes.length ? (
          <>
            <dt>Closes</dt>
            <dd>
              {d.closes.map((i) => (
                <div key={i.number}>
                  <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
                    #{i.number}
                  </a>{' '}
                  {i.title}
                </div>
              ))}
            </dd>
          </>
        ) : null}
      </dl>

      <h3>Checks{d.checks.length ? ` (${d.checks.length}${failed ? `, ${failed} failed` : ''})` : ''}</h3>
      {d.checks.length ? (
        <ul className="checks">
          {d.checks.map((c) => (
            <li key={`${c.name}-${c.startedAt}`} className="check">
              {checkIcon[c.state]}
              {c.url ? (
                <a href={c.url} target="_blank" rel="noreferrer">
                  {c.name}
                </a>
              ) : (
                <span>{c.name}</span>
              )}
              <span className="ago">{c.startedAt ? <Ago at={c.startedAt} /> : null}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">No checks reported.</p>
      )}

      <h3>Last review</h3>
      {d.review ? (
        <div className="panel-review">
          <p>
            <span className={`tag tone-${reviewTone(p.review.state)}`}>{p.review.label}</span>{' '}
            <span className="muted">
              by {d.review.author ?? 'someone'}, <Since at={d.review.at} /> ·{' '}
              <a href={d.review.url} target="_blank" rel="noreferrer">
                read it
              </a>
            </span>
          </p>
          {d.review.note ? (
            <p>
              <InlineCode text={d.review.note} />
            </p>
          ) : null}
          {d.review.decisions.length ? (
            <ul className="decisions">
              {d.review.decisions.map((x) => (
                <li key={x}>
                  <InlineCode text={x} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (
        <p className="empty">Not reviewed yet.</p>
      )}
    </div>
  );
}

const reviewTone = (s: string) => ({ Ok: 'success', Warn: 'warn', Fail: 'danger', Done: 'violet' })[s] ?? 'muted';
