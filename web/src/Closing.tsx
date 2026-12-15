// The planners' closing queue (/plan/closing, GET /api/plan/closing,
// src/http/closing.ts, #183): the QAs' Passes waiting for a planner. Accept
// closes the issue as the App after the QA's report (or sets a closed one
// Done); Send back posts why as the planner, then puts it back on the QA's To
// test (Retest) or back to the dev (as a Fail does).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { draftProblems } from '../../src/domain/draft-check';
import { PersonLink } from './PersonLink';
import { api } from './Priorities';
import { plural } from './Pulse';
import { follow, signIn } from './route';
import { openSettingsAt } from './Settings';
import { Since } from './time';
import { setPageTitle } from './title';
import type { ClosingAnswer, ClosingDecided, ClosingItem } from './types';
import { Pending } from './widgets';

const CLOSING = '/api/plan/closing';

const DECIDED: Record<ClosingDecided['closing'], string> = {
  accepted: 'accepted',
  retest: 'sent back to test again',
  back: 'sent back to the dev',
};

export function ClosingPage() {
  const { data, error } = useQuery<ClosingAnswer>({
    queryKey: ['page', CLOSING],
    staleTime: 10_000,
    refetchInterval: 60_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(CLOSING, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as ClosingAnswer;
    },
  });
  useEffect(() => {
    setPageTitle('To close');
    return () => setPageTitle(null);
  }, []);
  if (!data)
    return (
      <main className="page plan">
        {error?.message === '403' ? (
          <p className="empty">The closing queue is for the planners.</p>
        ) : (
          <Pending error={error} />
        )}
      </main>
    );
  return (
    <main className="page plan closing">
      <header className="plan-head">
        <div>
          <p className="page-lead plan-lead">
            {/* Empty, the lead is the page's one line: no card saying it again. */}
            {data.items.length
              ? `${plural(data.items.length, 'Pass', 'Passes')} from QA waiting for you, the oldest first`
              : "Nothing to close: a QA's Pass shows here until a planner answers it"}
            {data.recent.length ? ` · ${data.recent.length} answered in the last 7 days` : ''}
          </p>
        </div>
      </header>
      {data.posting === 'off' ? (
        <p className="hint">
          This Hub writes nothing on issues: close them on GitHub, or ask whoever runs the Hub to turn on issue writes.
        </p>
      ) : data.posting === 'grant' ? (
        <p className="hint">
          Accept closes the issue as the Hub, after the QA's report. A note or a send-back is posted as you, once you
          let the Hub comment as you.{' '}
          <button type="button" className="link-button" onClick={() => openSettingsAt('github')}>
            Allow it in Settings
          </button>
        </p>
      ) : data.posting === 'none' ? (
        <p className="hint">
          Accept closes the issue as the Hub, after the QA's report. This Hub posts nothing as a person: send a Pass
          back on GitHub.
        </p>
      ) : null}
      {data.items.length ? (
        <section className="card">
          <div className="card-head">
            <h2>Waiting for a planner</h2>
            <span className="count">{data.items.length}</span>
          </div>
          <div className="card-body">
            <ul className="rows closing-rows">
              {data.items.map((i) => (
                <ClosingRow key={i.number} item={i} posting={data.posting} board={data.board} />
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      {data.recent.length ? (
        <section className="card">
          <div className="card-head">
            <h2>Answered in the last 7 days</h2>
            <span className="count">{data.recent.length}</span>
          </div>
          <div className="card-body">
            <ul className="rows closing-recent">
              {data.recent.map((d) => (
                <li key={`${d.number}-${d.at}`} className="closing-decided">
                  <IssueLink number={d.number} title={d.title} />
                  <span className="muted">
                    {DECIDED[d.closing]} by <PersonLink login={d.by} /> <Since at={d.at} />, tested by{' '}
                    <PersonLink login={d.qa} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </main>
  );
}

function IssueLink({ number, title }: { number: number; title: string }) {
  const to = `/issue/${number}`;
  return (
    <a className="closing-title" href={to} onClick={follow(to)}>
      <span className="muted">#{number}</span> {title}
    </a>
  );
}

type Open = 'accept' | 'back' | null;

function ClosingRow({
  item: i,
  posting,
  board,
}: {
  item: ClosingItem;
  posting: ClosingAnswer['posting'];
  board: boolean;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<Open>(null);
  const [text, setText] = useState('');
  const [to, setTo] = useState<'retest' | 'back'>('retest');
  const answer = useMutation({
    mutationFn: (a: { path: string; body: unknown }) =>
      api<{ queued: boolean }>(`${CLOSING}/${i.number}/${a.path}`, { method: 'POST', body: JSON.stringify(a.body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['page', CLOSING] });
      void qc.invalidateQueries({ queryKey: ['page', '/api/plan'] });
    },
    // Answered by someone else, or moved on: the list as it is now, the error kept above it.
    onError: () => void qc.invalidateQueries({ queryKey: ['page', CLOSING] }),
  });
  const writes = posting !== 'off';
  const asThem = posting === 'on';
  const problems = draftProblems(text);
  const toggle = (o: Open) => {
    setOpen(open === o ? null : o);
    setText('');
    answer.reset();
  };
  const accept = i.accept.close ? 'Close the issue' : 'Set it Done';
  return (
    <li className="closing-row">
      <div className="closing-line">
        <IssueLink number={i.number} title={i.title} />
        <span className="muted closing-meta">
          Pass by <PersonLink login={i.qa} />{' '}
          {i.reportUrl ? (
            <a href={i.reportUrl} target="_blank" rel="noreferrer">
              <Since at={i.reportedAt} />
            </a>
          ) : (
            <Since at={i.reportedAt} />
          )}
          {i.build ? <> · on {i.build}</> : null}
          {i.environment ? <> · {i.environment}</> : null}
          {i.merged.length ? (
            <>
              {' '}
              · fix{' '}
              {i.merged.map((n, k) => (
                <span key={n}>
                  {k ? ', ' : ''}
                  <a href={`/pr/${n}`} onClick={follow(`/pr/${n}`)}>
                    #{n}
                  </a>
                </span>
              ))}
            </>
          ) : null}
          {i.state === 'closed' ? ' · closed, still in Waiting Review' : ''}
        </span>
      </div>
      {i.failed ? (
        <p className="hint tone-warn">An earlier answer didn't go through on GitHub: {i.failed}. Answer it again.</p>
      ) : null}
      {i.accept.blocked ? <p className="hint">Not closed from here: {i.accept.blocked}.</p> : null}
      {i.accept.note ? <p className="hint">{i.accept.note}.</p> : null}
      {i.needsNote && !i.accept.blocked ? (
        <p className="hint">
          The QA's comment came back from GitHub, but the Hub didn't record posting it: Accept needs a note of yours,
          posted first.
        </p>
      ) : null}
      {writes ? (
        <div className="closing-actions">
          <button
            type="button"
            // A toggle: its form's own button is the primary one.
            className={`button${open === 'accept' ? ' active' : ''}`}
            disabled={!!i.accept.blocked || answer.isPending || (i.needsNote && !asThem)}
            aria-expanded={open === 'accept'}
            onClick={() => toggle('accept')}
          >
            Accept
          </button>
          <button
            type="button"
            className={`button${open === 'back' ? ' active' : ''}`}
            disabled={!asThem || answer.isPending}
            title={asThem ? undefined : 'Posted as you: let the Hub comment as you first'}
            aria-expanded={open === 'back'}
            onClick={() => toggle('back')}
          >
            Send back
          </button>
        </div>
      ) : null}
      {open === 'accept' ? (
        <div className="issue-writes closing-form">
          <p className="hint">
            {i.accept.close
              ? `Closes the issue as completed${board ? ', Done on the board' : ''}, after the QA's report.`
              : "Sets the closed issue Done on the board, after the QA's report."}
          </p>
          {asThem ? (
            <textarea
              aria-label={i.needsNote ? 'A note, posted as you first' : 'A note, posted as you first (optional)'}
              rows={3}
              value={text}
              placeholder={i.needsNote ? 'A note, posted as you first' : 'A note, posted as you first (optional)'}
              onChange={(e) => setText(e.target.value)}
            />
          ) : null}
          <Problems problems={problems} />
          <div className="token-form">
            <button
              type="button"
              className="button primary"
              disabled={answer.isPending || problems.length > 0 || (i.needsNote && !text.trim())}
              onClick={() => answer.mutate({ path: 'accept', body: text.trim() ? { note: text } : {} })}
            >
              {accept}
            </button>
          </div>
        </div>
      ) : null}
      {open === 'back' ? (
        <div className="issue-writes closing-form">
          <div className="segmented" role="radiogroup" aria-label="Send it back to">
            {(
              [
                ['retest', 'Retest'],
                ['back', 'Back to dev'],
              ] as const
            ).map(([value, words]) => (
              <label key={value} className={to === value ? 'active' : ''}>
                <input type="radio" name={`back-${i.number}`} checked={to === value} onChange={() => setTo(value)} />
                {words}
              </label>
            ))}
          </div>
          <p className="hint">
            {to === 'retest'
              ? `Back to ${i.qa} to test again: on their To test while the issue is in Waiting Review and given to them.`
              : i.back.says.replace('Your report is posted; ', 'Your comment is posted; ')}
          </p>
          <textarea
            aria-label="Why, posted as you"
            rows={3}
            value={text}
            placeholder="Why, posted as you: what to check again, or what is left"
            onChange={(e) => setText(e.target.value)}
          />
          <Problems problems={problems} />
          <div className="token-form">
            <button
              type="button"
              className="button primary"
              disabled={answer.isPending || !text.trim() || problems.length > 0}
              onClick={() => answer.mutate({ path: 'send-back', body: { to, text } })}
            >
              Send back
            </button>
            <span className="hint">Posted on GitHub as you.</span>
          </div>
        </div>
      ) : null}
      {answer.error ? <p className="hint tone-danger">{answer.error.message}</p> : null}
    </li>
  );
}

function Problems({ problems }: { problems: ReturnType<typeof draftProblems> }) {
  return problems.length ? (
    <ul className="draft-problems tone-warn">
      {problems.map((p) => (
        <li key={p.found}>
          “{p.found}”: {p.why}. Take it out to post.
        </li>
      ))}
    </ul>
  ) : null;
}
