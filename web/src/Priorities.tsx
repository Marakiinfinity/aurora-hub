// Priorities: how My queue and Today are ordered, and the profiles that steer it.
// Everyone sees the order's rule, the team focus, their profile, the shared
// profiles and the history; the planners (hub.config.yaml `planners`) set
// them: shared profiles, the team focus, and each person's profile or own
// labels, under People. A profile's entries are labels or "PR review", each
// a limit (only matching items show) or only a priority. Opened from the top
// bar, or My queue's or Today's focus line.

import {
  IconArrowDown,
  IconArrowUp,
  IconListNumbers,
  IconLock,
  IconPencilFilled,
  IconPlus,
  IconTrashFilled,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { entryName, isReviewEntry, labelsOf, overlapsOf } from '../../src/domain/priorities';
import { signIn } from './route';
import { Ago, Since } from './time';
import type { PrioritiesAnswer, ProfileEntry, QueueProfileView, RankWhy, UpItem } from './types';

const OPEN = 'hub-priorities';

/** Opens the Priorities window from anywhere on the page. */
export function openPriorities() {
  dispatchEvent(new Event(OPEN));
}

const PRIORITY_TONE: Record<string, string> = { Urgent: 'danger', High: 'amber', Medium: 'teal', Low: 'muted' };

/** The board Priority and the profile entry that placed an item, as tags. */
export function RankTags({ why }: { why: Pick<RankWhy, 'priority' | 'label'> & { review?: boolean } }) {
  return (
    <>
      {why.priority ? (
        <span className={`tag tone-${PRIORITY_TONE[why.priority] ?? 'muted'}`} title="Board Priority">
          {why.priority}
        </span>
      ) : null}
      {why.label ? (
        <span
          className={`tag ${why.review ? 'tone-teal' : 'tone-violet'}`}
          title="Entry of your profile or the team focus"
        >
          {why.label}
        </span>
      ) : null}
    </>
  );
}

/** What placed an item in the queue: what it is, its board Priority, the profile entry it matched, how long it has waited. */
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

/** An entry's identity in a list: the review entry, or its label without regard to case. */
const keyOf = (e: ProfileEntry) => (isReviewEntry(e) ? 'review' : `label:${e.label.toLowerCase()}`);

const LIMIT_TITLE = 'Limit: only the items matching a limit show';
const PRIORITY_TITLE = 'Priority: orders the queue, the other items still show';

/** A profile's entries, in order: a lock marks a limit. */
function Entries({ entries }: { entries: ProfileEntry[] }) {
  return (
    <ol className="label-order">
      {entries.map((e) => (
        <li
          key={keyOf(e)}
          className={`tag ${isReviewEntry(e) ? 'tone-teal' : 'tone-violet'}`}
          title={e.hard ? LIMIT_TITLE : PRIORITY_TITLE}
        >
          {entryName(e)}
          {e.hard ? <IconLock size={11} role="img" aria-label="limit" className="limit-mark" /> : null}
        </li>
      ))}
      {entries.length ? null : <li className="muted">no entries</li>}
    </ol>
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

export function Priorities() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const show = () => setOpen(true);
    addEventListener(OPEN, show);
    return () => removeEventListener(OPEN, show);
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    const outside = (e: MouseEvent) => {
      if (e.target === d) setOpen(false);
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, []);
  return (
    <dialog ref={ref} className="dialog wide" aria-labelledby="priorities-title" onClose={() => setOpen(false)}>
      {open ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2 id="priorities-title">Priorities</h2>
            <button type="button" className="icon-button" title="Close" onClick={() => setOpen(false)}>
              <IconX size={18} />
            </button>
          </header>
          <Body />
        </div>
      ) : null}
    </dialog>
  );
}

function Body() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['priorities'],
    queryFn: () => api<PrioritiesAnswer>('/api/priorities'),
  });
  const [editing, setEditing] = useState<QueueProfileView | 'new' | null>(null);
  /** Whose own labels are being edited (planners), or null. */
  const [editingFor, setEditingFor] = useState<string | null>(null);
  const done = () => void qc.invalidateQueries({ queryKey: ['priorities'] });
  // Only the last change's error shows: a new change clears the others'.
  const [failed, setFailed] = useState<Error | null>(null);
  const onError = (e: Error) => setFailed(e);
  const pick = useMutation({
    mutationFn: (b: { profileId: number | null; login?: string }) => put('/api/priorities/pick', b),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  const team = useMutation({
    mutationFn: (profileId: number | null) => put('/api/priorities/team', { profileId }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  const removeOwn = useMutation({
    mutationFn: (login: string) =>
      api<null>(`/api/priorities/mine?login=${encodeURIComponent(login)}`, { method: 'DELETE' }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api<null>(`/api/priorities/profiles/${id}`, { method: 'DELETE' }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError,
  });
  if (error) return <p className="empty">{(error as Error).message}</p>;
  if (!data) return <p className="empty">Loading…</p>;

  const byId = (id: number | null) => data.profiles.find((p) => p.id === id) ?? null;
  const teamProfile = byId(data.teamProfileId);
  const shared = data.profiles.filter((p) => !p.owner);
  const ownOf = (login: string) => data.profiles.find((p) => p.owner === login.toLowerCase()) ?? null;
  /** A choice among the shared profiles, and `own` (someone's own labels) when given. */
  const select = (
    value: number | null,
    onChange: (id: number | null) => void,
    label: string,
    own: QueueProfileView | null,
    ownName: string,
  ) => (
    <select
      className="field"
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      <option value="">None</option>
      {own ? <option value={own.id}>{ownName}</option> : null}
      {shared.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
  const chips = (entries: ProfileEntry[]) => <Entries entries={entries} />;

  return (
    <div className="setting priorities">
      <p className="hint">
        My queue's <b>Next up</b> (your issues and the PRs ready for your review), and each group of <b>Today</b>,
        follow three keys, in this order: the board's <b>Priority</b> (a PR takes the best one of the issues it closes),
        then the <b>entries</b> of your profile and of the team focus (yours first, each in its order), then{' '}
        <b>how long it has waited</b>. An entry is a label, or <b>PR review</b> for the PRs ready for your review. An
        entry marked <IconLock size={12} role="img" aria-label="with a lock" /> is a <b>limit</b>: when there are
        limits, only the items matching one show. The others are only a priority. Each row says what placed it.
      </p>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <h3>Team focus</h3>
      {data.canEdit ? (
        select(data.teamProfileId, (id) => team.mutate(id), 'Team focus', null, '')
      ) : (
        <p>{teamProfile ? <b>{teamProfile.name}</b> : <span className="muted">None set</span>}</p>
      )}

      <h3>Your profile</h3>
      {(() => {
        const p = byId(data.myProfileId);
        if (!p) return <p className="muted">None yet: the board Priority and the team focus order your queue.</p>;
        return (
          <div className="own-labels">
            <span className="muted">{p.owner ? 'Your own labels:' : <b>{p.name}</b>}</span>
            {chips(p.entries)}
          </div>
        );
      })()}
      <p className="hint">
        {data.canEdit
          ? "A planner sets each person's profile under People: a shared profile or their own labels. Yours too."
          : `A planner sets it (${data.planners.join(', ') || 'none set'}): a shared profile or labels of your own. It comes before the team focus.`}
      </p>

      <h3>Profiles</h3>
      {editing ? (
        <Editor
          key={editing === 'new' ? 'new' : editing.id}
          profile={editing === 'new' ? null : editing}
          known={data.labels}
          teamEntries={
            teamProfile && editing !== 'new' && editing.id === teamProfile.id ? [] : (teamProfile?.entries ?? [])
          }
          onDone={() => {
            setEditing(null);
            done();
          }}
        />
      ) : (
        <>
          {shared.length ? (
            <ul className="profiles">
              {shared.map((p) => (
                <li key={p.id}>
                  <div className="profile-head">
                    <b>{p.name}</b>
                    {p.id === data.teamProfileId ? <span className="tag tone-violet">team focus</span> : null}
                    <span className="muted">
                      {p.updatedBy}, <Ago at={p.updatedAt} />
                    </span>
                    {data.canEdit ? (
                      <>
                        <button
                          type="button"
                          className="icon-button"
                          title="Edit"
                          aria-label={`Edit ${p.name}`}
                          onClick={() => {
                            setEditingFor(null);
                            setEditing(p);
                          }}
                        >
                          <IconPencilFilled size={16} />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          title="Delete: the team focus and the picks using it are cleared"
                          aria-label={`Delete ${p.name}`}
                          onClick={() => {
                            if (confirm(`Delete the profile "${p.name}"?`)) remove.mutate(p.id);
                          }}
                        >
                          <IconTrashFilled size={16} />
                        </button>
                      </>
                    ) : null}
                  </div>
                  {p.description ? <p className="hint">{p.description}</p> : null}
                  {chips(p.entries)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No shared profiles yet.</p>
          )}
          {data.canEdit ? (
            <button
              type="button"
              className="button"
              onClick={() => {
                setEditingFor(null);
                setEditing('new');
              }}
            >
              <IconPlus size={16} />
              New profile
            </button>
          ) : (
            <p className="hint">Planners make and change profiles: {data.planners.join(', ') || 'none set'}.</p>
          )}
        </>
      )}

      {data.canEdit && data.members.length ? (
        <>
          <h3>People</h3>
          <p className="hint">
            Each person's profile: a shared one, or labels of their own (the areas they work on, say). Their labels come
            before the team focus, in their queue only, and are theirs alone: two people's own labels don't share a
            label, even when they are not in use (PR review is anyone's). The sign-in teams are listed, whether or not
            they have signed in yet, and anyone else who has own labels.
          </p>
          <ul className="people">
            {data.members.map((m) => {
              const own = ownOf(m.login);
              return (
                <li key={m.login}>
                  <div className="person">
                    <span>
                      {m.login}
                      {m.signedIn ? null : <span className="muted"> · not signed in yet</span>}
                    </span>
                    {select(
                      m.profileId,
                      (id) => pick.mutate({ profileId: id, login: m.login }),
                      `${m.login}'s profile`,
                      own,
                      'Their own labels',
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      title={own ? 'Edit their own labels' : 'Set their own labels'}
                      aria-label={own ? `Edit ${m.login}'s own labels` : `Set ${m.login}'s own labels`}
                      onClick={() => {
                        setEditing(null);
                        setEditingFor(m.login);
                      }}
                    >
                      <IconPencilFilled size={16} />
                    </button>
                    {own ? (
                      <button
                        type="button"
                        className="icon-button"
                        title="Remove their own labels"
                        aria-label={`Remove ${m.login}'s own labels`}
                        onClick={() => {
                          if (confirm(`Remove ${m.login}'s own labels? If they are their profile, it becomes none.`))
                            removeOwn.mutate(m.login);
                        }}
                      >
                        <IconTrashFilled size={16} />
                      </button>
                    ) : null}
                  </div>
                  {editingFor === m.login ? (
                    <Editor
                      own
                      login={m.login}
                      profile={own}
                      known={data.labels}
                      others={data.profiles}
                      teamEntries={teamProfile?.entries ?? []}
                      onDone={() => {
                        setEditingFor(null);
                        done();
                      }}
                    />
                  ) : own ? (
                    <div className="own-labels">
                      <span className="muted">Own labels{m.profileId === own.id ? '' : ' (not in use)'}:</span>
                      {chips(own.entries)}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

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

function Editor({
  profile,
  own = false,
  login,
  known,
  others = [],
  teamEntries,
  onDone,
}: {
  profile: QueueProfileView | null;
  /** A person's own labels: no name or description, saved as `login`'s. */
  own?: boolean;
  login?: string;
  known: string[];
  /** For own labels: every profile, so a label someone else's own labels have is marked. */
  others?: QueueProfileView[];
  teamEntries: ProfileEntry[];
  onDone: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? '');
  const [description, setDescription] = useState(profile?.description ?? '');
  const [entries, setEntries] = useState<ProfileEntry[]>(profile?.entries ?? []);
  const [adding, setAdding] = useState('');
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      own
        ? api('/api/priorities/mine', { method: 'PUT', body: JSON.stringify({ entries, login }) })
        : api(profile ? `/api/priorities/profiles/${profile.id}` : '/api/priorities/profiles', {
            method: profile ? 'PUT' : 'POST',
            body: JSON.stringify({ name, description, entries }),
          }),
    onSuccess: onDone,
    // Refused, perhaps for a label another planner gave someone meanwhile: the marks follow.
    onError: () => void qc.invalidateQueries({ queryKey: ['priorities'] }),
  });
  const has = (e: ProfileEntry) => entries.some((x) => keyOf(x) === keyOf(e));
  const add = (e: FormEvent) => {
    e.preventDefault();
    const l = adding.trim();
    const entry: ProfileEntry = { label: l, hard: false };
    if (l && !has(entry)) setEntries([...entries, entry]);
    setAdding('');
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...entries];
    const [e] = next.splice(i, 1);
    next.splice(i + by, 0, e as ProfileEntry);
    setEntries(next);
  };
  const setHard = (i: number, hard: boolean) => setEntries(entries.map((e, j) => (j === i ? { ...e, hard } : e)));
  /** Whose own labels already have `l`, when editing someone's own labels. */
  const heldBy = (l: string) => (own ? overlapsOf([l], (login ?? '').toLowerCase(), others)[0]?.owner : undefined);
  const clashes = labelsOf(entries).filter(heldBy);
  const review: ProfileEntry = { review: true, hard: false };
  return (
    <div className="editor">
      {own ? null : (
        <>
          <div className="token-form">
            <input
              aria-label="Profile name"
              placeholder="Name, e.g. 1.0 release push"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="token-form">
            <input
              aria-label="What it is for"
              placeholder="What it is for, e.g. crashes and render bugs first"
              maxLength={300}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </>
      )}
      <p className="hint">
        {own
          ? 'Their own labels, the most important first; saving makes them their profile. '
          : 'Entries, the most important first. '}
        Tick <b>Limit</b> to show only the items matching a limit; the others only order the queue.
      </p>
      <ol className="label-edit">
        {entries.map((e, i) => {
          const n = entryName(e);
          return (
            <li key={keyOf(e)}>
              <span className="label-rank">{i + 1}</span>
              <span className={`tag ${isReviewEntry(e) ? 'tone-teal' : 'tone-violet'}`}>{n}</span>
              {!isReviewEntry(e) && heldBy(e.label) ? (
                <span className="tag tone-danger">{heldBy(e.label)}'s</span>
              ) : null}
              <span className="spacer" />
              <label className="limit-toggle" title={e.hard ? LIMIT_TITLE : PRIORITY_TITLE}>
                <input
                  type="checkbox"
                  aria-label={`${n} is a limit`}
                  checked={e.hard}
                  onChange={(ev) => setHard(i, ev.target.checked)}
                />
                Limit
              </label>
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
                title="Down"
                aria-label={`Move ${n} down`}
                disabled={i === entries.length - 1}
                onClick={() => move(i, 1)}
              >
                <IconArrowDown size={15} />
              </button>
              <button
                type="button"
                className="icon-button"
                title="Remove"
                aria-label={`Remove ${n}`}
                onClick={() => setEntries(entries.filter((x) => x !== e))}
              >
                <IconX size={15} />
              </button>
            </li>
          );
        })}
      </ol>
      <form className="token-form" onSubmit={add}>
        <input
          aria-label="Add a label"
          placeholder="Add a label"
          list="priority-labels"
          maxLength={50}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
        />
        <datalist id="priority-labels">
          {known
            .filter((l) => !heldBy(l))
            .map((l) => (
              <option key={l} value={l} />
            ))}
        </datalist>
        <button type="submit" className="button" disabled={!adding.trim()}>
          <IconPlus size={16} />
          Add
        </button>
        <button
          type="button"
          className="button"
          disabled={has(review)}
          title="The PRs ready for the person's review: not theirs, nobody reviewing them, no conflict"
          onClick={() => setEntries([...entries, review])}
        >
          <IconPlus size={16} />
          PR review
        </button>
      </form>
      {clashes.length ? (
        <p className="hint tone-danger">
          {clashes.map((l) => `${l} is ${heldBy(l)}'s`).join(', ')}: two people's own labels don't share a label.{' '}
          {clashes.length > 1 ? 'Remove them here, or from theirs first.' : 'Remove it here, or from theirs first.'}
        </p>
      ) : null}
      {save.error ? <p className="hint tone-danger">{(save.error as Error).message}</p> : null}
      <div className="editor-actions">
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className="button primary"
          disabled={(!own && !name.trim()) || clashes.length > 0 || save.isPending}
          onClick={() => save.mutate()}
        >
          Save
        </button>
      </div>
      <Preview entries={entries} teamEntries={teamEntries} />
    </div>
  );
}

/**
 * The order these entries give now, the team focus after them: the PRs ready
 * for a review (anyone's) and the board's Todo and In progress issues, in one
 * list as My queue shows them.
 */
function Preview({ entries, teamEntries }: { entries: ProfileEntry[]; teamEntries: ProfileEntry[] }) {
  const { data } = useQuery({
    queryKey: ['priorities-preview', entries, teamEntries],
    queryFn: () =>
      api<{ up: UpItem[]; limited: number }>('/api/priorities/preview', {
        method: 'POST',
        body: JSON.stringify({ entries, teamEntries }),
      }),
    placeholderData: (prev) => prev,
  });
  return (
    <div className="preview">
      <h3>
        <IconListNumbers size={14} /> Preview{teamEntries.length ? ', with the team focus after it' : ''}
      </h3>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <p className="hint">PRs ready for a review and board issues in Todo or In progress, epics left out</p>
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
          {data.limited ? <p className="hint">{data.limited} more left out by the limits.</p> : null}
        </>
      )}
    </div>
  );
}
