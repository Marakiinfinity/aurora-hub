// Today (/today): what needs you now, from your work as the Hub computes it
// (src/widgets/my-work.ts, src/widgets/today.ts), pushed live. A focus page:
// the next action on top, Act now and Up next in full, what is under way or
// waiting on others folded to a line, and beside them what you did today,
// your PRs through the pipeline, your machines and main. The rows are shared
// with a person's page: the same items, drawn the same way.

import {
  IconAlertTriangleFilled,
  IconChevronRight,
  IconInfoCircle,
  IconListNumbers,
  IconPlayerPlayFilled,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useOpenIssue } from './IssuePanel';
import { openPriorities } from './Priorities';
import { useOpenPr } from './PrPanel';
import { follow, prPath } from './route';
import { Ago } from './time';
import { setPageTitle } from './title';
import type {
  BuildsModel,
  PrView,
  PullsModel,
  TodayGroup,
  TodayModel,
  TodaySession,
  WorkItem,
  WorkModel,
} from './types';
import { prReason, reasonOf, Tag, WorkRow } from './WorkRow';
import { focusText, useWidget } from './widgets';

const HINTS: Record<TodayGroup['id'], string> = {
  act: 'Your sessions and PRs waiting on you, the reviews you are in or that came back to you, your tests, and your part as a maintainer or planner.',
  next: 'The next PRs for you to review, and your issues to pick up: Todo, urgent ones in Triage, your claims.',
  flight:
    'Your work under way: In progress issues (quiet ones first), PRs waiting for a decision, ready or in the merge queue.',
  others:
    'Waiting on someone else: your PRs in review or waiting for a slot, your issues with the QA, changes you asked for.',
};

/** What a hat is called on a tag. */
const ROLE_NAME: Record<WorkItem['role'], string> = {
  dev: 'Dev',
  qa: 'QA',
  contributor: 'Contributor',
  planner: 'Planner',
};

export function TodayPage() {
  const { data, error } = useWidget<TodayModel>('today');
  useEffect(() => {
    setPageTitle('Today');
    return () => {
      setPageTitle(null);
    };
  }, []);
  if (error && !data) return <p className="empty page">Today could not be read ({String(error)}).</p>;
  if (!data) return <p className="empty page">Loading…</p>;
  const group = (id: TodayGroup['id']) => data.groups.find((g) => g.id === id);
  const act = group('act')?.items ?? [];
  const next = group('next')?.items ?? [];
  const [first, ...rest] = act;
  const later = data.groups.filter((g) => g.folded);
  const count = (id: TodayGroup['id']) => group(id)?.items.length ?? 0;
  const focus = focusText(data.focus);
  // Machines are a dev's and a contributor's (reporters are opt-in, theirs).
  const reports = data.roles.includes('dev') || data.roles.includes('contributor');
  return (
    <main className="page today">
      <p className="today-lead">
        <span className="muted">
          {new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
        </span>{' '}
        · {count('act')} to act on · {count('next')} up next · {count('flight')} in flight
      </p>
      {data.mainRed ? (
        <p className="today-alert" role="status">
          <IconAlertTriangleFilled size={16} />
          <span className="today-alert-text">
            <b>main's CI is red</b>
            {data.mainRed.failed.length ? `: ${data.mainRed.failed.join(', ')}` : ''}. Everyone's business.
          </span>
        </p>
      ) : null}
      <div className="today-grid">
        <div className="today-main">
          {first ? <NextAction item={first} /> : null}
          <Stage
            id="act"
            label="Act now"
            note={first ? (rest.length ? `${rest.length} more` : null) : null}
            empty={first ? 'Nothing else waits on you now.' : 'Nothing waits on you now.'}
          >
            {rest.length ? <WorkList items={rest} roles={data.tagRoles} /> : null}
          </Stage>
          <Stage
            id="next"
            label="Up next"
            empty="Nothing to pick up next."
            tools={
              <span className="today-order">
                <IconListNumbers size={14} aria-hidden />
                Priority, then {focus ? `${focus}, then ` : ''}time waiting
                <button type="button" className="link-button" onClick={openPriorities}>
                  Priorities
                </button>
              </span>
            }
          >
            {next.length ? <WorkList items={next} roles={data.tagRoles} /> : null}
          </Stage>
          {later.length || data.parked ? (
            <section className="today-later" aria-label="Later">
              {later.map((g) => (
                <details key={g.id} className="later-stage">
                  <summary>
                    <IconChevronRight size={14} className="later-chevron" aria-hidden />
                    <b>{g.label}</b>
                    <span className="muted">
                      {g.items.length} · {glimpse(g.items)}
                    </span>
                  </summary>
                  <p className="hint">{HINTS[g.id]}</p>
                  <WorkList items={g.items} roles={data.tagRoles} />
                </details>
              ))}
              {data.parked ? (
                <p className="later-stage parked">
                  <b>Parked</b>
                  <span className="muted">
                    {data.parked}
                    {data.parked > data.limited ? ' · drafts and PRs on hold' : ''}
                    {data.limited ? ` · ${data.limited} left out by the limits of your profile or the team focus` : ''}
                  </span>
                </p>
              ) : null}
            </section>
          ) : null}
        </div>
        <aside className="today-side" aria-label="Around your work">
          <DoneToday done={data.done} />
          <MyPrs login={data.login} />
          {reports ? <MyMachines login={data.login} /> : null}
          <MainPanel />
        </aside>
      </div>
    </main>
  );
}

/** A stage: its heading, kept in view while its rows scroll, a hint behind an icon; empty, one line. */
function Stage({
  id,
  label,
  note,
  empty,
  tools,
  children,
}: {
  id: TodayGroup['id'];
  label: string;
  note?: string | null;
  empty: string;
  tools?: ReactNode;
  children: ReactNode;
}) {
  if (!children)
    return (
      <p className="stage-empty">
        <b>{label}</b> <span className="muted">{empty}</span>
      </p>
    );
  return (
    <section className="stage" aria-labelledby={`today-${id}`}>
      <header className="stage-head">
        <h2 id={`today-${id}`}>{label}</h2>
        {note ? <span className="muted">{note}</span> : null}
        <Hint text={HINTS[id]} />
        <span className="spacer" />
        {tools}
      </header>
      {children}
    </section>
  );
}

/** A hint behind an icon: on hover, and to a screen reader or a keyboard's focus. */
function Hint({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="hint-icon">
      <button
        type="button"
        className="icon-button bare"
        aria-label="What is here"
        aria-expanded={open}
        title={text}
        onClick={() => setOpen(!open)}
      >
        <IconInfoCircle size={15} />
      </button>
      {open ? (
        <span className="hint-pop" role="note">
          {text}
        </span>
      ) : null}
    </span>
  );
}

/** A folded stage's line: its first items, by number or name. */
function glimpse(items: WorkItem[]): string {
  const name = (i: WorkItem) => {
    const n = itemNumber(i);
    return n ? `#${n} ${itemTitle(i)}` : itemTitle(i);
  };
  const shown = items.slice(0, 2).map(name).join(', ');
  return items.length > 2 ? `${shown}, and ${items.length - 2} more` : shown;
}

/** Act now's first item, big: what to do, on what, and the way to it. */
function NextAction({ item: i }: { item: WorkItem }) {
  const reason = reasonOf(i);
  const openPr = useOpenPr();
  const openIssue = useOpenIssue();
  const n = itemNumber(i);
  // A PR or an issue opens its side panel; a session or a task is on a PC: it says which.
  const go =
    i.pr && n ? (
      <a className="button primary" href={prPath(n)} onClick={openPr(n)}>
        Open #{n}
      </a>
    ) : i.issue && n ? (
      <a className="button primary" href={i.issue.url} onClick={openIssue(n)}>
        Open #{n}
      </a>
    ) : i.session ? (
      <span className="next-where">On {i.session.machine}</span>
    ) : i.tasks[0] ? (
      <span className="next-where">On {i.tasks[0].machine}</span>
    ) : null;
  return (
    <section className={`next-action${reason.tone ? ` rail-${reason.tone}` : ''}`} aria-labelledby="next-action">
      <IconPlayerPlayFilled size={20} className="next-icon" aria-hidden />
      <div className="next-body">
        <h2 id="next-action" className="next-label">
          Next action
        </h2>
        <p className="next-what">{reason.text}</p>
        <p className="next-on">
          {itemTitle(i)}
          {n ? <span className="muted"> #{n}</span> : null}
        </p>
        <p className="muted next-detail">
          <ItemDetail i={i} reasonText={reason.text} />
          {i.since ? (
            <>
              {' · waiting '}
              <Ago at={i.since} />
            </>
          ) : null}
        </p>
      </div>
      {go}
    </section>
  );
}

/** What you did today: your reviews posted and your PRs merged, from midnight where you are. */
function DoneToday({ done }: { done: TodayModel['done'] }) {
  if (!done) return null;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const today = (at: string) => Date.parse(at) >= midnight.getTime();
  const reviewed = done.reviewed.filter((r) => today(r.at)).length;
  const merged = done.merged.filter((m) => today(m.at)).length;
  return (
    <section className="side-panel" aria-labelledby="done-today">
      <h3 id="done-today">Done today</h3>
      <div className="done-counts">
        <span>
          <b className="done-n">{reviewed}</b> review{reviewed === 1 ? '' : 's'} posted
        </span>
        <span>
          <b className="done-n">{merged}</b> PR{merged === 1 ? '' : 's'} merged
        </span>
      </div>
    </section>
  );
}

/** The pipeline's steps, a PR's place among them. */
const STEPS = [
  { id: 'draft', label: 'Draft' },
  { id: 'review', label: 'Review' },
  { id: 'decision', label: 'Decide' },
  { id: 'ready', label: 'Ready' },
  { id: 'queue', label: 'Queue' },
] as const;

/** Your open PRs, each through the pipeline's steps (src/domain/pipeline.ts), as Pull requests places them. */
function MyPrs({ login }: { login: string }) {
  const { data } = useWidget<PullsModel<PrView>>('pulls');
  const openPr = useOpenPr();
  const mine = (data?.rows ?? []).filter((r) => r.pr.author?.toLowerCase() === login.toLowerCase());
  if (!data || !mine.length) return null;
  return (
    <section className="side-panel" aria-labelledby="my-prs">
      <h3 id="my-prs">My PRs</h3>
      <ul className="my-prs">
        {mine.map((r) => {
          // A draft sits before review; waiting on its author (red CI, changes asked), back at review.
          const at = r.pr.draft
            ? 'draft'
            : r.lane === 'waiting' || r.lane === 'held'
              ? 'review'
              : (r.lane as (typeof STEPS)[number]['id']);
          const back = !r.pr.draft && r.lane === 'waiting';
          const reason = prReason(r.pr);
          return (
            <li key={r.pr.number} className="my-pr">
              <a href={prPath(r.pr.number)} onClick={openPr(r.pr.number)} className="my-pr-title">
                #{r.pr.number} {r.pr.title}
              </a>
              <span className="steps" role="img" aria-label={`At ${STEPS.find((s) => s.id === at)?.label}`}>
                {STEPS.map((s) => (
                  <span
                    key={s.id}
                    className={`step${s.id === at ? ` on${back ? ' back' : ''}` : ''}`}
                    title={s.label}
                    aria-hidden
                  />
                ))}
              </span>
              <span className={`muted my-pr-why${reason?.tone ? ` tone-${reason.tone}` : ''}`}>
                {reason?.text ?? STEPS.find((s) => s.id === at)?.label}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Your PCs, a line each; one line to set a reporter up when you have none. */
function MyMachines({ login }: { login: string }) {
  const { data } = useWidget<WorkModel>('work');
  // A PC that stops reporting sends nothing: the clock marks it offline.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!data) return null;
  const me = data.people.find((p) => p.login.toLowerCase() === login.toLowerCase());
  const machines = me?.machines ?? [];
  return (
    <section className="side-panel" aria-labelledby="my-machines">
      <h3 id="my-machines">
        <a href="/machines" onClick={follow('/machines')}>
          My machines
        </a>
      </h3>
      {!me || !machines.length ? (
        <p className="muted">
          No reporter.{' '}
          <a href="/machines" onClick={follow('/machines')}>
            Set one up
          </a>{' '}
          to see your Claude sessions here.
        </p>
      ) : (
        <ul className="machine-lines">
          {machines.map((m) => {
            const offline = Date.now() - Date.parse(m.reportedAt) > data.offlineMs;
            const sessions = [
              ...me.tasks.filter((t) => t.machine === m.machine).flatMap((t) => t.sessions),
              ...(me.mainSessions.find((s) => s.machine === m.machine)?.sessions ?? []),
            ];
            const waiting = sessions.filter((x) => x.state === 'waiting').length;
            const working = sessions.filter((x) => x.state === 'working').length;
            return (
              <li key={m.machine} className={`machine-line${offline ? ' offline' : ''}`}>
                <span className="machine-dot" aria-hidden />
                <span>{m.machine}</span>
                <span className={waiting && !offline ? 'tone-amber' : 'muted'}>
                  {offline
                    ? 'offline'
                    : waiting
                      ? `${waiting} waiting`
                      : working
                        ? `${working} agent${working === 1 ? '' : 's'} working`
                        : 'idle'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** main: its CI, and the nightly. */
function MainPanel() {
  const { data } = useWidget<BuildsModel>('builds');
  const ci = data?.main?.ci;
  if (!data) return null;
  return (
    <section className="side-panel" aria-labelledby="main-panel">
      <h3 id="main-panel">
        <a href="/builds" onClick={follow('/builds')}>
          main
        </a>
      </h3>
      <p>
        <span className={`tone-${ci?.state === 'Fail' ? 'danger' : ci?.state === 'Ok' ? 'success' : 'muted'}`}>
          {ci ? (ci.state === 'Fail' ? 'CI red' : ci.state === 'Ok' ? 'CI green' : ci.label) : 'No CI read'}
        </span>
        <span className="muted">
          {data.nightly ? (
            <>
              {' · nightly '}
              {data.nightly.tag} <Ago at={data.nightly.publishedAt} />
            </>
          ) : (
            ' · no nightly yet'
          )}
        </span>
      </p>
    </section>
  );
}

/**
 * Items of a person's work, one row each (WorkRow). `roles`: tag each with
 * its hat (several hats). `theirs`: someone else's work, said so.
 */
export function WorkList({
  items,
  roles = false,
  theirs = false,
}: {
  items: WorkItem[];
  roles?: boolean;
  theirs?: boolean;
}) {
  return (
    <ul className="rows">
      {items.map((i) => (
        <ItemRow key={i.key} item={i} roles={roles} theirs={theirs} />
      ))}
    </ul>
  );
}

/** Where a waiting session runs, and what it waits for. */
function sessionDetail(s: TodaySession): string {
  const what = { question: 'a question', permission: 'an approval', reply: 'a reply' } as const;
  const place = `${s.task ?? 'main checkout'} · ${s.machine}`;
  return s.waitingFor ? `${what[s.waitingFor]}, ${place}` : place;
}

/** The reasons whose words already say what the PR waits on. */
const SAYS_IT: Partial<Record<WorkItem['reason'], string>> = {
  'ci-failed': 'Red CI',
  'changes-asked': 'Changes asked',
  conflict: 'Conflicts with main',
  'awaits-decision': 'Needs a decision',
  decision: 'Needs a decision',
  ready: 'Ready to merge',
  'to-merge': 'Ready to merge',
};

/** What a PR in someone's work waits on, unless its reason says so; a conflict, whatever the reason. */
function prDetail(pr: PrView, reason: WorkItem['reason']): string | null {
  const state = prReason(pr)?.text ?? null;
  const parts = [
    state && state !== SAYS_IT[reason] && !(reason === 'merge-queue' && pr.queue.state) ? state : null,
    pr.conflicting && reason !== 'conflict' && state !== 'Conflicts with main' ? 'needs a rebase' : null,
  ];
  return parts.filter(Boolean).join(' · ') || null;
}

/** What an item is about, for its row and the next action card. */
function itemTitle(i: WorkItem): string {
  if (i.session && !i.session.pr) return i.session.task ?? 'main checkout';
  return (
    i.pr?.title ??
    i.issue?.title ??
    i.session?.pr?.title ??
    i.milestone?.title ??
    i.tasks[0]?.branch ??
    i.tasks[0]?.name ??
    ''
  );
}
const itemNumber = (i: WorkItem) => i.pr?.number ?? i.issue?.number ?? null;
const itemUrl = (i: WorkItem) => i.pr?.url ?? i.issue?.url ?? i.milestone?.url ?? null;

/** One detail: what the reason leaves out. */
function ItemDetail({ i, reasonText }: { i: WorkItem; reasonText: string }) {
  const openPr = useOpenPr();
  const pr = i.pr;
  const sessionPr = i.session?.pr ?? null;
  // A planner's items say what is wrong (no Priority, stuck on red CI…): their own words.
  if (i.relation === 'planner') return <>{i.why}</>;
  if (pr) return <>{prDetail(pr, i.reason)}</>;
  if (i.session)
    return (
      <>
        {sessionDetail(i.session)}
        {sessionPr ? (
          <>
            {' · on '}
            {/* The PR it works on, in its panel: not a row's number, the PR may be an item of its own. */}
            <a href={sessionPr.number ? prPath(sessionPr.number) : undefined} onClick={openPr(sessionPr.number)}>
              #{sessionPr.number}
            </a>
          </>
        ) : null}
      </>
    );
  if (i.kind === 'task') return <>{`${i.tasks[0]?.machine ?? ''}${i.why === 'Open a PR?' ? '' : ` · ${i.why}`}`}</>;
  if (i.milestone) return <>{i.why}</>;
  if (i.issue)
    return (
      <>
        {[
          i.issue.status && i.issue.status !== reasonText ? i.issue.status : null,
          i.issue.prs.length ? i.issue.prs.map((n) => `PR #${n}`).join(', ') : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </>
    );
  return null;
}

function ItemRow({ item: i, roles, theirs }: { item: WorkItem; roles: boolean; theirs: boolean }) {
  const reason = reasonOf(i, theirs);
  // At most two tags: the Priority, or the entry that placed it; then the hat when there are several.
  const tags: ReactNode[] = [];
  if (i.rank?.priority)
    tags.push(
      <Tag key="p" tone={i.rank.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
        {i.rank.priority}
      </Tag>,
    );
  else if (i.rank?.label)
    tags.push(
      <Tag key="l" title={i.rank.review ? 'Placed by the PR review entry' : 'Placed by this label'}>
        {i.rank.label}
      </Tag>,
    );
  if (roles)
    tags.push(
      <Tag key="role" title="Which of your hats">
        {ROLE_NAME[i.role]}
      </Tag>,
    );
  const pr = i.pr;
  return (
    <WorkRow
      kind={i.kind}
      prState={pr ? (pr.queue.state ? 'queue' : pr.draft ? 'draft' : 'open') : undefined}
      title={itemTitle(i)}
      number={itemNumber(i)}
      url={itemUrl(i)}
      rail={reason.tone ?? null}
      reason={reason}
      detail={<ItemDetail i={i} reasonText={reason.text} />}
      tags={tags}
      person={i.person ?? pr?.author ?? null}
      since={i.since}
      age={i.age}
      sinceTitle="Waiting since"
    />
  );
}
