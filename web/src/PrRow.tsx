// PR state tags (the side panel's), and a list of PRs, each the one row of every list (WorkRow.tsx).

import type { ReactNode } from 'react';
import { LensLeftOut } from './lens';
import type { PrView } from './types';
import { PrRow } from './WorkRow';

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

export { PrRow };

export function PrList({ items, empty, dim }: { items: PrView[]; empty: string; dim?: boolean }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <>
      <ul className="rows">
        {items.map((pr) => (
          <PrRow key={pr.number} pr={pr} dim={dim} />
        ))}
      </ul>
      <LensLeftOut prs={items} />
    </>
  );
}
