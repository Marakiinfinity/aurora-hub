// The issue side panel: any issue row opens it (Ctrl, Cmd or a middle click
// still goes to GitHub). Its board column, Priority, people, epic and
// milestone, and the PRs that close it with where each stands, from
// GET /api/issues/:number. With `writes.issues` on, it also comments as the
// reader (their leave given in Settings), and closes or reopens for a
// planner or a maintainer (src/http/issue-writes.ts); with `writes.status`
// on, a planner names its QA. One the reader may take has Claim and Start on
// my PC (src/http/take.ts). Anything else is GitHub's, a link away.

import { IconBrandGithubFilled, IconExternalLink, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
import { draftProblems } from '../../src/domain/draft-check';
import { DRAFT_WORDS } from '../../src/domain/drafts';
import { agentsText } from './agents';
import { ClaimButton } from './ClaimButton';
import { HighlightBar } from './HighlightBar';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { QaPicker } from './QaPicker';
import { epicPath, follow, issuePath, milestonePath, prPath, signIn, useNavigations } from './route';
import { openSettingsAt } from './Settings';
import { StartOnPc } from './starts';
import { Since } from './time';
import type { IssueDetail } from './types';
import { WhoSeesIt } from './WhoSeesIt';
import { Avatar } from './WorkRow';
import { Pending } from './widgets';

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
  const { data, error } = useIssueDetail(number);

  return (
    <dialog
      ref={ref}
      className="pr-panel"
      aria-label={number ? `Issue #${number}` : 'Issue'}
      onClose={onClose}
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel.
      onCancel={onClose}
    >
      {number != null ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2>Issue #{number}</h2>
            <a
              className="button"
              href={issuePath(number)}
              title="Open it as a page, with its own address"
              onClick={(e) => {
                follow(issuePath(number))(e);
                if (e.defaultPrevented) onClose();
              }}
            >
              <IconExternalLink size={16} />
              Page
            </a>
            {data ? (
              <a className="button" href={data.url} target="_blank" rel="noreferrer">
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
              <p className="empty">{issueError(error, number)}</p>
            ) : (
              <Pending error={error} />
            )
          ) : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <IssueView d={data} /> : null}
        </div>
      ) : null}
    </dialog>
  );
}

/** One issue in full, from GET /api/issues/:number; a 404 says the Hub doesn't have it, or it isn't theirs to see. */
export function useIssueDetail(number: number | null) {
  return useQuery({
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
}

export function issueError(e: unknown, number: number) {
  return (e as Error).message === 'missing'
    ? `The Hub doesn't have issue #${number}, or it isn't yours to see.`
    : `Issue #${number} could not be read (${(e as Error).message}).`;
}

/**
 * What the panel and the issue page show: its facts, then On GitHub. `asPage`: on the issue's own
 * page, whose bar names it: no title of its own.
 */
export function IssueView({ d, asPage = false }: { d: IssueDetail; asPage?: boolean }) {
  return (
    <>
      <IssueFacts d={d} asPage={asPage} />
      {/* Its own draft per issue: one typed here never goes on another the panel opens next. */}
      {d.github ? <IssueWrites key={d.number} d={d} /> : null}
    </>
  );
}

function IssueFacts({ d, asPage }: { d: IssueDetail; asPage: boolean }) {
  const openPr = useOpenPr();
  const closed = d.state === 'closed';
  const me = useQuery<{ login: string }>({ queryKey: ['me'], enabled: false }).data?.login?.toLowerCase();
  // Assigned to the reader, a claim included (the detail's assignees carry it).
  const mine = !!me && d.assignees.some((a) => a.toLowerCase() === me);
  return (
    <div className="panel-content">
      {asPage ? null : <h3 className="panel-title">{d.title}</h3>}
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
      <HighlightBar n={d.number} open={!closed} />
      {/* Theirs already: started on one of their PCs (./starts.tsx). Theirs to claim (src/http/take.ts):
          claimed here, or started, which claims it once started. The signed-in reader's own, as
          the panel's comment is, View as or not. */}
      {/* Theirs to test: the way to the test page, as the Test bench has it. */}
      {!closed && me && d.qa?.toLowerCase() === me ? (
        <div className="start-row">
          <a className="button" href={`/qa/test/${d.number}`} onClick={follow(`/qa/test/${d.number}`)}>
            Start test
          </a>
        </div>
      ) : null}
      {!closed && d.type !== 'Epic' && (mine || d.claimable) ? (
        <div className="start-row">
          {d.claimable && !mine ? <ClaimButton n={d.number} explain /> : null}
          <StartOnPc n={d.number} />
        </div>
      ) : null}
      <dl className="facts">
        <dt>Assigned</dt>
        <dd>
          {d.assignees.length
            ? d.assignees.map((a, k) => (
                <span key={a}>
                  {k ? ' ' : ''}
                  <Avatar login={a} />
                </span>
              ))
            : 'nobody'}
          {d.claimedBy ? <span className="muted"> (claimed in the Hub)</span> : null}
        </dd>
        {d.agents?.length ? (
          <>
            <dt>Claude now</dt>
            <dd className="tone-teal" title="Claude sessions on it now, from their reporters">
              {agentsText(d.agents)}
            </dd>
          </>
        ) : null}
        {d.qaPick ? (
          <>
            <dt>QA</dt>
            <dd>
              {/* A planner names it here: the board's QA field and the qa-assigned label on GitHub. */}
              <QaPicker
                key={d.number}
                number={d.number}
                current={d.qa}
                options={d.qaPick.options}
                pending={d.qaPick.pending}
              />
            </dd>
          </>
        ) : d.qa ? (
          <>
            <dt>QA</dt>
            <dd>
              <Avatar login={d.qa} />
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
      <WhoSeesIt n={d.number} open={!closed} />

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
        <p className="empty">
          {d.state === 'closed' ? 'No PR closed it or referred to it.' : 'No PR closes it or refers to it yet.'}
        </p>
      )}
    </div>
  );
}

type Mode = 'comment' | 'close' | 'reopen';
const REASONS = [
  ['completed', 'Completed'],
  ['not_planned', 'Not planned'],
  ['duplicate', 'Duplicate of'],
] as const;

/**
 * Comment, close and reopen, as the reader (#101): a comment first, then the
 * Hub closes or reopens it, as the Viewer's "Reply and close" asks. The
 * draft check holds back what the comment may not say.
 */
function IssueWrites({ d }: { d: IssueDetail }) {
  const qc = useQueryClient();
  const g = d.github;
  const [mode, setMode] = useState<Mode>('comment');
  const [text, setText] = useState('');
  const [reason, setReason] = useState<(typeof REASONS)[number][0]>('completed');
  const [duplicateOf, setDuplicateOf] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  /** The text the panel put in, followed while they haven't changed it: a summary that fits the reason. */
  const [started, setStarted] = useState('');
  /** Their agent's draft put in, by when it was written: a newer one comes in while they haven't typed. */
  const [drafted, setDrafted] = useState<string | null>(null);
  /** A close or a reopen drafted that the issue no longer allows: put in as a comment, and why. */
  const [notAs, setNotAs] = useState<string | null>(null);
  const draft = g?.draft ?? null;
  if (g && draft && draft.at !== drafted && text === started && draft.kind !== 'report') {
    // Only what may be posted now: the issue closed, reopened, or named by an open PR since.
    const allowed = draft.kind === 'comment' || (draft.kind === 'close' ? g.close : g.reopen);
    setDrafted(draft.at);
    setMode(allowed ? draft.kind : 'comment');
    setNotAs(
      allowed
        ? null
        : `Drafted as ${DRAFT_WORDS[draft.kind]}, which isn't possible here now${g.noClose && draft.kind === 'close' ? `: ${g.noClose}` : ''}. Its text is in the comment.`,
    );
    setText(draft.text);
    // The agent's words are theirs: a mode or a reason picked doesn't replace them with the panel's start.
    setStarted('');
    if (draft.kind === 'close' && allowed) {
      setReason(draft.reason ?? 'completed');
      setDuplicateOf(draft.duplicateOf ? String(draft.duplicateOf) : '');
    }
  }
  const discard = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/issues/${d.number}/draft/discard`, { method: 'POST' });
      if (r.status === 401) signIn();
      if (!r.ok && r.status !== 404) {
        const e = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(e?.error ?? `${r.status}`);
      }
      setText('');
      setStarted('');
      setMode('comment');
      setReason('completed');
      setDuplicateOf('');
      setNotAs(null);
      setMessage({ tone: 'success', text: 'Discarded: the draft is gone.' });
      void qc.invalidateQueries({ queryKey: ['issue', d.number] });
    } catch (err) {
      setMessage({ tone: 'danger', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  if (!g) return null;
  if (g.needs === 'grant')
    return (
      <section className="panel-content issue-writes">
        <h3>On GitHub</h3>
        {draft ? <p className="hint">Your agent drafted {DRAFT_WORDS[draft.kind]} on this issue.</p> : null}
        <p className="hint">
          {draft ? 'Read it and post it here, as you,' : 'Comment here, as you,'} once you let the Hub comment as you.{' '}
          <button type="button" className="link-button" onClick={() => openSettingsAt('github')}>
            Allow it in Settings
          </button>
        </p>
      </section>
    );
  const problems = draftProblems(text);
  /**
   * A close's start, as "Reply and close" asks: the PRs that fixed it, or the issue it
   * repeats; theirs to complete. It follows the reason while they haven't changed it.
   */
  const startOf = (m: Mode, r: typeof reason, dup: string) =>
    m !== 'close'
      ? ''
      : r === 'completed' && d.merged.length
        ? `Fixed by ${d.merged.map((p) => `#${p.number}`).join(', ')}.`
        : r === 'duplicate' && dup
          ? `Duplicate of #${dup}.`
          : '';
  const restart = (m: Mode, r: typeof reason, dup: string) => {
    if (text !== started) return;
    const next = startOf(m, r, dup);
    setText(next);
    setStarted(next);
  };
  const pick = (m: Mode) => {
    setMode(m);
    setMessage(null);
    restart(m, reason, duplicateOf);
  };
  const send = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const path = mode === 'comment' ? 'comments' : mode;
      const body =
        mode === 'close'
          ? { text, reason, duplicateOf: reason === 'duplicate' ? Number(duplicateOf) : undefined }
          : { text };
      const r = await fetch(`/api/issues/${d.number}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.status === 401) signIn();
      if (!r.ok) {
        const e = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(e?.error ?? `${r.status}`);
      }
      setText('');
      setStarted('');
      setMode('comment');
      setReason('completed');
      setDuplicateOf('');
      setNotAs(null);
      // Another draft still waiting (of another kind) comes in again once the issue is read.
      setDrafted(null);
      setMessage({
        tone: 'success',
        text:
          mode === 'comment'
            ? 'Sent: your comment is on GitHub in a few seconds.'
            : `Sent: your comment, then the issue ${mode === 'close' ? 'closed' : 'reopened'}, in a few seconds.`,
      });
      // The Hub keeps what GitHub answers at once: read the issue again once it has.
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['issue', d.number] }), 5_000);
    } catch (err) {
      setMessage({ tone: 'danger', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const blocked =
    busy ||
    !text.trim() ||
    problems.length > 0 ||
    (mode === 'close' && reason === 'duplicate' && !/^\d+$/.test(duplicateOf.trim()));
  const label = mode === 'comment' ? 'Comment as you' : mode === 'close' ? 'Comment and close' : 'Comment and reopen';
  return (
    <section className="panel-content issue-writes">
      <h3>On GitHub</h3>
      <div className="segmented" role="radiogroup" aria-label="What to do">
        {(
          [
            ['comment', 'Comment', true],
            ['close', 'Close the issue', g.close],
            ['reopen', 'Reopen the issue', g.reopen],
          ] as const
        )
          .filter(([, , shown]) => shown)
          .map(([value, words]) => (
            <label key={value} className={mode === value ? 'active' : ''}>
              <input type="radio" name="issue-write" checked={mode === value} onChange={() => pick(value)} />
              {words}
            </label>
          ))}
      </div>
      {draft && draft.at === drafted ? (
        <div className="draft-from-agent" role="status">
          <span>
            {draft.via === 'agent' ? 'Your agent drafted' : 'You drafted'} this{' '}
            {DRAFT_WORDS[draft.kind].replace(/^an? /, '')} <Since at={draft.at} />. Read it before you post: it goes out
            as you.{notAs ? ` ${notAs}` : ''}
          </span>
          <button type="button" className="button" disabled={busy} onClick={() => void discard()}>
            Discard the draft
          </button>
        </div>
      ) : null}
      {g.noClose ? <p className="hint">Not closed from here: {g.noClose}.</p> : null}
      {mode === 'close' ? (
        <fieldset className="close-reason">
          <legend>Closed as</legend>
          {REASONS.map(([value, words]) => (
            <label key={value}>
              <input
                type="radio"
                name="reason"
                checked={reason === value}
                onChange={() => {
                  setReason(value);
                  restart(mode, value, duplicateOf);
                }}
              />{' '}
              {words}
            </label>
          ))}
          {reason === 'duplicate' ? (
            <input
              aria-label="The issue it repeats"
              inputMode="numeric"
              placeholder="#"
              value={duplicateOf}
              onChange={(e) => {
                const dup = e.target.value.replace(/^#/, '');
                setDuplicateOf(dup);
                restart(mode, reason, dup);
              }}
            />
          ) : null}
        </fieldset>
      ) : null}
      <textarea
        aria-label={
          mode === 'comment' ? 'Your comment' : mode === 'close' ? 'The summary, posted first' : 'Why, posted first'
        }
        rows={5}
        value={text}
        placeholder={
          mode === 'comment'
            ? "In English: what changed, what's left"
            : mode === 'close'
              ? 'What fixed it (the PRs), the tests, the version that has it'
              : 'What shows the resolution no longer holds'
        }
        onChange={(e) => setText(e.target.value)}
      />
      {problems.length ? (
        <ul className="draft-problems tone-danger">
          {problems.map((p) => (
            <li key={p.found}>
              “{p.found}”: {p.why}. Take it out to post.
            </li>
          ))}
        </ul>
      ) : null}
      <div className="token-form">
        <button type="button" className="button primary" disabled={blocked} onClick={() => void send()}>
          {label}
        </button>
        <span className="hint">Posted on GitHub as you.</span>
      </div>
      {message ? <p className={`hint tone-${message.tone}`}>{message.text}</p> : null}
    </section>
  );
}
