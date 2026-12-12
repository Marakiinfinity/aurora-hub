// Reviews (/reviews; #101, PR 11b): a reviewer's review queue, as the Aurora
// Viewer's review-queue.ps1 orders it (src/widgets/reviews.ts, /api/reviews):
// re-reviews, then PRs tied to a crash, then fixes, then the rest, the ones
// they claimed first; what already waits on them; the claims gone stale,
// anyone's; and, folded, what is out of their queue and why. Each PR opens
// its side panel, where its review is claimed; a PR of their queue may be
// reviewed on one of their PCs (./starts.tsx). Read again whenever their
// Today is pushed: a PR changed.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { prPath, signIn } from './route';
import { ReviewOnPc } from './starts';
import { Ago, Since } from './time';
import { setPageTitle } from './title';
import type { ReviewQueueEntry, ReviewsModel, TodayModel } from './types';
import { useWidget } from './widgets';

const KIND_TONE: Record<string, string> = { 're-review': 'violet', crash: 'danger', fix: 'warn', new: 'muted' };

export function ReviewsPage() {
  setPageTitle('Reviews');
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
      <div className="page reviews-page">
        <p className="muted">{error ? `The queue could not be read (${(error as Error).message}).` : 'Loading…'}</p>
      </div>
    );
  const waiting = data.pending.merge.length + data.pending.decision.length;
  return (
    <div className="page reviews-page">
      <p className="muted reviews-lead">
        {data.queue.length} to review · {waiting} waiting on you · {data.stale.length} stale claim
        {data.stale.length === 1 ? '' : 's'}. Re-reviews first, then PRs tied to a crash, then fixes, then the rest, the
        longest waiting first; the ones you claimed before all. Claim a PR from its panel before you read it.
      </p>

      <section className="card reviews-section" aria-labelledby="reviews-queue">
        <h2 id="reviews-queue">Your queue</h2>
        {data.queue.length ? (
          <ul className="reviews-list">
            {data.queue.map((e) => (
              <Row key={e.number} e={e} tag={e.kind} notes={e.notes} onPc />
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing to review.</p>
        )}
      </section>

      <section className="card reviews-section" aria-labelledby="reviews-waiting">
        <h2 id="reviews-waiting">Waiting on you</h2>
        <h3 className="reviews-sub">Approved by you, to merge</h3>
        {data.pending.merge.length ? (
          <ul className="reviews-list">
            {data.pending.merge.map((e) => (
              <Row key={e.number} e={e} notes={[...stateOf(e), ...(e.mine ? [] : ['not claimed: claim it first'])]} />
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing.</p>
        )}
        <h3 className="reviews-sub">Left by your review on a decision</h3>
        {data.pending.decision.length ? (
          <ul className="reviews-list">
            {data.pending.decision.map((e) => (
              <Row key={e.number} e={e} notes={stateOf(e)} />
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing.</p>
        )}
      </section>

      <section className="card reviews-section" aria-labelledby="reviews-stale">
        <h2 id="reviews-stale">Stale claims</h2>
        <p className="muted">
          No word from their reviewer for {data.staleDays} days: still theirs, and off everyone else's queue. Ask them
          before taking one; a word on the PR, or releasing it, makes yours fresh again.
        </p>
        {data.stale.length ? (
          <ul className="reviews-list">
            {data.stale.map((c) => (
              <StaleRow key={`${c.number}-${c.login}`} c={c} me={data.login} />
            ))}
          </ul>
        ) : (
          <p className="muted">None.</p>
        )}
      </section>

      <details className="card reviews-section">
        {/* A summary is a button to screen readers: its words, not a heading inside it. */}
        <summary className="reviews-summary">Left out of your queue ({data.leftOut.length})</summary>
        {data.leftOut.length ? (
          <ul className="reviews-list">
            {data.leftOut.map((e) => (
              <Row key={e.number} e={e} notes={e.skip ? [e.skip] : []} />
            ))}
          </ul>
        ) : (
          <p className="muted">Nothing.</p>
        )}
      </details>
    </div>
  );
}

/**
 * A PR in a list: its number and title (its panel), its author, how long it waits, a tag and notes;
 * `onPc`, a PR of their queue: reviewed on one of their PCs.
 */
function Row({
  e,
  tag,
  notes = e.notes,
  onPc = false,
}: {
  e: ReviewQueueEntry;
  tag?: string;
  notes?: string[];
  onPc?: boolean;
}) {
  const openPr = useOpenPr();
  return (
    <li className="reviews-row">
      <a className="pr-number" href={prPath(e.number)} onClick={openPr(e.number)}>
        #{e.number}
      </a>{' '}
      <span className="reviews-title">{e.title}</span>
      {tag ? <span className={`tag reviews-kind tone-${KIND_TONE[tag] ?? 'muted'}`}>{tag}</span> : null}
      <span className="muted reviews-meta">
        {' '}
        <PersonLink login={e.author} /> ·{' '}
        {/* Since its last review when it was reviewed and nobody answered; waiting otherwise. */}
        {e.reviewer && e.state !== 'ReReview' ? (
          <>
            reviewed <Since at={e.since} />
          </>
        ) : (
          <>
            waiting <Ago at={e.since} />
          </>
        )}
        {notes.length ? ` · ${notes.join(' · ')}` : ''}
      </span>
      {onPc ? <ReviewOnPc n={e.number} /> : null}
    </li>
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
const stateOf = (e: ReviewQueueEntry) => [CI_TEXT[e.ci] ?? e.ci, ...(e.conflict ? ['conflict with main'] : [])];

function StaleRow({ c, me }: { c: ReviewsModel['stale'][number]; me: string }) {
  const openPr = useOpenPr();
  return (
    <li className="reviews-row">
      <a className="pr-number" href={prPath(c.number)} onClick={openPr(c.number)}>
        #{c.number}
      </a>{' '}
      <span className="reviews-title">{c.title}</span>
      <span className="muted reviews-meta">
        {' '}
        {c.login.toLowerCase() === me.toLowerCase() ? 'your claim' : 'claimed by '}
        {c.login.toLowerCase() === me.toLowerCase() ? null : <PersonLink login={c.login} />}
        {c.since ? (
          <>
            {' '}
            <Since at={c.since} />
          </>
        ) : null}{' '}
        · no word for {c.days} days
      </span>
    </li>
  );
}
