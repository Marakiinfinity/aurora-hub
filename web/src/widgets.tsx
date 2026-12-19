import { IconCircleCheck, IconUsers } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext } from 'react';
import { LensLeftOut } from './lens';
import { PrRow } from './PrRow';
import { signIn } from './route';
import { Ago } from './time';
import type { OutsideModel, QueueFocus, WidgetId, WidgetModel } from './types';
import { useViewAs, viewedPath } from './viewAs';

async function fetchWidget(id: WidgetId): Promise<WidgetModel> {
  const r = await fetch(`/api/widgets/${id}`);
  if (r.status === 401 || r.status === 403) signIn();
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/** Someone's widget under View as: a refusal is shown, not a sign-in. */
async function fetchViewed(path: string): Promise<WidgetModel> {
  const r = await fetch(path);
  if (r.status === 401) signIn();
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/**
 * A widget's model: fetched once, then replaced by every websocket push. Under
 * View as (web/src/viewAs.tsx), the person's, read like a page: refreshed with
 * the pages, never mixed with the planner's own.
 */
export function useWidget<T>(id: WidgetId) {
  const viewed = useViewAs();
  const path = viewedPath(viewed, `/api/widgets/${id}`);
  return useQuery({
    queryKey: viewed ? ['page', path] : ['widget', id],
    queryFn: viewed ? () => fetchViewed(path) : () => fetchWidget(id),
    staleTime: viewed ? 10_000 : Number.POSITIVE_INFINITY,
    refetchInterval: viewed ? 60_000 : false,
    // A refusal or a stranger under View as: shown at once, not asked again.
    ...(viewed ? { retry: (n: number, e: Error) => n < 2 && !/^4\d\d$/.test(e.message) } : {}),
  }) as {
    data: (WidgetModel & T) | undefined;
    error: unknown;
    /** When the page received this model (a read or a push), by the browser's clock. */
    dataUpdatedAt: number;
  };
}

/** Whether a card is alone on its page (web/src/main.tsx CardPage). */
export const CardAlone = createContext(false);
/** A page's PR filter, for a card alone that sets it beside its own lead line (People): null elsewhere. */
export const CardFilter = createContext<ReactNode>(null);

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
  const alone = useContext(CardAlone);
  return (
    // Alone, a region named by its title: found by it, with no heading repeating the bar's h1.
    <section className={`card${wide ? ' wide' : ''}${alone ? ' alone' : ''}`} aria-label={alone ? title : undefined}>
      {/* Alone on its page the bar names it: no head, nor a hidden heading repeating the bar's h1. */}
      {alone ? null : (
        <header className={`card-head tone-${tone}`}>
          {icon}
          <h2>{title}</h2>
          {count != null ? <span className="count">{count}</span> : null}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export const loading = <p className="empty">Loading…</p>;

/** A list with nothing in it: a quiet check and its words, the way every page says it is clear. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="empty-state">
      <IconCircleCheck size={16} aria-hidden />
      {children}
    </p>
  );
}

/** A card's body until its first read: Loading…, or why it can't show, never Loading… for ever. */
export function Pending({ error, compact = false }: { error: unknown; compact?: boolean }) {
  // A tile's few words (Pulse): the same, on one short line.
  if (compact) {
    if (!error) return <span className="muted">Loading…</span>;
    if (/^4\d\d$/.test(error instanceof Error ? error.message : ''))
      return <span className="tone-danger">Not shown to you here.</span>;
    return (
      <span className="tone-danger pending-failed">
        This didn't load.{' '}
        <button type="button" className="link-button" onClick={() => location.reload()}>
          Reload
        </button>
      </span>
    );
  }
  if (!error) return loading;
  // A refusal (View as someone, a card outside the reader's access, someone who no longer signs in)
  // doesn't mend with a reload: any 4xx, as useWidget stops asking again on one.
  const refused = /^4\d\d$/.test(error instanceof Error ? error.message : '');
  if (refused) return <p className="empty tone-danger">Not shown to you here.</p>;
  // The one way a page or a card says it didn't load (Today, My PRs, Reviews, the cards), with the way out.
  return (
    <p className="empty tone-danger pending-failed">
      This didn't load.{' '}
      <button type="button" className="button" onClick={() => location.reload()}>
        Reload
      </button>
    </p>
  );
}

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
  const { data, error } = useWidget<OutsideModel>('outside');
  return (
    <Card title="Outside contributors" icon={<IconUsers size={18} />} tone="teal" count={data?.inReview}>
      {!data ? (
        <Pending error={error} />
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

/** What orders My queue (and Today), in words; empty when nothing does. */
export function focusText(f: QueueFocus): string {
  return [f.team && `the Team Focus (${f.team})`, f.areas && 'your assigned labels and epics']
    .filter(Boolean)
    .join(', ');
}
