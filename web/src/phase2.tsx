import { IconActivity, IconClockFilled, IconFlag, IconHammer, IconMapPin, IconPointFilled } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { seesOf } from './nav';
import { useOpenPr } from './PrPanel';
import { closedOf, dueDate } from './progress';
import { epicPath, milestonePath, prPath } from './route';
import { Ago, Since } from './time';
import type {
  Access,
  ActivityModel,
  BuildsModel,
  EpicsModel,
  MilestonesModel,
  ReleaseView,
  RunnersModel,
} from './types';
import { WorkRow } from './WorkRow';
import { Card, Pending, useWidget } from './widgets';

const ciTone = { None: 'muted', Ok: 'success', Fail: 'danger', Run: 'amber' } as const;
const runTone = (status: string | null, conclusion: string | null) =>
  status !== 'completed'
    ? 'amber'
    : conclusion === 'success'
      ? 'success'
      : conclusion === 'skipped'
        ? 'muted'
        : 'danger';

function Release({ label, r }: { label: string; r: ReleaseView | null }) {
  if (!r) return null;
  return (
    <div className="kv">
      <span className="k">{label}</span>
      <span className="v">
        <a href={r.url ?? '#'} target="_blank" rel="noreferrer">
          {r.tag}
        </a>{' '}
        <span className="muted">
          <Ago at={r.publishedAt} /> · {r.assets.length} {r.assets.length === 1 ? 'file' : 'files'} ·{' '}
          {r.downloads.toLocaleString()} {r.downloads === 1 ? 'download' : 'downloads'}
        </span>
      </span>
    </div>
  );
}

/** Past this, a job queued for a self-hosted runner is flagged; past an hour, red. */
const LATE_MS = 15 * 60_000;
const VERY_LATE_MS = 60 * 60_000;

function Runners({ data }: { data: RunnersModel | null }) {
  // Kept current: a queued job turns late while the page stays open.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!data) return <p className="empty">No self-hosted job seen this week.</p>;
  const age = (at: string) => Date.now() - Date.parse(at);
  return (
    <>
      {data.waiting.length ? (
        <ul className="issues">
          {data.waiting.map((w) => {
            const late = age(w.since) > VERY_LATE_MS ? 'danger' : age(w.since) > LATE_MS ? 'amber' : 'muted';
            return (
              <li key={w.labels.join(',')}>
                <IconClockFilled size={14} className={`tone-${late}`} />
                <a className="issue-title" href={w.url ?? '#'} target="_blank" rel="noreferrer">
                  {w.count} job{w.count === 1 ? '' : 's'} waiting for {w.labels.join(', ')}
                </a>
                <span className={late === 'muted' ? 'muted' : `tone-${late}`}>
                  since <Since at={w.since} />
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {data.runners.length ? (
        <ul className="issues">
          {data.runners.map((r) => (
            <li key={r.name}>
              <IconPointFilled
                size={14}
                className={`tone-${r.busy ? 'teal' : runTone(r.lastJob.status, r.lastJob.conclusion)}`}
              />
              <span className="issue-title" title={r.labels.join(', ')}>
                {r.name}{' '}
                <a className="muted" href={r.lastJob.url ?? '#'} target="_blank" rel="noreferrer">
                  {r.busy ? 'running' : 'last ran'} {r.lastJob.workflow ? `${r.lastJob.workflow} › ` : ''}
                  {r.lastJob.name}
                </a>
              </span>
              <span className="muted">{r.busy ? 'busy' : (r.lastJob.conclusion ?? r.lastJob.status)}</span>
              <span className="ago">
                <Ago at={r.seenAt} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="footnote">
        From CI jobs: a runner shows once it has run one, and an idle runner looks the same as an offline one until a
        job waits for it.
      </p>
    </>
  );
}

export function Builds() {
  const { data, error } = useWidget<BuildsModel>('builds');
  const openPr = useOpenPr();
  const { data: me } = useQuery<{ access: Access | null }>({ queryKey: ['me'], enabled: false });
  const seesPrs = seesOf(me?.access).prs;
  return (
    <Card title="Build health" icon={<IconHammer size={18} />} tone="teal">
      {!data ? (
        <Pending error={error} />
      ) : (
        <>
          {data.main ? (
            <div
              // A green main has no rail and its CI isn't written as a tag: a green dot and the words in ink.
              className={`pr${data.main.ci.state === 'Fail' ? ' status-danger' : data.main.ci.state === 'Ok' ? '' : ' status-amber'}`}
            >
              <div className="pr-head">
                <span className="pr-number">{data.main.branch}</span>
                <a
                  className="pr-title"
                  href={data.main.url}
                  target="_blank"
                  rel="noreferrer"
                  title={data.main.message ?? ''}
                >
                  {data.main.message ?? data.main.sha.slice(0, 9)}
                </a>
              </div>
              <div className="pr-meta">
                {data.main.ci.state === 'Ok' ? (
                  <span className="ci-green">
                    <span className="dot tone-success" aria-hidden /> CI green
                  </span>
                ) : (
                  <span className={`tag tone-${ciTone[data.main.ci.state]}`}>{data.main.ci.label}</span>
                )}
                {data.main.ci.running ? <span className="muted">{data.main.ci.running} running</span> : null}
                {data.main.ci.failed.length ? (
                  <span className="tone-danger">{data.main.ci.failed.join(', ')}</span>
                ) : null}
                <span className="ago">
                  <Ago at={data.main.committedAt} />
                </span>
              </div>
            </div>
          ) : (
            <p className="empty">The default branch isn't known yet.</p>
          )}
          <h3>Merge queue runs</h3>
          {data.queueRuns.length ? (
            <ul className="issues">
              {data.queueRuns.map((r) => (
                <li key={r.id}>
                  <IconPointFilled size={14} className={`tone-${runTone(r.status, r.conclusion)}`} />
                  <a className="issue-title" href={r.url ?? '#'} target="_blank" rel="noreferrer">
                    {r.name ?? 'run'}
                    {r.pr ? ` · #${r.pr}` : ''}
                  </a>
                  <span className="muted">{r.status === 'completed' ? r.conclusion : r.status}</span>
                  <span className="ago">
                    <Ago at={r.createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">None lately.</p>
          )}
          {/* Ship's On main: what the next nightly will bring (of the latest merges read). Left out
              when their access shows no PRs: an empty list would say nothing was merged. */}
          {seesPrs ? (
            <>
              <h3>{data.nightly ? 'Merged since the nightly' : 'Merged lately'}</h3>
              {data.landed?.length ? (
                <ul className="issues landed">
                  {data.landed.slice(0, 10).map((m) => (
                    <li key={m.number}>
                      <a className="issue-title" href={prPath(m.number)} onClick={openPr(m.number)}>
                        #{m.number} {m.title}
                      </a>
                      <span className="muted">{m.author ?? 'ghost'}</span>
                      <span className="ago">
                        <Ago at={m.at} />
                      </span>
                    </li>
                  ))}
                  {data.landed.length > 10 ? <li className="muted">and {data.landed.length - 10} more</li> : null}
                </ul>
              ) : (
                <p className="empty">{data.nightly ? 'Nothing merged since.' : 'Nothing merged lately.'}</p>
              )}
            </>
          ) : null}
          <h3>Releases</h3>
          <Release label="Nightly" r={data.nightly} />
          <Release label="Stable" r={data.stable} />
          <h3>Self-hosted runners</h3>
          <Runners data={data.runners} />
        </>
      )}
    </Card>
  );
}

export function Milestones() {
  const { data, error } = useWidget<MilestonesModel>('milestones');
  return (
    <Card title="Milestones" icon={<IconFlag size={18} />} tone="muted" count={data?.items.length}>
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">No open milestone.</p>
      ) : (
        <ul className="rows">
          {data.items.map((m) => (
            <WorkRow
              key={m.number}
              kind="milestone"
              page={milestonePath(m.number)}
              title={m.title}
              url={m.url}
              // Late is broken: red, said in words too.
              rail={m.overdue ? 'danger' : null}
              reason={m.overdue ? { text: 'Overdue', tone: 'danger' } : null}
              detail={
                <span className="epic-progress">
                  <span className="meter" aria-hidden>
                    <span style={{ width: `${m.percent}%` }} />
                  </span>
                  {closedOf(m.closedIssues, m.closedIssues + m.openIssues)}
                  {' · '}
                  {m.state === 'closed' ? 'closed' : m.dueOn ? `due ${dueDate(m.dueOn)}` : 'no due date'}
                </span>
              }
              dim={m.state === 'closed'}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Epics: landmarks, not work. Each open one with how far its sub-issues are. */
export function Epics() {
  const { data, error } = useWidget<EpicsModel>('epics');
  return (
    <Card title="Epics" icon={<IconMapPin size={18} />} tone="muted" count={data?.items.length}>
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">No open epic.</p>
      ) : (
        <ul className="rows">
          {data.items.map((e) => (
            <WorkRow
              key={e.number}
              kind="epic"
              page={epicPath(e.number)}
              title={e.title}
              number={e.number}
              url={e.url}
              detail={
                e.total ? (
                  <span className="epic-progress">
                    <span className="meter" aria-hidden>
                      <span style={{ width: `${e.percent}%` }} />
                    </span>
                    {closedOf(e.done, e.total)}
                    {e.inProgress ? ` · ${e.inProgress} in progress` : ''}
                  </span>
                ) : (
                  'no sub-issue yet'
                )
              }
              person={e.assignees[0] ?? null}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

/** What happened, in words: who did it, as Activity's row says it. */
const didWhat = (a: ActivityModel['items'][number]) =>
  a.kind === 'merge' ? 'Merged' : a.kind === 'release' ? (a.prerelease ? 'Nightly released' : 'Released') : 'Opened';

export function Activity() {
  const { data, error } = useWidget<ActivityModel>('activity');
  return (
    <Card title="Activity" icon={<IconActivity size={18} />} tone="muted">
      <p className="page-lead">The latest merges, new issues and releases.</p>
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <ul className="rows">
          {data.items.map((a) => (
            // Nothing here waits on anyone: no colour; the verb says what happened.
            <WorkRow
              key={`${a.kind}-${'number' in a ? a.number : a.tag}`}
              kind={a.kind === 'merge' ? 'pr' : a.kind === 'release' ? 'release' : 'issue'}
              prState={a.kind === 'merge' ? 'merged' : undefined}
              title={a.title}
              number={'number' in a ? a.number : null}
              url={a.url}
              detail={didWhat(a)}
              person={'author' in a ? (a.author ?? null) : null}
              since={a.at}
              sinceTitle={didWhat(a)}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
