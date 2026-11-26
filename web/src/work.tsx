// Work in progress: each person's agent tasks (from their reporter, when
// they run one), their open PRs and their In progress issues; then the In
// progress issues nobody is assigned to.

import { IconBriefcaseFilled, IconDeviceDesktopFilled, IconGitBranch } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { PrRow } from './PrRow';
import { Ago } from './time';
import type { WorkIssue, WorkModel, WorkPerson, WorkTask } from './types';
import { Card, loading, useWidget } from './widgets';

/** The clock, ticking every 30 s: "active now" and "offline" follow it without a push. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const since = (now: number, at: string | null) => (at ? now - Date.parse(at) : Number.POSITIVE_INFINITY);

export function Work() {
  const { data } = useWidget<WorkModel>('work');
  const now = useNow();
  const tasks = data?.people.reduce((n, p) => n + p.tasks.length, 0) ?? 0;
  return (
    <Card
      title="Work in progress"
      icon={<IconBriefcaseFilled size={18} />}
      tone="teal"
      count={data ? tasks : undefined}
      wide
    >
      {!data ? (
        loading
      ) : (
        <>
          {data.people.length === 0 ? (
            <p className="empty">No open PR, In progress issue or reporter on the team.</p>
          ) : (
            data.people.map((p) => <Person key={p.login} person={p} model={data} now={now} />)
          )}
          {data.unassigned.total ? (
            <>
              <h3>
                In progress, nobody assigned ({data.unassigned.total}
                {data.unassigned.stale ? `, ${data.unassigned.stale} untouched for ${data.staleDays} days` : ''})
              </h3>
              <Issues items={data.unassigned.oldest} />
              {data.unassigned.total > data.unassigned.oldest.length ? (
                <p className="footnote">The oldest {data.unassigned.oldest.length} shown.</p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </Card>
  );
}

function Person({ person, model, now }: { person: WorkPerson; model: WorkModel; now: number }) {
  const online = person.machines.filter((m) => since(now, m.reportedAt) < model.offlineMs);
  return (
    <div className="person">
      <div className="person-head">
        <b>{person.login}</b>
        <span className="muted">
          {[
            person.tasks.length ? `${person.tasks.length} task${person.tasks.length > 1 ? 's' : ''}` : null,
            person.prs.length ? `${person.prs.length} PR${person.prs.length > 1 ? 's' : ''}` : null,
            person.issues.length ? `${person.issues.length} in progress` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="ago">
          {person.machines.length === 0 ? (
            <span className="muted" title="Agent tasks show for people who run the reporter (Settings)">
              no reporter
            </span>
          ) : online.length ? (
            <span className="tone-teal" title={online.map((m) => m.machine).join(', ')}>
              <IconDeviceDesktopFilled size={13} /> reporting
            </span>
          ) : (
            <span className="tone-amber" title="The reporter hasn't reported lately: PC off, or the reporter stopped">
              <IconDeviceDesktopFilled size={13} /> offline <Ago at={person.machines[0]?.reportedAt} />
            </span>
          )}
        </span>
      </div>
      {person.tasks.length ? (
        <ul className="work-tasks">
          {person.tasks.map((t) => (
            <Task key={`${t.machine}/${t.name}`} task={t} model={model} now={now} />
          ))}
        </ul>
      ) : null}
      {person.prs.length ? (
        <ul className="prs">
          {person.prs.map((pr) => (
            <PrRow key={pr.number} pr={pr} />
          ))}
        </ul>
      ) : null}
      {person.issues.length ? <Issues items={person.issues} /> : null}
    </div>
  );
}

function Task({ task, model, now }: { task: WorkTask; model: WorkModel; now: number }) {
  const offline = since(now, task.reportedAt) >= model.offlineMs;
  const active = !offline && since(now, task.lastActivityAt) < model.activeMs;
  const state = offline ? 'amber' : active ? 'teal' : 'muted';
  return (
    <li className={`pr status-${state}`}>
      <div className="pr-head">
        <span
          className={`dot tone-${state}`}
          title={offline ? 'Reporter offline' : active ? 'Changed in the last minutes' : 'Idle'}
        />
        <span className="pr-title" title={task.name}>
          {task.name}
        </span>
        {task.pr ? (
          <a className="pr-number" href={task.pr.url} target="_blank" rel="noreferrer" title={task.pr.title}>
            PR #{task.pr.number}
          </a>
        ) : null}
        <span className="ago" title="Last change, commit or agent event">
          {active ? 'active' : <Ago at={task.lastActivityAt} />}
        </span>
      </div>
      <div className="pr-meta">
        {task.branch ? (
          <span className="branch" title="Branch">
            <IconGitBranch size={12} /> {task.branch}
          </span>
        ) : null}
        {task.lastCommit ? (
          <span className="last-commit" title={task.lastCommit}>
            {task.lastCommit}
          </span>
        ) : null}
        {task.ahead ? (
          <span className="muted">
            {task.ahead} commit{task.ahead > 1 ? 's' : ''}
          </span>
        ) : null}
        {task.changedFiles ? <span className="muted">{task.changedFiles} changed</span> : null}
        <span className="muted">{task.machine}</span>
      </div>
      {task.issues.length ? <Issues items={task.issues} nested /> : null}
    </li>
  );
}

function Issues({ items, nested }: { items: WorkIssue[]; nested?: boolean }) {
  return (
    <ul className={`issues${nested ? ' nested' : ''}`}>
      {items.map((i) => (
        <li key={i.number} className={i.stale ? 'dim' : ''}>
          <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
            #{i.number}
          </a>
          <a className="issue-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
            {i.title}
          </a>
          {i.pr ? (
            <a className="tag tone-violet" href={i.pr.url} target="_blank" rel="noreferrer">
              PR #{i.pr.number}
            </a>
          ) : i.stale ? (
            <span className="tag tone-amber" title="No PR, and no update for a while">
              stale
            </span>
          ) : null}
          <span className="ago">
            <Ago at={i.updatedAt} />
          </span>
        </li>
      ))}
    </ul>
  );
}
