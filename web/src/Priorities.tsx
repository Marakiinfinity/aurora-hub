// What orders the work, the Team page's parts (web/src/Team.tsx), for the
// planners alone (the server refuses anyone else): the team's Focus (up to
// three labels, milestones or epics, time-boxed, or following the oldest
// open milestone; Focus first or Focus only) and reviews before new work,
// at the top of the page; in a person's side panel, their areas and whether
// they review PRs (with the contributors they are reviewer of record for). With the
// helpers other pages share: api and put, and the tags saying what placed an
// item.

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
import { type FormEvent, useRef, useState } from 'react';
import {
  epicOverlapsOf,
  MAX_DUTY,
  overlapsOf,
  RECORD_DAYS,
  type ReviewDuty,
  reviewWeek,
} from '../../src/domain/priorities';
import { type DutyKind, dutyHint, weekWords } from './duty';
import { signIn } from './route';
import { Ago } from './time';
import type { PrioritiesAnswer, RankWhy, UpItem } from './types';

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

/** The steering data, and its saves: each awaits the page holding the change. */
export function usePriorities() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['priorities'],
    queryFn: () => api<PrioritiesAnswer>('/api/priorities'),
    // Refused (not a planner): no point asking again.
    retry: (n, e) => n < 3 && !/^the Priorities are for the planners$|^4\d\d$/.test((e as Error).message),
  });
  // Only the last change's error shows: a new change clears the others'.
  const [failed, setFailed] = useState<Error | null>(null);
  const done = () => qc.invalidateQueries({ queryKey: ['priorities'] });
  const on = { onMutate: () => setFailed(null), onSuccess: done, onError: (e: Error) => setFailed(e) };
  const reviews = useMutation({ mutationFn: (first: boolean) => put('/api/priorities/reviews', { first }), ...on });
  const devOffers = useMutation({ mutationFn: (v: boolean) => put('/api/priorities/dev-offers', { on: v }), ...on });
  const clearFocus = useMutation({ mutationFn: () => put('/api/priorities/focus', { focus: null }), ...on });
  const removeAreas = useMutation({
    mutationFn: (login: string) => put(`/api/priorities/areas/${encodeURIComponent(login)}`, { labels: [], epics: [] }),
    ...on,
  });
  const reviewer = useMutation({
    mutationFn: ({
      login,
      reviews,
      contributors,
      duty,
    }: {
      login: string;
      reviews: boolean;
      contributors?: string[];
      /** Absent: theirs stays; null clears it. */
      duty?: ReviewDuty | null;
    }) => put(`/api/priorities/reviewers/${encodeURIComponent(login)}`, { reviews, contributors, duty }),
    ...on,
  });
  return { data, error, failed, done, reviews, devOffers, clearFocus, removeAreas, reviewer };
}

export type PrioritiesState = ReturnType<typeof usePriorities>;

/** The team's Focus as it holds, its editor, reviews before new work, and devs' offers. */
export function FocusCard({ p, data }: { p: PrioritiesState; data: PrioritiesAnswer }) {
  const [editingFocus, setEditingFocus] = useState(false);
  const { reviews, devOffers, clearFocus, done } = p;
  return (
    <div className="setting priorities">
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

      <h3>Offers</h3>
      <label className="reviews-first">
        <input
          type="checkbox"
          checked={data.devOffers}
          disabled={devOffers.isPending}
          onChange={(e) => devOffers.mutate(e.target.checked)}
        />
        Offer issues in their areas to devs: each dev's Up next ends with every open issue of their areas nobody is on,
        that their access shows, to claim
      </label>
    </div>
  );
}

const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

/**
 * Whether someone reviews PRs, in their side panel, and the contributors
 * they are the reviewer of record for: those contributors' PRs are theirs
 * alone for the first days (src/domain/priorities.ts `reviewRoute`).
 */
export function PersonReviews({ p, data, login }: { p: PrioritiesState; data: PrioritiesAnswer; login: string }) {
  const [adding, setAdding] = useState('');
  const me = login.toLowerCase();
  const mine = data.reviewers.find((r) => r.login === me);
  const contributors = mine?.contributors ?? [];
  const busy = p.reviewer.isPending;
  const set = (next: string[]) => p.reviewer.mutate({ login, reviews: true, contributors: next });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const c = adding.trim().replace(/^@/, '').toLowerCase();
    if (!GITHUB_LOGIN.test(c) || contributors.includes(c)) return;
    set([...contributors, c]);
    setAdding('');
  };
  const others = data.reviewers.filter((r) => r.login !== me);
  return (
    <div className="priorities">
      <h3>Reviews</h3>
      <label className="reviews-first">
        <input
          type="checkbox"
          checked={!!mine}
          disabled={busy}
          onChange={(e) => p.reviewer.mutate({ login, reviews: e.target.checked, contributors: [] })}
        />
        Reviews PRs
      </label>
      {mine ? (
        <>
          <ReviewDutyField key={me} p={p} login={login} duty={mine.duty} week={mine.week} />
          <div className="own-labels">
            <span className="muted">Reviewer of record for</span>
            {contributors.length ? (
              <ul className="reviewer-contributors" aria-label={`${login}'s contributors`}>
                {contributors.map((c) => (
                  <li key={c} className="tag tone-violet">
                    {c}
                    <button
                      type="button"
                      className="tag-remove"
                      aria-label={`${login} is no longer ${c}'s reviewer of record`}
                      title="Remove"
                      disabled={busy}
                      onClick={() => set(contributors.filter((x) => x !== c))}
                    >
                      <IconX size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="muted">nobody yet</span>
            )}
          </div>
          <form className="token-form" onSubmit={add}>
            <input
              aria-label="A contributor's GitHub login"
              placeholder="A contributor's login"
              maxLength={39}
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
            />
            <button
              type="submit"
              className="button"
              disabled={busy || !GITHUB_LOGIN.test(adding.trim().replace(/^@/, ''))}
            >
              <IconPlus size={16} />
              Add
            </button>
          </form>
        </>
      ) : null}
      <p className="hint">
        Once anyone reviews PRs, only reviewers get PRs suggested to review. A contributor's PR goes to their reviewer
        of record alone for {RECORD_DAYS} days, then to every reviewer; a PR from anyone else goes to every reviewer at
        once. A reviewer's own PR, with no other reviewer, goes to everyone.
        {others.length ? ` The other reviewers: ${others.map((r) => r.login).join(', ')}.` : ''}
      </p>
    </div>
  );
}

const DUTY_KINDS: { kind: DutyKind; label: string }[] = [
  { kind: 'none', label: 'None' },
  { kind: 'most', label: 'As many as they can' },
  { kind: 'atLeast', label: 'At least' },
  { kind: 'upTo', label: 'Up to' },
];

/**
 * A reviewer's weekly review duty, in their side panel (src/domain/priorities.ts
 * `reviewWeek`): none, as many as they can, at least or up to a number of PRs a
 * week; and how many they reviewed this week.
 */
function ReviewDutyField({
  p,
  login,
  duty,
  week,
}: {
  p: PrioritiesState;
  login: string;
  duty: ReviewDuty | null;
  week: number;
}) {
  const kind: DutyKind = duty?.kind ?? 'none';
  const saved = duty && 'count' in duty ? duty.count : null;
  // What the field shows: the saved count, or what was typed and not saved yet.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? String(saved ?? 10);
  const n = Number(text);
  const valid = Number.isInteger(n) && n >= 1 && n <= MAX_DUTY;
  const busy = p.reviewer.isPending;
  // What was typed stays shown until it is saved: a failed save keeps it.
  const save = (k: DutyKind, count: number) =>
    p.reviewer.mutate(
      { login, reviews: true, duty: k === 'none' ? null : k === 'most' ? { kind: 'most' } : { kind: k, count } },
      { onSuccess: () => setTyped(null) },
    );
  const counted = kind === 'atLeast' || kind === 'upTo';
  // A press on a mode while the count has focus: the mode's click saves both, so the count's blur
  // doesn't save first (its save would disable the modes before the click lands).
  const choosing = useRef(false);
  const commit = (e?: FormEvent) => {
    e?.preventDefault();
    if (counted && valid && n !== saved) save(kind, n);
  };
  // A click on the mode already on still saves a count typed for it.
  const choose = (k: DutyKind) => {
    choosing.current = false;
    const count = valid ? n : (saved ?? 10);
    if (k !== kind || ((k === 'atLeast' || k === 'upTo') && count !== saved)) save(k, count);
  };
  return (
    <form className="review-duty" onSubmit={commit}>
      <fieldset
        className="segmented small"
        aria-label={`${login}'s weekly review duty`}
        disabled={busy}
        onMouseDown={() => {
          choosing.current = true;
          // Let go elsewhere, no click: the next blur saves again.
          window.addEventListener('mouseup', () => setTimeout(() => (choosing.current = false)), { once: true });
        }}
      >
        {DUTY_KINDS.map((d) => (
          <label key={d.kind} className={kind === d.kind ? 'active' : ''}>
            <input
              type="radio"
              name={`duty-${login}`}
              value={d.kind}
              checked={kind === d.kind}
              readOnly
              // A click, not a change: the mode already on is clicked too. Arrow keys click as well.
              onClick={() => choose(d.kind)}
            />
            {d.label}
          </label>
        ))}
      </fieldset>
      {counted ? (
        <span className="duty-count">
          <input
            type="number"
            min={1}
            max={MAX_DUTY}
            step={1}
            inputMode="numeric"
            aria-label="PRs a week"
            aria-invalid={!valid}
            value={text}
            disabled={busy}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => {
              if (choosing.current) choosing.current = false;
              else commit();
            }}
          />
          <span className="muted">a week</span>
        </span>
      ) : null}
      <span className="muted duty-week">{weekWords(duty, week)}</span>
      <p className="hint">
        {dutyHint(kind, valid ? n : (saved ?? 10))}
        {valid ? '' : ` A number from 1 to ${MAX_DUTY}.`} Weeks start on Monday, 00:00 UTC.
      </p>
    </form>
  );
}

/** Someone's areas, in their side panel: the labels and epics they own, those someone else has too marked. */
export function PersonAreas({ p, data, login }: { p: PrioritiesState; data: PrioritiesAnswer; login: string }) {
  const [editing, setEditing] = useState(false);
  const m = data.people.find((x) => x.login.toLowerCase() === login.toLowerCase());
  const areasOf = Object.fromEntries(data.people.map((x) => [x.login.toLowerCase(), x.areas]));
  const epicsOf = Object.fromEntries(data.people.map((x) => [x.login.toLowerCase(), x.epics ?? []]));
  const areas = m?.areas ?? [];
  const epics = m?.epics ?? [];
  const any = areas.length > 0 || epics.length > 0;
  // Their reviews first as their queue puts them (src/widgets/model.ts `queueEntries`): a review duty over the team's switch.
  const r = data.reviewers.find((x) => x.login.toLowerCase() === login.toLowerCase());
  const first = (r?.duty ? reviewWeek(r.duty, r.week)?.first : null) ?? data.reviewsFirst;
  return (
    <div className="priorities">
      <h3>Areas</h3>
      {editing ? (
        <AreasEditor
          login={login}
          start={areas}
          startEpics={epics}
          known={data.labels}
          openEpics={data.epics}
          areas={areasOf}
          areaEpics={epicsOf}
          reviewsFirst={first}
          onDone={() => {
            setEditing(false);
            void p.done();
          }}
        />
      ) : (
        <div className="own-labels">
          {any ? (
            <ol className="label-order" aria-label={`${login}'s areas`}>
              {areas.map((l) => {
                const other = m?.overlaps.find((o) => o.label.toLowerCase() === l.toLowerCase());
                return (
                  <li key={l} className="tag tone-violet" title={other ? `${other.owner}'s too` : undefined}>
                    {l}
                    {other ? ` (${other.owner}'s too)` : ''}
                  </li>
                );
              })}
              {epics.map((n) => {
                const other = m?.epicOverlaps?.find((o) => o.epic === n);
                const title = data.epics.find((e) => e.number === n)?.title;
                return (
                  <li key={`epic-${n}`} className="tag tone-violet" title={title ?? `epic #${n}`}>
                    #{n}
                    {title ? ` ${title}` : ' (no longer open)'}
                    {other ? ` (${other.owner}'s too)` : ''}
                  </li>
                );
              })}
            </ol>
          ) : (
            <span className="muted">None: the Focus, then the board, order their work.</span>
          )}
          <button
            type="button"
            className="icon-button"
            title={any ? 'Edit their areas' : 'Give them areas'}
            aria-label={any ? `Edit ${login}'s areas` : `Give ${login} areas`}
            onClick={() => setEditing(true)}
          >
            <IconPencilFilled size={16} />
          </button>
          {any ? (
            <button
              type="button"
              className="icon-button"
              title="Remove their areas"
              aria-label={`Remove ${login}'s areas`}
              onClick={() => {
                if (confirm(`Remove ${login}'s areas?`)) p.removeAreas.mutate(login);
              }}
            >
              <IconTrashFilled size={16} />
            </button>
          ) : null}
        </div>
      )}
      <p className="hint">
        The labels they own, the most important first, then the epics they own: their items with one, or under one, come
        after the Focus. A contributor is also offered the Todo issues nobody is assigned that carry one, or sit under
        one.
      </p>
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
  startEpics,
  known,
  openEpics,
  areas,
  areaEpics,
  reviewsFirst,
  onDone,
}: {
  login: string;
  start: string[];
  startEpics: number[];
  known: string[];
  /** The open epics on the board, for the epic picker. */
  openEpics: { number: number; title: string }[];
  /** Everyone's Areas, by lower-case login: to mark a shared label. */
  areas: Record<string, string[]>;
  /** Everyone's Areas' epics, by lower-case login: to mark a shared epic. */
  areaEpics: Record<string, number[]>;
  reviewsFirst: boolean;
  onDone: () => void;
}) {
  const [labels, setLabels] = useState(start);
  const [adding, setAdding] = useState('');
  const [epics, setEpics] = useState(startEpics);
  const [addingEpic, setAddingEpic] = useState('');
  const save = useMutation({
    mutationFn: () => put(`/api/priorities/areas/${encodeURIComponent(login)}`, { labels, epics }),
    onSuccess: onDone,
  });
  const shared = (l: string) => overlapsOf([l], login, areas)[0]?.owner;
  const sharedEpic = (n: number) => epicOverlapsOf([n], login, areaEpics)[0]?.owner;
  // One of theirs that has closed since is no longer among the open epics: said so, for the planner to remove it.
  const epicTitle = (n: number) => openEpics.find((e) => e.number === n)?.title ?? 'no longer open';
  const addEpic = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(addingEpic);
    if (Number.isInteger(n) && n > 0 && !epics.includes(n)) setEpics([...epics, n]);
    setAddingEpic('');
  };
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
      {epics.length ? (
        <ol className="label-edit" aria-label="Their epics">
          {epics.map((n) => (
            <li key={n}>
              <span className="tag tone-violet" title={epicTitle(n)}>
                #{n} {epicTitle(n)}
              </span>
              {sharedEpic(n) ? <span className="tag tone-amber">{sharedEpic(n)}'s too</span> : null}
              <span className="spacer" />
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove epic #${n}`}
                title="Remove"
                onClick={() => setEpics(epics.filter((x) => x !== n))}
              >
                <IconX size={15} />
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      <form className="token-form" onSubmit={addEpic}>
        <select
          className="field"
          aria-label="Add an epic"
          value={addingEpic}
          onChange={(e) => setAddingEpic(e.target.value)}
        >
          <option value="">Add an epic</option>
          {openEpics
            .filter((x) => !epics.includes(x.number))
            .map((x) => (
              <option key={x.number} value={x.number}>
                #{x.number} {x.title}
              </option>
            ))}
        </select>
        <button type="submit" className="button" aria-label="Add the epic" disabled={!addingEpic}>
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
      <Preview body={{ areas: labels, areaEpics: epics, reviewsFirst }} what="with the Focus, then these areas" />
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
  body: {
    focus?: { items: Item[]; follow: boolean; only: boolean };
    areas?: string[];
    areaEpics?: number[];
    reviewsFirst: boolean;
  };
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
