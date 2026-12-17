// PR state tags (the side panel's), and a list of PRs, each the one row of every list (WorkRow.tsx).

import { LensLeftOut } from './lens';
import type { PrView } from './types';
import { PrRow, prReason } from './WorkRow';

/**
 * Where a PR stands, as its row says it (WorkRow.tsx prReason), in words and the state's colour:
 * nothing when all is well, as a healthy row says nothing (docs/design.md, "Colour means something").
 */
export function PrTags({ pr }: { pr: PrView }) {
  const r = prReason(pr);
  return r ? <span className={`tag tone-${r.tone ?? 'muted'}`}>{r.text}</span> : null;
}

export { PrRow };

export function PrList({
  items,
  empty,
  dim,
  theirs,
}: {
  items: PrView[];
  empty: string;
  dim?: boolean;
  /** One author's own list: their avatar and hat left out (PrRow `theirs`). */
  theirs?: boolean;
}) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <>
      <ul className="rows">
        {items.map((pr) => (
          <PrRow key={pr.number} pr={pr} dim={dim} theirs={theirs} />
        ))}
      </ul>
      <LensLeftOut prs={items} />
    </>
  );
}
