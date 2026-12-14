// Reviews (/reviews; #101, PR 11b): a reviewer's review queue, as the Aurora
// Viewer's review-queue.ps1 orders it (src/widgets/reviews.ts, /api/reviews):
// re-reviews, then PRs tied to a crash, then fixes, then the rest, the ones
// they claimed first; what already waits on them; the claims gone stale,
// anyone's; and, folded, what is out of their queue and why. Each PR opens
// its side panel, where its review is claimed; a PR of their queue may be
// reviewed on one of their PCs (./starts.tsx). Read again whenever their
// Today is pushed: a PR changed.

import { IconInfoCircle } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { PersonLink } from './PersonLink';
import { signIn } from './route';
import { ReviewOnPc } from './starts';
import { setPageTitle } from './title';
import type { ReviewQueueEntry, ReviewsModel, TodayModel } from './types';
import { Tag, type Tone, WorkRow } from './WorkRow';
import { Empty, Pending, useWidget } from './widgets';

/** A kind is a fact, not a state: only a crash is coloured, red as on every page. */
const KIND_TONE: Record<string, Tone | 'muted'> = { crash: 'danger' };

export function ReviewsPage() {
  setPageTitle('Reviews');
  const [hint, setHint] = useState(false);
  const { data: today } = useWidget<TodayModel>('today');
  const path = '/api/reviews';
  const { data, error } = useQuery<ReviewsModel>({
    queryKey: ['reviews', path, today?.computedAt],
    placeholderData: keepPreviousData,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as ReviewsModel;
    },
  });
  if (!data)
    return (
      <main className="page reviews-page">
        <Pending error={error} />
      </main>
    );
  const waiting = data.pending.merge.length + data.pending.decision.length;
  return (
    <main className="page reviews-page">
      <p className="page-lead reviews-lead">
        {data.queue.length} to review · {waiting} waiting on you · {data.stale.length} stale claim
        {data.stale.length === 1 ? '' : 's'}
      </p>

      <section className="card reviews-section" aria-labelledby="reviews-queue">
        <header className="reviews-head">
          <h2 id="reviews-queue">Your queue</h2>
          <button
            type="button"
            className="icon-button bare"
            aria-label="How your queue is ordered"
            aria-expanded={hint}
            aria-controls="reviews-queue-hint"
            onClick={() => setHint(!hint)}
          >
            <IconInfoCircle size={15} />
          </button>
        </header>
        {/* The order, on demand, as Today's stages say what they hold: the lead keeps to the counts. */}
        {hint ? (
          <p className="hint stage-hint" id="reviews-queue-hint">
            Re-reviews first, then PRs tied to a crash, then fixes, then the rest, the longest waiting first; the ones
            you claimed before all. Claim a PR from its panel before you read it.
          </p>
        ) : null}
        {data.queue.length ? (
          <ul className="rows">
            {data.queue.map((e) => (
              <Row key={e.number} e={e} reason={{ text: 'Review it' }} tag={e.kind} notes={e.notes} onPc />
            ))}
          </ul>
        ) : (
          <Empty>Nothing to review.</Empty>
        )}
      </section>

      <section className="card reviews-section" aria-labelledby="reviews-waiting">
        <h2 id="reviews-waiting">Waiting on you</h2>
        <h3 className="reviews-sub">Approved by you, to merge</h3>
        {data.pending.merge.length ? (
          <ul className="rows">
            {data.pending.merge.map((e) => (
              <Row
                key={e.number}
                e={e}
                reason={{ text: 'Merge it', tone: 'amber' }}
                notes={[...stateOf(e), ...(e.mine ? [] : ['not claimed: claim it first'])]}
              />
            ))}
          </ul>
        ) : (
          <Empty>Nothing.</Empty>
        )}
        <h3 className="reviews-sub">Left by your review on a decision</h3>
        {data.pending.decision.length ? (
          <ul className="rows">
            {data.pending.decision.map((e) => (
              <Row key={e.number} e={e} reason={{ text: 'Decide', tone: 'warn' }} notes={stateOf(e)} />
            ))}
          </ul>
        ) : (
          <Empty>Nothing.</Empty>
        )}
      </section>

      <section className="card reviews-section" aria-labelledby="reviews-stale">
        <h2 id="reviews-stale">Stale claims</h2>
        <p className="muted">
          No word from their reviewer for {data.staleDays} days: still theirs, and off everyone else's queue. Ask them
          before taking one; a word on the PR, or releasing it, makes yours fresh again.
        </p>
        {data.stale.length ? (
          <ul className="rows">
            {data.stale.map((c) => (
              <StaleRow key={`${c.number}-${c.login}`} c={c} me={data.login} />
            ))}
          </ul>
        ) : (
          <Empty>None.</Empty>
        )}
      </section>

      <details className="card reviews-section">
        {/* A summary is a button to screen readers: its words, not a heading inside it. */}
        <summary className="fold reviews-summary">Left out of your queue ({data.leftOut.length})</summary>
        {data.leftOut.length ? (
          <ul className="rows">
            {data.leftOut.map((e) => (
              <Row key={e.number} e={e} notes={e.skip ? [e.skip] : []} />
            ))}
          </ul>
        ) : (
          <Empty>Nothing.</Empty>
        )}
      </details>
    </main>
  );
}

/**
 * A PR in a list, in the shared row (docs/design.md, "The row"): what to do, its notes, a tag for its
 * kind, its author and how long it has waited; `onPc`, a PR of their queue: reviewed on one of their PCs.
 */
function Row({
  e,
  reason,
  tag,
  notes = e.notes,
  onPc = false,
}: {
  e: ReviewQueueEntry;
  reason?: { text: string; tone?: Tone | null };
  tag?: string;
  notes?: string[];
  onPc?: boolean;
}) {
  // Since its last review when it was reviewed and nobody answered; waiting otherwise.
  const reviewed = !!e.reviewer && e.state !== 'ReReview';
  return (
    <WorkRow
      kind="pr"
      title={e.title}
      number={e.number}
      url={e.url}
      reason={reason ?? null}
      // The age counts from its last review when nobody answered it: said in words, not by a tooltip alone.
      detail={[...(reviewed ? ['reviewed, no answer since'] : []), ...notes].join(' · ') || undefined}
      tags={
        tag
          ? [
              <Tag key="kind" tone={KIND_TONE[tag] ?? 'muted'}>
                {tag}
              </Tag>,
            ]
          : []
      }
      person={e.author}
      since={e.since}
      sinceTitle={reviewed ? 'Since its last review' : 'Waiting since'}
      end={onPc ? <ReviewOnPc n={e.number} /> : undefined}
    />
  );
}

/** What a PR's CI and branch say, as review-queue.ps1 prints them for what waits on you. */
export const CI_TEXT: Record<string, string> = {
  Fail: 'CI red',
  Approval: 'CI waits for Approve and run',
  Run: 'CI running',
  Ok: 'CI green',
  None: 'no CI yet',
};
// A green CI isn't written (docs/design.md, "Colour means state"): only what holds the merge back.
const stateOf = (e: ReviewQueueEntry) => [
  ...(e.ci === 'Ok' ? [] : [CI_TEXT[e.ci] ?? e.ci]),
  ...(e.conflict ? ['conflict with main'] : []),
];

function StaleRow({ c, me }: { c: ReviewsModel['stale'][number]; me: string }) {
  const mine = c.login.toLowerCase() === me.toLowerCase();
  return (
    <WorkRow
      kind="pr"
      title={c.title}
      number={c.number}
      rail="amber"
      reason={{ text: mine ? 'Say a word or release it' : 'Ask before taking it', tone: 'amber' }}
      detail={
        <>
          {mine ? (
            'your claim'
          ) : (
            <>
              claimed by <PersonLink login={c.login} />
            </>
          )}{' '}
          · no word for {c.days} days
        </>
      }
      person={c.login}
      since={c.since ?? null}
      sinceTitle="Claimed since"
    />
  );
}
