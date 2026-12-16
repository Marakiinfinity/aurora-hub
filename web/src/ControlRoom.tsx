// The planners' Control room (/plan, GET /api/plan, src/widgets/control-room.ts):
// the flow at a glance, the project manager's items (never a maintainer's)
// with a filter for what each waits on and the moves the Hub can make (offer,
// withdraw, release), the Triage inbox with GitHub's links for what the Hub
// doesn't write, the steering pages, and the team's load beside.

import { IconArrowDown, IconArrowUp } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { Role } from '../../src/access/access';
import { ROLE_TITLES } from './Access';
import { weekCount } from './duty';
import { useProfiles } from './names';
import { PersonLink } from './PersonLink';
import { api, put } from './Priorities';
import { Big, plural, Tile } from './Pulse';
import { byRank } from './roster';
import { CLOSING_PATH, follow, navigate, OFFERS_PATH, signIn, teamPath, viewAsPath } from './route';
import { WorkList } from './Today';
import { setPageTitle } from './title';
import type { ControlRoomModel, FocusDue, LoadRow, TriageIssue, WorkItem } from './types';
import { useMatch } from './useMatch';
import { useViewAs, viewedPath } from './viewAs';
import { Tag, WorkRow } from './WorkRow';
import { Pending } from './widgets';

const PLAN = '/api/plan';

/** The Control room's model, read again every minute: the page's, and View as's picker's. */
const planQuery = (path: string) => ({
  queryKey: ['page', path],
  staleTime: 10_000,
  refetchInterval: 60_000,
  retry: (n: number, e: Error) => n < 2 && !/^4\d\d$/.test(e.message),
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const r = await fetch(path, { signal });
    if (r.status === 401) signIn();
    if (!r.ok) throw new Error(`${r.status}`);
    return (await r.json()) as ControlRoomModel;
  },
});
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
// Non-breaking spaces: "< 1 h" never wraps between its parts.
const waited = (h: number | null) =>
  h == null ? '—' : h < 1 ? '<\u00a01\u00a0h' : h < 48 ? `${Math.round(h)}\u00a0h` : `${Math.round(h / 24)}\u00a0d`;

export function ControlRoomPage() {
  const qc = useQueryClient();
  // Under View as (another planner's room), theirs, read only.
  const viewed = useViewAs();
  const plan = viewedPath(viewed, PLAN);
  const { data, error } = useQuery(planQuery(plan));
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
  // Under the side-by-side width, the seven figures fold into one line: Needs you comes first.
  const narrow = useMatch('(max-width: 1100px)');
  useEffect(() => {
    setPageTitle('Control room');
    return () => setPageTitle(null);
  }, []);

  if (!data)
    return (
      <main className="page plan control-room">
        {error?.message === '403' ? (
          <p className="empty">The Control room is for the planners.</p>
        ) : (
          <Pending error={error} />
        )}
      </main>
    );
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
    <main className="page plan control-room">
      <header className="plan-head">
        <div>
          <p className="page-lead plan-lead">
            {data.act.length} {data.act.length === 1 ? 'item needs' : 'items need'} you · {data.triage.length} in Triage
            {blocked ? ` · ${plural(blocked, 'person', 'people')} blocked` : ''}
          </p>
        </div>
        {viewed ? null : <ViewAsPicker people={data.people} />}
      </header>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}
      {data.steering.focusDue ? (
        <a className="plan-focus-due" href={teamPath()} onClick={follow(teamPath())}>
          {focusDueText(data.steering.focusDue)}
        </a>
      ) : null}

      {narrow ? (
        <details className="plan-flow-fold">
          <summary className="fold plan-flow-head">
            <b>Flow</b> <span className="muted plan-flow-line">{flowLine(data.cards)}</span>
          </summary>
          <Cards cards={data.cards} />
        </details>
      ) : null}

      <div className="plan-grid">
        <div className="plan-main">
          <section className="plan-section" aria-labelledby="plan-act">
            <header className="plan-section-head">
              <h2 id="plan-act">Needs you</h2>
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
                {data.act.length ? 'Nothing of this kind now.' : "You're clear for now."}
              </p>
            )}
          </section>

          <section className="plan-section" aria-labelledby="plan-triage">
            <header className="plan-section-head">
              <h2 id="plan-triage">Triage inbox</h2>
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
        </div>

        <TeamLoadPanel team={data.team} />
      </div>

      {narrow ? null : (
        <section className="plan-section" aria-labelledby="plan-flow">
          <h2 id="plan-flow">Flow</h2>
          <Cards cards={data.cards} />
        </section>
      )}

      <section className="plan-section" aria-labelledby="plan-steer">
        <h2 id="plan-steer">Steering</h2>
        <div className="tiles plan-steer">
          <Tile name="Team" topic="team" to={teamPath()} label="Team">
            <span className="plan-steer-lead">
              {data.steering.focus
                ? `Team Focus: ${data.steering.focus}`
                : data.steering.focusDue
                  ? 'Renew the Team Focus'
                  : 'Set the Team Focus'}
            </span>
            <span className="muted">Who signs in, and everyone's assigned labels and epics</span>
          </Tile>
          <Tile name="Offers" topic="offers" to={OFFERS_PATH} label="Offers">
            <span className="plan-steer-lead">
              {plural(data.steering.offers, 'issue')} offered · {data.steering.claims} claimed
            </span>
            <span className="muted">What each contributor is offered</span>
          </Tile>
          <Tile name="Access" topic="team" to={teamPath('access')} label="Access">
            <span className="plan-steer-lead">What each role sees</span>
            <span className="muted">On the Team page</span>
          </Tile>
        </div>
      </section>
    </main>
  );
}

/** A change against an earlier span: an arrow up or down with how much, toned by whether up is good. */
function Delta({
  now,
  before,
  upIsGood,
  format,
}: {
  now: number;
  before: number | null;
  upIsGood: boolean;
  format: (n: number) => string;
}) {
  if (before == null || now === before) return null;
  const up = now > before;
  return (
    <span className={`plan-delta ${up === upIsGood ? 'tone-success' : 'tone-amber'}`}>
      {up ? <IconArrowUp size={12} aria-hidden /> : <IconArrowDown size={12} aria-hidden />}
      <span className="visually-hidden">{up ? 'up' : 'down'}</span> {format(Math.abs(now - before))}
    </span>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** A whole split into parts (style.css .stack-bar), its legend naming each part with its value. */
function Parts({ label, parts }: { label: string; parts: { name: string; value: number; text: string }[] }) {
  const total = parts.reduce((t, p) => t + p.value, 0);
  return (
    <>
      {total ? (
        <span
          className="stack-bar"
          role="img"
          aria-label={`${label}: ${parts.map((p) => `${p.name} ${p.text}`).join(', ')}`}
        >
          {parts.map((p, i) =>
            p.value ? <span key={p.name} className={`stack-${i}`} style={{ flex: p.value }} /> : null,
          )}
        </span>
      ) : null}
      <span className="tile-legend" aria-hidden={total ? true : undefined}>
        {parts.map((p, i) => (
          <span key={p.name}>
            <span className={`swatch stack-${i}`} aria-hidden />
            {p.name} {p.text}
          </span>
        ))}
      </span>
    </>
  );
}

/**
 * The seven cards: where the time goes, the waits for a review and for QA, the
 * bugs and crashes, what the next release would ship, and the QAs' Passes to
 * close (src/widgets/control-room.ts ControlRoomCards).
 */
function Cards({ cards: c }: { cards: ControlRoomModel['cards'] }) {
  const { time, reviewWait: rw, qaQueue: qa, closing, bugs, crashes, ship } = c;
  const stages = [
    { name: 'First review wait', h: time.stages.firstReview },
    { name: 'Review', h: time.stages.review },
    { name: 'QA', h: time.stages.qa },
  ];
  const longest = Math.max(...stages.map((x) => x.h ?? 0));
  const net = bugs.opened - bugs.closed;
  const behind = qa.arrived - qa.tested;
  return (
    <div className="tiles plan-cards">
      <Tile name="Where the time goes" topic="prs" to="/pulls" label="PRs">
        <span className="tile-line">
          <Big>{waited(time.hours)}</Big>
          {time.hours != null ? (
            <Delta now={time.hours} before={time.previous} upIsGood={false} format={waited} />
          ) : null}
        </span>
        <span className="muted">
          {time.count
            ? `opened to done, median of ${plural(time.count, 'PR')} merged in ${time.days} d${time.previous != null ? ` (was ${waited(time.previous)})` : ''}`
            : `no PR done in ${time.days} d`}
        </span>
        {stages.some((x) => x.h != null) ? (
          <Parts
            label="Median time in each stage"
            parts={stages.map((x) => ({
              name: x.name,
              value: x.h ?? 0,
              text: `${waited(x.h)}${x.h && x.h === longest ? ', the longest' : ''}`,
            }))}
          />
        ) : null}
      </Tile>
      <Tile name="Review wait" topic="prs" to="/pulls" label="PRs">
        <span className="tile-line">
          <Big tone={rw.waiting ? undefined : 'success'}>{plural(rw.waiting, 'PR')}</Big>
        </span>
        <span className="muted">
          {rw.waiting
            ? `waiting for a first review, the oldest ${waited(rw.oldestHours)}`
            : 'none waiting for a first review'}
        </span>
        <span className="muted">
          median wait: team {waited(rw.team)} · contributors {waited(rw.contributors)}
        </span>
        {rw.inLine ? (
          <span className="muted">
            {plural(rw.inLine, "contributor's PR", "contributors' PRs")} in line for a review slot
          </span>
        ) : null}
      </Tile>
      <Tile name="QA queue" topic="qa" to="/qa" label="QA">
        <span className="tile-line">
          <Big>{qa.toTest}</Big>
        </span>
        <span className="muted">
          {qa.toTest ? `to test in Waiting Review, the oldest ${waited(qa.oldestHours)}` : 'nothing waiting for a QA'}
        </span>
        <span className="muted">
          last 7 days: {qa.tested} tested, {qa.arrived} arrived
        </span>
        <span className={behind > 0 ? 'tone-amber' : 'muted'}>
          {behind > 0 ? `QA is falling behind by ${behind} this week` : 'QA is keeping up'}
        </span>
      </Tile>
      <Tile name="Bugs in vs out" topic="board" to="/board" label="Board">
        <span className="tile-line">
          <Big tone={net > 0 ? 'amber' : net < 0 ? 'success' : undefined}>{net > 0 ? `+${net}` : net}</Big>
        </span>
        <span className="muted">open bugs, last {bugs.days} d</span>
        <span className="muted">
          {bugs.opened} opened · {bugs.closed} closed
        </span>
        <span className="muted">closed as not planned or duplicate left out</span>
      </Tile>
      <Tile name="Crash health" topic="crashes" to="/crashes" label="Crashes">
        <span className="tile-line">
          <Big>{crashes.reports}</Big>
          <Delta now={crashes.reports} before={crashes.previous} upIsGood={false} format={String} />
        </span>
        <span className="muted">
          {crashes.build
            ? `reports since the ${day(crashes.build.publishedAt)} nightly (${crashes.previous} ${crashes.previousBuild ? `from ${day(crashes.previousBuild.publishedAt)}'s` : 'the week before'})`
            : `reports in 7 days (${crashes.previous} the week before)`}
        </span>
        <span className={crashes.newSignatures ? 'tone-amber' : 'muted'}>
          {plural(crashes.newSignatures, 'new signature')}
        </span>
        {crashes.top ? (
          <span className="muted tile-clip" title={crashes.top.signature}>
            most reported: {crashes.top.signature}, {crashes.top.reports}
          </span>
        ) : null}
      </Tile>
      <Tile name="Waiting to ship" topic="releases" to="/releases" label="Releases">
        <span className="tile-line">
          <Big>{ship.merged}</Big>
        </span>
        <span className="muted">
          {ship.since
            ? `PRs merged since ${ship.since.name ?? ship.since.tag}`
            : 'PRs merged in the last 60 days, no stable release yet'}
        </span>
        <Parts
          label="By what QA says"
          parts={[
            { name: 'tested by QA', value: ship.tested, text: String(ship.tested) },
            { name: 'still being tested', value: ship.testing, text: String(ship.testing) },
            { name: 'no QA', value: ship.noQa, text: String(ship.noQa) },
          ]}
        />
        <span className="muted">
          {ship.tested
            ? `a release now would ship ${plural(ship.tested, 'tested fix', 'tested fixes')}`
            : 'nothing tested yet'}
        </span>
      </Tile>
      <Tile name="To close" topic="closing" to={CLOSING_PATH} label="To close">
        <span className="tile-line">
          <Big tone={closing.waiting ? undefined : 'success'}>{closing.waiting}</Big>
        </span>
        <span className="muted">
          {closing.waiting
            ? `${closing.waiting === 1 ? 'Pass' : 'Passes'} from QA waiting for a planner, the oldest ${waited(closing.oldestHours)}`
            : 'no Pass from QA waiting for a planner'}
        </span>
        <span className="muted">
          last 7 days: {closing.accepted} accepted, {closing.sentBack} sent back
        </span>
      </Tile>
    </div>
  );
}

/** The seven figures in one line, for the fold on a narrower screen. */
function flowLine({ time, reviewWait, qaQueue, bugs, crashes, ship, closing }: ControlRoomModel['cards']): string {
  const net = bugs.opened - bugs.closed;
  return [
    time.hours != null ? `${waited(time.hours)} to done` : null,
    `${reviewWait.waiting} waiting for a review`,
    `${qaQueue.toTest} to test`,
    `${net > 0 ? `+${net}` : net} bugs`,
    plural(crashes.reports, 'crash report'),
    `${ship.merged} to ship`,
    `${closing.waiting} to close`,
  ]
    .filter(Boolean)
    .join(' · ');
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
            // One of many rows: a plain button, the page keeps no primary of its own.
            <button type="button" className="button" data-writes="" disabled={busy} onClick={() => onOffer(n, who)}>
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
        <h2 id="plan-load">Team load</h2>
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
            'Open issues assigned to them, Done and Waiting Review left out, that no open PR closes or refers to yet',
            (r) => r.issues,
          ],
          ['PRs', 'Their open PRs, drafts included', (r) => r.prs],
        ]}
        also={(r) => (r.also === 'qa' ? 'QA too' : null)}
        extra={
          team.devs.some((r) => r.reviews)
            ? [
                'Reviews',
                'PRs each reviewer reviewed this week, since Monday 00:00 UTC; of how many, when their duty has a number',
                (r) => (r.reviews ? weekCount(r.reviews.duty, r.reviews.done) : null),
              ]
            : undefined
        }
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
            {more > 0 ? `+${more} more with work on · ` : ''}See them on Offers
          </a>
        }
      />
      <p className="muted plan-note">
        Each piece of work counts once: an issue under Issues until an open PR closes or refers to it, then under that
        PR's author, then under its QA once in Waiting Review. A follow-up PR still open on it counts for its author
        too.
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
  extra,
  footer,
}: {
  id: string;
  title: string;
  summary: string;
  rows: LoadRow[];
  columns: [string, string, (r: LoadRow) => number][];
  also?: (r: LoadRow) => string | null;
  /** A column after the total, not counted in it (the reviewers' week): its name, tip and text. */
  extra?: [string, string, (r: LoadRow) => string | null];
  footer?: ReactNode;
}) {
  const total = columns.length > 1;
  return (
    <div className="plan-load-group">
      <h3 className="plan-load-head" id={id}>
        {title} <span className="muted plan-load-summary">{summary}</span>
      </h3>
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
              {extra ? (
                <th className="plan-cell plan-load-cell" scope="col" title={extra[1]}>
                  {extra[0]}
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
                  {extra ? (
                    <td className={`plan-cell plan-load-cell${extra[2](r) ? '' : ' muted'}`}>{extra[2](r) ?? ''}</td>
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
              <Tag key="p" tone={i.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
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

/** View as's picker on its own, the Control room's people in it: where View as someone who doesn't sign in leads. */
export function ViewAsAnother() {
  const { data } = useQuery(planQuery(PLAN));
  return data ? <ViewAsPicker people={data.people} /> : null;
}

/** View as: a person, then View (a keyboard browses the list without leaving). */
function ViewAsPicker({ people }: { people: ControlRoomModel['people'] }) {
  const [who, setWho] = useState('');
  const { nameOf } = useProfiles();
  // By the name shown, a nickname with its login after it, and the roles in words.
  const sorted = [...people].sort((a, b) =>
    nameOf(a.login).localeCompare(nameOf(b.login), 'en', { sensitivity: 'base' }),
  );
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
              {nameOf(l.login)}
              {nameOf(l.login) !== l.login ? ` @${l.login}` : ''}
              {l.roles.length
                ? ` · ${byRank(l.roles)
                    .map((r) => ROLE_TITLES[r as Role] ?? r)
                    .join(', ')}`
                : ''}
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

/** What the Control room asks of a planner about the Focus. */
function focusDueText(d: FocusDue): string {
  if (d.why === 'date')
    return `The Team Focus (${d.items}) ended on ${new Date(d.at).toLocaleDateString()}: it orders nothing now. Renew it or set a new one.`;
  if (d.why === 'milestone')
    return `The Team Focus (${d.items}) ended: ${d.milestone} shipped. Renew it or set a new one.`;
  return `The Team Focus (${d.items}) has no end yet: give it a date or a milestone.`;
}
