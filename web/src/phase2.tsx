import {
  IconActivity,
  IconCircleDot,
  IconClockFilled,
  IconFlag,
  IconGitMerge,
  IconHammer,
  IconMapPin,
  IconMoon,
  IconPointFilled,
  IconRocket,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useOpenIssue } from './IssuePanel';
import { seesOf } from './nav';
import { useOpenPr } from './PrPanel';
import { epicPath, follow, milestonePath, prPath } from './route';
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
          <Ago at={r.publishedAt} /> · {r.assets.length} files · {r.downloads.toLocaleString()} downloads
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
              className={`pr status-${data.main.ci.state === 'Fail' ? 'danger' : data.main.ci.state === 'Ok' ? 'success' : 'amber'}`}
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
                <span className={`tag tone-${ciTone[data.main.ci.state]}`}>{data.main.ci.label}</span>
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
    <Card title="Milestones" icon={<IconFlag size={18} />} tone="teal" count={data?.items.length}>
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">No open milestone.</p>
      ) : (
        <ul className="milestones">
          {data.items.map((m) => (
            <li key={m.number} className={m.state === 'closed' ? 'dim' : ''}>
              <div className="pr-head">
                <a className="pr-title" href={milestonePath(m.number)} onClick={follow(milestonePath(m.number))}>
                  {m.title}
                </a>
                <span className="ago">
                  {m.state === 'closed'
                    ? 'closed'
                    : m.dueOn
                      ? `due ${new Date(m.dueOn).toLocaleDateString()}`
                      : 'no due date'}
                  {m.overdue ? <span className="tag tone-danger">OVERDUE</span> : null}
                </span>
              </div>
              <div className="meter" title={`${m.closedIssues} closed, ${m.openIssues} open`}>
                <span style={{ width: `${m.percent}%` }} />
              </div>
              <div className="pr-meta muted">
                {m.percent}% · {m.closedIssues} closed · {m.openIssues} open
              </div>
            </li>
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
        <ul className="milestones epics">
          {data.items.map((e) => (
            <li key={e.number}>
              <div className="pr-head">
                <a className="pr-number" href={e.url} target="_blank" rel="noreferrer">
                  #{e.number}
                </a>
                <a className="pr-title" href={epicPath(e.number)} onClick={follow(epicPath(e.number))} title={e.title}>
                  {e.title}
                </a>
                {e.total ? <span className="ago">{e.percent}%</span> : null}
              </div>
              {e.total ? (
                <div className="meter" title={`${e.done} of ${e.total} sub-issues closed`}>
                  <span style={{ width: `${e.percent}%` }} />
                </div>
              ) : null}
              <div className="pr-meta muted">
                <span>
                  {e.total ? `${e.done}/${e.total} closed · ${e.open} open` : 'no sub-issue yet'}
                  {e.inProgress ? <span> · {e.inProgress} in progress</span> : null}
                </span>
                {e.status ? <span>{e.status}</span> : null}
                {e.assignees.length ? <span className="author">{e.assignees.join(', ')}</span> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const _markerTone = { '⬜': 'muted', '🔧': 'amber', '🟡': 'warn', '✅': 'success' } as const;

export function Activity() {
  const { data, error } = useWidget<ActivityModel>('activity');
  const openPr = useOpenPr();
  const openIssue = useOpenIssue();
  return (
    <Card title="Activity" icon={<IconActivity size={18} />} tone="muted">
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <ul className="issues">
          {data.items.map((a) => (
            <li key={`${a.kind}-${'number' in a ? a.number : a.tag}`}>
              {/* What happened, in a quiet outline icon: nothing here waits on anyone. */}
              {a.kind === 'merge' ? (
                <IconGitMerge size={14} className="tone-muted" aria-hidden />
              ) : a.kind === 'release' ? (
                a.prerelease ? (
                  <IconMoon size={14} className="tone-muted" aria-hidden />
                ) : (
                  <IconRocket size={14} className="tone-muted" aria-hidden />
                )
              ) : (
                <IconCircleDot size={14} className="tone-muted" aria-hidden />
              )}
              {a.kind === 'release' ? (
                <a className="issue-title" href={a.url ?? '#'} target="_blank" rel="noreferrer" title={a.title}>
                  {a.title}
                </a>
              ) : (
                // A PR or an issue opens its side panel; GitHub on a modified click.
                <a
                  className="issue-title"
                  href={a.url ?? '#'}
                  onClick={a.kind === 'merge' ? openPr(a.number) : openIssue(a.number)}
                  title={a.title}
                >
                  #{a.number} {a.title}
                </a>
              )}
              {'author' in a && a.author ? <span className="muted">{a.author}</span> : null}
              <span className="ago">
                <Ago at={a.at} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
