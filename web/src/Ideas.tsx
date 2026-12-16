// Ideas (/ideas): the team's feature ideas (docs/ideas.md). The team
// proposes one and votes it up or down; a planner weighs it and approves it
// (votes never do), named on it, and the Hub opens its feature request
// issue on GitHub (with `writes.ideas` on). From there the idea follows its
// issue: the PRs that close or refer to it, the merge. Voting ideas first,
// the highest score first; then those on their way, then the declined,
// folded. A contributor reads them; the server refuses their votes.

import { IconArrowBigDown, IconArrowBigUp, IconBrandGithub } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ConfirmLine } from './ConfirmLine';
import { type Failed, FailedAt, FailedLine } from './FailedLine';
import { PersonLink } from './PersonLink';
import { api, put } from './Priorities';
import { Since } from './time';
import { setPageTitle } from './title';
import type { IdeaStage, IdeasAnswer, IdeaView, Similar } from './types';
import { Tag, WorkRow } from './WorkRow';
import { Pending } from './widgets';

// Where an idea stands is a fact: muted, but for the good news (approved, merged, done) in green.
const STAGES: Record<IdeaStage, { text: string; tone: string }> = {
  voting: { text: 'Voting', tone: 'tone-muted' },
  approved: { text: 'Approved', tone: 'tone-success' },
  declined: { text: 'Declined', tone: 'tone-muted' },
  'issue-open': { text: 'Issue open', tone: 'tone-muted' },
  'in-pr': { text: 'In a PR', tone: 'tone-muted' },
  merged: { text: 'Merged', tone: 'tone-success' },
  done: { text: 'Done', tone: 'tone-success' },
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
  // A change that failed says so where it was asked: under its idea, or under Propose.
  const [failed, setFailed] = useState<Failed>(null);
  const change = useMutation({
    mutationFn: ({ call }: { call: () => Promise<unknown>; at: string }) => call(),
    onSuccess: () => setFailed(null),
    onError: (e, { at }) => setFailed({ at, text: (e as Error).message }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['ideas'] }),
  });
  const run: Run = (call, at = 'page') =>
    change.mutateAsync({ call, at }).then(
      () => true,
      () => false,
    );

  if (!data)
    return (
      <main className="page ideas">
        <Pending error={error} />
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
              : 'gets its issue once this Hub may open issues (ask whoever runs it).'}
          </p>
        </div>
      </header>
      <FailedAt.Provider value={failed}>
        <FailedLine at="page" />

        {data.canVote ? (
          <Propose
            areas={data.areas}
            onPropose={(d) => run(() => api('/api/ideas', { method: 'POST', body: JSON.stringify(d) }), 'propose')}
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
      </FailedAt.Provider>
    </main>
  );
}

/** What was asked, and where: `idea-<id>`, `propose`, or the page. */
type Run = (call: () => Promise<unknown>, at?: string) => Promise<boolean>;

type Draft = { title: string; body: string; areas: string[] };

/** The repository's area labels to pick from: one or more, its issue's labels. */
function AreaPicker({ all, picked, onChange }: { all: string[]; picked: string[]; onChange: (a: string[]) => void }) {
  return (
    <fieldset className="idea-areas">
      <legend className="idea-areas-legend">Areas (one or more)</legend>
      {all.map((a) => (
        <label key={a} className={`chip idea-area-choice${picked.includes(a) ? ' picked' : ''}`}>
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
        {/* Why Propose waits, rather than a button that just won't press. */}
        {!title.trim() || !picked.length ? (
          <span className="muted idea-why">
            {!title.trim() ? 'A title first' : ''}
            {!title.trim() && !picked.length ? ', and an area' : !picked.length ? 'An area first' : ''}
          </span>
        ) : null}
      </div>
      <FailedLine at="propose" />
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
  const at = `idea-${i.id}`;
  const vote = (v: 1 | -1) => run(() => put(`/api/ideas/${i.id}/vote`, { value: i.mine === v ? 0 : v }), at);

  return (
    <li className="card idea" id={`idea-${i.id}`}>
      {voting ? (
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
      ) : (
        // Voting is over: the score alone, no arrows that look pressable.
        <div className="idea-score settled">
          <b title={`${i.score.up} up, ${i.score.down} down`}>{i.score.net}</b>
        </div>
      )}
      <div className="idea-main">
        {editing ? (
          <form
            className="idea-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run(
                  () => api(`/api/ideas/${i.id}`, { method: 'PATCH', body: JSON.stringify({ title, body, areas }) }),
                  at,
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
          {!voting && i.mine ? ` · you voted ${i.mine === 1 ? 'up' : 'down'}` : null}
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
        <FailedLine at={at} />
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
      ? "This Hub doesn't open issues yet: it opens this one once whoever runs it turns that on."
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
            onClick={() => run(() => api(`/api/ideas/${i.id}/retry`, { method: 'POST' }), `idea-${i.id}`)}
          >
            Try again (check GitHub first: it may have opened it)
          </button>
        ) : null}
      </p>
    );
  }
  if (!i.issue) return null;
  return (
    <>
      <ul className="idea-links">
        <li>
          <IconBrandGithub size={14} aria-hidden />{' '}
          <a href={i.issue.url} target="_blank" rel="noreferrer">
            #{i.issue.number}
          </a>{' '}
          <span className="muted">issue, {i.issue.state}</span>
        </li>
      </ul>
      {i.prs.length ? (
        // Its PRs in the one row: the state's icon, the side panel on a click.
        <ul className="rows idea-prs">
          {i.prs.map((p) => (
            <WorkRow
              key={p.number}
              kind="pr"
              prState={p.state === 'merged' ? 'merged' : 'open'}
              title={p.title}
              number={p.number}
              url={p.url}
              tags={p.state === 'closed' ? [<Tag key="closed">closed</Tag>] : []}
            />
          ))}
        </ul>
      ) : null}
    </>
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
  // Withdraw and Approve ask first, in place: words lost, or a write to GitHub.
  const [asking, setAsking] = useState<'withdraw' | 'approve' | null>(null);
  const at = `idea-${i.id}`;
  if (!mine && !data.planner) return null;
  if (asking === 'withdraw')
    return (
      <ConfirmLine
        text={`Withdraw “${i.title}”? It goes, with its votes.`}
        yes="Withdraw"
        returnTo={`idea-withdraw-${i.id}`}
        onNo={() => setAsking(null)}
        onYes={() => {
          setAsking(null);
          void run(() => api(`/api/ideas/${i.id}`, { method: 'DELETE' }), at);
        }}
      />
    );
  if (asking === 'approve')
    return (
      <ConfirmLine
        text={`Approve “${i.title}”? Its votes stop, and you are named as approving it.${
          data.opensIssues ? ' The Hub opens its feature request issue on GitHub.' : ''
        }`}
        yes="Approve"
        returnTo={`idea-approve-${i.id}`}
        onNo={() => setAsking(null)}
        onYes={() => {
          setAsking(null);
          void run(() => api(`/api/ideas/${i.id}/approve`, { method: 'POST' }), at);
        }}
      />
    );
  return (
    <div className="idea-actions">
      {/* Its author's changes on the left; a planner's call on the right. */}
      {data.canVote ? (
        <span className="idea-own">
          <button type="button" className="link-button" onClick={onEdit}>
            Edit
          </button>
          <button
            type="button"
            className="link-button"
            id={`idea-withdraw-${i.id}`}
            onClick={() => setAsking('withdraw')}
          >
            Withdraw
          </button>
        </span>
      ) : null}
      {data.planner ? (
        declining ? (
          <form
            className="idea-decline idea-plan"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await run(
                  () => api(`/api/ideas/${i.id}/decline`, { method: 'POST', body: JSON.stringify({ reason }) }),
                  at,
                )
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
            <button className="button primary" type="submit" disabled={!reason.trim()}>
              Decline
            </button>
            <button className="button" type="button" onClick={() => setDeclining(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <span className="idea-plan">
            <button type="button" className="button" id={`idea-approve-${i.id}`} onClick={() => setAsking('approve')}>
              Approve
            </button>
            <button type="button" className="link-button" onClick={() => setDeclining(true)}>
              Decline
            </button>
          </span>
        )
      ) : null}
    </div>
  );
}
