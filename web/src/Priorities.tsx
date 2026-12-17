// What orders the work, the Team page's parts (web/src/Team.tsx), for the
// planners alone (the server refuses anyone else): the Team Focus (up to
// three labels, milestones or epics, time-boxed, or following the oldest
// open milestone; Team Focus first or only), reviews first and the open
// issues suggested to devs, in the page's Priorities list; in a person's
// sheet, their assigned labels and epics and whether they review PRs (with
// their weekly duty and the contributors they are reviewer of record for).
// With the helpers other pages share: api and put, and the tags saying what
// placed an item.

import {
  IconArrowDown,
  IconArrowUp,
  IconEyeCheck,
  IconGitPullRequest,
  IconMinus,
  IconPencil,
  IconPlus,
  IconTargetArrow,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  epicOverlapsOf,
  MAX_DUTY,
  overlapsOf,
  RECORD_DAYS,
  type ReviewDuty,
  reviewWeek,
} from '../../src/domain/priorities';
import { ConfirmLine } from './ConfirmLine';
import { Grip, moved, useDragOrder } from './dragOrder';
import { DUTY_NAMES, type DutyKind, dutyHint, weekLeft } from './duty';
import { Picker } from './Picker';
import { signIn } from './route';
import { Switch } from './Switch';
import { Ago } from './time';
import type { PrioritiesAnswer, RankWhy, UpItem } from './types';
import { AvatarDot, Tag, WorkRow } from './WorkRow';

/** The board Priority and the Focus item or Area that placed an item, as tags. */
export function RankTags({ why }: { why: Pick<RankWhy, 'priority' | 'label'> & { review?: boolean } }) {
  return (
    <>
      {why.priority ? (
        // One way everywhere: muted, Urgent in red (as Today's).
        <span className={`tag tone-${why.priority === 'Urgent' ? 'danger' : 'muted'}`} title="Board Priority">
          {why.priority}
        </span>
      ) : null}
      {why.label ? (
        <span
          className={`tag ${why.review ? 'tone-teal' : 'tone-violet'}`}
          title="The Team Focus or your assigned labels and epics"
        >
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

/** The Team Focus as it holds now, in a short line under its name. */
export function focusLine(data: PrioritiesAnswer): string {
  const f = data.focus;
  if (!f) return "Not set: the board's Priority, then everyone's assigned labels and epics, order the work.";
  if (data.ended)
    return data.ended.why === 'date'
      ? `Ended on ${day(data.ended.at)}. It orders nothing now.`
      : `Ended when ${data.ended.name} shipped. It orders nothing now.`;
  const mode = f.only ? 'Shows only what it names' : 'Ranks first, hides nothing';
  if (f.follow) return `Follows the oldest open milestone · ${mode}`;
  const until = [
    f.endsAt ? `until ${day(f.endsAt)}` : '',
    f.untilMilestone !== null
      ? `until ${data.milestones.find((m) => m.number === f.untilMilestone)?.title ?? `milestone ${f.untilMilestone}`} ships`
      : '',
  ].filter(Boolean);
  const end = until.join(' or ');
  return until.length ? `${end[0]?.toUpperCase()}${end.slice(1)} · ${mode}` : `No end set · ${mode}`;
}

/** The key of a reviewer's save, which a duty sheet listens for (`ReviewDutyField`). */
const REVIEWER_SAVE = 'priorities-reviewer';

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
    mutationKey: [REVIEWER_SAVE],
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

/**
 * The Team page's Priorities: the Team Focus as it holds (with its editor),
 * reviews first and the open issues suggested to devs, one row each.
 */
export function PrioritiesList({ p, data }: { p: PrioritiesState; data: PrioritiesAnswer }) {
  const [editingFocus, setEditingFocus] = useState(false);
  // Clearing the Focus can't be undone: it asks on a line in place first.
  const [clearing, setClearing] = useState(false);
  const { reviews, devOffers, clearFocus, done } = p;
  const warn =
    data.ended || (data.focus && !data.focus.follow && !data.focus.endsAt && data.focus.untilMilestone === null);
  return (
    <div className="group-list priorities">
      <div className="group-row">
        <IconTargetArrow size={20} className="group-icon" aria-hidden />
        <div className="group-text">
          <div className="group-title">
            Team Focus
            {data.focusItems.length ? (
              <ol className="label-order" aria-label="The Team Focus">
                {data.focusItems.map((i) => (
                  <li key={JSON.stringify(i)} className={`tag ${data.ended ? 'tone-muted' : 'tone-violet'}`}>
                    {i.name}
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
          <div className={`group-line${warn ? ' tone-amber' : ''}`}>{focusLine(data)}</div>
        </div>
        {editingFocus ? null : (
          <span className="group-actions">
            <button
              type="button"
              className="button"
              aria-label={`${data.focus ? (data.ended ? 'Renew' : 'Edit') : 'Set'} the Team Focus`}
              onClick={() => setEditingFocus(true)}
            >
              <IconPencil size={16} />
              {data.focus ? (data.ended ? 'Renew' : 'Edit') : 'Set'}
            </button>
            {data.focus ? (
              <button
                type="button"
                className="icon-button"
                title="Clear the Team Focus"
                aria-label="Clear the Team Focus"
                onClick={() => setClearing(true)}
              >
                <IconTrash size={16} />
              </button>
            ) : null}
          </span>
        )}
      </div>
      {clearing ? (
        <ConfirmLine
          text="Clear the Team Focus? The board's Priority, then everyone's assigned labels and epics, order the work."
          yes="Clear it"
          busy={clearFocus.isPending}
          onYes={() => {
            setClearing(false);
            clearFocus.mutate();
          }}
          onNo={() => setClearing(false)}
        />
      ) : null}
      {editingFocus ? (
        <div className="group-row group-editor">
          <FocusEditor
            data={data}
            onDone={() => {
              setEditingFocus(false);
              void done();
            }}
          />
        </div>
      ) : null}
      <label className="group-row" htmlFor="reviews-first">
        <IconGitPullRequest size={20} className="group-icon" aria-hidden />
        <span className="group-text">
          <span className="group-title">Reviews first</span>
          <span className="group-line">
            PRs to review come before new issues of the same Priority
            {data.focus?.only ? ', and Team Focus only leaves them in' : ''}.
          </span>
        </span>
        <Switch
          id="reviews-first"
          checked={data.reviewsFirst}
          disabled={reviews.isPending}
          onChange={(v) => reviews.mutate(v)}
        />
      </label>
      <label className="group-row" htmlFor="dev-offers">
        <IconEyeCheck size={20} className="group-icon" aria-hidden />
        <span className="group-text">
          <span className="group-title">Suggest open issues</span>
          <span className="group-line">
            Devs also see issues nobody has taken from their assigned labels and epics.
          </span>
        </span>
        <Switch
          id="dev-offers"
          checked={data.devOffers}
          disabled={devOffers.isPending}
          onChange={(v) => devOffers.mutate(v)}
        />
      </label>
    </div>
  );
}

const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

/**
 * Whether someone reviews PRs, in their sheet: their weekly duty and this
 * week's count, and the contributors they are the reviewer of record for:
 * those contributors' PRs are theirs alone for the first days
 * (src/domain/priorities.ts `reviewRoute`). Contributors only mean something
 * for a reviewer, so they show only once Reviewer is on.
 */
export function PersonReviews({ p, data, login }: { p: PrioritiesState; data: PrioritiesAnswer; login: string }) {
  const [adding, setAdding] = useState('');
  // The first reviewer changes everyone's Today: it asks on a line in place first.
  const [askingFirst, setAskingFirst] = useState(false);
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
  return (
    <section className="sheet-section priorities" aria-labelledby={`reviews-${me}`}>
      <h3 id={`reviews-${me}`}>Reviews</h3>
      <div className="group-list">
        <label className="group-row" htmlFor={`reviewer-${me}`}>
          <span className="group-text">
            <span className="group-title">Reviewer</span>
          </span>
          <Switch
            id={`reviewer-${me}`}
            checked={!!mine}
            disabled={busy}
            label={`${login} reviews PRs`}
            onChange={(v) => {
              // The first reviewer changes everyone's Today: only reviewers get PRs to review from then on.
              if (v && !data.reviewers.length) {
                setAskingFirst(true);
                return;
              }
              p.reviewer.mutate({ login, reviews: v, contributors: [] });
            }}
          />
        </label>
        {askingFirst ? (
          <ConfirmLine
            text={`Only reviewers will get PRs to review: everyone else stops getting them in Up next until they're named too. Name ${login} the first reviewer?`}
            yes="Name them"
            busy={busy}
            onYes={() => {
              setAskingFirst(false);
              p.reviewer.mutate({ login, reviews: true, contributors: [] });
            }}
            onNo={() => setAskingFirst(false)}
          />
        ) : null}
        {mine ? (
          <>
            <ReviewDutyField key={me} p={p} login={login} duty={mine.duty} week={mine.week} />
            <div className="group-row group-stack">
              <span className="group-title">Contributors</span>
              <span className="group-line">PRs from these people come to this reviewer first.</span>
            </div>
            {contributors.map((c) => (
              <div key={c} className="group-row">
                <AvatarDot login={c} />
                <span className="group-text">
                  <span className="group-title">{c}</span>
                  <span className="group-line">Their PRs come here first for {RECORD_DAYS} days</span>
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${login} is no longer ${c}'s reviewer of record`}
                  title="Remove"
                  disabled={busy}
                  onClick={() => set(contributors.filter((x) => x !== c))}
                >
                  <IconX size={16} />
                </button>
              </div>
            ))}
            <form className="group-row token-form" onSubmit={add}>
              <input
                aria-label="A contributor's GitHub username"
                placeholder="GitHub username"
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
      </div>
      <p className="sheet-caption">Once anyone reviews PRs, only reviewers get PRs to review.</p>
    </section>
  );
}

/** How long the stepper waits after its last click before it saves. */
const STEP_PAUSE_MS = 800;

const DUTY_KINDS: { kind: DutyKind; label: string }[] = (['none', 'most', 'atLeast', 'upTo'] as const).map((kind) => ({
  kind,
  label: DUTY_NAMES[kind],
}));

/**
 * A reviewer's weekly review duty, in their sheet (src/domain/priorities.ts
 * `reviewWeek`): Off, Always First, a Goal or a Limit of PRs a week; and how
 * many they reviewed this week.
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
  // A mode just picked counts at once, until its save is read back: a count typed and left
  // meanwhile is saved for it, not for the mode before (the click's re-render can come after).
  const [picked, setPicked] = useState<DutyKind | null>(null);
  const kind: DutyKind = picked ?? duty?.kind ?? 'none';
  const saved = duty && 'count' in duty ? duty.count : null;
  // What the field shows: the saved count, or what was typed and not saved yet.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? String(saved ?? 10);
  const n = Number(text);
  const valid = Number.isInteger(n) && n >= 1 && n <= MAX_DUTY;
  // Busy from the click itself: the mutation's own pending state reaches this sheet a timer later, and a
  // count typed in between was dropped (disabled under the cursor, then cleared by the save's success).
  const [saving, setSaving] = useState(false);
  const busy = saving || p.reviewer.isPending;
  // What was typed stays shown until it is saved: a failed save keeps it, and so does a count typed since.
  const save = (k: DutyKind, count: number) => {
    setPicked(k);
    setSaving(true);
    p.reviewer
      .mutateAsync({
        login,
        reviews: true,
        duty: k === 'none' ? null : k === 'most' ? { kind: 'most' } : { kind: k, count },
      })
      .then(
        () => setTyped((t) => (t === null || (k !== 'atLeast' && k !== 'upTo') || Number(t) === count ? null : t)),
        () => {
          // Shown by the page's failed line (usePriorities' onError); the count typed stays.
        },
      )
      .finally(() => {
        setPicked(null);
        setSaving(false);
      });
  };
  const counted = kind === 'atLeast' || kind === 'upTo';
  // A press on a mode while the count has focus: the mode's click saves both, so the count's blur
  // doesn't save first (its save would disable the modes before the click lands).
  const choosing = useRef(false);
  // The stepper's count, saved once its clicks pause: 10 to 20 is one save and one History line, not ten.
  const stepping = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    if (stepping.current) clearTimeout(stepping.current);
    stepping.current = null;
  };
  const commit = (e?: FormEvent) => {
    e?.preventDefault();
    settle();
    if (counted && valid && n !== saved) save(kind, n);
  };
  // The pause's save runs this render's commit, which holds the last count stepped to.
  const latest = useRef(commit);
  latest.current = commit;
  // The sheet closed or another person opened during the pause: the count stepped to is still saved.
  useEffect(
    () => () => {
      if (stepping.current) latest.current();
    },
    [],
  );
  // Another save of this reviewer during the pause (the Reviewer switch turned off, a contributor removed) drops
  // the step: saved after it, the step would make them a reviewer again. Their own saves start once it settled.
  // Heard from the mutation cache as the save starts: a pending state seen only in a render could come and go
  // between two renders, and the step outlived it.
  const qc = useQueryClient();
  useEffect(
    () =>
      qc.getMutationCache().subscribe((e) => {
        if (
          e.type === 'updated' &&
          e.action.type === 'pending' &&
          e.mutation.options.mutationKey?.[0] === REVIEWER_SAVE &&
          (e.mutation.state.variables as { login?: string } | undefined)?.login === login &&
          stepping.current
        ) {
          clearTimeout(stepping.current);
          stepping.current = null;
          setTyped(null);
        }
      }),
    [qc, login],
  );
  // A click on the mode already on still saves a count typed for it.
  const choose = (k: DutyKind) => {
    choosing.current = false;
    settle();
    const count = valid ? n : (saved ?? 10);
    if (k !== kind || ((k === 'atLeast' || k === 'upTo') && count !== saved)) save(k, count);
  };
  const step = (by: number) => {
    const next = Math.min(MAX_DUTY, Math.max(1, (valid ? n : (saved ?? 10)) + by));
    setTyped(String(next));
    settle();
    stepping.current = setTimeout(() => latest.current(), STEP_PAUSE_MS);
  };
  const goal = counted && duty && 'count' in duty ? duty.count : null;
  return (
    <>
      <form className="group-row group-stack review-duty" onSubmit={commit}>
        <span className="group-title">Weekly reviews</span>
        <fieldset
          className="segmented quiet"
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
            <span className="stepper">
              <button
                type="button"
                className="icon-button"
                aria-label="One less"
                // The field keeps its focus: its blur would save before the pause.
                onMouseDown={(e) => e.preventDefault()}
                disabled={busy || (valid ? n : (saved ?? 10)) <= 1}
                onClick={() => step(-1)}
              >
                <IconMinus size={16} />
              </button>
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
              <button
                type="button"
                className="icon-button"
                aria-label="One more"
                onMouseDown={(e) => e.preventDefault()}
                disabled={busy || (valid ? n : (saved ?? 10)) >= MAX_DUTY}
                onClick={() => step(1)}
              >
                <IconPlus size={16} />
              </button>
            </span>
            <span className="muted">per week</span>
          </span>
        ) : null}
        <span className="group-line">
          {dutyHint(kind, valid ? n : (saved ?? 10))}
          {valid ? '' : ` A number from 1 to ${MAX_DUTY}.`}
        </span>
      </form>
      <div className="group-row group-stack">
        <span className="week-head">
          <span className="group-title">This week</span>
          <span className="muted">Resets Monday, 00:00 UTC</span>
        </span>
        <span className="week-count">
          <b className="week-number">{week}</b>{' '}
          <span className="muted">{goal !== null ? `of ${goal}` : 'reviewed'}</span>
        </span>
        {goal !== null ? (
          <span className="meter" role="img" aria-label={`${week} of ${goal}`}>
            <span style={{ width: `${Math.min(100, Math.round((week / goal) * 100))}%` }} />
          </span>
        ) : null}
        <span className="group-line">{weekLeft(duty, week)}</span>
      </div>
    </>
  );
}

/** Someone's assigned labels and epics, in their sheet: those someone else has too marked. */
export function PersonAreas({ p, data, login }: { p: PrioritiesState; data: PrioritiesAnswer; login: string }) {
  const [editing, setEditing] = useState(false);
  // Their labels and epics are lost once removed: it asks on a line in place first.
  const [removing, setRemoving] = useState(false);
  const m = data.people.find((x) => x.login.toLowerCase() === login.toLowerCase());
  const areasOf = Object.fromEntries(data.people.map((x) => [x.login.toLowerCase(), x.areas]));
  const epicsOf = Object.fromEntries(data.people.map((x) => [x.login.toLowerCase(), x.epics ?? []]));
  const areas = m?.areas ?? [];
  const epics = m?.epics ?? [];
  const any = areas.length > 0 || epics.length > 0;
  // Their reviews first as their queue puts them (src/widgets/model.ts `queueEntries`): a review duty over the team's switch.
  const r = data.reviewers.find((x) => x.login.toLowerCase() === login.toLowerCase());
  const first = (r?.duty ? reviewWeek(r.duty, r.week)?.first : null) ?? data.reviewsFirst;
  const id = `areas-${login.toLowerCase()}`;
  return (
    <section className="sheet-section priorities" aria-labelledby={id}>
      <h3 id={id}>Assigned labels and epics</h3>
      {editing ? (
        <div className="group-list">
          <div className="group-row group-editor">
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
          </div>
        </div>
      ) : (
        <div className="group-list">
          <div className="group-row">
            <div className="group-text">
              {any ? (
                <ol className="label-order" aria-label={`${login}'s assigned labels and epics`}>
                  {areas.map((l) => {
                    const other = m?.overlaps.find((o) => o.label.toLowerCase() === l.toLowerCase());
                    return (
                      <li
                        key={l}
                        className={`tag ${other ? 'tone-amber' : 'tone-violet'}`}
                        title={other ? `${other.owner}'s too` : undefined}
                      >
                        {l}
                        {other ? ` (${other.owner}'s too)` : ''}
                      </li>
                    );
                  })}
                  {epics.map((n) => {
                    const other = m?.epicOverlaps?.find((o) => o.epic === n);
                    const title = data.epics.find((e) => e.number === n)?.title;
                    return (
                      <li
                        key={`epic-${n}`}
                        className={`tag ${other ? 'tone-amber' : 'tone-violet'}`}
                        title={title ?? `epic #${n}`}
                      >
                        #{n}
                        {title ? ` ${title}` : ' (no longer open)'}
                        {other ? ` (${other.owner}'s too)` : ''}
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <span className="muted">None</span>
              )}
            </div>
            <span className="group-actions">
              <button
                type="button"
                className="button"
                aria-label={any ? `Edit ${login}'s assigned labels and epics` : `Assign labels and epics to ${login}`}
                onClick={() => setEditing(true)}
              >
                <IconPencil size={16} />
                {any ? 'Edit' : 'Assign'}
              </button>
              {any ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Remove all"
                  aria-label={`Remove ${login}'s assigned labels and epics`}
                  onClick={() => setRemoving(true)}
                >
                  <IconTrash size={16} />
                </button>
              ) : null}
            </span>
          </div>
          {removing ? (
            <ConfirmLine
              text={`Remove ${login}'s assigned labels and epics?`}
              yes="Remove"
              busy={p.removeAreas.isPending}
              onYes={() => {
                setRemoving(false);
                p.removeAreas.mutate(login);
              }}
              onNo={() => setRemoving(false)}
            />
          ) : null}
        </div>
      )}
      <p className="sheet-caption">Ranked after the Team Focus, the most important first.</p>
    </section>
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
  const add = (picked: string) => {
    const v = picked.trim();
    if (!v) return;
    const item: Item =
      kind === 'label' ? { label: v } : kind === 'milestone' ? { milestone: Number(v) } : { epic: Number(v) };
    if (!items.some((x) => same(x, item))) setItems([...items, item]);
  };
  // What the picker offers for the kind chosen, less what the Focus already has.
  const offered = (
    kind === 'label'
      ? data.labels.map((l) => ({ value: l, label: l }))
      : kind === 'milestone'
        ? data.milestones.map((m) => ({ value: String(m.number), label: m.title }))
        : data.epics.map((e) => ({ value: String(e.number), label: e.title, prefix: `#${e.number}` }))
  ).filter((o) => {
    const item: Item =
      kind === 'label'
        ? { label: o.value }
        : kind === 'milestone'
          ? { milestone: Number(o.value) }
          : { epic: Number(o.value) };
    return !items.some((x) => same(x, item));
  });
  const move = (i: number, by: -1 | 1) => setItems((xs) => moved(xs, i, i + by));
  const drag = useDragOrder(items.length, (from, to) => setItems((xs) => moved(xs, from, to)));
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
                <li key={JSON.stringify(x)} {...drag.row(i)}>
                  <Grip {...drag.grip(i)} />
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
            <div className="token-form">
              <select
                className="field"
                aria-label="Kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as Kind)}
              >
                {(Object.keys(KIND_NAMES) as Kind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_NAMES[k]}
                  </option>
                ))}
              </select>
              {/* Keyed by the kind: what was typed for one kind is not kept for the next. */}
              <Picker
                key={kind}
                label={kind === 'label' ? 'A label' : kind === 'milestone' ? 'A milestone' : 'An epic'}
                free={kind === 'label'}
                maxLength={kind === 'label' ? 50 : undefined}
                none={
                  kind === 'label'
                    ? "No labels on the board's issues or PRs"
                    : kind === 'milestone'
                      ? 'No other open milestone'
                      : 'No other open epic on the board'
                }
                options={offered}
                taken={items.filter((x) => kindOf(x) === 'label').map(nameOf)}
                onPick={add}
              />
            </div>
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
          Team Focus first: ranks first, hides nothing
        </label>
        <label>
          <input type="radio" name="focus-only" checked={only} onChange={() => setOnly(true)} />
          Team Focus only: shows only what it names, the rest is parked and counted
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
        what="with this Team Focus, before anyone's assigned labels and epics"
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
  const [epics, setEpics] = useState(startEpics);
  const save = useMutation({
    mutationFn: () => put(`/api/priorities/areas/${encodeURIComponent(login)}`, { labels, epics }),
    onSuccess: onDone,
  });
  const shared = (l: string) => overlapsOf([l], login, areas)[0]?.owner;
  const sharedEpic = (n: number) => epicOverlapsOf([n], login, areaEpics)[0]?.owner;
  // One of theirs that has closed since is no longer among the open epics: said so, for the planner to remove it.
  const epicTitle = (n: number) => openEpics.find((e) => e.number === n)?.title ?? 'no longer open';
  const addEpic = (v: string) => {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && !epics.includes(n)) setEpics([...epics, n]);
  };
  const add = (v: string) => {
    const l = v.trim();
    if (l && !labels.some((x) => x.toLowerCase() === l.toLowerCase())) setLabels([...labels, l]);
  };
  const has = (l: string) => labels.some((x) => x.toLowerCase() === l.toLowerCase());
  const move = (i: number, by: -1 | 1) => setLabels((xs) => moved(xs, i, i + by));
  const moveEpic = (i: number, by: -1 | 1) => setEpics((xs) => moved(xs, i, i + by));
  const drag = useDragOrder(labels.length, (from, to) => setLabels((xs) => moved(xs, from, to)));
  const dragEpic = useDragOrder(epics.length, (from, to) => setEpics((xs) => moved(xs, from, to)));
  return (
    <div className="editor">
      <ol className="label-edit">
        {labels.map((l, i) => (
          <li key={l} {...drag.row(i)}>
            <Grip {...drag.grip(i)} />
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
      <div className="token-form">
        <Picker
          label="Add a label"
          free
          maxLength={50}
          none="No labels on the board's issues or PRs"
          options={known.filter((l) => !has(l)).map((l) => ({ value: l, label: l }))}
          taken={labels}
          onPick={add}
        />
      </div>
      {epics.length ? (
        <ol className="label-edit" aria-label="Their epics">
          {epics.map((n, i) => (
            <li key={n} {...dragEpic.row(i)}>
              <Grip {...dragEpic.grip(i)} />
              {/* After the labels, as Up next ranks them (src/domain/priorities.ts rankingEntries). */}
              <span className="label-rank">{labels.length + i + 1}</span>
              <span className="tag tone-violet epic-name" title={`#${n} ${epicTitle(n)}`}>
                #{n} {epicTitle(n)}
              </span>
              {sharedEpic(n) ? <span className="tag tone-amber">{sharedEpic(n)}'s too</span> : null}
              <span className="spacer" />
              <button
                type="button"
                className="icon-button"
                aria-label={`Move epic #${n} up`}
                title="Up"
                disabled={i === 0}
                onClick={() => moveEpic(i, -1)}
              >
                <IconArrowUp size={15} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Move epic #${n} down`}
                title="Down"
                disabled={i === epics.length - 1}
                onClick={() => moveEpic(i, 1)}
              >
                <IconArrowDown size={15} />
              </button>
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
      <div className="token-form">
        <Picker
          label="Add an epic"
          none="No other open epic on the board"
          options={openEpics
            .filter((x) => !epics.includes(x.number))
            .map((x) => ({ value: String(x.number), label: x.title, prefix: `#${x.number}` }))}
          onPick={addEpic}
        />
      </div>
      {save.error ? <p className="hint tone-danger">{(save.error as Error).message}</p> : null}
      <div className="editor-actions">
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={save.isPending} onClick={() => save.mutate()}>
          Save
        </button>
      </div>
      <Preview
        body={{ areas: labels, areaEpics: epics, reviewsFirst }}
        what="with the Team Focus, then these assigned labels and epics"
      />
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
      <h3>Preview</h3>
      <p className="muted preview-rule">
        The order {what}: PRs ready for a review and board issues in Todo, epics left out.
      </p>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {data.up.length ? (
            <ul className="rows preview-list">
              {data.up.map((u) => {
                const { number, url, title } = u.kind === 'pr' ? u.pr : u.issue;
                return (
                  <WorkRow
                    key={`${u.kind}-${number}`}
                    kind={u.kind}
                    title={title}
                    number={number}
                    url={url}
                    tags={[
                      u.why.priority ? (
                        <Tag key="p" tone={u.why.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
                          {u.why.priority}
                        </Tag>
                      ) : null,
                      u.why.label ? (
                        <Tag key="l" title="The Team Focus or their assigned labels and epics">
                          {u.why.label}
                        </Tag>
                      ) : null,
                    ].filter(Boolean)}
                    since={u.why.since}
                    sinceTitle="Waiting since"
                  />
                );
              })}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
          {data.limited ? <p className="hint">{data.limited} more left out by Team Focus only.</p> : null}
        </>
      )}
    </div>
  );
}
