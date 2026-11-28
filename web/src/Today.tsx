// Today (/today): only what needs you now, in the order the planners steer the
// work, computed for you on the Hub (src/widgets/today.ts) and pushed live.

import { IconAlertTriangleFilled, IconListNumbers, IconSunHigh } from '@tabler/icons-react';
import { useEffect } from 'react';
import { PersonLink } from './PersonLink';
import { openPriorities, RankTags } from './Priorities';
import { useOpenPr } from './PrPanel';
import { follow, prPath } from './route';
import { Ago } from './time';
import type { TodayGroup, TodayItem, TodayModel, TodaySession } from './types';
import { focusText, useWidget } from './widgets';

const HINTS: Record<TodayGroup['id'], string> = {
  you: 'Your sessions blocked on you, and your PRs whose next move is yours.',
  review: "The reviews you're in the middle of, then the next ones My queue suggests.",
  test: 'Given to you as QA and in Waiting Review, until you comment that all is well.',
  maintain:
    'Decisions after a review, PRs ready to merge, runs to approve, a blocked queue; within the label limits of the profiles.',
  issues:
    'Assigned to you in Triage, Todo or In progress, and the ones you claimed; urgent ones not started and quiet ones flagged.',
};

/**
 * How many items a group shows before folding the rest: a maintainer's work
 * is the whole team's, and a long list reads as a wall, not a next step.
 */
const SHOWN: Partial<Record<TodayGroup['id'], number>> = { maintain: 5 };

export function TodayPage() {
  const { data, error } = useWidget<TodayModel>('today');
  useEffect(() => {
    document.title = 'Today · Aurora Hub';
    return () => {
      document.title = 'Aurora Hub';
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
        <span className="muted">
          {data.count ? `${data.count} thing${data.count === 1 ? '' : 's'} for you` : 'Nothing waits on you'}
        </span>
      </header>
      <p className="focus today-focus">
        <IconListNumbers size={14} />
        <span>
          Each group by Priority, then {focus ? `${focus}, then ` : ''}time waiting; your sessions first, and the
          reviews you're in before the next ones.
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
            {g.items.length ? <Items group={g} /> : <p className="empty">Nothing here now.</p>}
          </div>
        </section>
      ))}
      {!data.count ? (
        <p className="empty">
          All clear.{' '}
          <a href="/ship" onClick={follow('/ship')}>
            Ship
          </a>{' '}
          shows where the team's work stands.
        </p>
      ) : null}
      {data.limited ? (
        // On the page, between cards: a footnote's margins, not a card's hint.
        <p className="footnote">{data.limited} more left out by the limits of your profile or the team focus.</p>
      ) : null}
    </main>
  );
}

/** A group's items, past its first ones folded (SHOWN); folding a single one would save nothing. */
function Items({ group }: { group: TodayGroup }) {
  const shown = SHOWN[group.id] ?? group.items.length;
  const fold = group.items.length > shown + 1;
  const row = (i: TodayItem) => <Item key={i.key} item={i} />;
  const rest = group.items.slice(shown);
  return (
    <>
      <ul className="prs">{(fold ? group.items.slice(0, shown) : group.items).map(row)}</ul>
      {fold ? (
        <details className="today-more">
          <summary>{rest.length} more</summary>
          <ul className="prs">{rest.map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

function Item({ item }: { item: TodayItem }) {
  if (item.pr) return <PrItem item={item} />;
  if (item.session) return <SessionItem item={item} session={item.session} />;
  const title = item.issue ? (
    <>
      <a className="pr-number" href={item.issue.url} target="_blank" rel="noreferrer">
        #{item.issue.number}
      </a>
      <a className="pr-title" href={item.issue.url} target="_blank" rel="noreferrer" title={item.issue.title}>
        {item.issue.title}
      </a>
    </>
  ) : null;
  return (
    <li className={`pr today-item age-${item.age}`}>
      <div className="pr-head">{title}</div>
      <div className="pr-meta">
        <span
          className={`tag ${item.age === 'fresh' ? 'tone-muted' : item.age === 'slow' ? 'tone-amber' : 'tone-danger'}`}
        >
          {item.why}
        </span>
        {item.issue && item.why !== item.issue.status && item.issue.status ? (
          <span className="tag tone-muted" title="Board column">
            {item.issue.status}
          </span>
        ) : null}
        {item.rank ? <RankTags why={item.rank} /> : null}
        {item.issue?.prs.map((n) => (
          <IssuePr key={n} number={n} />
        ))}
        <span className={`ago age-${item.age}`}>
          <Ago at={item.since} />
        </span>
      </div>
    </li>
  );
}

const ageTone = (age: TodayItem['age']) =>
  age === 'fresh' ? 'tone-muted' : age === 'slow' ? 'tone-amber' : 'tone-danger';

/**
 * A Claude session waiting for you: the PR it works on when there is one (so
 * two sessions in the same checkout read apart), where it runs, what it waits
 * for and how long it has been going.
 */
function SessionItem({ item, session }: { item: TodayItem; session: TodaySession }) {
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
        <span className={`ago age-${item.age}`} title="Waiting since">
          <Ago at={item.since} />
        </span>
      </div>
    </li>
  );
}

function PrItem({ item }: { item: TodayItem }) {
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
        {pr.author ? <PersonLink login={pr.author} /> : null}
        <span
          className={`tag ${item.age === 'fresh' ? 'tone-muted' : item.age === 'slow' ? 'tone-amber' : 'tone-danger'}`}
        >
          {item.why}
        </span>
        {pr.conflicting && item.why !== 'needs rebase' ? <span className="tag tone-danger">needs rebase</span> : null}
        {item.rank ? <RankTags why={item.rank} /> : null}
        <span className={`ago age-${item.age}`}>
          <Ago at={item.since} />
        </span>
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
