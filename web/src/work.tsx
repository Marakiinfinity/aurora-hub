// Work in progress: each person's most recent agent tasks (from their
// reporter, when they run one), then their most recent open PRs and In
// progress issues, the rest folded; then the In progress issues nobody is
// assigned to.

import { IconBriefcase, IconDeviceDesktopFilled, IconGitBranch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useState } from 'react';
import { LensLeftOut, useLens } from './lens';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { PrRow, PrTags } from './PrRow';
import { Ago } from './time';
import type {
  SessionUser,
  WaitingSession,
  WorkGithubItem,
  WorkIssue,
  WorkModel,
  WorkPerson,
  WorkSession,
  WorkTask,
} from './types';
import { AvatarDot, Tag, WorkRow } from './WorkRow';
import { Card, CardAlone, CardFilter, Pending, useWidget } from './widgets';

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

/** The newest report of someone's PCs: when they were last seen at all. */
function lastReport(machines: { reportedAt: string }[]): string | undefined {
  return machines.reduce<string | undefined>(
    (last, m) => (!last || Date.parse(m.reportedAt) > Date.parse(last) ? m.reportedAt : last),
    undefined,
  );
}

export function Work() {
  const { data, error } = useWidget<WorkModel>('work');
  const now = useNow();
  // The signed-in person's own work first; everyone else in the Hub's order.
  const { data: me } = useQuery<SessionUser>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  const mine = me?.login.toLowerCase();
  const people = data
    ? [...data.people].sort((a, b) => Number(b.login.toLowerCase() === mine) - Number(a.login.toLowerCase() === mine))
    : [];
  const tasks = data?.people.reduce((n, p) => n + p.tasks.length, 0) ?? 0;
  const prs = data?.people.reduce((n, p) => n + p.prs.length, 0) ?? 0;
  // Alone on the People page, under the bar's h1: its parts are h2s, and a lead line says what is in it.
  const alone = useContext(CardAlone);
  const filterBar = useContext(CardFilter);
  const H = alone ? 'h2' : 'h3';
  return (
    <Card
      title="Work in progress"
      icon={<IconBriefcase size={18} />}
      tone="muted"
      count={data ? tasks : undefined}
      wide
    >
      {!data ? (
        <Pending error={error} />
      ) : (
        <>
          {alone ? (
            // The lead line first, its tool (the PRs' filter) to its right (docs/design.md, "Pages").
            <div className="work-lead-row">
              <p className="page-lead work-lead">
                {[
                  `${data.people.length} ${data.people.length === 1 ? 'person' : 'people'} at work`,
                  `${prs} open PR${prs === 1 ? '' : 's'}`,
                  `${tasks} agent task${tasks === 1 ? '' : 's'}`,
                  data.unassigned.total ? `${data.unassigned.total} in progress with nobody assigned` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {filterBar}
            </div>
          ) : null}
          <NeedsYou model={data} now={now} mine={mine} heading={H} />
          {data.people.length === 0 ? (
            <p className="empty">No open PR, In progress issue or reporter on the team.</p>
          ) : (
            people.map((p) => (
              <Person
                key={p.login}
                person={p}
                model={data}
                now={now}
                me={p.login.toLowerCase() === mine}
                heading={alone ? 'h3' : 'h4'}
              />
            ))
          )}
          {data.unassigned.total ? (
            <>
              <H className="card-part">
                In progress, nobody assigned <span className="count-after">{data.unassigned.total}</span>
                {data.unassigned.stale ? (
                  <span className="count-after">
                    {' '}
                    · {data.unassigned.stale} untouched for {data.staleDays} days
                  </span>
                ) : null}
              </H>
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

function Person({
  person,
  model,
  now,
  me,
  heading: H,
}: {
  person: WorkPerson;
  model: WorkModel;
  now: number;
  me: boolean;
  /** A heading under the card's parts: their group has a place in the page's outline. */
  heading: 'h3' | 'h4';
}) {
  const online = person.machines.filter((m) => since(now, m.reportedAt) < model.offlineMs);
  return (
    <div className={me ? 'person me' : 'person'}>
      <div className="person-head">
        <H className="person-name">
          <AvatarDot login={person.login} />
          <PersonLink login={person.login} />
        </H>
        {me ? <span className="tag tone-muted">you</span> : null}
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
            <span className="tone-ink" title={online.map((m) => m.machine).join(', ')}>
              <IconDeviceDesktopFilled size={13} /> reporting
            </span>
          ) : (
            <span className="tone-amber" title="The reporter hasn't reported lately: PC off, or the reporter stopped">
              <IconDeviceDesktopFilled size={13} /> offline <Ago at={lastReport(person.machines)} />
            </span>
          )}
        </span>
      </div>
      {person.mainSessions.map((m) => (
        <div key={m.machine} className="main-sessions">
          <span className="muted" title="Claude Code sessions opened in the main checkout, not in a task's worktree">
            main checkout · {m.machine}
          </span>
          <Sessions items={m.sessions} login={person.login} offline={since(now, m.reportedAt) >= model.offlineMs} />
        </div>
      ))}
      <TaskList person={person} model={model} now={now} />
      <GithubList person={person} />
    </div>
  );
}

/**
 * Tasks with a session going on, always (one waiting for days keeps an old
 * activity time); then the most recent ones changed within `staleDays`, up to
 * `shown.tasks` in all. The others folded below.
 */
function TaskList({ person, model, now }: { person: WorkPerson; model: WorkModel; now: number }) {
  const cutoff = model.staleDays * 86_400_000;
  const busy = (t: WorkTask) => t.sessions.some((x) => x.state !== 'idle');
  let room = person.shown.tasks - person.tasks.filter(busy).length;
  const recent: WorkTask[] = [];
  const rest: WorkTask[] = [];
  for (const t of person.tasks) {
    if (busy(t)) recent.push(t);
    else if (room > 0 && since(now, t.lastActivityAt) < cutoff) {
      recent.push(t);
      room--;
    } else rest.push(t);
  }
  const older = rest.filter((t) => since(now, t.lastActivityAt) >= cutoff);
  const row = (t: WorkTask) => (
    <Task key={`${t.machine}/${t.name}`} task={t} model={model} now={now} login={person.login} />
  );
  return (
    <>
      {recent.length ? <ul className="work-tasks">{recent.map(row)}</ul> : null}
      {rest.length ? (
        <details className="older-tasks">
          <summary className="fold">
            {older.length === rest.length
              ? `${rest.length} older worktree${rest.length > 1 ? 's' : ''}, unchanged for ${model.staleDays}+ days`
              : `${rest.length} more worktree${rest.length > 1 ? 's' : ''}`}
          </summary>
          <ul className="work-tasks">{rest.map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

/** Their open PRs and In progress issues, the latest first: `shown.github` of them, the rest folded. */
function GithubList({ person }: { person: WorkPerson }) {
  // The filter first: a PR it hides would otherwise take a place among the first ones.
  const lens = useLens();
  const items = person.github.filter((x) => x.kind !== 'pr' || lens.matches(x.pr));
  const shown = items.slice(0, person.shown.github);
  const rest = items.slice(person.shown.github);
  const prs = person.github.flatMap((x) => (x.kind === 'pr' ? [x.pr] : []));
  return (
    <>
      <GithubRows items={shown} login={person.login} />
      {rest.length ? (
        <details className="older-tasks">
          <summary className="fold">
            {rest.length} more PR{rest.length > 1 ? 's' : ''} or issue{rest.length > 1 ? 's' : ''}
          </summary>
          <GithubRows items={rest} login={person.login} />
        </details>
      ) : null}
      {prs.length ? <LensLeftOut prs={prs} /> : null}
    </>
  );
}

/** PRs and issues in their order: each run of one kind in its own list, styled as that kind. */
function GithubRows({ items, login }: { items: WorkGithubItem[]; login: string }) {
  const runs: WorkGithubItem[][] = [];
  for (const x of items) {
    const last = runs.at(-1);
    if (last && last[0].kind === x.kind) last.push(x);
    else runs.push([x]);
  }
  const key = (x: WorkGithubItem) => (x.kind === 'pr' ? `pr-${x.pr.number}` : `issue-${x.issue.number}`);
  return (
    <>
      {runs.map((run) =>
        run[0].kind === 'pr' ? (
          <ul key={key(run[0])} className="prs">
            {/* Under their own heading: their own PRs drop the avatar and hat, it's all them. */}
            {run.flatMap((x) =>
              x.kind === 'pr'
                ? [<PrRow key={x.pr.number} pr={x.pr} theirs={x.pr.author?.toLowerCase() === login.toLowerCase()} />]
                : [],
            )}
          </ul>
        ) : (
          <Issues key={key(run[0])} items={run.flatMap((x) => (x.kind === 'issue' ? [x.issue] : []))} />
        ),
      )}
    </>
  );
}

function Task({ task, model, now, login }: { task: WorkTask; model: WorkModel; now: number; login: string }) {
  const openPr = useOpenPr();
  const offline = since(now, task.reportedAt) >= model.offlineMs;
  const active = !offline && since(now, task.lastActivityAt) < model.activeMs;
  // Working in ink: teal is QA's and builds' (docs/design.md, "Colour"); a rail only for a state to see to.
  const state = offline ? 'amber' : active ? 'ink' : 'muted';
  return (
    <li className={`pr${state === 'amber' ? ' status-amber' : ''}`}>
      <div className="pr-head">
        <span
          className={`dot tone-${state}`}
          title={offline ? 'Reporter offline' : active ? 'Changed in the last minutes' : 'Idle'}
        />
        <span className="pr-title" title={task.name}>
          {task.name}
        </span>
        {task.pr ? (
          <a
            className="pr-number"
            href={task.pr.url}
            target="_blank"
            rel="noreferrer"
            title={task.pr.title}
            onClick={openPr(task.pr.number)}
          >
            PR #{task.pr.number}
          </a>
        ) : null}
        <span className="ago" title="Last change, commit or agent event">
          {active ? 'active' : <Ago at={task.lastActivityAt} />}
        </span>
      </div>
      <div className="pr-meta">
        {task.pr ? <PrTags pr={task.pr} /> : null}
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
      {task.review ? (
        <div className="reviewing">
          <span className="muted">Reviewing</span>
          <a
            className="pr-number"
            href={task.review.url}
            target="_blank"
            rel="noreferrer"
            onClick={openPr(task.review.number)}
          >
            #{task.review.number}
          </a>
          <a
            className="reviewing-title"
            href={task.review.url}
            target="_blank"
            rel="noreferrer"
            title={task.review.title}
            onClick={openPr(task.review.number)}
          >
            {task.review.title}
          </a>
          {task.review.author ? <span className="author">by {task.review.author}</span> : null}
          {task.review.postedAt ? (
            <span className="tag tone-muted" title="Their review comment is on GitHub">
              review posted <Ago at={task.review.postedAt} />
            </span>
          ) : (
            <PrTags pr={task.review} />
          )}
        </div>
      ) : null}
      {task.sessions.length ? <Sessions items={task.sessions} login={login} offline={offline} /> : null}
      {task.issues.length ? <Issues items={task.issues} nested /> : null}
    </li>
  );
}

function Issues({ items, nested }: { items: WorkIssue[]; nested?: boolean }) {
  return (
    <ul className={`rows${nested ? ' nested' : ''}`}>
      {items.map((i) => (
        <WorkRow
          key={i.number}
          kind="issue"
          title={i.title}
          number={i.number}
          url={i.url}
          dim={i.stale}
          tags={[
            i.epic ? (
              <Tag key="e" title={`Epic #${i.epic.number}: ${i.epic.title}`}>
                {i.epic.title}
              </Tag>
            ) : null,
            i.pr ? (
              <a key="p" className="tag tone-muted" href={i.pr.url} target="_blank" rel="noreferrer">
                PR #{i.pr.number}
              </a>
            ) : i.stale ? (
              <Tag key="s" tone="amber" title="No PR, and no update for a while">
                stale
              </Tag>
            ) : null,
          ].filter(Boolean)}
          since={i.updatedAt}
          sinceTitle="Last update"
        />
      ))}
    </ul>
  );
}

const SESSION = {
  working: { tone: 'ink', label: () => 'working' },
  waiting: { tone: 'amber', label: (login: string) => `waiting for ${login}` },
  idle: { tone: 'muted', label: () => 'idle' },
} as const;

/** Claude Code sessions: working, waiting for their human, or idle; all muted when the reporter is offline. */
function Sessions({ items, login, offline }: { items: WorkSession[]; login: string; offline: boolean }) {
  return (
    <div className="sessions">
      {items.map((x) => {
        const s = SESSION[x.state];
        return (
          <span
            key={x.id}
            className={`session tone-${offline ? 'muted' : s.tone}`}
            title={`Claude Code session ${x.id}${offline ? ' (reporter offline: last known state)' : ''}`}
          >
            <span className="dot" />
            {s.label(login)} <Ago at={x.lastAt} />
            {x.status ? (
              <span className="session-status" title={`What its agent says it does: ${x.status.text}`}>
                “{x.status.text}”
              </span>
            ) : null}
            {x.reviewing ? (
              <a
                href={x.reviewing.url}
                target="_blank"
                rel="noreferrer"
                title={x.reviewing.title}
                className="session-pr"
              >
                {x.reviewing.postedAt ? 'reviewed' : 'on'} #{x.reviewing.number}
              </a>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

const WAITS_FOR = {
  question: 'asks a question',
  permission: 'asks for approval',
  reply: 'waits for a reply',
  unknown: 'waiting',
} as const;

/** Claude sessions blocked on their human, across the team, the longest waiting first. */
function NeedsYou({
  model,
  now,
  mine,
  heading: H,
}: {
  model: WorkModel;
  now: number;
  mine: string | undefined;
  heading: 'h2' | 'h3';
}) {
  const current = model.waiting.filter((w) => since(now, w.reportedAt) < model.offlineMs);
  if (!current.length) return null;
  const label = (w: WaitingSession) =>
    [w.task ?? 'main checkout', w.machine, w.pr ? `#${w.pr}` : null].filter(Boolean).join(' · ');
  return (
    <div className="needs-you" role="status">
      <H>
        Needs you <span className="count-after">{current.length}</span>
      </H>
      <ul>
        {current.map((w) => (
          <li
            key={`${w.login}/${w.machine}/${w.id}`}
            className={w.login.toLowerCase() === mine ? 'waiting mine' : 'waiting'}
          >
            <span className="dot tone-amber" />
            <b>{w.login}</b>
            <span className="muted">{label(w)}</span>
            <span className="ago" title="Waiting since">
              {WAITS_FOR[w.waitingFor ?? 'unknown']} <Ago at={w.since} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
