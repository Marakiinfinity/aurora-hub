// The Agents page (/agents; src/work/lanes.ts, GET /api/agents/lanes): a lane
// per PC that runs a reporter, its Claude sessions over the last day,
// week or two: working, waiting for its human, idle, on with no session, or
// blank where it didn't report; the PRs its person opened and merged on it.
// The team's for devs, maintainers and planners, one's own for anyone else
// (the owner's choice). Read again every minute, as reports come, so the
// right edge is now.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForgetPc } from './forgetPc';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { prPath, signIn } from './route';
import { setPageTitle } from './title';
import type { Lane, LaneSegment, LaneState, LanesModel, SpanPlace } from './types';
import { AvatarDot } from './WorkRow';
import { Pending } from './widgets';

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

/** Its time working, waiting and idle over the span, from the server's totals. */
function summary(lane: Lane): string {
  const t = lane.totals;
  const parts = (['working', 'waiting', 'idle'] as const)
    .filter((s) => t[s] >= 60_000)
    .map((s) => `${duration(t[s])} ${s}`);
  return parts.length ? parts.join(' · ') : 'no work';
}

/** Its state now, in a word: beside the PC's name. */
const nowText = (lane: Lane) => (lane.current === 'none' ? 'on, no session' : lane.current);

function Track({ lane, since, now, days }: { lane: Lane; since: number; now: number; days: number }) {
  const openPr = useOpenPr();
  const span = now - since;
  const pct = (t: number) => `${(Math.min(Math.max(t - since, 0), span) / span) * 100}%`;
  const width = (a: number, b: number) => `${(Math.max(b - a, 0) / span) * 100}%`;
  const seg = (s: LaneSegment, i: number) => {
    const from = Date.parse(s.from);
    const until = Date.parse(s.until);
    const title = [`${STATE[s.state]} · ${when(from, days)} – ${when(until, days)}`, ...s.places.map(placeText)].join(
      '\n',
    );
    return (
      <span
        key={`${s.from}-${i}`}
        className={`lane-seg lane-${s.state}`}
        aria-hidden="true"
        style={{ left: pct(from), width: width(from, until) }}
        title={title}
      />
    );
  };
  return (
    // Its name, state now and totals are the row's text beside it; its stretches are drawn only, its PR marks links.
    <div className="lane-track">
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
  // None under the "now" at the right end, nor spilling out at the left.
  return out.filter((x) => (now - x) / (now - since) > 0.06 && (x - since) / (now - since) > 0.03);
}

function Axis({ since, now, days }: { since: number; now: number; days: number }) {
  return (
    <div className="lane-axis" aria-hidden="true">
      {ticksOf(since, now, days).map((t) => {
        const at = (t - since) / (now - since);
        // A tick close to "now" steps aside on a phone, where it would run into it (style.css).
        return (
          <span key={t} className={`lane-tick${at > 0.86 ? ' lane-tick-near' : ''}`} style={{ left: `${at * 100}%` }}>
            {days === 1 ? hour(t) : day(t)}
          </span>
        );
      })}
      <span className="lane-axis-now">now</span>
    </div>
  );
}

const same = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase();

function LaneRow({
  login,
  lane,
  first,
  since,
  now,
  days,
  forgettable,
  whose,
}: {
  login: string;
  lane: Lane;
  first: boolean;
  since: number;
  now: number;
  days: number;
  forgettable: boolean;
  /** Its person, when it isn't the reader. */
  whose?: string;
}) {
  const forget = useForgetPc({ machine: lane.machine, login: whose, label: 'Forget', offline: forgettable });
  return (
    <>
      <div className={`lane-row${first ? ' lane-first' : ''}`}>
        <div className="lane-label">
          {first ? (
            <span className="lane-who">
              <AvatarDot login={login} />
              <PersonLink login={login} />
            </span>
          ) : null}
          <span className="lane-machine">
            {lane.machine} <span className="muted">· {nowText(lane)}</span>
          </span>
          {forget.button ? <span className="lane-forget">{forget.button}</span> : null}
        </div>
        <Track lane={lane} since={since} now={now} days={days} />
        <span className="muted lane-total">{summary(lane)}</span>
      </div>
      {forget.line}
    </>
  );
}

export function AgentsPage() {
  const me = useQuery<{ login: string }>({ queryKey: ['me'], enabled: false }).data;
  useEffect(() => {
    setPageTitle('Agents');
    return () => setPageTitle(null);
  }, []);
  const [days, setDays] = useState<number>(1);
  // Reports come every minute: so are the lanes read again, whatever the number of PCs.
  const path = `/api/agents/lanes?days=${days}`;
  const { data, error } = useQuery<LanesModel>({
    queryKey: ['lanes', path],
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
      <main className="page agents-page">
        <Pending error={error} />
      </main>
    );
  const since = Date.parse(data.since);
  const now = Date.parse(data.now);
  const lanes = data.people.flatMap((p) => p.lanes);
  const count = (s: LaneState) => lanes.filter((l) => l.current === s).length;
  const spanText = SPANS.find((s) => s.days === data.days)?.label ?? `${data.days} days`;
  return (
    <main className="page agents-page">
      <div className="agents-head">
        <p className="page-lead agents-lead">
          {data.team ? "The team's PCs" : 'Your PCs'} that run a reporter, their Claude sessions over the last{' '}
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
        <section className="card lanes" aria-label="Lanes, one per PC">
          <div className="lane-row lane-row-axis">
            <span />
            <Axis since={since} now={now} days={data.days} />
            <span />
          </div>
          {data.people.map((p) =>
            p.lanes.map((lane, i) => (
              <LaneRow
                key={`${p.login}/${lane.machine}`}
                login={p.login}
                lane={lane}
                first={i === 0}
                since={since}
                now={now}
                days={data.days}
                // Its own PCs for anyone, anyone's for a maintainer or a planner; offline alone (the server checks).
                forgettable={
                  (!data.team || !!data.forgetsAll || same(p.login, me?.login)) &&
                  !lane.live &&
                  now - Date.parse(lane.lastAt) >= (data.offlineMs ?? 20 * 60_000)
                }
                whose={same(p.login, me?.login) ? undefined : p.login}
              />
            )),
          )}
        </section>
      ) : (
        <p className="empty">
          {data.team ? 'No PC' : 'None of your PCs'} reported over the last {spanText}. The lanes come from a PC's
          reporter: <a href="/machines">My machines</a> tells how to set one up.
        </p>
      )}
    </main>
  );
}
