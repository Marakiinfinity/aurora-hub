import type { ReactNode } from 'react';
import { ChangeMark } from './changes';
import { LensLeftOut, useLens } from './lens';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { Ago } from './time';
import type { PrView } from './types';

const ciTone = { None: 'muted', Ok: 'success', Fail: 'danger', Run: 'amber' } as const;
const reviewTone = { Pending: 'muted', Ok: 'success', Warn: 'warn', Fail: 'danger', Done: 'violet' } as const;
const waitingTone = { '': 'muted', DRAFT: 'muted', 'CI FAIL': 'danger', 'CHANGES ASKED': 'warn' } as const;

function Tag({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`tag tone-${tone}`}>{children}</span>;
}

/** Where a PR stands: its merge queue place, what it waits on, or its CI and review. */
export function PrTags({ pr }: { pr: PrView }) {
  if (pr.queue.state) return <Tag tone={pr.queue.state === 'Blocked' ? 'danger' : 'teal'}>{pr.queue.label}</Tag>;
  if (pr.waiting) return <Tag tone={waitingTone[pr.waiting]}>{pr.waiting}</Tag>;
  return (
    <>
      <Tag tone={ciTone[pr.ci.state]}>{pr.ci.label}</Tag>
      <Tag tone={reviewTone[pr.review.state]}>{pr.review.label}</Tag>
    </>
  );
}

/** One PR: status edge, number and title (to GitHub), then its tags. */
export function PrRow({ pr, children, dim }: { pr: PrView; children?: ReactNode; dim?: boolean }) {
  const open = useOpenPr()(pr.number);
  // The shared filter (lens.tsx): a PR it leaves out isn't drawn.
  if (!useLens().matches(pr)) return null;
  return (
    <li className={`pr status-${pr.status}${dim ? ' dim' : ''}`}>
      <div className="pr-head">
        <a className="pr-number" href={pr.url} target="_blank" rel="noreferrer" onClick={open}>
          #{pr.number}
        </a>
        <a className="pr-title" href={pr.url} target="_blank" rel="noreferrer" title={pr.title} onClick={open}>
          {pr.title}
        </a>
      </div>
      <div className="pr-meta">
        <span className="author">
          {pr.author ? <PersonLink login={pr.author} /> : 'ghost'}
          {pr.draft ? ', draft' : ''}
          {pr.outside ? (
            <span className="outside-mark" title="Outside contributor">
              {' '}
              · outside
            </span>
          ) : null}
        </span>
        {pr.conflicting ? (
          <span className="tag tone-danger" title="Its branch conflicts with main: it needs a rebase">
            needs rebase
          </span>
        ) : null}
        {pr.reviewing.length ? (
          <span className="tag tone-teal" title="Reviewing it now: a Claude session or a review checkout">
            being reviewed by {pr.reviewing.join(', ')}
          </span>
        ) : null}
        {pr.additions != null ? (
          <span className="diff">
            <span className="add">+{pr.additions}</span> <span className="del">−{pr.deletions ?? 0}</span>
          </span>
        ) : null}
        <PrTags pr={pr} />
        <ChangeMark number={pr.number} />
        <span className="ago">
          <Ago at={pr.updatedAt} />
        </span>
      </div>
      {children}
    </li>
  );
}

export function PrList({ items, empty, dim }: { items: PrView[]; empty: string; dim?: boolean }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <>
      <ul className="prs">
        {items.map((pr) => (
          <PrRow key={pr.number} pr={pr} dim={dim} />
        ))}
      </ul>
      <LensLeftOut prs={items} />
    </>
  );
}
