// Pulse (/pulse): how the project is doing, at a glance, for anyone and on a
// shared screen. Tiles only, no lists: each tile is one link to the page
// behind it, and every number comes from a model a page already reads. Fixed:
// nothing to arrange. A tile the reader's access empties is left out, as a
// card was; the PR tiles (PRs, the merge queue, contributors) follow whom the
// sidebar offers Pull requests (web/src/nav.ts). It replaces the dashboard.

import { IconCircleDot, IconGitMerge, IconTag } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { dueText } from './format';
import { NAV, type NavRole, type Needs, seesOf } from './nav';
import { useReleases } from './Releases';
import { countsIn, todayIn, useRoleView } from './roleView';
import { follow } from './route';
import { Ago, Since } from './time';
import { setPageTitle } from './title';
import type {
  Access,
  ActivityModel,
  BoardModel,
  BuildsModel,
  CrashesModel,
  MeModel,
  MergeQueueModel,
  MilestonesModel,
  OutsideModel,
  PrView,
  PullsModel,
  SessionUser,
  TodayModel,
} from './types';
import { useViewAs } from './viewAs';
import { AvatarDot } from './WorkRow';
import { Pending, useWidget } from './widgets';

/** How a lane's bar is coloured: the decisions orange (a state), the rest the Hub's violet (style.css .fill-neutral). */
const LANE_TONE: Record<string, string> = {
  decision: 'warn',
};

export function PulsePage({ roles, home }: { roles: ReadonlySet<NavRole>; home: { path: string; label: string } }) {
  const { data: me } = useQuery<SessionUser & { access: Access | null }>({ queryKey: ['me'], enabled: false });
  // Under View as, the person's access decides the tiles, and the You tile is theirs.
  const viewed = useViewAs();
  const sees = seesOf(viewed ? viewed.access : me?.access);
  const seesPulls = !!NAV.find((p) => p.id === 'pulls')?.shows(roles);
  useEffect(() => {
    setPageTitle('Pulse');
    return () => setPageTitle(null);
  }, []);
  const shows = (needs: Needs, pullsOnly = false) => (!needs || sees[needs]) && (!pullsOnly || seesPulls);
  return (
    <main className="page pulse">
      <p className="page-lead pulse-lead">
        How the project is doing, at a glance. Every tile opens the page behind it.
      </p>
      <YouTile login={viewed?.login ?? me?.login} home={home} />
      <div className="tiles">
        <BuildsTile />
        <ReleasesTile />
        {shows('prs', true) ? <PullsTile /> : null}
        {shows('prs', true) ? <QueueTile /> : null}
        {shows('issues') ? <BoardTile /> : null}
        <MilestonesTile />
        {shows('prs', true) ? <ContributorsTile /> : null}
        {shows('issues') ? <CrashesTile /> : null}
        {shows('both') ? <LatestTile /> : null}
      </div>
    </main>
  );
}

/** A tile: one link, its name and where it leads on top. */
export function Tile({
  name,
  to,
  label,
  wide,
  topic,
  children,
}: {
  name: string;
  /** Its topic's hue (style.css .topic-*): a top edge and its name. */
  topic?: string;
  to: string;
  /** The page it opens. */
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    // Its words are its name, numbers included: a screen reader reads what the tile says.
    <a
      className={`tile${wide ? ' wide' : ''}${topic ? ` topic-${topic}` : ''}`}
      href={to}
      onClick={follow(to)}
      title={`Open ${label}`}
    >
      <span className="tile-head">
        <span className="tile-name">{name}</span>
        <span className="tile-go" aria-hidden>
          {label} →
        </span>
      </span>
      {children}
    </a>
  );
}

/** "4 PRs", "12 h": the number at full size, its unit beside it a step down, a space between them read out too. */
function Measure({ children }: { children: ReactNode }) {
  // `{n} open` arrives as parts: read as one string, every count gets the same unit.
  const parts = Array.isArray(children) ? children : [children];
  const text = parts.every((c) => typeof c === 'string' || typeof c === 'number') ? parts.join('') : null;
  const m = text ? /^([+−-]?[<>]?\s?[\d.,]+)\s(.+)$/.exec(text) : null;
  if (!m) return <>{children}</>;
  return (
    <span>
      {m[1]} <span className="tile-unit">{m[2]}</span>
    </span>
  );
}

/** A tile's value, in its state's colour; good news in green after a green dot. */
export const Big = ({ children, tone }: { children: ReactNode; tone?: string }) =>
  tone === 'success' ? (
    <span className="tile-big tone-success">
      <span className="dot tone-success" aria-hidden />
      <Measure>{children}</Measure>
    </span>
  ) : (
    <span className={`tile-big${tone ? ` tone-${tone}` : ''}`}>
      <Measure>{children}</Measure>
    </span>
  );
/** An issue in Triage longer than this is slow: its age turns amber. */
const TRIAGE_SLOW_MS = 24 * 3_600_000;
/** "28 Nov": a day, in the reader's own words for it. */
const day = (at: string | null) =>
  at ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : 'not dated';
/** The board's columns, a shade each in column order (style.css .stack-0 to .stack-6): seven, the board's own count. */
const STACK_COLOURS = 7;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** While a model loads, or when it can't be read: a tile never waits forever in silence. */
const Waiting = ({ error }: { error: unknown }) => <Pending error={error} compact />;

/**
 * You: My queue's counts (decision 3: the `me` widget is this tile), to your
 * home; with one of your roles picked, that role's, as Today counts them.
 */
function YouTile({ login, home }: { login?: string; home: { path: string; label: string } }) {
  const { data, error } = useWidget<MeModel>('me');
  const { view, hats } = useRoleView();
  const { data: today } = useWidget<TodayModel>('today');
  const c = view === 'all' ? data?.counts : today && countsIn(todayIn(today, view, hats));
  return (
    <a className="tile you" href={home.path} onClick={follow(home.path)}>
      {login ? <AvatarDot login={login} /> : null}
      <span className="you-counts">
        {c ? (
          <>
            <b>You: {c.act} to act on</b>
            <span className="muted">
              {' '}
              · {c.next} up next · {c.flight} in flight
            </span>
          </>
        ) : (
          <Waiting error={error} />
        )}
      </span>
      <span className="you-link">Open {home.label} →</span>
    </a>
  );
}

function BuildsTile() {
  const { data, error } = useWidget<BuildsModel>('builds');
  const ci = data?.main?.ci;
  const busy = data?.runners?.runners.filter((r) => r.busy).length ?? 0;
  const queued = data?.runners?.waiting.reduce((n, w) => n + w.count, 0) ?? 0;
  return (
    <Tile name="main and builds" topic="builds" to="/builds" label="Builds">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <Big
            tone={
              ci?.state === 'Fail'
                ? 'danger'
                : ci?.state === 'Ok'
                  ? 'success'
                  : ci?.state === 'Run'
                    ? 'amber'
                    : undefined
            }
          >
            {ci
              ? ci.state === 'Fail'
                ? 'CI red'
                : ci.state === 'Ok'
                  ? 'CI green'
                  : ci.state === 'Run'
                    ? 'CI running'
                    : ci.label
              : 'No CI read'}
          </Big>
          <span>
            {data.nightly ? (
              <>
                Last nightly {day(data.nightly.publishedAt)} · <Since at={data.nightly.publishedAt} />
              </>
            ) : (
              'No nightly yet'
            )}
          </span>
          <span className="muted">
            {/* Since the nightly; with none yet, of the latest merges read. */}
            {data.landed?.length
              ? `${plural(data.landed.length, 'PR')} merged ${data.nightly ? 'since' : 'lately'}`
              : `Nothing merged ${data.nightly ? 'since' : 'lately'}`}
            {data.runners
              ? ` · runners: ${busy} of ${data.runners.runners.length} busy, ${queued ? `${queued} queued` : 'none queued'}`
              : ''}
          </span>
        </>
      )}
    </Tile>
  );
}

/** Releases: the latest stable release, the PRs it brought and those merged since. To Releases. */
function ReleasesTile() {
  const { data, error } = useReleases(1, true);
  const latest = data?.releases[0];
  return (
    <Tile name="Releases" topic="releases" to="/releases" label="Releases">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <Big>{latest ? latest.tag : 'No stable release yet'}</Big>
          {latest ? (
            <span>
              {plural(latest.total, 'PR')} in it · <Since at={latest.publishedAt} />
            </span>
          ) : null}
          <span className="muted">
            {data.unreleased.total
              ? `${plural(data.unreleased.total, 'PR')} merged${latest ? ' since, not released yet' : ', none released yet'}`
              : `Nothing merged ${latest ? 'since' : 'yet'}`}
          </span>
        </>
      )}
    </Tile>
  );
}

function PullsTile() {
  const { data, error } = useWidget<PullsModel<PrView>>('pulls');
  const open = data?.rows.filter((r) => r.lane !== 'held') ?? [];
  const held = (data?.rows.length ?? 0) - open.length;
  const stuck = open.filter((r) => r.age === 'stuck').length;
  const lanes = data?.lanes.filter((l) => l.id !== 'held') ?? [];
  const most = Math.max(1, ...lanes.map((l) => open.filter((r) => r.lane === l.id).length));
  return (
    <Tile name="Pull requests" topic="prs" to="/pulls" label="Pull requests">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <span className="tile-line">
            <Big>{open.length} in the pipeline</Big>
            {stuck ? <span className="tone-danger">{stuck} stuck</span> : null}
            {held ? <span className="muted">{held} held</span> : null}
          </span>
          <span className="lane-bars">
            {lanes.map((l) => {
              const n = open.filter((r) => r.lane === l.id).length;
              return (
                <span key={l.id} className="lane-bar">
                  <span>{l.label}</span>
                  <span className="tile-bar">
                    <span
                      className={`tile-bar-fill fill-${LANE_TONE[l.id] ?? 'neutral'}`}
                      style={{ width: `${(n / most) * 100}%` }}
                    />
                  </span>
                  <span className="bar-count">{n}</span>
                </span>
              );
            })}
          </span>
        </>
      )}
    </Tile>
  );
}

function QueueTile() {
  const { data, error } = useWidget<MergeQueueModel<PrView>>('mergequeue');
  const pulls = useWidget<PullsModel<PrView>>('pulls').data;
  const ready = pulls?.rows.filter((r) => r.lane === 'ready').length ?? 0;
  // In the queue, as the Merge queue card counts it; auto-merge requests apart.
  const queued = data?.items.filter((i) => i.place > 0) ?? [];
  const auto = (data?.items.length ?? 0) - queued.length;
  const blocked = queued.filter((i) => i.stage === 'blocked').length;
  return (
    <Tile name="Merge queue" topic="queue" to="/builds" label="Builds">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <Big tone={blocked ? 'danger' : undefined}>{queued.length ? plural(queued.length, 'PR') : 'Empty'}</Big>
          <span>
            {blocked
              ? `${blocked} blocked`
              : data.typicalMinutes
                ? `A passing batch usually takes ${data.typicalMinutes} min`
                : 'No passing batch timed yet'}
          </span>
          <span className="muted">
            {ready ? `${plural(ready, 'PR')} ready to merge, waiting for a maintainer` : 'None ready to merge'}
            {auto ? ` · ${plural(auto, 'auto-merge request')}` : ''}
          </span>
        </>
      )}
    </Tile>
  );
}

function BoardTile() {
  const { data, error } = useWidget<BoardModel>('board');
  const total = data?.counts.reduce((n, c) => n + c.count, 0) ?? 0;
  const oldest = data?.triage[0]?.createdAt ?? null;
  return (
    <Tile name="Board" topic="board" to="/board" label="Board">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <span className="tile-line">
            <Big>{total} open</Big>
            {oldest ? (
              // Amber means slow: an issue in Triage for over a day; before that, a fact.
              <span className={Date.now() - Date.parse(oldest) > TRIAGE_SLOW_MS ? 'tone-amber' : 'muted'}>
                Triage oldest <Ago at={oldest} />
              </span>
            ) : null}
          </span>
          <span className="stack-bar" aria-hidden>
            {data.counts.map((c, i) => (
              <span key={c.status} className={`stack-${i % STACK_COLOURS}`} style={{ flex: c.count }} />
            ))}
          </span>
          <span className="tile-legend">
            {/* A swatch each, so a colour of the bar names its column. */}
            {data.counts.map((c, i) => (
              <span key={c.status}>
                <span className={`swatch stack-${i % STACK_COLOURS}`} aria-hidden />
                {c.status} {c.count}
              </span>
            ))}
          </span>
        </>
      )}
    </Tile>
  );
}

function MilestonesTile() {
  const { data, error } = useWidget<MilestonesModel>('milestones');
  const open = data?.items.filter((m) => m.state === 'open') ?? [];
  // The next due first: what is at risk shows.
  const next = [...open].sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'))[0];
  return (
    <Tile name="Milestones" topic="milestones" to="/epics" label="Epics and milestones">
      {!data ? (
        <Waiting error={error} />
      ) : !next ? (
        <span className="muted">No open milestone</span>
      ) : (
        <>
          <span className="tile-line spread">
            <b>{next.title}</b>
            {next.dueOn ? <span className={next.overdue ? 'tone-danger' : 'muted'}>{dueText(next.dueOn)}</span> : null}
          </span>
          {/* How far it is, as Epics and milestones draws it: a quiet fill; red only when overdue. */}
          <span className={`meter${next.overdue ? ' meter-overdue' : ''}`} aria-hidden>
            <span style={{ width: `${next.percent}%` }} />
          </span>
          <span>
            {next.closedIssues} of {next.openIssues + next.closedIssues} done · {next.openIssues} open
            {open.length > 1 ? ` · ${plural(open.length - 1, 'other')} open` : ''}
          </span>
        </>
      )}
    </Tile>
  );
}

function ContributorsTile() {
  const { data: pulls, error } = useWidget<PullsModel<PrView>>('pulls');
  const outside = useWidget<OutsideModel>('outside').data;
  const rows = pulls?.rows.filter((r) => r.pr.outside) ?? [];
  const authors = new Set(rows.map((r) => r.pr.author)).size;
  const toReview = rows.filter((r) => r.lane === 'review');
  return (
    <Tile name="Contributors" topic="contributors" to="/pulls" label="Pull requests">
      {!pulls ? (
        <Waiting error={error} />
      ) : (
        <>
          <span className="tile-line">
            <Big>{plural(rows.length, 'PR')}</Big>
            {rows.length ? <span className="muted">from {plural(authors, 'contributor')}</span> : null}
          </span>
          <span>
            {toReview.length ? (
              <>
                {toReview.length} to review, the oldest <Ago at={toReview[0]?.since ?? null} />
              </>
            ) : (
              'None to review'
            )}
          </span>
          <span className="muted">
            {outside?.waitingForSlot
              ? `${plural(outside.waitingForSlot, 'PR')} waiting for a review slot`
              : 'None waiting for a slot'}
            {outside?.awaitingApproval.length ? ` · ${outside.awaitingApproval.length} with runs to approve` : ''}
          </span>
        </>
      )}
    </Tile>
  );
}

function CrashesTile() {
  const { data, error } = useWidget<CrashesModel>('crashes');
  const week = data?.groups.filter((g) => g.recent) ?? [];
  const reports = week.reduce((n, g) => n + g.recent, 0);
  return (
    <Tile name="Crashes this week" topic="crashes" to="/crashes" label="Crashes">
      {!data ? (
        <Waiting error={error} />
      ) : (
        <>
          <span className="tile-line">
            <Big>{plural(week.length, 'crash', 'crashes')}</Big>
            <span className="muted">{plural(reports, 'report')}</span>
          </span>
          {/* The crash most reported this week, by its first report's title. */}
          {week[0] ? <span className="tile-clip">{week[0].reference.title}</span> : null}
          {data.waiting.length ? (
            <span className="tone-amber">{data.waiting.length} waiting for the triage</span>
          ) : null}
        </>
      )}
    </Tile>
  );
}

const KIND = { merge: 'Merged', issue: 'Opened', release: 'Released' } as const;
/** On a phone the verb is its icon, so the title gets the room; the word stays for a screen reader. */
const KIND_ICON = { merge: IconGitMerge, issue: IconCircleDot, release: IconTag } as const;

function LatestTile() {
  const { data, error } = useWidget<ActivityModel>('activity');
  // The model's own items: the widget union mixes in other widgets' `items`.
  const items = (data?.items ?? []) as ActivityModel['items'];
  return (
    <Tile name="Latest" topic="activity" to="/activity" label="Activity" wide>
      {!data ? (
        <Waiting error={error} />
      ) : !items.length ? (
        <span className="muted">Nothing lately</span>
      ) : (
        <span className="latest">
          {items.slice(0, 5).map((e) => (
            <span key={`${e.kind}-${'number' in e ? e.number : e.tag}`} className="latest-item">
              <span className="latest-kind">
                {(() => {
                  const Icon = KIND_ICON[e.kind];
                  return <Icon size={14} className="latest-icon" aria-hidden />;
                })()}
                <span className="latest-verb">{KIND[e.kind]}</span>
              </span>
              <span className="tile-clip">
                {e.kind === 'release' ? e.title : `#${e.number} ${e.title}${e.author ? ` · ${e.author}` : ''}`}
              </span>
              <span className="muted">
                <Ago at={e.at} />
              </span>
            </span>
          ))}
        </span>
      )}
    </Tile>
  );
}
