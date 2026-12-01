// The planners' Control room (/plan, GET /api/plan, src/widgets/control-room.ts):
// the flow at a glance, the project manager's items (never a maintainer's)
// with a filter for what each waits on and the moves the Hub can make (offer,
// withdraw, release), the Triage inbox with GitHub's links for what the Hub
// doesn't write, the steering pages, and the team's load beside.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { ACCESS_PATH } from './Access';
import { PersonLink } from './PersonLink';
import { api, PRIORITIES_PATH, put } from './Priorities';
import { Big, plural, Tile } from './Pulse';
import { follow, navigate, OFFERS_PATH, signIn, viewAsPath } from './route';
import { WorkList } from './Today';
import { setPageTitle } from './title';
import type { ControlRoomModel, LoadRow, TriageIssue, WorkItem } from './types';
import { useViewAs, viewedPath } from './viewAs';
import { Tag, WorkRow } from './WorkRow';

const PLAN = '/api/plan';
/** Contributors listed in Team load before "+N more": the rest are on Offers. */
const CONTRIBUTORS_SHOWN = 8;

/** Needs you's filters, by what an item waits on; Triage and the rest show under All. */
const GROUPS: { id: string; label: string; reasons?: WorkItem['reason'][] }[] = [
  { id: 'all', label: 'All' },
  { id: 'qa', label: 'QA', reasons: ['qa-quiet', 'no-qa'] },
  { id: 'users', label: 'Users', reasons: ['reporter-answered', 'no-answer'] },
  { id: 'contributors', label: 'Contributors', reasons: ['claim-quiet', 'offer-quiet', 'offer-next'] },
  { id: 'stalled', label: 'Stalled', reasons: ['todo-untouched', 'stuck-issue', 'nobody-on-it'] },
  { id: 'blocked', label: 'Blocked', reasons: ['blocked-session', 'stuck-pr'] },
];
/** The move made on GitHub, for the items the Hub can't move itself. */
const ON_GITHUB: Partial<Record<WorkItem['reason'], string>> = {
  'no-qa': 'Name a QA on GitHub',
  'qa-quiet': 'Open on GitHub',
  'reporter-answered': 'Move it on GitHub',
  'no-answer': 'Nudge or close on GitHub',
  'todo-untouched': 'Open on GitHub',
  'claim-quiet': 'Open on GitHub',
};
/** Hours waited, as a tile says it: hours under two days, then days. */
const waited = (h: number | null) =>
  h == null ? 'none' : h < 1 ? '< 1 h' : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`;

export function ControlRoomPage() {
  const qc = useQueryClient();
  // Under View as (another planner's room), theirs, read only.
  const viewed = useViewAs();
  const plan = viewedPath(viewed, PLAN);
  const { data, error } = useQuery<ControlRoomModel>({
    queryKey: ['page', plan],
    staleTime: 10_000,
    refetchInterval: 60_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(plan, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as ControlRoomModel;
    },
  });
  const [failed, setFailed] = useState<Error | null>(null);
  const [group, setGroup] = useState('all');
  const done = {
    onMutate: () => setFailed(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['page', plan] }),
    onError: (e: Error) => setFailed(e),
  };
  const offerPath = (n: number, login: string) => `/api/contribute/offers/${n}/${encodeURIComponent(login)}`;
  const offer = useMutation({
    mutationFn: ({ n, login }: { n: number; login: string }) => put(offerPath(n, login), {}),
    ...done,
  });
  const withdraw = useMutation({
    mutationFn: ({ n, login }: { n: number; login: string }) => api<null>(offerPath(n, login), { method: 'DELETE' }),
    ...done,
  });
  const release = useMutation({
    mutationFn: (n: number) => api<null>(`/api/contribute/claims/${n}`, { method: 'DELETE' }),
    ...done,
  });
  const busy = offer.isPending || withdraw.isPending || release.isPending;
  useEffect(() => {
    setPageTitle('Control room');
    return () => setPageTitle(null);
  }, []);

  if (!data)
    return (
      <main className="page plan">
        <p className="empty">
          {error?.message === '403'
            ? 'The Control room is for the planners.'
            : error
              ? 'Could not read the Control room: reload the page.'
              : 'Loading…'}
        </p>
      </main>
    );
  const { flow } = data;
  // People, not items: one person's three stuck PRs block one person.
  const blocked = new Set(
    data.act
      .filter((i) => (i.reason === 'blocked-session' || i.reason === 'stuck-pr') && i.person)
      .map((i) => i.person),
  ).size;
  // Whom an issue can be offered to: the contributors, not the planners (Contribute is their Offers page).
  const contributors = data.people
    .filter((l) => l.roles.includes('contributor') && !l.roles.includes('planner'))
    .map((l) => l.login);
  const counted = GROUPS.map((g) => ({
    ...g,
    count: g.reasons ? data.act.filter((i) => g.reasons?.includes(i.reason)).length : data.act.length,
  }));
  const shown = counted.find((g) => g.id === group)?.reasons;
  const items = shown ? data.act.filter((i) => shown.includes(i.reason)) : data.act;
  const actions = (i: WorkItem): ReactNode => (
    <PlanActions
      item={i}
      readOnly={!!viewed}
      contributors={contributors}
      busy={busy}
      onOffer={(n, login) => offer.mutate({ n, login })}
      onWithdraw={(n, login) => withdraw.mutate({ n, login })}
      onRelease={(n) => release.mutate(n)}
    />
  );
  return (
    <main className="page plan">
      <header className="plan-head">
        <div>
          <h2>Control room</h2>
          <p className="muted plan-lead">
            {data.act.length} {data.act.length === 1 ? 'item needs' : 'items need'} you · {data.triage.length} in Triage
            {blocked ? ` · ${plural(blocked, 'person', 'people')} blocked` : ''}
          </p>
        </div>
        {viewed ? null : <ViewAsPicker people={data.people} />}
      </header>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <section className="tiles plan-flow" aria-label="Flow">
        <Tile name="Wait for a first review" to="/pulls" label="PRs">
          <Big>{waited(flow.firstReview.outside)}</Big>
          <span className="muted">
            contributors' PRs, median of {flow.firstReview.outsideCount}; the team's {waited(flow.firstReview.team)} (
            {flow.firstReview.teamCount})
          </span>
        </Tile>
        <Tile name="Merge queue" to="/builds" label="Builds">
          <Big>{flow.queued ? plural(flow.queued, 'PR') : 'Empty'}</Big>
          <span className="muted">
            {flow.queueMinutes ? `a green group takes ${flow.queueMinutes} min` : 'too few groups for a typical time'}
          </span>
        </Tile>
        <Tile name="PRs past their limit" to="/pulls" label="PRs">
          <Big tone={flow.stuck.length ? 'warn' : undefined}>{flow.stuck.length}</Big>
          <span className="muted">
            {flow.stuck.length
              ? `${flow.stuck
                  .slice(0, 4)
                  .map((n) => `#${n}`)
                  .join(', ')}${flow.stuck.length > 4 ? '…' : ''}, the longest first`
              : 'none stuck'}
          </span>
        </Tile>
        <Tile name="Outside PRs in line" to="/pulls" label="PRs">
          <Big>{flow.inLine}</Big>
          <span className="muted">waiting for a review slot</span>
        </Tile>
      </section>

      <div className="plan-grid">
        <div className="plan-main">
          <section className="plan-section" aria-labelledby="plan-act">
            <header className="plan-section-head">
              <h3 id="plan-act">Needs you</h3>
              <span className="muted">
                {items.length === data.act.length ? data.act.length : `${items.length} of ${data.act.length}`}
              </span>
            </header>
            {data.act.length ? (
              <fieldset className="chips plan-chips">
                <legend className="visually-hidden">What it waits on</legend>
                {counted.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className="chip"
                    aria-pressed={group === g.id}
                    onClick={() => setGroup(g.id)}
                  >
                    {g.label}
                    <span className="chip-count">
                      <span className="visually-hidden">, </span>
                      {g.count}
                    </span>
                  </button>
                ))}
              </fieldset>
            ) : null}
            {items.length ? (
              <WorkList items={items} actions={actions} />
            ) : (
              <p className="stage-empty muted">
                {data.act.length ? 'Nothing of this kind now.' : 'Nothing for the project manager now.'}
              </p>
            )}
          </section>

          <section className="plan-section" aria-labelledby="plan-triage">
            <header className="plan-section-head">
              <h3 id="plan-triage">Triage inbox</h3>
              <span className="muted">{data.triage.length}, oldest first</span>
            </header>
            {data.triage.length ? (
              <ul className="rows">
                {data.triage.map((i) => (
                  <TriageRow
                    key={i.number}
                    i={i}
                    contributors={viewed ? [] : contributors}
                    busy={offer.isPending}
                    onOffer={(login) => offer.mutate({ n: i.number, login })}
                  />
                ))}
              </ul>
            ) : (
              <p className="stage-empty muted">Triage is empty.</p>
            )}
            <p className="muted plan-note">Assign and set Priority on GitHub: the Hub only reads.</p>
          </section>

          <section className="plan-section" aria-labelledby="plan-steer">
            <h3 id="plan-steer">Steering</h3>
            <div className="plan-steer">
              <a className="plan-steer-item" href={PRIORITIES_PATH} onClick={follow(PRIORITIES_PATH)}>
                <b>Priorities</b>
                <span className="muted">
                  {data.steering.focus ? `Team focus: ${data.steering.focus}` : 'No team focus set'}
                </span>
              </a>
              <a className="plan-steer-item" href={OFFERS_PATH} onClick={follow(OFFERS_PATH)}>
                <b>Offers</b>
                <span className="muted">
                  {plural(data.steering.offers, 'issue')} offered, {data.steering.claims} claimed
                </span>
              </a>
              <a className="plan-steer-item" href={ACCESS_PATH} onClick={follow(ACCESS_PATH)}>
                <b>Access</b>
                <span className="muted">who signs in, and what each role sees</span>
              </a>
            </div>
          </section>
        </div>

        <TeamLoadPanel team={data.team} />
      </div>
    </main>
  );
}

/**
 * What can be done about one of Needs you's items from its row: the Hub's own
 * moves (offer, withdraw, release; none under View as) and the way to GitHub
 * for the rest, as the Hub only reads GitHub.
 */
function PlanActions({
  item: i,
  readOnly,
  contributors,
  busy,
  onOffer,
  onWithdraw,
  onRelease,
}: {
  item: WorkItem;
  readOnly: boolean;
  contributors: string[];
  busy: boolean;
  onOffer: (n: number, login: string) => void;
  onWithdraw: (n: number, login: string) => void;
  onRelease: (n: number) => void;
}) {
  const [to, setTo] = useState('');
  const n = i.issue?.number;
  const github = ON_GITHUB[i.reason];
  if (!i.issue || !n || (!github && i.reason !== 'offer-quiet' && i.reason !== 'offer-next')) return null;
  const who = i.person;
  return (
    <div className="plan-triage-actions">
      {i.reason === 'offer-next' && who ? (
        <>
          {readOnly ? null : (
            <button
              type="button"
              className="button primary"
              data-writes=""
              disabled={busy}
              onClick={() => onOffer(n, who)}
            >
              Offer #{n} to {who}
            </button>
          )}
          <a className="button" href={OFFERS_PATH} onClick={follow(OFFERS_PATH)}>
            Pick another on Offers
          </a>
        </>
      ) : null}
      {i.reason === 'offer-quiet' && who && !readOnly ? (
        <form
          className="plan-offer"
          data-writes=""
          onSubmit={(e) => {
            e.preventDefault();
            if (to) onOffer(n, to);
            setTo('');
          }}
        >
          <button type="button" className="button" disabled={busy} onClick={() => onWithdraw(n, who)}>
            Withdraw from {who}
          </button>
          <select
            className="field"
            aria-label={`Someone else to offer #${n} to`}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          >
            <option value="">Offer to…</option>
            {contributors
              .filter((c) => c.toLowerCase() !== who.toLowerCase())
              .map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
          </select>
          <button type="submit" className="button" disabled={busy || !to}>
            Offer
          </button>
        </form>
      ) : null}
      {i.reason === 'claim-quiet' && !readOnly ? (
        <button type="button" className="button" data-writes="" disabled={busy} onClick={() => onRelease(n)}>
          Release the claim
        </button>
      ) : null}
      {github ? (
        <a className="button" href={i.issue.url} target="_blank" rel="noreferrer">
          {github}
        </a>
      ) : null}
    </div>
  );
}

/**
 * Team load: what each dev, QA and contributor has on now, each piece of work
 * once (src/widgets/control-room.ts, buildTeamLoad). Every dev and QA, idle
 * ones too: a QA with nothing to test is free to take more; the contributors
 * with something on, the most first, the rest on Offers.
 */
function TeamLoadPanel({ team }: { team: ControlRoomModel['team'] }) {
  const more = team.contributors.length - CONTRIBUTORS_SHOWN;
  const open = team.contributors.reduce((t, r) => t + r.issues + r.prs, 0);
  return (
    <section className="plan-section plan-load" aria-labelledby="plan-load">
      <header className="plan-section-head">
        <h3 id="plan-load">Team load</h3>
        <span className="muted">what each person has on now, the most first</span>
      </header>
      <LoadGroup
        id="plan-load-devs"
        title="Devs"
        summary={`${plural(team.devs.length, 'person', 'people')} · ${team.devs.reduce((t, r) => t + r.issues + r.prs, 0)} open`}
        rows={team.devs}
        columns={[
          [
            'Issues',
            'Open issues assigned to them, Done left out, that no open PR closes or refers to yet',
            (r) => r.issues,
          ],
          ['PRs', 'Their open PRs, drafts included', (r) => r.prs],
        ]}
        also={(r) => (r.also === 'qa' ? 'QA too' : null)}
      />
      <LoadGroup
        id="plan-load-qa"
        title="QA"
        summary={`${plural(team.qa.length, 'person', 'people')} · ${team.qa.reduce((t, r) => t + r.toTest, 0)} to test`}
        rows={team.qa}
        columns={[
          [
            'To test',
            "Issues given to them to test (qa-assigned, their name in the board's QA field) in Waiting Review",
            (r) => r.toTest,
          ],
        ]}
        also={(r) => (r.also === 'dev' ? 'dev too' : null)}
      />
      <LoadGroup
        id="plan-load-contributors"
        title="Contributors"
        summary={`${team.contributors.length} with work on, of ${team.contributorCount} · ${open} open`}
        rows={team.contributors.slice(0, CONTRIBUTORS_SHOWN)}
        columns={[
          ['Issues', 'Issues they claimed in the Hub or are assigned on GitHub, with no PR yet', (r) => r.issues],
          ['PRs', 'Their open PRs, drafts included', (r) => r.prs],
        ]}
        footer={
          <a className="plan-more" href={OFFERS_PATH} onClick={follow(OFFERS_PATH)}>
            {more > 0 ? `+${more} more with work on · ` : ''}all {team.contributorCount} on Offers
          </a>
        }
      />
      <p className="muted plan-note">
        Each piece of work counts once: an issue under Issues until an open PR closes or refers to it, then under that
        PR's author, then under its QA once merged and in Waiting Review.
      </p>
    </section>
  );
}

function LoadGroup({
  id,
  title,
  summary,
  rows,
  columns,
  also,
  footer,
}: {
  id: string;
  title: string;
  summary: string;
  rows: LoadRow[];
  columns: [string, string, (r: LoadRow) => number][];
  also?: (r: LoadRow) => string | null;
  footer?: ReactNode;
}) {
  const total = columns.length > 1;
  return (
    <div className="plan-load-group">
      <h4 className="plan-load-head" id={id}>
        {title} <span className="muted plan-load-summary">{summary}</span>
      </h4>
      {rows.length ? (
        <table className="plan-table plan-load-table" aria-labelledby={id}>
          <thead>
            <tr>
              <th className="plan-cell plan-load-cell plan-load-who" scope="col">
                Person
              </th>
              {columns.map(([name, tip]) => (
                <th key={name} className="plan-cell plan-load-cell" scope="col" title={tip}>
                  {name}
                </th>
              ))}
              {total ? (
                <th className="plan-cell plan-load-cell" scope="col">
                  Total
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const values = columns.map(([, , of]) => of(r));
              const tag = also?.(r);
              return (
                <tr key={r.login}>
                  <th className="plan-cell plan-load-cell plan-load-who plan-who" scope="row">
                    <PersonLink login={r.login} />
                    {tag ? <span className="plan-also">{tag}</span> : null}
                  </th>
                  {values.map((v, k) => (
                    <td key={columns[k]?.[0]} className={`plan-cell plan-load-cell${v ? '' : ' muted'}`}>
                      {v}
                    </td>
                  ))}
                  {total ? (
                    <td className="plan-cell plan-load-cell plan-total">{values.reduce((t, v) => t + v, 0)}</td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted plan-note">Nobody with work on.</p>
      )}
      {footer}
    </div>
  );
}

/** A Triage issue: what it lacks, GitHub to sort it, and an offer to a contributor. */
function TriageRow({
  i,
  contributors,
  busy,
  onOffer,
}: {
  i: TriageIssue;
  contributors: string[];
  busy: boolean;
  onOffer: (login: string) => void;
}) {
  const [to, setTo] = useState('');
  const lacks = [!i.priority && 'no Priority', !i.assignees.length && 'nobody assigned'].filter(Boolean).join(' · ');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (to) onOffer(to);
    setTo('');
  };
  return (
    <WorkRow
      kind="issue"
      title={i.title}
      number={i.number}
      url={i.url}
      rail={lacks ? 'amber' : null}
      reason={lacks ? { text: lacks, tone: 'amber' } : { text: 'sorted, still in Triage' }}
      tags={
        i.priority
          ? [
              <Tag key="p" tone="violet">
                {i.priority}
              </Tag>,
            ]
          : []
      }
      person={i.assignees[0] ?? null}
      since={i.since}
      sinceTitle="In Triage since"
    >
      <form className="plan-triage-actions" onSubmit={submit}>
        <a className="button" href={i.url} target="_blank" rel="noreferrer">
          Assign or set Priority on GitHub
        </a>
        {contributors.length && !i.assignees.length ? (
          <span className="plan-offer" data-writes="">
            <select
              className="field"
              aria-label={`A contributor to offer #${i.number}`}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            >
              <option value="">Offer to…</option>
              {contributors
                .filter((c) => !i.offeredTo.some((o) => o.toLowerCase() === c.toLowerCase()))
                .map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
            </select>
            <button type="submit" className="button" disabled={busy || !to}>
              Offer
            </button>
          </span>
        ) : null}
      </form>
    </WorkRow>
  );
}

/** View as: a person, then View (a keyboard browses the list without leaving). */
function ViewAsPicker({ people }: { people: ControlRoomModel['people'] }) {
  const [who, setWho] = useState('');
  const sorted = [...people].sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (who) navigate(viewAsPath(who));
  };
  return (
    // data-writes: a control View as leaves out, as the comparison in test/e2e/view-as.spec.ts sets aside.
    <form className="plan-view-as" onSubmit={submit} data-writes="">
      <label>
        View as{' '}
        <select className="field" value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">Pick a person…</option>
          {sorted.map((l) => (
            <option key={l.login} value={l.login}>
              {l.login}
              {l.roles.length ? ` (${l.roles.join(', ')})` : ''}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button" disabled={!who}>
        View
      </button>
    </form>
  );
}
