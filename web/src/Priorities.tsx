// Priorities: how Today is ordered, and what steers it. For the planners
// alone (the planner role; the server refuses anyone else): the order's
// rule, the team's Focus (up to three labels, milestones or epics, time-
// boxed, or following the oldest open milestone; Focus first or Focus
// only), reviews before new work, each person's Areas under People, and
// the history. A page (`/plan/priorities`), from the sidebar's foot,
// Today's focus line and the Control room's steering.

import {
  IconArrowDown,
  IconArrowUp,
  IconListNumbers,
  IconPencilFilled,
  IconPlus,
  IconTrashFilled,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { overlapsOf } from '../../src/domain/priorities';
import { signIn } from './route';
import { Ago, Since } from './time';
import { setPageTitle } from './title';
import type { PrioritiesAnswer, RankWhy, SessionUser, UpItem } from './types';

/** The Priorities page's address (a window before the Control room's steering pages). */
export const PRIORITIES_PATH = '/plan/priorities';

const PRIORITY_TONE: Record<string, string> = { Urgent: 'danger', High: 'amber', Medium: 'teal', Low: 'muted' };

/** The board Priority and the Focus item or Area that placed an item, as tags. */
export function RankTags({ why }: { why: Pick<RankWhy, 'priority' | 'label'> & { review?: boolean } }) {
  return (
    <>
      {why.priority ? (
        <span className={`tag tone-${PRIORITY_TONE[why.priority] ?? 'muted'}`} title="Board Priority">
          {why.priority}
        </span>
      ) : null}
      {why.label ? (
        <span className={`tag ${why.review ? 'tone-teal' : 'tone-violet'}`} title="The Focus or your areas">
          {why.label}
        </span>
      ) : null}
    </>
  );
}

/** What placed an item in the queue: what it is, its board Priority, the Focus item or Area it matched, how long it has waited. */
export function Why({ why, kind }: { why: RankWhy; kind?: 'pr' | 'issue' }) {
  return (
    <div className="why">
      {kind ? (
        <span className="tag tone-muted" title={kind === 'pr' ? 'A PR ready for a review' : 'An issue'}>
          {kind === 'pr' ? 'to review' : 'issue'}
        </span>
      ) : null}
      <RankTags why={why} />
      <span className="muted">
        waiting <Ago at={why.since} />
      </span>
    </div>
  );
}

/** A JSON call to the Hub: off to sign-in on a 401; throws the server's error. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (r.status === 401) signIn();
  if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `${r.status}`);
  return (r.status === 204 || r.status === 201 ? await r.json().catch(() => null) : await r.json()) as T;
}

export const put = (path: string, body: unknown) => api<null>(path, { method: 'PUT', body: JSON.stringify(body) });

/** The Priorities page: the planners'. Anyone else is told so, without asking the Hub (which refuses them). */
export function PrioritiesPage() {
  const { data: me } = useQuery<SessionUser & { access: { from: string } | null }>({
    queryKey: ['me'],
    enabled: false,
  });
  useEffect(() => {
    setPageTitle('Priorities');
    return () => setPageTitle(null);
  }, []);
  const planner = me?.access?.from === 'planner';
  return (
    <main className="page steering">
      <section className="steering-body" aria-label="Priorities">
        {!me ? (
          <p className="empty">Loading…</p>
        ) : planner ? (
          <Body />
        ) : (
          <p className="empty">The Priorities are for the planners.</p>
        )}
      </section>
    </main>
  );
}

type Item = { label: string } | { milestone: number } | { epic: number };
type Kind = 'label' | 'milestone' | 'epic';
const kindOf = (i: Item): Kind => ('label' in i ? 'label' : 'milestone' in i ? 'milestone' : 'epic');
const KIND_NAMES: Record<Kind, string> = { label: 'Label', milestone: 'Milestone', epic: 'Epic' };

/** How a date reads on the page: 12 Dec 2026. */
const day = (at: string) =>
  new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** The Focus as it holds now, in a line. */
function focusState(data: PrioritiesAnswer): string {
  const f = data.focus;
  if (!f) return "No Focus: the board Priority, then each person's areas, order the work.";
  if (data.ended)
    return data.ended.why === 'date'
      ? `Ended on ${day(data.ended.at)}: it orders nothing now. Renew it or set a new one.`
      : `Ended: ${data.ended.name} shipped. It orders nothing now. Renew it or set a new one.`;
  const mode = f.only ? 'Focus only: only what it names shows' : 'Focus first: it orders, everything still shows';
  if (f.follow) return `Follows the oldest open milestone. ${mode}.`;
  const until = [
    f.endsAt ? `until ${day(f.endsAt)}` : '',
    f.untilMilestone !== null
      ? `until ${data.milestones.find((m) => m.number === f.untilMilestone)?.title ?? `milestone ${f.untilMilestone}`} ships`
      : '',
  ].filter(Boolean);
  return until.length ? `${until.join(' or ')}. ${mode}.` : `No end yet: give it a date or a milestone. ${mode}.`;
}

function Body() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['priorities'],
    queryFn: () => api<PrioritiesAnswer>('/api/priorities'),
    // Refused (not a planner): no point asking again.
    retry: (n, e) => n < 3 && !/^the Priorities are for the planners$|^4\d\d$/.test((e as Error).message),
  });
  const [editingFocus, setEditingFocus] = useState(false);
  /** Whose Areas are being edited, or null. */
  const [editingFor, setEditingFor] = useState<string | null>(null);
  // Awaited: a change right after reads the saved state.
  const done = () => qc.invalidateQueries({ queryKey: ['priorities'] });
  // Only the last change's error shows: a new change clears the others'.
  const [failed, setFailed] = useState<Error | null>(null);
  const onError = (e: Error) => setFailed(e);
  const reviews = useMutation({
    mutationFn: (first: boolean) => put('/api/priorities/reviews', { first }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  const clearFocus = useMutation({
    mutationFn: () => put('/api/priorities/focus', { focus: null }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  const removeAreas = useMutation({
    mutationFn: (login: string) => put(`/api/priorities/areas/${encodeURIComponent(login)}`, { labels: [] }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  if (error) return <p className="empty">{(error as Error).message}</p>;
  if (!data) return <p className="empty">Loading…</p>;
  const areasOf = Object.fromEntries(data.people.map((p) => [p.login.toLowerCase(), p.areas]));

  return (
    <div className="setting priorities">
      <p className="hint">
        Each stage of your work on <b>Today</b> and <b>My queue</b> (Up next: the PRs ready for your review and your
        issues to pick up) follows these keys, in order: the board's <b>Priority</b> (a PR takes the best one of the
        issues it closes or refers to), then the team's <b>Focus</b>, then your <b>areas</b>, then{' '}
        <b>how long it has waited</b>. With <b>reviews before new work</b>, the PRs ready for your review come before
        the rest of the same Priority. Each row says what placed it.
      </p>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <h3>Focus</h3>
      <div className="focus-now">
        {data.focusItems.length ? (
          <ol className="label-order" aria-label="The Focus">
            {data.focusItems.map((i) => (
              <li key={JSON.stringify(i)} className={`tag ${data.ended ? 'tone-muted' : 'tone-violet'}`}>
                {i.name}
              </li>
            ))}
          </ol>
        ) : null}
        <span
          className={
            data.ended || (data.focus && !data.focus.follow && !data.focus.endsAt && data.focus.untilMilestone === null)
              ? 'tone-amber'
              : 'muted'
          }
        >
          {focusState(data)}
        </span>
        {editingFocus ? null : (
          <span className="focus-actions">
            <button type="button" className="button" onClick={() => setEditingFocus(true)}>
              <IconPencilFilled size={16} />
              {data.focus ? (data.ended ? 'Renew' : 'Change') : 'Set a Focus'}
            </button>
            {data.focus ? (
              <button
                type="button"
                className="icon-button"
                title="Clear the Focus"
                aria-label="Clear the Focus"
                onClick={() => {
                  if (confirm("Clear the Focus? The board Priority, then each person's areas, order the work."))
                    clearFocus.mutate();
                }}
              >
                <IconTrashFilled size={16} />
              </button>
            ) : null}
          </span>
        )}
      </div>
      {editingFocus ? (
        <FocusEditor
          data={data}
          onDone={() => {
            setEditingFocus(false);
            void done();
          }}
        />
      ) : null}

      <h3>Reviews</h3>
      <label className="reviews-first">
        <input
          type="checkbox"
          checked={data.reviewsFirst}
          disabled={reviews.isPending}
          onChange={(e) => reviews.mutate(e.target.checked)}
        />
        Reviews before new work: the PRs ready for someone's review come before their issues of the same Priority
        {data.focus?.only ? ', and Focus only leaves them in' : ''}
      </label>

      <h3>People</h3>
      <p className="hint">
        Each person's <b>areas</b>: the labels they own, the most important first. Their items with one come after the
        Focus, before the rest; a contributor is also offered the Todo issues nobody is assigned that carry one. Two
        people can share a label: it is marked. Everyone who may sign in is listed, whether or not they have signed in
        yet.
      </p>
      <ul className="people">
        {data.people.map((m) => (
          <li key={m.login}>
            <div className="person">
              <span>
                {m.login}
                {m.signedIn ? null : <span className="muted"> · not signed in yet</span>}
              </span>
              <button
                type="button"
                className="icon-button"
                title={m.areas.length ? 'Edit their areas' : 'Give them areas'}
                aria-label={m.areas.length ? `Edit ${m.login}'s areas` : `Give ${m.login} areas`}
                onClick={() => setEditingFor(m.login)}
              >
                <IconPencilFilled size={16} />
              </button>
              {m.areas.length ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Remove their areas"
                  aria-label={`Remove ${m.login}'s areas`}
                  onClick={() => {
                    if (confirm(`Remove ${m.login}'s areas?`)) removeAreas.mutate(m.login);
                  }}
                >
                  <IconTrashFilled size={16} />
                </button>
              ) : null}
            </div>
            {editingFor === m.login ? (
              <AreasEditor
                login={m.login}
                start={m.areas}
                known={data.labels}
                areas={areasOf}
                reviewsFirst={data.reviewsFirst}
                onDone={() => {
                  setEditingFor(null);
                  void done();
                }}
              />
            ) : m.areas.length ? (
              <div className="own-labels">
                <span className="muted">Areas:</span>
                <ol className="label-order">
                  {m.areas.map((l) => {
                    const other = m.overlaps.find((o) => o.label.toLowerCase() === l.toLowerCase());
                    return (
                      <li key={l} className="tag tone-violet" title={other ? `${other.owner}'s too` : undefined}>
                        {l}
                        {other ? ` (${other.owner}'s too)` : ''}
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <h3>History</h3>
      {data.log.length ? (
        <ul className="history">
          {data.log.map((l) => (
            <li key={`${l.at}-${l.by}-${l.text}`}>
              <b>{l.by}</b> {l.text}, <Since at={l.at} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No changes yet.</p>
      )}
    </div>
  );
}

/** A date as a date input has it, in the planner's own time zone. */
const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** A date input's value for an ISO time, a week from now when none. */
const dateValue = (at: string | null) => localDay(at ? new Date(at) : new Date(Date.now() + 7 * 86_400_000));

/** The Focus being set: its items or the oldest open milestone, its end, Focus first or only; with a preview. */
function FocusEditor({ data, onDone }: { data: PrioritiesAnswer; onDone: () => void }) {
  const f = data.focus;
  const [follow, setFollow] = useState(f?.follow ?? false);
  const [items, setItems] = useState<Item[]>(f?.items ?? []);
  const [only, setOnly] = useState(f?.only ?? false);
  // An ended date starts a week from now: renewing is the usual edit.
  const [ends, setEnds] = useState<'date' | 'milestone'>(f?.untilMilestone != null && !f.endsAt ? 'milestone' : 'date');
  const [date, setDate] = useState(dateValue(f?.endsAt && !data.ended ? f.endsAt : null));
  // A milestone that shipped can't end a Focus again: the first open one instead.
  const open = (n: number | null | undefined) => (n != null && data.milestones.some((m) => m.number === n) ? n : null);
  const [until, setUntil] = useState<number | null>(open(f?.untilMilestone) ?? data.milestones[0]?.number ?? null);
  const [kind, setKind] = useState<Kind>('label');
  const [adding, setAdding] = useState('');
  const focus = {
    items: follow ? [] : items,
    follow,
    only,
    // The end of the chosen day, where the planner is.
    endsAt: follow || ends !== 'date' ? null : new Date(`${date}T23:59:59`).toISOString(),
    untilMilestone: follow || ends !== 'milestone' ? null : until,
  };
  const save = useMutation({ mutationFn: () => put('/api/priorities/focus', { focus }), onSuccess: onDone });
  const nameOf = (i: Item) =>
    'label' in i
      ? i.label
      : 'milestone' in i
        ? (data.milestones.find((m) => m.number === i.milestone)?.title ?? `milestone ${i.milestone}`)
        : (data.epics.find((e) => e.number === i.epic)?.title ?? `epic #${i.epic}`);
  const same = (a: Item, b: Item) => nameOf(a).toLowerCase() === nameOf(b).toLowerCase() && kindOf(a) === kindOf(b);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const v = adding.trim();
    if (!v) return;
    const item: Item =
      kind === 'label' ? { label: v } : kind === 'milestone' ? { milestone: Number(v) } : { epic: Number(v) };
    if (!items.some((x) => same(x, item))) setItems([...items, item]);
    setAdding('');
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x as Item);
    setItems(next);
  };
  const full = items.length >= data.maxFocus;
  const today = localDay(new Date());
  const valid = follow || (items.length > 0 && (ends === 'date' ? date >= today : until !== null));
  return (
    <div className="editor">
      <fieldset className="plan-chips focus-mode">
        <label>
          <input type="radio" name="focus-mode" checked={!follow} onChange={() => setFollow(false)} />
          Pick up to {data.maxFocus}: labels, milestones or epics
        </label>
        <label>
          <input type="radio" name="focus-mode" checked={follow} onChange={() => setFollow(true)} />
          Follow the oldest open milestone{data.milestones[0] ? ` (now ${data.milestones[0].title})` : ' (none open)'}
        </label>
      </fieldset>
      {follow ? null : (
        <>
          <ol className="label-edit">
            {items.map((x, i) => {
              const n = nameOf(x);
              return (
                <li key={JSON.stringify(x)}>
                  <span className="label-rank">{i + 1}</span>
                  <span className="tag tone-muted">{KIND_NAMES[kindOf(x)]}</span>
                  <span className="tag tone-violet">{n}</span>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move ${n} up`}
                    title="Up"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <IconArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move ${n} down`}
                    title="Down"
                    disabled={i === items.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <IconArrowDown size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove ${n}`}
                    title="Remove"
                    onClick={() => setItems(items.filter((y) => y !== x))}
                  >
                    <IconX size={15} />
                  </button>
                </li>
              );
            })}
          </ol>
          {full ? (
            <p className="hint">{data.maxFocus} at most: remove one to add another.</p>
          ) : (
            <form className="token-form" onSubmit={add}>
              <select
                className="field"
                aria-label="Kind"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as Kind);
                  setAdding('');
                }}
              >
                {(Object.keys(KIND_NAMES) as Kind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_NAMES[k]}
                  </option>
                ))}
              </select>
              {kind === 'label' ? (
                <>
                  <input
                    aria-label="A label"
                    placeholder="A label"
                    list="focus-labels"
                    maxLength={50}
                    value={adding}
                    onChange={(e) => setAdding(e.target.value)}
                  />
                  <datalist id="focus-labels">
                    {data.labels.map((l) => (
                      <option key={l} value={l} />
                    ))}
                  </datalist>
                </>
              ) : (
                <select
                  className="field"
                  aria-label={kind === 'milestone' ? 'A milestone' : 'An epic'}
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                >
                  <option value="">{kind === 'milestone' ? 'Pick a milestone' : 'Pick an epic'}</option>
                  {(kind === 'milestone' ? data.milestones : data.epics).map((x) => (
                    <option key={x.number} value={x.number}>
                      {kind === 'epic' ? `#${x.number} ` : ''}
                      {x.title}
                    </option>
                  ))}
                </select>
              )}
              <button type="submit" className="button" disabled={!adding.trim()}>
                <IconPlus size={16} />
                Add
              </button>
            </form>
          )}
          <fieldset className="plan-chips focus-ends">
            <legend>Ends</legend>
            <label>
              <input type="radio" name="focus-ends" checked={ends === 'date'} onChange={() => setEnds('date')} />
              On
              <input
                type="date"
                className="field"
                aria-label="End date"
                value={date}
                min={today}
                disabled={ends !== 'date'}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label>
              <input
                type="radio"
                name="focus-ends"
                checked={ends === 'milestone'}
                disabled={!data.milestones.length}
                onChange={() => setEnds('milestone')}
              />
              When
              <select
                className="field"
                aria-label="Ends when this milestone ships"
                value={until ?? ''}
                disabled={ends !== 'milestone'}
                onChange={(e) => setUntil(e.target.value ? Number(e.target.value) : null)}
              >
                {data.milestones.map((m) => (
                  <option key={m.number} value={m.number}>
                    {m.title}
                  </option>
                ))}
              </select>
              ships
            </label>
          </fieldset>
        </>
      )}
      <fieldset className="plan-chips focus-only">
        <label>
          <input type="radio" name="focus-only" checked={!only} onChange={() => setOnly(false)} />
          Focus first: it comes first, everything still shows
        </label>
        <label>
          <input type="radio" name="focus-only" checked={only} onChange={() => setOnly(true)} />
          Focus only: only what it names shows, the rest is parked and counted
        </label>
      </fieldset>
      {save.error ? <p className="hint tone-danger">{(save.error as Error).message}</p> : null}
      <div className="editor-actions">
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!valid || save.isPending}
          onClick={() => save.mutate()}
        >
          Save
        </button>
      </div>
      <Preview
        body={{ focus: { items: focus.items, follow, only }, reviewsFirst: data.reviewsFirst }}
        what="with this Focus, before anyone's areas"
      />
    </div>
  );
}

/** Someone's Areas being set: labels in order, those someone else has too marked; with a preview. */
function AreasEditor({
  login,
  start,
  known,
  areas,
  reviewsFirst,
  onDone,
}: {
  login: string;
  start: string[];
  known: string[];
  /** Everyone's Areas, by lower-case login: to mark a shared label. */
  areas: Record<string, string[]>;
  reviewsFirst: boolean;
  onDone: () => void;
}) {
  const [labels, setLabels] = useState(start);
  const [adding, setAdding] = useState('');
  const save = useMutation({
    mutationFn: () => put(`/api/priorities/areas/${encodeURIComponent(login)}`, { labels }),
    onSuccess: onDone,
  });
  const shared = (l: string) => overlapsOf([l], login, areas)[0]?.owner;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const l = adding.trim();
    if (l && !labels.some((x) => x.toLowerCase() === l.toLowerCase())) setLabels([...labels, l]);
    setAdding('');
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...labels];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x as string);
    setLabels(next);
  };
  return (
    <div className="editor">
      <ol className="label-edit">
        {labels.map((l, i) => (
          <li key={l}>
            <span className="label-rank">{i + 1}</span>
            <span className="tag tone-violet">{l}</span>
            {shared(l) ? <span className="tag tone-amber">{shared(l)}'s too</span> : null}
            <span className="spacer" />
            <button
              type="button"
              className="icon-button"
              aria-label={`Move ${l} up`}
              title="Up"
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              <IconArrowUp size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={`Move ${l} down`}
              title="Down"
              disabled={i === labels.length - 1}
              onClick={() => move(i, 1)}
            >
              <IconArrowDown size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove ${l}`}
              title="Remove"
              onClick={() => setLabels(labels.filter((x) => x !== l))}
            >
              <IconX size={15} />
            </button>
          </li>
        ))}
      </ol>
      <form className="token-form" onSubmit={add}>
        <input
          aria-label="Add a label"
          placeholder="Add a label"
          list="area-labels"
          maxLength={50}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
        />
        <datalist id="area-labels">
          {known.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
        <button type="submit" className="button" disabled={!adding.trim()}>
          <IconPlus size={16} />
          Add
        </button>
      </form>
      {save.error ? <p className="hint tone-danger">{(save.error as Error).message}</p> : null}
      <div className="editor-actions">
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={save.isPending} onClick={() => save.mutate()}>
          Save
        </button>
      </div>
      <Preview body={{ areas: labels, reviewsFirst }} what="with the Focus, then these areas" />
    </div>
  );
}

/**
 * The order these settings give now: the PRs ready for a review (anyone's)
 * and the board's Todo issues, in one list, as Up next orders them.
 */
function Preview({
  body,
  what,
}: {
  body: { focus?: { items: Item[]; follow: boolean; only: boolean }; areas?: string[]; reviewsFirst: boolean };
  what: string;
}) {
  const { data } = useQuery({
    queryKey: ['priorities-preview', body],
    queryFn: () =>
      api<{ up: UpItem[]; limited: number }>('/api/priorities/preview', { method: 'POST', body: JSON.stringify(body) }),
    placeholderData: (prev) => prev,
  });
  return (
    <div className="preview">
      <h3>
        <IconListNumbers size={14} /> Preview, {what}
      </h3>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <p className="hint">PRs ready for a review and board issues in Todo, epics left out</p>
          {data.up.length ? (
            <ol className="preview-list">
              {data.up.map((u) => {
                const { number, url, title } = u.kind === 'pr' ? u.pr : u.issue;
                return (
                  <li key={`${u.kind}-${number}`}>
                    <a className="pr-number" href={url} target="_blank" rel="noreferrer">
                      #{number}
                    </a>
                    <span className="issue-title" title={title}>
                      {title}
                    </span>
                    <Why why={u.why} kind={u.kind} />
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="muted">None.</p>
          )}
          {data.limited ? <p className="hint">{data.limited} more left out by Focus only.</p> : null}
        </>
      )}
    </div>
  );
}
