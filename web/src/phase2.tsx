import {
  IconActivity,
  IconFlagFilled,
  IconGitMerge,
  IconHammer,
  IconLayoutKanbanFilled,
  IconListCheck,
  IconMoonFilled,
  IconPointFilled,
  IconRocket,
} from '@tabler/icons-react';
import { Ago } from './time';
import type { ActivityModel, BoardModel, BuildsModel, MilestonesModel, ReleaseView, TasksModel } from './types';
import { Card, InlineCode, loading, useWidget } from './widgets';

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

export function Builds() {
  const { data } = useWidget<BuildsModel>('builds');
  return (
    <Card title="Build health" icon={<IconHammer size={18} />} tone="teal">
      {!data ? (
        loading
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
          <h3>Releases</h3>
          <Release label="Nightly" r={data.nightly} />
          <Release label="Stable" r={data.stable} />
          <p className="footnote">Runner status needs the App's Administration read: not granted.</p>
        </>
      )}
    </Card>
  );
}

export function Board() {
  const { data } = useWidget<BoardModel>('board');
  return (
    <Card title="Board" icon={<IconLayoutKanbanFilled size={18} />} tone="violet">
      {!data ? (
        loading
      ) : (
        <>
          <div className="counts">
            {data.counts.map((c) => (
              <span key={c.status} className="count-chip">
                <b>{c.count}</b> {c.status}
              </span>
            ))}
          </div>
          <h3>Triage, oldest first ({data.triageTotal})</h3>
          {data.triage.length ? (
            <ul className="issues">
              {data.triage.map((i) => (
                <li key={i.number}>
                  <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
                    #{i.number}
                  </a>
                  <a className="issue-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
                    {i.title}
                  </a>
                  <span className="ago">
                    <Ago at={i.createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nothing to sort.</p>
          )}
          <h3>Waiting Review, assigned to me</h3>
          {data.waitingReview.length ? (
            <ul className="issues">
              {data.waitingReview.map((i) => (
                <li key={i.number}>
                  <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
                    #{i.number}
                  </a>
                  <a className="issue-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
                    {i.title}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">None.</p>
          )}
        </>
      )}
    </Card>
  );
}

export function Milestones() {
  const { data } = useWidget<MilestonesModel>('milestones');
  return (
    <Card title="Milestones" icon={<IconFlagFilled size={18} />} tone="teal" count={data?.items.length}>
      {!data ? (
        loading
      ) : !data.items.length ? (
        <p className="empty">No open milestone.</p>
      ) : (
        <ul className="milestones">
          {data.items.map((m) => (
            <li key={m.number} className={m.state === 'closed' ? 'dim' : ''}>
              <div className="pr-head">
                <a className="pr-title" href={m.url ?? '#'} target="_blank" rel="noreferrer">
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

const markerTone = { '⬜': 'muted', '🔧': 'amber', '🟡': 'warn', '✅': 'success' } as const;

export function Tasks() {
  const { data } = useWidget<{ tasks: TasksModel | null }>('tasks');
  const t = data?.tasks;
  return (
    <Card title="Tasks" icon={<IconListCheck size={18} />} tone="violet">
      {!data ? (
        loading
      ) : !t ? (
        <p className="empty">TASKS.md isn't read yet.</p>
      ) : (
        <>
          <div className="counts">
            <span className="count-chip">
              <b>{t.totals.open}</b> ⬜ to do
            </span>
            <span className="count-chip">
              <b>{t.totals.inProgress}</b> 🔧 in progress
            </span>
            <span className="count-chip">
              <b>{t.totals.toVerify}</b> 🟡 to verify
            </span>
            <span className="count-chip">
              <b>{t.totals.done}</b> ✅ done
            </span>
          </div>
          <h3>Priority</h3>
          <ul className="decisions">
            {t.priority.map((p) => (
              <li key={p.text}>
                <span className={`tone-${markerTone[p.marker]}`}>{p.marker}</span> <InlineCode text={p.text} />
              </li>
            ))}
          </ul>
          <h3>Sections</h3>
          <table className="sections">
            <thead>
              <tr>
                <th />
                <th title="To do">⬜</th>
                <th title="In progress">🔧</th>
                <th title="To verify on the grid">🟡</th>
                <th title="Done">✅</th>
              </tr>
            </thead>
            <tbody>
              {t.sections.map((s) => (
                <tr key={s.name}>
                  <td>{s.name}</td>
                  <td>{s.open || ''}</td>
                  <td>{s.inProgress || ''}</td>
                  <td>{s.toVerify || ''}</td>
                  <td className="muted">{s.done || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="footnote">
            Read <Ago at={t.fetchedAt} /> ago.
          </p>
        </>
      )}
    </Card>
  );
}

export function Activity() {
  const { data } = useWidget<ActivityModel>('activity');
  return (
    <Card title="Activity" icon={<IconActivity size={18} />} tone="teal">
      {!data ? (
        loading
      ) : !data.items.length ? (
        <p className="empty">Nothing yet.</p>
      ) : (
        <ul className="issues">
          {data.items.map((a) => (
            <li key={`${a.kind}-${'number' in a ? a.number : a.tag}`}>
              {a.kind === 'merge' ? (
                <IconGitMerge size={14} className="tone-violet" />
              ) : a.kind === 'release' ? (
                a.prerelease ? (
                  <IconMoonFilled size={14} className="tone-violet" />
                ) : (
                  <IconRocket size={14} className="tone-success" />
                )
              ) : (
                <IconPointFilled size={14} className="tone-teal" />
              )}
              <a className="issue-title" href={a.url ?? '#'} target="_blank" rel="noreferrer" title={a.title}>
                {a.kind === 'release' ? a.title : `#${a.number} ${a.title}`}
              </a>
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
