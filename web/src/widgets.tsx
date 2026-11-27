import {
  IconAlertTriangleFilled,
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconEyeFilled,
  IconEyeOff,
  IconGitMerge,
  IconHourglassFilled,
  IconListNumbers,
  IconUserFilled,
  IconUsers,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCardSlot } from './layout';
import { LensLeftOut } from './lens';
import { openPriorities, Why } from './Priorities';
import { PrList, PrRow } from './PrRow';
import { signIn } from './route';
import { Ago } from './time';
import type { DecisionsModel, MeModel, OutsideModel, PrView, QueueFocus, WidgetId, WidgetModel } from './types';

async function fetchWidget(id: WidgetId): Promise<WidgetModel> {
  const r = await fetch(`/api/widgets/${id}`);
  if (r.status === 401 || r.status === 403) signIn();
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/** A widget's model: fetched once, then replaced by every websocket push. */
export function useWidget<T>(id: WidgetId) {
  return useQuery({
    queryKey: ['widget', id],
    queryFn: () => fetchWidget(id),
    staleTime: Number.POSITIVE_INFINITY,
  }) as {
    data: (WidgetModel & T) | undefined;
    error: unknown;
  };
}

export function Card({
  title,
  icon,
  count,
  tone,
  wide,
  children,
}: {
  title: string;
  icon: ReactNode;
  count?: number;
  tone: string;
  /** Two columns wide on a large screen. */
  wide?: boolean;
  children: ReactNode;
}) {
  // Its place in your layout (web/src/layout.tsx): fold, move, hide.
  const slot = useCardSlot();
  const folded = !!slot?.collapsed && !slot.editing;
  return (
    <section
      // Search brings a card into view by this id.
      id={slot ? `card-${slot.id}` : undefined}
      className={`card${wide ? ' wide' : ''}${folded ? ' folded' : ''}${slot?.editing ? ' editing' : ''}`}
    >
      <header className={`card-head tone-${tone}`}>
        {slot && !slot.editing ? (
          <button
            type="button"
            className="fold"
            aria-expanded={!folded}
            title={folded ? 'Unfold' : 'Fold to its title'}
            onClick={slot.toggle}
          >
            {folded ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
          </button>
        ) : null}
        {icon}
        <h2>{title}</h2>
        {count != null ? <span className="count">{count}</span> : null}
        {slot?.editing ? (
          <span className="card-tools">
            <button
              type="button"
              className="icon-button"
              title="Move earlier"
              disabled={slot.first}
              onClick={() => slot.move(-1)}
            >
              <IconArrowUp size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              title="Move later"
              disabled={slot.last}
              onClick={() => slot.move(1)}
            >
              <IconArrowDown size={15} />
            </button>
            <button type="button" className="icon-button" title="Hide this card" onClick={slot.hide}>
              <IconEyeOff size={15} />
            </button>
          </span>
        ) : null}
      </header>
      {folded ? null : <div className="card-body">{children}</div>}
    </section>
  );
}

export const loading = <p className="empty">Loading…</p>;

/** Review text with its `code` spans and **bold** shown, nothing else interpreted. */
export function InlineCode({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of one string
          <code key={i}>{part.slice(1, -1)}</code>
        ) : (
          part.replace(/\*\*/g, '')
        ),
      )}
    </>
  );
}

export function Decisions() {
  const { data } = useWidget<DecisionsModel>('decisions');
  return (
    <Card title="Needs a decision" icon={<IconAlertTriangleFilled size={18} />} tone="warn" count={data?.items.length}>
      {!data ? (
        loading
      ) : !data.items.length ? (
        <p className="empty">Nothing waits on a human decision.</p>
      ) : (
        <>
          <ul className="prs">
            {data.items.map(({ pr, note, decisions, reviewUrl }) => (
              <PrRow key={pr.number} pr={pr}>
                {note || decisions.length ? (
                  <ul className="decisions">
                    {note ? (
                      <li className="note">
                        <InlineCode text={note} />
                      </li>
                    ) : null}
                    {decisions.map((d) => (
                      <li key={d}>
                        <InlineCode text={d} />
                      </li>
                    ))}
                  </ul>
                ) : null}
                {reviewUrl ? (
                  <a className="review-link" href={reviewUrl} target="_blank" rel="noreferrer">
                    Read the review
                  </a>
                ) : null}
              </PrRow>
            ))}
          </ul>
          <LensLeftOut prs={data.items.map((i) => i.pr)} />
        </>
      )}
    </Card>
  );
}

function ListWidget({
  id,
  title,
  icon,
  tone,
  empty,
  dim,
}: {
  id: 'queue' | 'waiting' | 'review';
  title: string;
  icon: ReactNode;
  tone: string;
  empty: string;
  dim?: boolean;
}) {
  const { data } = useWidget<{ items: PrView[] }>(id);
  return (
    <Card title={title} icon={icon} tone={tone} count={data?.items.length}>
      {data ? <PrList items={data.items} empty={empty} dim={dim} /> : loading}
    </Card>
  );
}

export const Queue = () => (
  <ListWidget
    id="queue"
    title="Ready to merge"
    icon={<IconGitMerge size={18} />}
    tone="teal"
    empty="No PR is ready to merge."
  />
);
export const Review = () => (
  <ListWidget
    id="review"
    title="To review"
    icon={<IconEyeFilled size={18} />}
    tone="violet"
    empty="Nothing to review."
  />
);
export const Waiting = () => (
  <ListWidget
    id="waiting"
    title="Waiting on the author"
    icon={<IconHourglassFilled size={18} />}
    tone="muted"
    empty="No PR waits on its author."
    dim
  />
);

/** What the Review slots workflow has yet to do for an author: nothing, once it has run. */
function SlotsOwed({ pending }: { pending: { wait: number[]; back: number[]; unlabel: number[] } }) {
  const lines = [
    [pending.back, 'back in review'],
    [pending.wait, 'to wait for a slot'],
    [pending.unlabel, 'to lose the label (draft or on hold)'],
  ] as const;
  const owed = lines.filter(([n]) => n.length);
  if (!owed.length) return null;
  return (
    <div
      className="pr-meta tone-amber"
      title="By the slot rules: the Review slots workflow does it on the PR's next event, or at its daily sweep"
    >
      {owed.map(([numbers, what]) => (
        <span key={what}>
          {numbers.map((n) => `#${n}`).join(', ')} {what}
        </span>
      ))}
    </div>
  );
}

export function Outside() {
  const { data } = useWidget<OutsideModel>('outside');
  return (
    <Card title="Outside contributors" icon={<IconUsers size={18} />} tone="teal" count={data?.inReview}>
      {!data ? (
        loading
      ) : (
        <>
          <h3>Runs awaiting approval</h3>
          {data.awaitingApproval.length ? (
            <>
              <ul className="prs">
                {data.awaitingApproval.map(({ pr, runs, since }) => (
                  <PrRow key={pr.number} pr={pr}>
                    <div className="runs">
                      {runs.map((r) => (
                        <a
                          key={r.id ?? r.name}
                          className="tag tone-amber"
                          href={r.url ?? pr.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {r.name ?? 'workflow'}
                        </a>
                      ))}
                      <span className="muted">
                        waiting <Ago at={since} />
                      </span>
                    </div>
                  </PrRow>
                ))}
              </ul>
              <LensLeftOut prs={data.awaitingApproval.map((a) => a.pr)} />
            </>
          ) : (
            <p className="empty">None.</p>
          )}
          <h3>Needs a description</h3>
          {data.needsDescription.length ? (
            <ul className="prs">
              {data.needsDescription.map((pr) => (
                <PrRow key={pr.number} pr={pr}>
                  {data.descriptionMissing?.[pr.number]?.length ? (
                    <div className="runs" title="What the description check still finds missing">
                      <span className="muted">missing</span>
                      {data.descriptionMissing[pr.number]?.map((m) => (
                        <span key={m} className="tag tone-muted">
                          {m}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </PrRow>
              ))}
            </ul>
          ) : (
            <p className="empty">None.</p>
          )}
          {data.slots?.length ? (
            <>
              <h3
                title={`Each outside contributor has up to ${data.slots[0]?.limit} PRs in review; the others wait for a slot`}
              >
                Review slots
              </h3>
              <ul className="milestones slots">
                {data.slots.map((s) => (
                  <li key={s.author}>
                    <div className="pr-head">
                      <span className="author">{s.author}</span>
                      <span className={`tag ${s.inReview >= s.limit ? 'tone-warn' : 'tone-muted'}`}>
                        {s.inReview}/{s.limit} in review
                      </span>
                      {s.waiting.length ? <span className="muted">{s.waiting.length} waiting</span> : null}
                    </div>
                    {s.waiting.length ? (
                      <div className="pr-meta muted">
                        <span>
                          next back:{' '}
                          <a className="pr-number" href={s.waiting[0].url} target="_blank" rel="noreferrer">
                            #{s.waiting[0].number}
                          </a>{' '}
                          {s.waiting[0].title}
                        </span>
                      </div>
                    ) : null}
                    <SlotsOwed pending={s.pending} />
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="footnote">
              {data.waitingForSlot
                ? `${data.waitingForSlot} PR${data.waitingForSlot === 1 ? '' : 's'} waiting for a review slot.`
                : 'No PR waiting for a review slot.'}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/** The profiles ordering My queue (and Today), in words; empty when none does. */
export function focusText(f: QueueFocus): string {
  if (f.mine && !f.mineIsOwn && f.mine === f.team) return `${f.mine} (yours and the team's)`;
  const parts = [f.mineIsOwn ? 'your own labels' : f.mine && `${f.mine} (yours)`, f.team && `${f.team} (team)`];
  return parts.filter(Boolean).join(', ');
}

export function Me() {
  const { data } = useWidget<MeModel>('me');
  const count = data
    ? data.decisions.length + data.queue.length + data.waiting.length + data.review.length + data.issues.length
    : undefined;
  const focus = data ? focusText(data.focus) : '';
  const group = (title: string, items: PrView[], dim?: boolean) =>
    items.length ? (
      <>
        <h3>{title}</h3>
        <PrList items={items} empty="" dim={dim} />
      </>
    ) : null;
  return (
    <Card title="My queue" icon={<IconUserFilled size={18} />} tone="violet" count={count}>
      {!data ? (
        loading
      ) : (
        <>
          {count === 0 && !data.hidden.length ? <p className="empty">Nothing of yours is open.</p> : null}
          {group('Needs a decision', data.decisions)}
          {group('Ready and in queue', data.queue)}
          {group('In review', data.review)}
          {group('Waiting on me', data.waiting, true)}
          {group('On hold', data.hidden, true)}
          <p className="focus">
            <IconListNumbers size={14} />
            <span>Ordered by Priority, then {focus ? `${focus}, then ` : ''}time waiting.</span>
            <button type="button" className="link-button" onClick={openPriorities}>
              Priorities
            </button>
          </p>
          {data.next.length ? (
            <>
              <h3 title="Ready for a review, not yours, nobody reviewing it, no conflict; in queue order">
                Next to review
              </h3>
              <ul className="prs">
                {data.next.map((pr) => (
                  <PrRow key={pr.number} pr={pr}>
                    <Why why={pr.why} />
                  </PrRow>
                ))}
              </ul>
              <LensLeftOut prs={data.next} />
            </>
          ) : null}
          {data.issues.length ? (
            <>
              <h3>Issues assigned to me</h3>
              <ul className="issues">
                {data.issues.map((i) => (
                  <li key={i.number}>
                    <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
                      #{i.number}
                    </a>
                    <a className="issue-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
                      {i.title}
                    </a>
                    <Why why={i.why} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </Card>
  );
}
