// The PR side panel: any PR row opens it (Ctrl, Cmd or middle click still
// goes to GitHub). Its checks, the last review's findings, what its
// description misses, who is reviewing it and the issues it closes or refers to, without leaving the Hub. The PR page (PrPage.tsx)
// shows the same, at its own address.

import {
  IconBrandGithubFilled,
  IconCircleCheckFilled,
  IconCircleDashed,
  IconCircleXFilled,
  IconClockFilled,
  IconExternalLink,
  IconX,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  Fragment,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { agentsText } from './agents';
import { HighlightBar } from './HighlightBar';
import { useOpenIssue } from './IssuePanel';
import { PersonLink } from './PersonLink';
import { follow, issuePath, prPath, signIn, useNavigations } from './route';
import { ReviewOnPc } from './starts';
import { Ago, Since } from './time';
import type { PrCheck, PrDetail, PrView, PullsModel } from './types';
import { WhoSeesIt } from './WhoSeesIt';
import { Avatar, prReason } from './WorkRow';
import { InlineCode, Pending, useWidget } from './widgets';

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
  // A link in the panel (an author's page, say) leads away: the panel closes.
  const navigations = useNavigations();
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on each navigation, which `navigations` counts.
  useEffect(() => setNumber(null), [navigations]);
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
  const { data, error } = usePrDetail(number);

  return (
    <dialog
      ref={ref}
      className="pr-panel"
      aria-label={number ? `PR #${number}` : 'PR'}
      onClose={onClose}
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
      onCancel={onClose}
    >
      {number != null ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>PR #{number}</h2>
            <a
              className="button"
              href={prPath(number)}
              title="Open it as a page, with its own address"
              onClick={(e) => {
                follow(prPath(number))(e);
                if (e.defaultPrevented) onClose();
              }}
            >
              <IconExternalLink size={16} />
              Page
            </a>
            {data ? (
              <a className="button" href={data.summary.url} target="_blank" rel="noreferrer">
                <IconBrandGithubFilled size={16} />
                GitHub
              </a>
            ) : null}
            <button type="button" className="icon-button" aria-label="Close" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          {error ? (
            (error as Error).message === 'missing' ? (
              <p className="empty">{prError(error, number)}</p>
            ) : (
              <Pending error={error} />
            )
          ) : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <Detail number={number} d={data} /> : null}
        </div>
      ) : null}
    </dialog>
  );
}

/** One PR in full, from GET /api/prs/:number; a 404 says the Hub doesn't have it. */
export function usePrDetail(number: number | null) {
  return useQuery({
    queryKey: ['pr', number],
    enabled: number != null,
    staleTime: 10_000,
    // A claim or a release on its way to GitHub: read again until it is made.
    refetchInterval: (q) => ((q.state.data as PrDetail | undefined)?.claim?.pending ? 3_000 : false),
    // A 4xx (missing, or not a PR number) won't change by asking again.
    retry: (n, e) => n < 2 && !/^(missing|4\d\d)$/.test((e as Error).message),
    queryFn: async () => {
      const r = await fetch(`/api/prs/${number}`);
      if (r.status === 401) signIn();
      if (r.status === 404) throw new Error('missing');
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as PrDetail;
    },
  });
}

/** The error as a sentence. */
export function prError(e: unknown, number: number) {
  return (e as Error).message === 'missing'
    ? `The Hub doesn't have PR #${number}: a bot's, or not read from GitHub yet.`
    : `PR #${number} could not be read (${(e as Error).message}).`;
}

/** `asPage`: on the PR's own page, whose bar names it: no title of its own. */
export function Detail({ number, d, asPage = false }: { number: number; d: PrDetail; asPage?: boolean }) {
  const openIssue = useOpenIssue();
  // `p`, the card view, only while it is open.
  const p = d.pr;
  const s = d.summary;
  const failed = d.checks.filter((c) => c.state === 'failure').length;
  // Its row's own line (Pull requests): what it waits on, in the state's colour, its lane and how long in it.
  const { data: pulls } = useWidget<PullsModel<PrView>>('pulls');
  const row = pulls?.rows.find((r) => r.pr.number === number);
  const lane = row ? pulls?.lanes.find((l) => l.id === row.lane)?.label : null;
  const reason = p ? prReason(p) : null;
  // What blocks it first: a review that needs a decision or found blockers, before checks that pass.
  const reviewFirst = !!p && (p.review.state === 'Warn' || p.review.state === 'Fail') && !failed;
  const checks = (
    <>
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
    </>
  );
  const done = d.state !== 'open';
  const lastReview = (
    <>
      <h3>Last review</h3>
      {d.review ? (
        <div className="panel-review">
          <p>
            {p ? (
              <span className={`tag tone-${reviewTone(p.review.state)}`}>{REVIEW_WORDS[p.review.state]}</span>
            ) : null}{' '}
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
        <p className="empty">{done ? 'Not reviewed.' : 'Not reviewed yet.'}</p>
      )}
    </>
  );
  return (
    <div className="panel-content">
      {asPage ? null : <h3 className="panel-title">{s.title}</h3>}
      {d.state === 'merged' && d.mergedAt ? (
        // A merge is marked kindly (PRODUCT.md, the voice).
        <p className="panel-lead">
          Merged <Since at={d.mergedAt} />
          {s.author ? ` · thanks, ${s.author}!` : ''}
        </p>
      ) : p && (reason || lane) ? (
        <p className="panel-lead">
          {reason ? <span className={`row-reason tone-${reason.tone ?? 'muted'}`}>{reason.text}</span> : null}
          {lane && lane !== reason?.text ? (
            <span className="muted">
              {reason ? ' · ' : ''}
              {lane}
            </span>
          ) : null}
          {row?.since ? (
            <span className={row.age && row.age !== 'fresh' ? `age-${row.age}` : 'muted'}>
              {' · '}
              <Ago at={row.since} /> in it
            </span>
          ) : null}
        </p>
      ) : null}
      <div className="pr-meta">
        <span className="author">
          {s.author ? <Avatar login={s.author} /> : 'a deleted account'}
          {p?.outside ? ' · contributor' : ''}
          {p?.draft ? ' · draft' : ''}
        </span>
        {p ? null : (
          <span className="tag tone-muted">
            {d.state === 'merged' ? 'Merged' : d.state === 'closed' ? 'Closed' : 'Open'}
          </span>
        )}
        {p?.conflicting && reason?.text !== 'Conflicts with main' ? (
          <span className="tag tone-danger">needs rebase</span>
        ) : null}
        {s.additions != null ? (
          <span className="diff">
            <span className="add">+{s.additions}</span> <span className="del">−{s.deletions ?? 0}</span>
          </span>
        ) : null}
      </div>
      <HighlightBar n={number} open={d.state === 'open'} />
      <dl className="facts">
        {/* What isn't known isn't drawn: no lone arrow, no "unknown". */}
        {d.headRef ? (
          <>
            <dt>Branch</dt>
            <dd>
              <code>
                {d.headRepo && !d.headRepo.startsWith('Aurora-Viewer/') ? `${d.headRepo}:` : ''}
                {d.headRef}
              </code>
              {d.baseRef ? (
                <>
                  {' '}
                  → <code>{d.baseRef}</code>
                </>
              ) : null}
            </dd>
          </>
        ) : null}
        {d.createdAt ? (
          <>
            <dt>Opened</dt>
            <dd>
              <Since at={d.createdAt} />
              {p ? (
                <>
                  , updated <Since at={p.updatedAt} />
                </>
              ) : null}
            </dd>
          </>
        ) : p ? (
          <>
            <dt>Updated</dt>
            <dd>
              <Since at={p.updatedAt} />
            </dd>
          </>
        ) : null}
        {d.mergedAt || d.closedAt ? (
          <>
            <dt>{d.mergedAt ? 'Merged' : 'Closed'}</dt>
            <dd>
              <Since at={d.mergedAt ?? d.closedAt} />
            </dd>
          </>
        ) : null}
        {s.labels.length ? (
          <>
            <dt>Labels</dt>
            <dd>
              {s.labels.map((l) => (
                <span key={l} className="tag tone-muted">
                  {l}
                </span>
              ))}
            </dd>
          </>
        ) : null}
        {p?.reviewing.length ? (
          <>
            <dt>Reviewing</dt>
            <dd className="tone-teal">{p.reviewing.join(', ')}, now</dd>
          </>
        ) : null}
        {p?.agents?.length ? (
          <>
            <dt>Claude now</dt>
            <dd className="tone-teal">{agentsText(p.agents)}</dd>
          </>
        ) : null}
        {d.autoMerge ? (
          <>
            <dt>Auto-merge</dt>
            <dd>on</dd>
          </>
        ) : null}
        {(
          [
            ['Closes', d.closes],
            ['Refs', d.refs],
          ] as const
        ).map(([term, list]) =>
          list.length ? (
            <Fragment key={term}>
              <dt>{term}</dt>
              <dd>
                {list.map((i) => (
                  <div key={i.number}>
                    {/* Its own panel; a modified click, its page, as a PR's link does. */}
                    <a className="pr-number" href={issuePath(i.number)} onClick={openIssue(i.number)}>
                      #{i.number}
                    </a>{' '}
                    {i.title}
                  </div>
                ))}
              </dd>
            </Fragment>
          ) : null,
        )}
      </dl>
      {d.claim && p ? <ReviewClaim number={p.number} claim={d.claim} /> : null}
      <WhoSeesIt n={number} open={d.state === 'open'} />

      {reviewFirst ? lastReview : checks}

      {d.description?.problems.length ? (
        <>
          <h3>Description ({d.description.problems.length} missing)</h3>
          <ul className="decisions description">
            {d.description.problems.map((x) => (
              <li key={x.part}>
                <CheckText text={x.text} link={d.description?.templateUrl ?? ''} />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {reviewFirst ? checks : lastReview}
    </div>
  );
}

/**
 * A description check sentence: its `code` and **bold**, and the template's
 * link. Only that one address becomes a link: the sentences quote the
 * author's own headings, which may hold links of their own.
 */
function CheckText({ text, link }: { text: string; link: string }) {
  const parts = link ? text.split(`](${link})`) : [text];
  return (
    <>
      {parts.map((part, i) => {
        const open = i < parts.length - 1 ? part.lastIndexOf('[') : -1;
        if (open < 0) {
          // A part before `](link)` without its [ was never a link: put the text back.
          const rest = i < parts.length - 1 ? `${part}](${link})` : part;
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of one string
          return <InlineCode key={i} text={rest} />;
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of one string
          <span key={i}>
            <InlineCode text={part.slice(0, open)} />
            <a href={link} target="_blank" rel="noreferrer">
              {part.slice(open + 1)}
            </a>
          </span>
        );
      })}
    </>
  );
}

// Approved is quiet (green is a status dot's), a decision orange, blockers red; violet is for choices.
const reviewTone = (s: string) => ({ Warn: 'warn', Fail: 'danger' })[s] ?? 'muted';
/** A review's verdict in words, as the rows say it (no REVIEW WARN). */
const REVIEW_WORDS: Record<string, string> = {
  Ok: 'Approved',
  Warn: 'Needs a decision',
  Fail: 'Found blockers',
  Done: 'Reviewed',
  Pending: 'Waiting for a review',
};

/**
 * Its review claims (#101, PR 11a): who claimed it and whether it went stale,
 * a re-review held for its previous reviewer, and the reader's Claim or
 * Release, made on GitHub as their assignment.
 */
function ReviewClaim({ number, claim }: { number: number; claim: NonNullable<PrDetail['claim']> }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: 'claim' | 'release') => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/prs/${number}/review/${what}`, { method: 'POST' });
      if (r.status === 401) signIn();
      if (!r.ok) {
        const e = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(e?.error ?? `${r.status}`);
      }
      await qc.invalidateQueries({ queryKey: ['pr', number] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const mine = (claim.mine && claim.pending !== 'release') || claim.pending === 'claim';
  return (
    <div className="review-claim">
      <dl className="facts">
        {claim.claims.length ? (
          <>
            <dt>Claimed by</dt>
            <dd>
              {claim.claims.map((c) => (
                <div key={c.login}>
                  <PersonLink login={c.login} />
                  {c.since ? (
                    <>
                      {', '}
                      <Since at={c.since} />
                    </>
                  ) : null}
                  {c.stale ? ' ' : null}
                  {c.stale ? (
                    <span className="tag tone-amber" title="Still theirs: ask them before taking it">
                      no word for {c.days} days
                    </span>
                  ) : null}
                </div>
              ))}
            </dd>
          </>
        ) : null}
        {claim.hold ? (
          <>
            <dt>Re-review</dt>
            <dd>
              for <PersonLink login={claim.hold.reviewer} />, open to anyone in{' '}
              {Math.max(1, Math.ceil((Date.parse(claim.hold.until) - Date.now()) / 3_600_000))} h
            </dd>
          </>
        ) : null}
      </dl>
      {/* Never on their own PR: nothing to press. */}
      {claim.posting === 'on' && claim.refusal !== 'it is your own PR' ? (
        <div className="review-claim-actions">
          {claim.pending ? (
            <span className="hint">
              {claim.pending === 'claim' ? 'Claiming it on GitHub…' : 'Releasing it on GitHub…'}
            </span>
          ) : null}
          {mine ? (
            <button type="button" className="button" disabled={busy} onClick={() => void act('release')}>
              Release your claim
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={busy || !!claim.refusal}
              title={claim.refusal ?? undefined}
              onClick={() => void act('claim')}
            >
              Claim the review
            </button>
          )}
          {/* Or on one of their PCs: claimed once Claude started there (./starts.tsx). */}
          {mine || !claim.refusal ? <ReviewOnPc n={number} /> : null}
          <span className="hint">
            {mine
              ? 'Release it once your review hands it on (❌, ⚠️, changes asked), or if you stop; a ✅ keeps it.'
              : claim.refusal
                ? `Not yours to claim: ${claim.refusal}.`
                : 'Before you read it: you are assigned on GitHub, so nobody else reviews it meanwhile.'}
          </span>
        </div>
      ) : null}
      {error ? <p className="hint tone-danger">{error}</p> : null}
    </div>
  );
}
