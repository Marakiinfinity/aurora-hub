// Today (/today): what needs you now, by stage, from your work as the Hub
// computes it (src/widgets/my-work.ts, src/widgets/today.ts), pushed live.
// The rows are shared with My queue and a person's page: the same items,
// drawn the same way.

import { IconAlertTriangleFilled, IconListNumbers, IconSunHigh } from '@tabler/icons-react';
import { useEffect } from 'react';
import { PersonLink } from './PersonLink';
import { openPriorities, RankTags } from './Priorities';
import { useOpenPr } from './PrPanel';
import { prPath } from './route';
import { Ago } from './time';
import { setPageTitle } from './title';
import type { TodayGroup, TodayModel, TodaySession, WorkItem } from './types';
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
  const focus = focusText(data.focus);
  return (
    <main className="page today">
      <header className="page-head">
        <h2>
          <IconSunHigh size={18} /> Today
        </h2>
        <span className="muted">{data.count ? `${data.count} to act on now` : 'Nothing waits on you now'}</span>
      </header>
      <p className="focus today-focus">
        <IconListNumbers size={14} />
        <span>
          Each stage by Priority, then {focus ? `${focus}, then ` : ''}time waiting; your sessions first, and the next
          reviews in their own order.
        </span>
        <button type="button" className="link-button" onClick={openPriorities}>
          Priorities
        </button>
      </p>
      {data.mainRed ? (
        <p className="today-alert">
          <IconAlertTriangleFilled size={15} /> main's CI is red
          {data.mainRed.failed.length ? `: ${data.mainRed.failed.join(', ')}` : ''}.
        </p>
      ) : null}
      {data.groups.map((g) => (
        <section key={g.id} className="card page-section" aria-labelledby={`today-${g.id}`}>
          <header className="card-head">
            <h2 id={`today-${g.id}`}>{g.label}</h2>
            <span className="count">{g.items.length}</span>
          </header>
          <div className="card-body">
            <p className="hint today-hint">{HINTS[g.id]}</p>
            {!g.items.length ? (
              <p className="empty">Nothing here now.</p>
            ) : g.folded ? (
              <details className="today-more">
                <summary>
                  {g.items.length} item{g.items.length === 1 ? '' : 's'}
                </summary>
                <WorkList items={g.items} roles={data.tagRoles} />
              </details>
            ) : (
              <WorkList items={g.items} roles={data.tagRoles} />
            )}
          </div>
        </section>
      ))}
      {data.parked ? (
        // On the page, between cards: a footnote's margins, not a card's hint.
        <p className="footnote">
          {data.parked} parked
          {data.parked > data.limited ? ': drafts and PRs on hold' : ''}
          {data.limited
            ? `${data.parked > data.limited ? ', and' : ':'} ${data.limited} left out by the limits of your profile or the team focus`
            : ''}
          .
        </p>
      ) : null}
    </main>
  );
}

/**
 * Items of a person's work, one row each. `roles`: tag each with its hat
 * (several hats). `theirs`: someone else's work, said in the third person.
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
    <ul className="prs">
      {items.map((i) => (
        <Item key={i.key} item={theirs ? { ...i, why: theirWhy(i) } : i} role={roles} />
      ))}
    </ul>
  );
}

/** The reasons the Hub words for the reader, for someone else's work. */
const THEIR_WHY: Partial<Record<WorkItem['reason'], string>> = {
  reviewing: 'reviewing it',
  're-review': 'back for their re-review',
  'next-review': 'next for them to review',
  'with-author': 'they asked for changes',
  'to-test': 'waiting for their test',
  claimed: 'they claimed it',
  session: 'a Claude session waits for them',
};

function theirWhy(i: WorkItem): string {
  return THEIR_WHY[i.reason] ?? i.why.replace(/\byou\b/g, 'them').replace(/\byour\b/g, 'their');
}

const ageTone = (age: WorkItem['age']) =>
  age === 'fresh' ? 'tone-muted' : age === 'slow' ? 'tone-amber' : 'tone-danger';

/** The tags every row ends with: its hat, who it is about, what placed it, how long it has waited. */
function Tail({ item, role }: { item: WorkItem; role: boolean }) {
  return (
    <>
      {role ? <span className="tag tone-violet">{ROLE_NAME[item.role]}</span> : null}
      {item.person ? <PersonLink login={item.person} /> : null}
      {item.rank ? <RankTags why={item.rank} /> : null}
      <span className={`ago age-${item.age}`}>
        <Ago at={item.since} />
      </span>
    </>
  );
}

function Item({ item, role }: { item: WorkItem; role: boolean }) {
  if (item.pr) return <PrItem item={item} role={role} />;
  if (item.session) return <SessionItem item={item} session={item.session} role={role} />;
  if (item.milestone) {
    const m = item.milestone;
    return (
      <li className={`pr today-item age-${item.age}`}>
        <div className="pr-head">
          {m.url ? (
            <a className="pr-title" href={m.url} target="_blank" rel="noreferrer">
              {m.title}
            </a>
          ) : (
            <span className="pr-title">{m.title}</span>
          )}
        </div>
        <div className="pr-meta">
          <span className={`tag ${ageTone(item.age)}`}>{item.why}</span>
          <Tail item={item} role={role} />
        </div>
      </li>
    );
  }
  if (!item.issue) {
    // A reporter's task with commits and no PR.
    const t = item.tasks[0];
    return (
      <li className={`pr today-item age-${item.age}`}>
        <div className="pr-head">
          <span className="pr-title">{t?.branch ?? t?.name}</span>
        </div>
        <div className="pr-meta">
          {t ? (
            <span className="muted" title="The PC it is on">
              {t.machine}
            </span>
          ) : null}
          <span className={`tag ${ageTone(item.age)}`}>{item.why}</span>
          <Tail item={item} role={role} />
        </div>
      </li>
    );
  }
  const issue = item.issue;
  return (
    <li className={`pr today-item age-${item.age}`}>
      <div className="pr-head">
        <a className="pr-number" href={issue.url} target="_blank" rel="noreferrer">
          #{issue.number}
        </a>
        <a className="pr-title" href={issue.url} target="_blank" rel="noreferrer" title={issue.title}>
          {issue.title}
        </a>
      </div>
      <div className="pr-meta">
        <span className={`tag ${ageTone(item.age)}`}>{item.why}</span>
        {item.why !== issue.status && issue.status ? (
          <span className="tag tone-muted" title="Board column">
            {issue.status}
          </span>
        ) : null}
        {issue.prs.map((n) => (
          <IssuePr key={n} number={n} />
        ))}
        <Tail item={item} role={role} />
      </div>
    </li>
  );
}

/**
 * A Claude session waiting for you: the PR it works on when there is one (so
 * two sessions in the same checkout read apart), where it runs, what it waits
 * for and how long it has been going.
 */
function SessionItem({ item, session, role }: { item: WorkItem; session: TodaySession; role: boolean }) {
  const open = useOpenPr()(session.pr?.number ?? 0);
  const place = session.task ?? 'main checkout';
  const pr = session.pr;
  return (
    <li className={`pr today-item age-${item.age}`}>
      <div className="pr-head">
        {pr ? (
          <>
            {/* Not .pr-number: the PR itself may be an item of its own on this page. */}
            <a className="session-pr" href={prPath(pr.number)} onClick={open} title="The PR it works on">
              #{pr.number}
            </a>
            <a className="pr-title" href={prPath(pr.number)} onClick={open} title={pr.title}>
              {pr.title}
            </a>
          </>
        ) : (
          <span className="pr-title">{place}</span>
        )}
      </div>
      <div className="pr-meta">
        {pr ? (
          <span
            className="muted"
            title={session.task ? 'Its task (worktree)' : "Opened in the checkout, not a task's worktree"}
          >
            {place} ·
          </span>
        ) : null}
        <span className="muted" title="The PC it runs on">
          {session.machine}
        </span>
        <span className={`tag ${ageTone(item.age)}`}>{item.why}</span>
        {session.startedAt ? (
          <span className="muted" title="How long the session has been open">
            session open <Ago at={session.startedAt} />
          </span>
        ) : null}
        <Tail item={item} role={role} />
      </div>
    </li>
  );
}

function PrItem({ item, role }: { item: WorkItem; role: boolean }) {
  const pr = item.pr;
  const open = useOpenPr()(pr?.number ?? 0);
  if (!pr) return null;
  return (
    <li className={`pr status-${pr.status} today-item age-${item.age}`}>
      <div className="pr-head">
        <a className="pr-number" href={prPath(pr.number)} onClick={open}>
          #{pr.number}
        </a>
        <a className="pr-title" href={prPath(pr.number)} onClick={open} title={pr.title}>
          {pr.title}
        </a>
      </div>
      <div className="pr-meta">
        {pr.author && !item.person ? <PersonLink login={pr.author} /> : null}
        <span className={`tag ${ageTone(item.age)}`}>{item.why}</span>
        {pr.conflicting && item.reason !== 'conflict' ? <span className="tag tone-danger">needs rebase</span> : null}
        {item.tasks.length ? (
          <span className="tag tone-violet" title={item.tasks.map((t) => `${t.name} on ${t.machine}`).join(', ')}>
            agent on it
          </span>
        ) : null}
        <Tail item={item} role={role} />
      </div>
    </li>
  );
}

/** An open PR that closes the issue, opening in the side panel. */
function IssuePr({ number }: { number: number }) {
  const open = useOpenPr()(number);
  return (
    <a className="tag tone-teal" href={prPath(number)} onClick={open} title={`PR #${number} closes it`}>
      PR #{number}
    </a>
  );
}
