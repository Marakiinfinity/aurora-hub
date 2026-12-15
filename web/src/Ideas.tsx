// Ideas (/ideas): the team's feature ideas (docs/ideas.md). The team
// proposes one and votes it up or down; a planner weighs it and approves it
// (votes never do), named on it, and the Hub opens its feature request
// issue on GitHub (with `writes.ideas` on). From there the idea follows its
// issue: the PRs that close or refer to it, the merge. Voting ideas first,
// the highest score first; then those on their way, then the declined,
// folded. A contributor reads them; the server refuses their votes.

import { IconArrowBigDown, IconArrowBigUp, IconBrandGithubFilled } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { PersonLink } from './PersonLink';
import { api, put } from './Priorities';
import { Since } from './time';
import { setPageTitle } from './title';
import type { IdeaStage, IdeasAnswer, IdeaView, Similar } from './types';

// Where an idea stands is a fact, not a state to act on: every stage muted (colour means state, docs/design.md).
const STAGES: Record<IdeaStage, { text: string; tone: string }> = {
  voting: { text: 'Voting', tone: 'tone-muted' },
  approved: { text: 'Approved', tone: 'tone-muted' },
  declined: { text: 'Declined', tone: 'tone-muted' },
  'issue-open': { text: 'Issue open', tone: 'tone-muted' },
  'in-pr': { text: 'In a PR', tone: 'tone-muted' },
  merged: { text: 'Merged', tone: 'tone-muted' },
  done: { text: 'Done', tone: 'tone-muted' },
  closed: { text: 'Closed', tone: 'tone-muted' },
};

/** Voting first, the highest score first; then the approved and issued, newest first; the declined last. */
function order(ideas: IdeaView[]) {
  const voting = ideas.filter((i) => i.state === 'voting').sort((a, b) => b.score.net - a.score.net || b.id - a.id);
  const onTheirWay = ideas.filter((i) => i.state === 'approved' || i.state === 'issued');
  const declined = ideas.filter((i) => i.state === 'declined');
  return { voting, onTheirWay, declined };
}

export function IdeasPage() {
  useEffect(() => {
    setPageTitle('Ideas');
    return () => setPageTitle(null);
  }, []);
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['ideas'],
    queryFn: () => api<IdeasAnswer>('/api/ideas'),
    // Others vote meanwhile: a minute old at most.
    refetchInterval: 60_000,
  });
  // An idea linked from elsewhere (the Showcase's Feature idea tag): brought into view once read.
  const loaded = !!data;
  useEffect(() => {
    const id = location.hash.slice(1);
    if (loaded && id.startsWith('idea-')) document.getElementById(id)?.scrollIntoView({ block: 'center' });
  }, [loaded]);
  const [failed, setFailed] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (call: () => Promise<unknown>) => call(),
    onSuccess: () => setFailed(null),
    onError: (e) => setFailed((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ['ideas'] }),
  });
  const run = (call: () => Promise<unknown>) =>
    change.mutateAsync(call).then(
      () => true,
      () => false,
    );

  if (error && !data)
    return (
      <main className="page ideas">
        <p className="empty">{(error as Error).message}</p>
      </main>
    );
  if (!data)
    return (
      <main className="page ideas">
        <p className="empty">Loading…</p>
      </main>
    );
  const { voting, onTheirWay, declined } = order(data.ideas);

  return (
    <main className="page plan ideas">
      <header className="plan-head">
        <div>
          <p className="page-lead plan-lead">
            Feature ideas the team votes on. The votes help the planners decide: an idea a planner approves{' '}
            {data.opensIssues
              ? 'gets its feature request issue opened on GitHub, and is followed here to its merge.'
              : 'waits for its issue until writes.ideas is on here.'}
          </p>
        </div>
      </header>
      {failed ? (
        <p className="hint tone-danger" role="alert">
          {failed}
        </p>
      ) : null}

      {data.canVote ? (
        <Propose
          areas={data.areas}
          onPropose={(d) => run(() => api('/api/ideas', { method: 'POST', body: JSON.stringify(d) }))}
        />
      ) : (
        <p className="hint">The team proposes and votes on ideas; you can follow them here.</p>
      )}

      <section className="plan-section" aria-labelledby="ideas-voting">
        <h2 id="ideas-voting">
          Voting <span className="muted">{voting.length}</span>
        </h2>
        {voting.length ? (
          <ul className="idea-list">
            {voting.map((i) => (
              <Idea key={i.id} idea={i} data={data} run={run} />
            ))}
          </ul>
        ) : (
          <p className="muted">No idea is waiting for votes.</p>
        )}
      </section>

      {onTheirWay.length ? (
        <section className="plan-section" aria-labelledby="ideas-approved">
          <h2 id="ideas-approved">
            Approved <span className="muted">{onTheirWay.length}</span>
          </h2>
          <ul className="idea-list">
            {onTheirWay.map((i) => (
              <Idea key={i.id} idea={i} data={data} run={run} />
            ))}
          </ul>
        </section>
      ) : null}

      {declined.length ? (
        <details className="plan-section idea-declined">
          <summary className="fold">
            <h2>
              Declined <span className="muted">{declined.length}</span>
            </h2>
          </summary>
          <ul className="idea-list">
            {declined.map((i) => (
              <Idea key={i.id} idea={i} data={data} run={run} />
            ))}
          </ul>
        </details>
      ) : null}
    </main>
  );
}

type Run = (call: () => Promise<unknown>) => Promise<boolean>;

type Draft = { title: string; body: string; areas: string[] };

/** The repository's area labels to pick from: one or more, its issue's labels. */
function AreaPicker({ all, picked, onChange }: { all: string[]; picked: string[]; onChange: (a: string[]) => void }) {
  return (
    <fieldset className="idea-areas">
      <legend className="idea-areas-legend">Areas</legend>
      {all.map((a) => (
        <label key={a} className={`tag idea-area-choice${picked.includes(a) ? ' picked' : ' tone-muted'}`}>
          <input
            className="idea-area-box"
            type="checkbox"
            checked={picked.includes(a)}
            onChange={(e) => onChange(e.target.checked ? [...picked, a] : picked.filter((x) => x !== a))}
          />
          {a}
        </label>
      ))}
    </fieldset>
  );
}

/** The open issues and ideas that look like the title being written: the repository asks to look for duplicates first. */
function SimilarHint({ title }: { title: string }) {
  const [q, setQ] = useState(title);
  useEffect(() => {
    const t = setTimeout(() => setQ(title.trim()), 400);
    return () => clearTimeout(t);
  }, [title]);
  const { data } = useQuery({
    queryKey: ['ideas-similar', q],
    queryFn: () => api<Similar>(`/api/ideas/similar?${new URLSearchParams({ q })}`),
    enabled: q.length >= 3,
  });
  if (!data || (!data.issues.length && !data.ideas.length)) return null;
  return (
    <div className="hint idea-similar">
      Already like it? Check these first:
      <ul>
        {data.issues.map((i) => (
          <li key={`i${i.number}`}>
            <a href={i.url} target="_blank" rel="noreferrer">
              #{i.number}
            </a>{' '}
            {i.title}
          </li>
        ))}
        {data.ideas.map((i) => (
          <li key={`d${i.id}`}>
            <a href={`#idea-${i.id}`}>idea</a> {i.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Propose({ areas, onPropose }: { areas: string[]; onPropose: (d: Draft) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  // The form replaces the button: focus into its first field, and back to the button once it closes.
  const formRef = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) formRef.current?.querySelector<HTMLElement>('input, textarea')?.focus();
    else if (wasOpen.current) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (!open)
    return (
      <div>
        <button ref={button} className="button primary" type="button" onClick={() => setOpen(true)}>
          Propose an idea
        </button>
      </div>
    );
  return (
    <form
      ref={formRef}
      className="card idea-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onPropose({ title, body, areas: picked })) {
          setTitle('');
          setBody('');
          setPicked([]);
          setOpen(false);
        }
      }}
    >
      <label className="idea-field">
        <span>Title</span>
        <input
          className="field"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What the feature is, in a line"
          required
        />
      </label>
      <SimilarHint title={title} />
      <label className="idea-field">
        <span>Description</span>
        <textarea
          className="field"
          value={body}
          maxLength={4000}
          rows={5}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Why it helps, and how it could work. It becomes the issue's description (Markdown)."
        />
      </label>
      <AreaPicker all={areas} picked={picked} onChange={setPicked} />
      <p className="muted idea-hint">
        In English, as the issue will read: name other viewers by their names. Your vote up comes with it. It can be
        changed or withdrawn until it is approved.
      </p>
      <div className="idea-actions">
        <button className="button primary" type="submit" disabled={!title.trim() || !picked.length}>
          Propose
        </button>
        <button className="button" type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Idea({ idea: i, data, run }: { idea: IdeaView; data: IdeasAnswer; run: Run }) {
  const stage = STAGES[i.stage];
  const voting = i.state === 'voting';
  const mineToChange = voting && data.canVote;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(i.title);
  const [body, setBody] = useState(i.body);
  const [areas, setAreas] = useState(i.areas);
  const vote = (v: 1 | -1) => run(() => put(`/api/ideas/${i.id}/vote`, { value: i.mine === v ? 0 : v }));

  return (
    <li className="card idea" id={`idea-${i.id}`}>
      <div className="idea-score">
        <button
          type="button"
          className={`icon-button${i.mine === 1 ? ' active' : ''}`}
          disabled={!mineToChange}
          aria-pressed={i.mine === 1}
          title={i.mine === 1 ? 'Take your vote back' : 'Vote up'}
          aria-label="Vote up"
          onClick={() => vote(1)}
        >
          <IconArrowBigUp size={18} />
        </button>
        <b title={`${i.score.up} up, ${i.score.down} down`}>{i.score.net}</b>
        <button
          type="button"
          className={`icon-button${i.mine === -1 ? ' active' : ''}`}
          disabled={!mineToChange}
          aria-pressed={i.mine === -1}
          title={i.mine === -1 ? 'Take your vote back' : 'Vote down'}
          aria-label="Vote down"
          onClick={() => vote(-1)}
        >
          <IconArrowBigDown size={18} />
        </button>
      </div>
      <div className="idea-main">
        {editing ? (
          <form
            className="idea-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run(() =>
                  api(`/api/ideas/${i.id}`, { method: 'PATCH', body: JSON.stringify({ title, body, areas }) }),
                )
              )
                setEditing(false);
            }}
          >
            <input
              className="field"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Title"
              required
            />
            <textarea
              className="field"
              value={body}
              maxLength={4000}
              rows={4}
              onChange={(e) => setBody(e.target.value)}
              aria-label="Description"
            />
            <AreaPicker all={data.areas} picked={areas} onChange={setAreas} />
            <div className="idea-actions">
              <button className="button primary" type="submit" disabled={!title.trim() || !areas.length}>
                Save
              </button>
              <button className="button" type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="idea-title">
              {voting ? null : <span className={`tag ${stage.tone}`}>{stage.text}</span>} <b>{i.title}</b>
            </div>
            {i.body ? <p className="idea-body">{i.body}</p> : null}
          </>
        )}
        <div className="idea-meta muted">
          <PersonLink login={i.author} />
          {i.via === 'agent' ? "'s agent" : null} · <Since at={i.createdAt} /> · {i.score.up} up, {i.score.down} down
          {i.areas.map((a) => (
            <span key={a} className="tag tone-muted idea-area">
              {a}
            </span>
          ))}
          {i.approvedBy ? (
            <>
              {' · approved by '}
              <PersonLink login={i.approvedBy} />
            </>
          ) : i.approvedAt ? (
            " · approved by the team's votes"
          ) : null}
        </div>
        <IdeaProgress idea={i} data={data} run={run} />
        {voting && !editing ? (
          <IdeaChanges
            idea={i}
            data={data}
            run={run}
            onEdit={() => {
              setTitle(i.title);
              setBody(i.body);
              setAreas(i.areas);
              setEditing(true);
            }}
          />
        ) : null}
      </div>
    </li>
  );
}

/** How an approved idea goes on: its issue (on its way, or why not), its PRs; a declined one's reason. */
function IdeaProgress({ idea: i, data, run }: { idea: IdeaView; data: IdeasAnswer; run: Run }) {
  if (i.declined)
    return (
      <p className="idea-note">
        Declined by <PersonLink login={i.declined.by} />: {i.declined.reason}
      </p>
    );
  if (i.state === 'approved') {
    const w = i.write;
    const why = !data.opensIssues
      ? 'The Hub does not open issues here (writes.ideas is off): it opens it once the switch is on.'
      : !w || w.state === 'queued' || w.state === 'sending'
        ? 'Its issue is being opened on GitHub.'
        : `Its issue could not be opened: ${w.error ?? w.state}.`;
    const retry = data.planner && data.opensIssues && w && (w.state === 'failed' || w.state === 'cancelled');
    return (
      <p className={`idea-note${w?.state === 'failed' ? ' tone-warn' : ''}`}>
        {why}{' '}
        {retry ? (
          <button
            type="button"
            className="link-button"
            onClick={() => run(() => api(`/api/ideas/${i.id}/retry`, { method: 'POST' }))}
          >
            Try again (check GitHub first: it may have opened it)
          </button>
        ) : null}
      </p>
    );
  }
  if (!i.issue) return null;
  return (
    <ul className="idea-links">
      <li>
        <IconBrandGithubFilled size={14} aria-hidden />{' '}
        <a href={i.issue.url} target="_blank" rel="noreferrer">
          #{i.issue.number}
        </a>{' '}
        <span className="muted">issue, {i.issue.state}</span>
      </li>
      {i.prs.map((p) => (
        <li key={p.number}>
          <a href={p.url} target="_blank" rel="noreferrer">
            #{p.number}
          </a>{' '}
          {p.title} <span className="tag tone-muted">{p.state}</span>
        </li>
      ))}
    </ul>
  );
}

/** Edit and Withdraw for its author or a planner, Approve and Decline for a planner: while it is voting. */
function IdeaChanges({
  idea: i,
  data,
  run,
  onEdit,
}: {
  idea: IdeaView;
  data: IdeasAnswer;
  run: Run;
  onEdit: () => void;
}) {
  const me = useQuery<{ login: string }>({ queryKey: ['me'], enabled: false }).data;
  const mine = !!me && me.login.toLowerCase() === i.author.toLowerCase();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  if (!mine && !data.planner) return null;
  return (
    <div className="idea-actions">
      {data.canVote ? (
        <>
          <button type="button" className="link-button" onClick={onEdit}>
            Edit
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              if (window.confirm(`Withdraw “${i.title}”? It goes, with its votes.`))
                void run(() => api(`/api/ideas/${i.id}`, { method: 'DELETE' }));
            }}
          >
            Withdraw
          </button>
        </>
      ) : null}
      {data.planner && !declining ? (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            const issue = data.opensIssues ? ' The Hub opens its feature request issue on GitHub.' : '';
            if (window.confirm(`Approve “${i.title}”? Its votes stop, and you are named as approving it.${issue}`))
              void run(() => api(`/api/ideas/${i.id}/approve`, { method: 'POST' }));
          }}
        >
          Approve
        </button>
      ) : null}
      {data.planner ? (
        declining ? (
          <form
            className="idea-decline"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run(() => api(`/api/ideas/${i.id}/decline`, { method: 'POST', body: JSON.stringify({ reason }) }))
              )
                setDeclining(false);
            }}
          >
            <input
              className="field"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why it is declined"
              aria-label="Why it is declined"
              required
            />
            <button className="button" type="submit" disabled={!reason.trim()}>
              Decline
            </button>
            <button className="button" type="button" onClick={() => setDeclining(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <button type="button" className="link-button" onClick={() => setDeclining(true)}>
            Decline
          </button>
        )
      ) : null}
    </div>
  );
}
