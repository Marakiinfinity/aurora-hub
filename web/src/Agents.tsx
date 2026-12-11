// The Agents page (/agents; src/work/lanes.ts, GET /api/agents/lanes): a lane
// per PC that runs the desktop app, its Claude sessions over the last day,
// week or two: working, waiting for its human, idle, on with no session, or
// blank where it didn't report; the PRs its person opened and merged on it.
// The team's for devs, maintainers and planners, one's own for anyone else
// (the owner's choice). Read again whenever Work in progress is pushed (a
// report came) and every minute, so the right edge is now.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { prPath, signIn } from './route';
import { setPageTitle } from './title';
import type { Lane, LaneSegment, LaneState, LanesModel, SpanPlace, WorkModel } from './types';
import { useWidget } from './widgets';

const SPANS = [
  { days: 1, label: '24 hours' },
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
] as const;

const STATE: Record<LaneState, string> = {
  working: 'working',
  waiting: 'waiting for its human',
  idle: 'idle',
  none: 'on, no session',
};

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** The axis' hours, short: "3 PM", or "15" where the clock has 24 hours. */
const hour = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric' });
const day = (t: number) => new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric' });
const when = (t: number, days: number) => (days > 1 ? `${day(t)} ${clock(t)}` : clock(t));

/** "2 h 5 min", "40 min", "under a minute". */
export function duration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'under a minute';
  const h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}

const placeText = (p: SpanPlace) =>
  `${p.name || 'main checkout'}${p.branch ? ` (${p.branch})` : ''}: ${p.state}${p.sessions > 1 ? `, ${p.sessions} sessions` : ''}`;

/** A lane's time in each state over the span, a live lane's last stretch running to now. */
function totals(lane: Lane, now: number): Record<LaneState, number> {
  const out: Record<LaneState, number> = { working: 0, waiting: 0, idle: 0, none: 0 };
  lane.segments.forEach((s, i) => {
    const end = lane.live && i === lane.segments.length - 1 ? now : Date.parse(s.until);
    out[s.state] += Math.max(0, end - Date.parse(s.from));
  });
  return out;
}

function summary(lane: Lane, now: number): string {
  const t = totals(lane, now);
  const parts = (['working', 'waiting'] as const).filter((s) => t[s] >= 60_000).map((s) => `${duration(t[s])} ${s}`);
  return parts.length ? parts.join(' · ') : 'no work';
}

/** Its state now, in a word: beside the PC's name. */
function nowText(lane: Lane): string {
  const last = lane.segments[lane.segments.length - 1];
  if (!lane.live || !last) return 'off';
  return last.state === 'none' ? 'on, no session' : last.state;
}

function Track({ lane, since, now, days }: { lane: Lane; since: number; now: number; days: number }) {
  const openPr = useOpenPr();
  const span = now - since;
  const pct = (t: number) => `${(Math.min(Math.max(t - since, 0), span) / span) * 100}%`;
  const width = (a: number, b: number) => `${(Math.max(b - a, 0) / span) * 100}%`;
  const seg = (s: LaneSegment, i: number) => {
    const from = Date.parse(s.from);
    const until = lane.live && i === lane.segments.length - 1 ? now : Date.parse(s.until);
    const title = [`${STATE[s.state]} · ${when(from, days)} – ${when(until, days)}`, ...s.places.map(placeText)].join(
      '\n',
    );
    return (
      <span
        key={`${s.from}-${i}`}
        className={`lane-seg lane-${s.state}`}
        style={{ left: pct(from), width: width(from, until) }}
        title={title}
      />
    );
  };
  return (
    <div className="lane-track" role="img" aria-label={`${lane.machine}: now ${nowText(lane)}; ${summary(lane, now)}`}>
      {lane.segments.map(seg)}
      {lane.prs.map((p) => (
        <a
          key={`${p.kind}-${p.number}`}
          className={`lane-pr lane-pr-${p.kind}`}
          style={{ left: pct(Date.parse(p.at)) }}
          href={prPath(p.number)}
          onClick={openPr(p.number)}
          title={`#${p.number} ${p.kind} ${when(Date.parse(p.at), days)}: ${p.title}`}
        >
          <span className="visually-hidden">
            #{p.number} {p.kind}
          </span>
        </a>
      ))}
    </div>
  );
}

/** The axis' ticks: every third hour of a day, or each day of a week (every other of two weeks), local time. */
export function ticksOf(since: number, now: number, days: number): number[] {
  const t = new Date(since);
  const out: number[] = [];
  if (days === 1) {
    t.setMinutes(0, 0, 0);
    while (t.getTime() < since || t.getHours() % 3) t.setHours(t.getHours() + 1);
    for (; t.getTime() <= now; t.setHours(t.getHours() + 3)) out.push(t.getTime());
  } else {
    t.setHours(0, 0, 0, 0);
    if (t.getTime() < since) t.setDate(t.getDate() + 1);
    for (; t.getTime() <= now; t.setDate(t.getDate() + (days > 7 ? 2 : 1))) out.push(t.getTime());
  }
  // None under the "now" at the right end.
  return out.filter((x) => (now - x) / (now - since) > 0.06);
}

function Axis({ since, now, days }: { since: number; now: number; days: number }) {
  return (
    <div className="lane-axis" aria-hidden="true">
      {ticksOf(since, now, days).map((t) => (
        <span key={t} className="lane-tick" style={{ left: `${((t - since) / (now - since)) * 100}%` }}>
          {days === 1 ? hour(t) : day(t)}
        </span>
      ))}
      <span className="lane-axis-now">now</span>
    </div>
  );
}

export function AgentsPage() {
  useEffect(() => {
    setPageTitle('Agents');
    return () => setPageTitle(null);
  }, []);
  const [days, setDays] = useState<number>(1);
  // Work in progress is pushed after every report: the lanes are read again then.
  const { data: work } = useWidget<WorkModel>('work');
  const path = `/api/agents/lanes?days=${days}`;
  const { data, error } = useQuery<LanesModel>({
    queryKey: ['lanes', path, work?.computedAt],
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as LanesModel;
    },
  });
  const picker = (
    <div className="segmented" role="radiogroup" aria-label="Span">
      {SPANS.map((s) => (
        <label key={s.days} className={days === s.days ? 'active' : ''}>
          <input type="radio" name="lanes-span" checked={days === s.days} onChange={() => setDays(s.days)} />
          {s.label}
        </label>
      ))}
    </div>
  );
  if (!data)
    return (
      <div className="page agents-page">
        <p className="muted">{error ? `The lanes could not be read (${(error as Error).message}).` : 'Loading…'}</p>
      </div>
    );
  const since = Date.parse(data.since);
  const now = Date.parse(data.now);
  const lanes = data.people.flatMap((p) => p.lanes);
  const count = (s: LaneState) => lanes.filter((l) => l.live && l.segments[l.segments.length - 1]?.state === s).length;
  const spanText = SPANS.find((s) => s.days === data.days)?.label ?? `${data.days} days`;
  return (
    <div className="page agents-page">
      <div className="agents-head">
        <p className="muted agents-lead">
          {data.team ? "The team's PCs" : 'Your PCs'} that run the desktop app, their Claude sessions over the last{' '}
          {spanText}
          {lanes.length
            ? `: ${lanes.length} PC${lanes.length === 1 ? '' : 's'}, ${count('working')} working and ${count('waiting')} waiting now`
            : ''}
          .
        </p>
        {picker}
      </div>
      <ul className="lane-legend" aria-label="Legend">
        {(['working', 'waiting', 'idle', 'none'] as const).map((s) => (
          <li key={s} className="lane-key">
            <span className={`lane-swatch lane-${s}`} /> {STATE[s]}
          </li>
        ))}
        <li className="lane-key">
          <span className="lane-swatch lane-off" /> off (no report)
        </li>
        <li className="lane-key">
          <span className="lane-swatch lane-pr-opened" /> PR opened
        </li>
        <li className="lane-key">
          <span className="lane-swatch lane-pr-merged" /> PR merged
        </li>
      </ul>
      {lanes.length ? (
        <section className="card lanes">
          <div className="lane-row lane-row-axis">
            <span />
            <Axis since={since} now={now} days={data.days} />
            <span />
          </div>
          {data.people.map((p) =>
            p.lanes.map((lane, i) => (
              <div key={`${p.login}/${lane.machine}`} className={`lane-row${i === 0 ? ' lane-first' : ''}`}>
                <div className="lane-label">
                  {i === 0 ? <PersonLink login={p.login} /> : null}
                  <span className="lane-machine">
                    {lane.machine} <span className="muted">· {nowText(lane)}</span>
                  </span>
                </div>
                <Track lane={lane} since={since} now={now} days={data.days} />
                <span className="muted lane-total">{summary(lane, now)}</span>
              </div>
            )),
          )}
        </section>
      ) : (
        <p className="empty">
          {data.team ? 'No PC' : 'None of your PCs'} reported over the last {spanText}. The lanes come from the desktop
          app: <a href="/machines">My machines</a> tells how to set it up.
        </p>
      )}
    </div>
  );
}
