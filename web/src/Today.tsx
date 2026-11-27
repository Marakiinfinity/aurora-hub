// Today (/today): only what needs you now, the most pressing first, computed
// for you on the Hub (src/widgets/today.ts) and pushed live.

import { IconAlertTriangleFilled, IconSunHigh } from '@tabler/icons-react';
import { useEffect } from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { follow, prPath } from './route';
import { Ago } from './time';
import type { TodayGroup, TodayItem, TodayModel } from './types';
import { useWidget } from './widgets';

const HINTS: Record<TodayGroup['id'], string> = {
  you: 'Your sessions blocked on you, and your PRs whose next move is yours.',
  review: "The reviews you're in the middle of, then the next ones My queue suggests.",
  maintain: 'Decisions after a review, PRs ready to merge, runs to approve, a blocked queue.',
  issues: 'Urgent ones not started, and In progress ones gone quiet without a PR.',
};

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
            {g.items.length ? (
              <ul className="prs">
                {g.items.map((i) => (
                  <Item key={i.key} item={i} />
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing here now.</p>
            )}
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
    </main>
  );
}

function Item({ item }: { item: TodayItem }) {
  if (item.pr) return <PrItem item={item} />;
  const title = item.issue ? (
    <>
      <a className="pr-number" href={item.issue.url} target="_blank" rel="noreferrer">
        #{item.issue.number}
      </a>
      <a className="pr-title" href={item.issue.url} target="_blank" rel="noreferrer" title={item.issue.title}>
        {item.issue.title}
      </a>
    </>
  ) : (
    <span className="pr-title">{item.session?.task ?? 'main checkout'}</span>
  );
  return (
    <li className={`pr today-item age-${item.age}`}>
      <div className="pr-head">{title}</div>
      <div className="pr-meta">
        {item.session ? <span className="muted">{item.session.machine}</span> : null}
        <span
          className={`tag ${item.age === 'fresh' ? 'tone-muted' : item.age === 'slow' ? 'tone-amber' : 'tone-danger'}`}
        >
          {item.why}
        </span>
        <span className={`ago age-${item.age}`}>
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
        <span className={`ago age-${item.age}`}>
          <Ago at={item.since} />
        </span>
      </div>
    </li>
  );
}
