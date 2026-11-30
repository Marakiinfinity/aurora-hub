// The planners' Control room (/plan, GET /api/plan, src/widgets/control-room.ts):
// the flow at a glance, the project manager's items (never a maintainer's),
// the Triage inbox with GitHub's links for what the Hub doesn't write, the
// steering pages, and each person's load from their own Today.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { ACCESS_PATH } from './Access';
import { PersonLink } from './PersonLink';
import { PRIORITIES_PATH, put } from './Priorities';
import { Big, plural, Tile } from './Pulse';
import { follow, navigate, OFFERS_PATH, signIn, viewAsPath } from './route';
import { WorkList } from './Today';
import { setPageTitle } from './title';
import type { ControlRoomModel, TriageIssue } from './types';
import { useViewAs, viewedPath } from './viewAs';
import { Tag, WorkRow } from './WorkRow';

const PLAN = '/api/plan';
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
  const offer = useMutation({
    mutationFn: ({ n, login }: { n: number; login: string }) =>
      put(`/api/contribute/offers/${n}/${encodeURIComponent(login)}`, {}),
    onMutate: () => setFailed(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['page', plan] }),
    onError: (e: Error) => setFailed(e),
  });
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
  const contributors = data.load
    .filter((l) => l.roles.includes('contributor') && !l.roles.includes('planner'))
    .map((l) => l.login);
  const reporters = data.load.filter((l) => l.reporter).map((l) => l.login);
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
        {viewed ? null : <ViewAsPicker people={data.load} />}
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
            <h3 id="plan-act">Needs you</h3>
            {data.act.length ? (
              <WorkList items={data.act} />
            ) : (
              <p className="stage-empty muted">Nothing for the project manager now.</p>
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

        <section className="plan-section plan-load" aria-labelledby="plan-load">
          <header className="plan-section-head">
            <h3 id="plan-load">Team load</h3>
            <span className="muted">from each person's Today</span>
          </header>
          <div className="plan-table-wrap">
            <table className="plan-table">
              <thead>
                <tr>
                  <th className="plan-cell" scope="col">
                    Person
                  </th>
                  <th className="plan-cell" scope="col">
                    Act now
                  </th>
                  <th className="plan-cell" scope="col">
                    Up next
                  </th>
                  <th className="plan-cell" scope="col">
                    In flight
                  </th>
                  <th className="plan-cell" scope="col">
                    Reviewing
                  </th>
                  <th className="plan-cell" scope="col" title="Reviews posted in the last 14 days">
                    Reviews, 14 d
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.load.map((l) => (
                  <tr key={l.login}>
                    <th className="plan-cell plan-who" scope="row">
                      <PersonLink login={l.login} />
                      <span className="muted plan-roles">{l.roles.join(', ')}</span>
                    </th>
                    <td className={`plan-cell ${l.act ? 'tone-amber' : 'muted'}`}>{l.act}</td>
                    <td className="plan-cell">{l.next}</td>
                    <td className="plan-cell">{l.flight}</td>
                    <td className="plan-cell">{l.reviewingNow}</td>
                    <td className="plan-cell">{l.reviews}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted plan-note">
            Claude sessions and tasks count only for those with the desktop reporter
            {reporters.length ? ` (${reporters.join(', ')})` : ': nobody yet'}; for the others, an empty column is not
            idle.
          </p>
        </section>
      </div>
    </main>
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
function ViewAsPicker({ people }: { people: ControlRoomModel['load'] }) {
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
