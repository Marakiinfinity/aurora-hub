// The Showcase (/showcase, #146): what is coming in the next release and
// what each release brought, in words a user reads, in the sections of the
// Viewer's own release notes. Every merged PR has an entry: an auto one,
// from its title and its description's "What it is for", until a community
// manager or a planner edits it, or folds several into one (a project of
// several PRs). Internal PRs are left out (src/widgets/showcase.ts).
// Everyone else reads the entries. Each release copies as a Markdown
// changelog, its authors credited. An auto entry the Hub drafted shorter
// words for (src/showcase/drafter.ts) shows them to the editors, marked
// Drafted, to accept or edit, or to redraft with a hint ("shorter",
// "mention the keybind"); the readers see them once accepted. An editor
// plans a release in one call (src/showcase/plan.ts): a headline, its
// highlights and an order everyone sees once accepted, and the entries that
// are one feature, each folded from here as by hand. A planner, a dev or a
// maintainer highlights an entry of the next release or a roadmap item for
// the community managers by hand ("Manually highlighted", in the issue and
// PR pages' green): first in their To do, until its release is out. Titles
// only, a reader's choice kept in this browser, leaves the blurbs out, on
// the page and in the copy, as the Viewer's release notes on GitHub read.

import {
  IconBrandGithub,
  IconBulb,
  IconCheck,
  IconChecklist,
  IconChecks,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconEyeOff,
  IconHammer,
  IconLock,
  IconMapRoute,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconStack2,
  IconStar,
  IconStarFilled,
  IconTag,
  IconTrash,
  IconWand,
  IconX,
} from '@tabler/icons-react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { MAX_HIGHLIGHT_NOTE } from '../../src/domain/priorities';
import {
  autoTitle,
  BLURB_MAX,
  type CommunityHighlight,
  HEADLINE_MAX,
  HINT_MAX,
  isInternal,
  KIND_TITLES,
  KINDS,
  type Kind,
  type LeftOutPr,
  type RoadmapItem,
  roadmapMarkdown,
  type ShowcaseEntry,
  type ShowcaseGroup,
  type ShowcaseModel,
  showcaseMarkdown,
  suggestedKind,
  TITLE_MAX,
  type TodoItem,
  type WorksItem,
  worksMarkdown,
} from '../../src/widgets/showcase';
import { ConfirmLine } from './ConfirmLine';
import { type Failed, FailedAt, FailedLine } from './FailedLine';
import { UNDO_SECONDS } from './highlighted';
import { useProfiles } from './names';
import { api, put } from './Priorities';
import { useOpenPr } from './PrPanel';
import { plural } from './Pulse';
import { follow, prPath } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { BuildsModel, ReleasePr } from './types';
import { UndoLine } from './UndoLine';
import { useFormFocus } from './useFormFocus';
import { Tag as RowTag, WorkRow } from './WorkRow';
import { Pending, useWidget } from './widgets';

/** The releases read first: the sidebar's To do count reads as many (src/http/pages.ts `SHOWCASE_FIRST`). */
const FIRST = 10;
const MORE = 10;
const MAX = 200;

/** A section's name on the page and in its pickers: words only. The copied changelog keeps the Viewer's emoji. */
const sectionName = (k: Kind) => KIND_TITLES[k].replace(/^[^\p{L}\p{N}]+\s*/u, '');

/** An entry and the key it is picked and edited by: a written one's id, an auto one's PR. */
const keyOf = (e: ShowcaseEntry) => (e.id !== null ? `entry-${e.id}` : `pr-${e.prs[0]?.number}`);

/** An entry being written: an auto one edited, a written one changed, or several folded together. */
interface Draft {
  /** The entry it changes; null for a new one (an auto entry saved, or a fold). */
  id: number | null;
  /** The entry it was opened from, where the form shows; null for a fold, shown on top. */
  at: string | null;
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  prs: ReleasePr[];
  /** Its PRs of a release older than the page read: kept, as the form can't show them. */
  olderPrs: number[];
  /** The written entries it folds together, deleted as it is saved. */
  replaces: number[];
  /** A fold's entries, by their titles: the form says what it folds. */
  folding?: string[];
}

/** A write, and where it was asked: a failure is said there (./FailedLine.tsx). */
type Run = (call: () => Promise<unknown>, at?: string) => Promise<boolean>;

const TITLES_ONLY_KEY = 'hub-showcase-titles-only';

/** Whether this browser reads the Showcase titles only: kept across visits. */
function useTitlesOnly(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(TITLES_ONLY_KEY) === '1';
    } catch {
      return false;
    }
  });
  const keep = (next: boolean) => {
    setOn(next);
    try {
      if (next) localStorage.setItem(TITLES_ONLY_KEY, '1');
      else localStorage.removeItem(TITLES_ONLY_KEY);
    } catch {
      // storage blocked: kept until the page closes
    }
  };
  return [on, keep];
}

export function ShowcasePage() {
  useEffect(() => {
    setPageTitle('Showcase');
    return () => setPageTitle(null);
  }, []);
  const [count, setCount] = useState(FIRST);
  // A merge or a release asks again, as Releases does.
  const { data: builds } = useWidget<BuildsModel>('builds');
  const qc = useQueryClient();
  const { data, error, isFetching } = useQuery({
    queryKey: ['showcase', count, builds?.stable?.tag, builds?.landed?.length, builds?.landed?.[0]?.number],
    queryFn: () => api<ShowcaseModel>(`/api/showcase?count=${count}`),
    placeholderData: keepPreviousData,
  });
  const [failed, setFailed] = useState<Failed>(null);
  const [titlesOnly, setTitlesOnly] = useTitlesOnly();
  const change = useMutation({
    mutationFn: ({ call }: { call: () => Promise<unknown>; at: string }) => call(),
    onSuccess: () => setFailed(null),
    onError: (e, { at }) => setFailed({ at, text: (e as Error).message }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['showcase'] }),
  });
  const run: Run = (call, at = 'page') =>
    change.mutateAsync({ call, at }).then(
      () => true,
      () => false,
    );
  if (!data)
    return (
      <main className="page">
        <Pending error={error} />
      </main>
    );
  const latest = data.releases[0];
  return (
    <main className="page releases showcase">
      <p className="page-lead">
        What is coming in the next release and what each one brought, in words a user reads.
        {data.canEdit ? ' Each merged PR starts as an auto entry: edit it, or fold several into one.' : ''}
      </p>
      <fieldset className="segmented small showcase-view" aria-label="What each entry shows">
        {([false, true] as const).map((v) => (
          <label key={String(v)} className={titlesOnly === v ? 'active' : ''}>
            <input type="radio" name="showcase-view" checked={titlesOnly === v} onChange={() => setTitlesOnly(v)} />
            {v ? 'Titles only' : 'With blurbs'}
          </label>
        ))}
      </fieldset>
      <FailedAt.Provider value={failed}>
        <FailedLine at="page" />
        {data.canEdit ? <Todo items={data.todo} run={run} busy={change.isPending} /> : null}
        <Picked
          what="roadmap"
          items={data.roadmap}
          canEdit={data.canEdit}
          canHighlight={data.canHighlight}
          titlesOnly={titlesOnly}
          run={run}
          busy={change.isPending}
        />
        <Picked
          what="works"
          items={data.inTheWorks}
          canEdit={data.canEdit}
          canHighlight={false}
          titlesOnly={titlesOnly}
          run={run}
          busy={change.isPending}
        />
        <Group
          g={data.next}
          canEdit={data.canEdit}
          canHighlight={data.canHighlight}
          drafting={data.drafting}
          count={count}
          run={run}
          busy={change.isPending}
          titlesOnly={titlesOnly}
          heading={<h2>Coming in the next release</h2>}
          when={
            latest ? (
              <span className="muted release-when">
                since {latest.tag}, <Since at={latest.publishedAt as string} />
              </span>
            ) : null
          }
          startOpen
        />
        {data.releases.map((g) => (
          <Group
            key={g.tag}
            g={g}
            canEdit={data.canEdit}
            drafting={data.drafting}
            count={count}
            run={run}
            busy={change.isPending}
            titlesOnly={titlesOnly}
            when={
              <time
                className="muted release-when"
                dateTime={g.publishedAt ?? undefined}
                title={new Date(g.publishedAt as string).toLocaleString()}
              >
                released {releasedOn(g.publishedAt as string)}
              </time>
            }
          />
        ))}
        {data.older && count < MAX ? (
          <button
            type="button"
            className="button more"
            disabled={isFetching}
            onClick={() => setCount((n) => Math.min(n + MORE, MAX))}
          >
            {isFetching ? 'Reading…' : `Show older (${plural(data.older, 'release')} more)`}
          </button>
        ) : null}
      </FailedAt.Provider>
    </main>
  );
}

/** An entry opened to write: its drafted words when it has some, else its own. */
const draftOf = (e: ShowcaseEntry): Draft => ({
  id: e.id,
  at: keyOf(e),
  kind: e.kind,
  title: e.draft?.title ?? e.title,
  blurb: e.draft?.blurb ?? e.blurb,
  held: e.held,
  prs: e.prs,
  olderPrs: e.olderPrs,
  replaces: [],
});

/** POST /api/showcase/entries/accept's answer (src/http/showcase.ts). */
interface AcceptAnswer {
  accepted: { prs: number[]; id: number }[];
  refused: { prs: number[]; error: string }[];
}

const payload = (d: Draft) => ({
  kind: d.kind,
  title: d.title,
  blurb: d.blurb,
  held: d.held,
  prs: [...d.prs.map((p) => p.number), ...d.olderPrs],
  replaces: d.replaces,
});

/**
 * Several entries folded into one: its words start from the first written
 * one picked (else the first picked), its kind from them all, its PRs all
 * theirs.
 */
function foldOf(picked: ShowcaseEntry[]): Draft {
  const base = picked.find((e) => !e.auto) ?? (picked[0] as ShowcaseEntry);
  const prs = picked.flatMap((e) => e.prs).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  const kinds = new Set(picked.map((e) => e.kind));
  return {
    id: null,
    at: null,
    kind: KINDS.find((k) => kinds.has(k)) ?? suggestedKind(prs.map((p) => p.title)),
    title: base.title,
    blurb: base.blurb,
    held: picked.some((e) => e.held),
    prs,
    olderPrs: picked.flatMap((e) => e.olderPrs),
    replaces: picked.flatMap((e) => (e.id !== null ? [e.id] : [])),
    folding: picked.map((e) => e.draft?.title ?? e.title),
  };
}

/** A release, or the next one: its entries, and for an editor what is left out. */
/** Brings what a to-do line names into view, and focus to it, so the keyboard carries on from there. */
function jumpTo(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.focus({ preventScroll: true });
}

const TODO_TEXT: Record<TodoItem['kind'], string> = {
  highlight: 'Manually highlighted',
  draft: 'Drafted, to accept or edit',
  words: 'No words yet: a user reads only its title',
  roadmap: '',
  works: 'In the works, its PR closed unmerged: take it out, or keep it',
  plan: '',
};

/**
 * The editors' to-do, on top of their home (src/widgets/showcase.ts
 * `showcaseTodo`): each line jumps to what it names, where its buttons are;
 * a highlight's line has Written, for the one who wrote about it.
 */
function Todo({ items, run, busy }: { items: TodoItem[]; run: Run; busy: boolean }) {
  const { nameOf } = useProfiles();
  if (!items.length)
    return (
      <p className="showcase-todo-done muted">
        <IconCheck size={14} aria-hidden /> Nothing waits on you: the next release reads in words, the roadmap is
        settled.
      </p>
    );
  const line = (t: TodoItem): { key: string; to: string; title: string; why: string } => {
    switch (t.kind) {
      case 'highlight':
        return {
          key: `highlight-${t.number}`,
          to: `showcase-${t.anchor}`,
          title: `${t.title} (#${t.number})`,
          why: `${TODO_TEXT.highlight} by ${nameOf(t.setBy)}${t.note ? `: “${t.note}”` : ', to write about'}`,
        };
      case 'draft':
      case 'words':
        return {
          key: `${t.kind}-${t.pr}`,
          to: `showcase-pr-${t.pr}`,
          title: `${t.title} (#${t.pr})`,
          why: TODO_TEXT[t.kind],
        };
      case 'roadmap':
        return {
          key: `roadmap-${t.issue}`,
          to: `showcase-roadmap-${t.issue}`,
          title: `${t.title} (#${t.issue})`,
          why:
            t.status === 'dropped'
              ? 'On the roadmap, its issue closed with no merge: take it off, or keep it'
              : 'On the roadmap, shipped under another item’s entry: take it off, or keep it',
        };
      case 'works':
        return {
          key: `works-${t.pr}`,
          to: `showcase-works-${t.pr}`,
          title: `${t.title} (#${t.pr})`,
          why: TODO_TEXT.works,
        };
      case 'plan':
        return {
          key: 'plan',
          to: 'showcase-next',
          title: 'The next release',
          why: `${plural(t.entries, 'entry', 'entries')} and no plan in use: plan it`,
        };
    }
  };
  return (
    <section className="card page-section release showcase-todo" aria-labelledby="showcase-todo-title">
      <header className="card-head">
        <h2 className="showcase-roadmap-title" id="showcase-todo-title">
          <IconChecklist size={16} className="muted" aria-hidden /> To do
        </h2>
        <span className="muted release-when">what waits on you before the next release</span>
        <span className="count">{plural(items.length, 'item')}</span>
      </header>
      <div className="card-body showcase-body">
        <ul className="showcase-todo-list">
          {items.map((t) => {
            const l = line(t);
            return (
              <li key={l.key} className={`showcase-todo-item showcase-todo-${t.kind}`}>
                {t.kind === 'highlight' ? (
                  <IconStarFilled size={14} className="showcase-todo-star" aria-hidden />
                ) : null}
                <a
                  href={`#${l.to}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    jumpTo(l.to);
                  }}
                >
                  {l.title}
                </a>
                <span className="muted">{l.why}</span>
                {t.kind === 'highlight' ? (
                  <button
                    type="button"
                    className="button showcase-todo-written"
                    title="Written about: out of the To do, still highlighted until its release is out"
                    disabled={busy}
                    onClick={() => void run(() => put(`/api/showcase/highlights/${t.number}/written`, {}), 'todo')}
                  >
                    <IconCheck size={14} aria-hidden /> Written
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
        <FailedLine at="todo" />
      </div>
    </section>
  );
}

function Group({
  g,
  canEdit,
  canHighlight = false,
  drafting,
  count,
  run,
  busy,
  titlesOnly,
  heading,
  when,
  startOpen = false,
}: {
  g: ShowcaseGroup;
  canEdit: boolean;
  /** Whether the reader highlights its entries for the community managers (a planner, a dev or a maintainer): the next release's. */
  canHighlight?: boolean;
  drafting: boolean;
  /** The releases the page read: a plan is asked of the same. */
  count: number;
  run: Run;
  busy: boolean;
  titlesOnly: boolean;
  heading?: React.ReactNode;
  when: React.ReactNode;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const qc = useQueryClient();
  // Its writes, said here when they fail.
  const at = g.tag ?? 'next';
  const here: Run = (call) => run(call, at);
  // Asking first, in place: Accept all, or an entry's Delete.
  const [asking, setAsking] = useState<{ accept: true } | { delete: ShowcaseEntry } | null>(null);
  // An auto entry just hidden, with Undo for a few seconds.
  const [hidden, setHidden] = useState<ShowcaseEntry | null>(null);
  const [opened, setDraft] = useState<Draft | null>(null);
  const [ticked, setPicked] = useState<string[]>([]);
  // Another editor's change can take an entry away (deleted, written, folded): its form and its tick go with it.
  const live = new Set(g.entries.map(keyOf));
  const draft = opened && (opened.at === null || live.has(opened.at)) ? opened : null;
  const picked = ticked.filter((k) => live.has(k));
  const body = useId();
  const title = g.tag && g.name && g.name !== g.tag && !g.name.endsWith(g.tag) ? `${g.tag} · ${g.name}` : g.tag;
  const auto = g.entries.filter((e) => e.auto).length;
  const drafted = g.entries.filter((e) => e.draft).length;
  const save = async (d: Draft) => {
    const call =
      d.id === null
        ? () => api('/api/showcase/entries', { method: 'POST', body: JSON.stringify(payload(d)) })
        : () => api(`/api/showcase/entries/${d.id}`, { method: 'PATCH', body: JSON.stringify(payload(d)) });
    if (await here(call)) {
      setDraft(null);
      setPicked([]);
    }
  };
  const form = (d: Draft) => (
    <EntryForm key={d.at ?? 'fold'} draft={d} onCancel={() => setDraft(null)} onSave={save} busy={busy} />
  );
  const pickedEntries = g.entries.filter((e) => picked.includes(keyOf(e)));
  // The drafts ticked, else all the release's: the editor read them on the page.
  const toAccept = (picked.length ? pickedEntries : g.entries).filter((e) => e.draft);
  const acceptDrafts = async () => {
    setAsking(null);
    const keys = new Set(toAccept.map(keyOf));
    // Its own write, as one Accept is: a form open meanwhile stays, with what was typed in it.
    setPicked((p) => p.filter((k) => !keys.has(k)));
    await here(async () => {
      const r = await api<AcceptAnswer>('/api/showcase/entries/accept', {
        method: 'POST',
        body: JSON.stringify({ entries: toAccept.map((e) => payload(draftOf(e))) }),
      });
      if (r.refused.length)
        throw new Error(
          `${plural(r.accepted.length, 'draft', 'drafts')} accepted; not ${r.refused.map((x) => `${x.prs.map((n) => `#${n}`).join(', ')} (${x.error})`).join('; ')}`,
        );
    });
  };
  return (
    <section
      className={`card page-section release${open ? '' : ' folded'}`}
      id={g.tag ? `showcase-${g.tag}` : 'showcase-next'}
      tabIndex={-1}
    >
      <header className="card-head">
        {heading ?? (
          <h2>
            <button
              type="button"
              className="release-toggle"
              aria-expanded={open}
              aria-controls={open ? body : undefined}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
              <IconTag size={16} className="tone-teal" aria-hidden />
              {title}
            </button>
          </h2>
        )}
        {when}
        <span className="count">
          {plural(g.entries.length, 'entry', 'entries')}
          {canEdit && auto ? ` · ${auto} auto` : ''}
          {canEdit && drafted ? ` · ${plural(drafted, 'draft', 'drafts')} to accept` : ''}
        </span>
        <CopyMarkdown g={g} titlesOnly={titlesOnly} />
        {g.url ? (
          <a className="icon-button" href={g.url} target="_blank" rel="noreferrer" title={`${g.tag} on GitHub`}>
            <IconBrandGithub size={16} />
          </a>
        ) : null}
      </header>
      {open ? (
        <div className="card-body showcase-body" id={body}>
          <FailedLine at={at} />
          {g.headline ? <p className="showcase-headline">{g.headline}</p> : null}
          {canEdit && (drafting || g.plan) ? (
            <PlanPanel
              g={g}
              drafting={drafting}
              count={count}
              folding={!!draft}
              onFold={(of, title, blurb) => setDraft({ ...foldOf(of), title, blurb })}
            />
          ) : null}
          {/* Ticking an entry meanwhile turns the button into Accept N: the question no longer holds. */}
          {asking && 'accept' in asking && !picked.length && toAccept.length ? (
            <ConfirmLine
              text={`Accept all ${plural(toAccept.length, 'draft', 'drafts')} of this release? Readers see their words.`}
              yes="Accept all"
              busy={busy}
              returnTo={`showcase-accept-${at}`}
              onYes={() => void acceptDrafts()}
              onNo={() => setAsking(null)}
            />
          ) : canEdit && g.entries.length > 1 ? (
            <div className="showcase-fold-bar">
              <span className="muted">
                {picked.length
                  ? `${plural(picked.length, 'entry', 'entries')} picked`
                  : drafted
                    ? 'Tick entries to fold them into one, or to accept their drafts'
                    : 'Tick entries to fold them into one'}
              </span>
              <span className="showcase-fold-actions">
                {drafted ? (
                  <button
                    type="button"
                    className="button"
                    id={`showcase-accept-${at}`}
                    title="Accept the drafted words of the entries ticked, else of all this release's: readers see them"
                    // A form open (an entry's or a fold's) would lose what was typed in it, as Fold together's would.
                    disabled={!toAccept.length || busy || !!draft}
                    // Every draft of the release asks first; the ones ticked were read one by one.
                    onClick={() => (picked.length ? void acceptDrafts() : setAsking({ accept: true }))}
                  >
                    <IconChecks size={14} aria-hidden />{' '}
                    {picked.length
                      ? `Accept ${plural(toAccept.length, 'draft', 'drafts')}`
                      : `Accept all ${plural(toAccept.length, 'draft', 'drafts')}…`}
                  </button>
                ) : null}
                {/* One primary at a time: an open form's submit. Opening one is a plain button. */}
                <button
                  type="button"
                  className="button"
                  disabled={pickedEntries.length < 2 || !!draft}
                  onClick={() => setDraft(foldOf(pickedEntries))}
                >
                  <IconStack2 size={14} aria-hidden /> Fold together
                </button>
              </span>
            </div>
          ) : null}
          {hidden ? (
            <UndoLine
              // A second entry hidden gets its own 8 seconds, not what is left of the first's.
              key={hidden.prs[0]?.number}
              text={`Hidden: “${hidden.draft?.title ?? hidden.title}”, now under Left out.`}
              busy={busy}
              onUndo={() => {
                const pr = hidden.prs[0];
                setHidden(null);
                // An internal PR is an entry only once shown: back to shown, or it would land in Left out.
                void here(() =>
                  put(`/api/showcase/prs/${pr?.number}`, { mark: pr && isInternal(pr.title) ? 'shown' : null }),
                );
              }}
              onGone={() => setHidden(null)}
            />
          ) : null}
          {draft && draft.at === null ? form(draft) : null}
          <Entries
            entries={g.entries}
            canEdit={canEdit}
            // Ticking folds or accepts several: only where there are several.
            canPick={canEdit && g.entries.length > 1}
            canHighlight={canHighlight}
            run={here}
            asking={
              asking && 'delete' in asking
                ? {
                    key: keyOf(asking.delete),
                    node: (
                      <ConfirmLine
                        text={`Delete “${asking.delete.title}”? ${
                          asking.delete.prs.length > 1
                            ? 'Its PRs get their auto entries back.'
                            : 'Its PR gets its auto entry back.'
                        }`}
                        yes="Delete"
                        busy={busy}
                        onNo={() => setAsking(null)}
                        onYes={() => {
                          const e = asking.delete;
                          setAsking(null);
                          setPicked((p) => p.filter((k) => k !== keyOf(e)));
                          void here(() => api(`/api/showcase/entries/${e.id}`, { method: 'DELETE' }));
                        }}
                      />
                    ),
                  }
                : null
            }
            titlesOnly={titlesOnly}
            picked={picked}
            onPick={(k, on) => setPicked((p) => (on ? [...p, k] : p.filter((x) => x !== k)))}
            editing={draft?.at ?? null}
            editor={draft && draft.at !== null ? form(draft) : null}
            onEdit={(e) => setDraft(draftOf(e))}
            onAccept={(e) => {
              // Its own write: another entry's form open meanwhile stays, with what was typed in it.
              setPicked((p) => p.filter((k) => k !== keyOf(e)));
              void here(() =>
                api('/api/showcase/entries', { method: 'POST', body: JSON.stringify(payload(draftOf(e))) }),
              );
            }}
            busy={busy}
            drafting={drafting}
            onRedraft={async (e, hint) => {
              // Its own wait, up to half a minute: the other entries' buttons stay free meanwhile.
              await api(`/api/showcase/drafts/${e.prs[0]?.number}`, { method: 'POST', body: JSON.stringify({ hint }) });
              await qc.invalidateQueries({ queryKey: ['showcase'] });
            }}
            onHide={(e) => {
              setPicked((p) => p.filter((k) => k !== keyOf(e)));
              // Undone in a click: no asking first (docs/design.md).
              void here(() => put(`/api/showcase/prs/${e.prs[0]?.number}`, { mark: 'hidden' })).then((ok) => {
                if (ok) setHidden(e);
              });
            }}
            onDelete={(e) => setAsking({ delete: e })}
          />
          {canEdit && g.leftOut.length ? (
            <LeftOut
              prs={g.leftOut}
              onShow={(p) =>
                void here(() => put(`/api/showcase/prs/${p.number}`, { mark: p.why === 'hidden' ? null : 'shown' }))
              }
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function CopyMarkdown({ g, titlesOnly }: { g: ShowcaseGroup; titlesOnly: boolean }) {
  if (!g.entries.length) return null;
  return (
    <CopyText
      text={() => showcaseMarkdown(g, { titlesOnly })}
      title={
        titlesOnly
          ? 'Copy its entries’ titles as a Markdown changelog, ready to post'
          : 'Copy its entries as a Markdown changelog, ready to post'
      }
    />
  );
}

/** Copy as Markdown: what `text` gives, ready to post. */
function CopyText({ text, title }: { text: () => string; title: string }) {
  const [said, setSaid] = useState<'Copied' | "Couldn't copy" | null>(null);
  return (
    <button
      type="button"
      className={`button showcase-copy${said === "Couldn't copy" ? ' tone-danger' : ''}`}
      // A refused clipboard (a browser setting, a page not in focus) says so, rather than nothing.
      title={
        said === "Couldn't copy" ? 'The browser refused the clipboard: try again, or allow it for this site' : title
      }
      aria-label={said ?? 'Copy as Markdown'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          setSaid('Copied');
        } catch {
          setSaid("Couldn't copy");
        }
        setTimeout(() => setSaid(null), 3000);
      }}
    >
      <IconCopy size={14} aria-hidden /> <span role="status">{said ?? 'Copy as Markdown'}</span>
    </button>
  );
}

function Entries({
  entries,
  canEdit,
  canPick,
  canHighlight,
  run,
  asking,
  titlesOnly,
  picked,
  onPick,
  editing,
  editor,
  onEdit,
  onAccept,
  onHide,
  onDelete,
  busy,
  drafting,
  onRedraft,
}: {
  entries: ShowcaseEntry[];
  canEdit: boolean;
  canPick: boolean;
  canHighlight: boolean;
  run: Run;
  /** An entry's question, asked under it (its Delete). */
  asking: { key: string; node: React.ReactNode } | null;
  titlesOnly: boolean;
  picked: string[];
  onPick: (key: string, on: boolean) => void;
  editing: string | null;
  editor: React.ReactNode;
  onEdit: (e: ShowcaseEntry) => void;
  onAccept: (e: ShowcaseEntry) => void;
  busy: boolean;
  drafting: boolean;
  /** Drafts an auto entry again with a hint; throws, saying why, when it couldn't. */
  onRedraft: (e: ShowcaseEntry, hint: string) => Promise<void>;
  onHide: (e: ShowcaseEntry) => void;
  onDelete: (e: ShowcaseEntry) => void;
}) {
  // The auto entry whose hint is being written: one at a time.
  const [hinting, setHinting] = useState<string | null>(null);
  // The entry being highlighted, or changing the note of: one at a time.
  const [highlighting, setHighlighting] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Record<string, CommunityHighlight>>({});
  const setBy = useSetBy();
  if (!entries.length) return <p className="empty">Nothing merged to tell of yet.</p>;
  return (
    <>
      {KINDS.map((kind) => {
        const of = entries.filter((e) => e.kind === kind);
        if (!of.length) return null;
        return (
          <section key={kind} className="showcase-kind" aria-label={sectionName(kind)}>
            <h3 className={`showcase-kind-title kind-${kind}`}>{sectionName(kind)}</h3>
            <ul className="showcase-entries">
              {of.map((e) => {
                const key = keyOf(e);
                if (key === editing) return <li key={key}>{editor}</li>;
                // An editor reads the drafted words; the readers, the PR's own until they are accepted.
                const title = e.draft?.title ?? e.title;
                const blurb = e.draft?.blurb ?? e.blurb;
                const hl = communityParts({
                  h: e.forCommunity,
                  n: e.roadmap ?? e.prs[0]?.number ?? 0,
                  canHighlight,
                  canEdit,
                  editing: highlighting === key,
                  onEditing: (on) => setHighlighting(on ? key : null),
                  removed: removed[key] ?? null,
                  onRemoved: (h) => setRemoved(({ [key]: _, ...rest }) => (h ? { ...rest, [key]: h } : rest)),
                  run,
                  busy,
                  setBy,
                });
                return (
                  <li
                    key={key}
                    id={`showcase-${key}`}
                    tabIndex={-1}
                    className={`showcase-entry${e.auto ? ' auto' : ''}${e.draft ? ' drafted' : ''}${hl.lit}`}
                  >
                    <div className="showcase-entry-head">
                      {canPick ? (
                        <input
                          type="checkbox"
                          checked={picked.includes(key)}
                          onChange={(ev) => onPick(key, ev.target.checked)}
                          aria-label={`Pick “${title}”`}
                        />
                      ) : null}
                      <span className="showcase-entry-prs">
                        {e.prs.map((p) => (
                          <PrLink key={p.number} p={p} />
                        ))}
                      </span>
                      <b className="showcase-entry-title">{title}</b>
                      {e.roadmap !== null ? (
                        // Where an entry came from is a fact: muted tags, colour kept for state (docs/design.md).
                        <span
                          className="tag tone-muted"
                          title={`On the roadmap as #${e.roadmap} until it shipped: its words`}
                        >
                          <IconMapRoute size={12} aria-hidden /> From the roadmap
                        </span>
                      ) : e.works !== null ? (
                        <span className="tag tone-muted" title="In the works until it merged: its words">
                          <IconHammer size={12} aria-hidden /> Was in the works
                        </span>
                      ) : e.draft ? (
                        <span
                          className="tag tone-muted"
                          title="Drafted from its PR: readers see its own words until you accept it"
                        >
                          Drafted
                        </span>
                      ) : canEdit && e.auto ? (
                        <span
                          className="tag tone-muted"
                          title="Made from its PR's title and its “What it is for”: edit it to write it in your words"
                        >
                          Auto
                        </span>
                      ) : null}
                      {e.highlight ? (
                        <span className="tag tone-muted" title="One of this release's highlights">
                          <IconStarFilled size={12} aria-hidden /> Highlight
                        </span>
                      ) : null}
                      <IdeaTag idea={e.idea} />
                      {e.held ? (
                        <span className="tag tone-muted" title="Readers see it once its release is out">
                          <IconLock size={12} aria-hidden /> Held until released
                        </span>
                      ) : null}
                      {hl.tag}
                      {!canEdit && hl.star ? <span className="showcase-entry-actions">{hl.star}</span> : null}
                      {canEdit ? (
                        <span className="showcase-entry-actions">
                          {hl.star}
                          {e.draft ? (
                            <button
                              type="button"
                              className="button showcase-accept"
                              title="Accept the drafted words: readers see them"
                              disabled={busy}
                              onClick={() => onAccept(e)}
                            >
                              <IconCheck size={14} aria-hidden /> Accept
                            </button>
                          ) : null}
                          {drafting && e.auto && e.roadmap === null && e.works === null ? (
                            <button
                              type="button"
                              className="icon-button"
                              title="Redraft, with a hint"
                              aria-label="Redraft with a hint"
                              aria-expanded={hinting === key}
                              aria-controls={hinting === key ? `hint-${key}` : undefined}
                              onClick={() => setHinting(hinting === key ? null : key)}
                            >
                              <IconRefresh size={14} aria-hidden />
                            </button>
                          ) : null}
                          <button type="button" className="icon-button" title="Edit" onClick={() => onEdit(e)}>
                            <IconPencil size={14} aria-label="Edit" />
                          </button>
                          {e.roadmap !== null ? null : e.auto ? (
                            <button
                              type="button"
                              className="icon-button"
                              title="Hide: a user wouldn't notice it"
                              onClick={() => onHide(e)}
                            >
                              <IconEyeOff size={14} aria-label="Hide" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="icon-button"
                              title="Delete: its PRs get their auto entries back"
                              onClick={() => onDelete(e)}
                            >
                              <IconTrash size={14} aria-label="Delete" />
                            </button>
                          )}
                        </span>
                      ) : null}
                    </div>
                    {asking?.key === key ? asking.node : null}
                    {hl.edit}
                    {blurb && !titlesOnly ? <p className="showcase-blurb">{blurb}</p> : null}
                    {hl.note}
                    {e.draft ? (
                      <p className="showcase-draft-of muted">
                        Readers see “{e.title}” until you accept it.
                        {e.draft.by ? ` Redrafted by ${e.draft.by}${e.draft.hint ? `: “${e.draft.hint}”` : ''}.` : ''}
                      </p>
                    ) : null}
                    {hinting === key ? (
                      <HintForm
                        id={`hint-${key}`}
                        onCancel={() => setHinting(null)}
                        onRedraft={async (hint) => {
                          await onRedraft(e, hint);
                          setHinting(null);
                        }}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/** What a manual highlight reads as: picked by hand, unlike a plan's Highlight, which Claude suggests. */
const MANUAL = 'Manually highlighted';

/** Who set a highlight, as the page says it: you, or their name. */
function useSetBy() {
  const { nameOf } = useProfiles();
  const { data: me } = useQuery<{ login: string }>({ queryKey: ['me'], enabled: false });
  return (login: string) => (me && login.toLowerCase() === me.login.toLowerCase() ? 'you' : nameOf(login));
}

const shortDay = (at: string) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** A release's day as the Releases page writes it ("13 Nov", the year when not this one), without its hour. */
function releasedOn(at: string) {
  const d = new Date(at);
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** An entry's or a roadmap item's highlight state, for the parts below: its card owns it. */
interface CommunityState {
  h: CommunityHighlight | null;
  /** The number a new highlight is kept by: the entry's roadmap issue or newest PR, the item's issue. */
  n: number;
  canHighlight: boolean;
  /** An editor: marks it written, or not. */
  canEdit: boolean;
  editing: boolean;
  onEditing: (on: boolean) => void;
  /** Just removed: Undo offered for a few seconds. */
  removed: CommunityHighlight | null;
  onRemoved: (h: CommunityHighlight | null) => void;
  run: Run;
  busy: boolean;
  setBy: (login: string) => string;
}

/**
 * A highlight for the community managers, a planner's, a dev's or a
 * maintainer's (docs/showcase.md, "Manually highlighted"), worked into its card rather than a box of its
 * own: the card's edge and a wash in the issue and PR pages' green, the star
 * among the card's buttons (filled: remove it), a green tag beside the title
 * where a plan's violet Highlight would be, and its note under the
 * description, with whether an editor wrote about it. The parts, each put in
 * its place by the card.
 */
function communityParts(c: CommunityState) {
  const { h, canHighlight } = c;
  const set = (number: number, note: string) => c.run(() => put(`/api/showcase/highlights/${number}`, { note }));
  const remove = async (was: CommunityHighlight) => {
    if (await c.run(() => api(`/api/showcase/highlights/${was.number}`, { method: 'DELETE' }))) c.onRemoved(was);
  };
  const markWritten = (number: number, on: boolean) =>
    c.run(() =>
      on
        ? put(`/api/showcase/highlights/${number}/written`, {})
        : api(`/api/showcase/highlights/${number}/written`, { method: 'DELETE' }),
    );
  const star = canHighlight ? (
    h ? (
      <button
        type="button"
        className="icon-button showcase-hl-star on"
        title="Remove the manual highlight"
        aria-label="Remove the manual highlight"
        aria-pressed="true"
        disabled={c.busy}
        onClick={() => void remove(h)}
      >
        <IconStarFilled size={14} aria-hidden />
      </button>
    ) : (
      <button
        type="button"
        className="icon-button showcase-hl-star"
        title="Highlight manually: for the community managers to write about"
        aria-label="Highlight manually"
        aria-expanded={c.editing}
        onClick={() => c.onEditing(!c.editing)}
      >
        <IconStar size={14} aria-hidden />
      </button>
    )
  ) : null;
  const tag = h ? (
    <span className="tag tone-hl" title="Picked by hand for the community managers to write about">
      <IconStarFilled size={12} aria-hidden /> {MANUAL}
    </span>
  ) : null;
  const words = h ? (
    canHighlight ? (
      <button
        type="button"
        className={`showcase-hl-note${h.note ? '' : ' empty'}`}
        aria-label={h.note ? 'Edit the note' : 'Add a note'}
        onClick={() => c.onEditing(true)}
      >
        {h.note ? `“${h.note}”` : 'Add a note'}
        <IconPencil size={12} className="showcase-hl-pencil" aria-hidden />
      </button>
    ) : (
      <span className={`showcase-hl-note${h.note ? '' : ' empty'}`}>
        {h.note ? `“${h.note}”` : 'Worth writing about'}
      </span>
    )
  ) : null;
  const meta = h ? (
    <span className="showcase-hl-meta">
      {c.setBy(h.setBy)} ·{' '}
      <time dateTime={h.setAt} title={new Date(h.setAt).toLocaleString()}>
        {shortDay(h.setAt)}
      </time>
    </span>
  ) : null;
  // Written about: said to everyone who sees the highlight; an editor marks it, or takes it back.
  const written = !h ? null : h.writtenBy && h.writtenAt ? (
    <span className="showcase-hl-written">
      <IconCheck size={12} className="showcase-hl-written-icon" aria-hidden /> Written by {c.setBy(h.writtenBy)} ·{' '}
      <time dateTime={h.writtenAt} title={new Date(h.writtenAt).toLocaleString()}>
        {shortDay(h.writtenAt)}
      </time>
      {c.canEdit ? (
        <button
          type="button"
          className="link-button"
          title="Back in the To do"
          disabled={c.busy}
          onClick={() => void markWritten(h.number, false)}
        >
          Not written
        </button>
      ) : null}
    </span>
  ) : c.canEdit ? (
    <button
      type="button"
      className="link-button showcase-hl-mark"
      title="Written about: out of the To do, still highlighted until its release is out"
      disabled={c.busy}
      onClick={() => void markWritten(h.number, true)}
    >
      Mark written
    </button>
  ) : null;
  // Under the title: the note being written, or Undo.
  const edit =
    c.editing && canHighlight ? (
      <CommunityEditor
        note={h?.note ?? ''}
        busy={c.busy}
        onCancel={() => c.onEditing(false)}
        onSave={async (note) => {
          if (await set(h?.number ?? c.n, note)) c.onEditing(false);
        }}
      />
    ) : c.removed && !h && canHighlight ? (
      <CommunityRemoved
        busy={c.busy}
        onUndo={() => {
          const was = c.removed as CommunityHighlight;
          void set(was.number, was.note).then((ok) => ok && c.onRemoved(null));
        }}
        onGone={() => c.onRemoved(null)}
      />
    ) : null;
  // Under the description: its note, who and when.
  const note =
    h && !(c.editing && canHighlight) ? (
      <p className="showcase-hl-line" title={MANUAL}>
        {words}
        {meta}
        {written}
      </p>
    ) : null;
  const lit = h ? ' lit-community' : '';
  return { star, tag, edit, note, lit };
}

/** Highlighting, or changing the note: one line under the title, Enter saves, Escape cancels. */
function CommunityEditor({
  note,
  busy,
  onCancel,
  onSave,
}: {
  note: string;
  busy: boolean;
  onCancel: () => void;
  onSave: (note: string) => void;
}) {
  const [text, setText] = useState(note);
  const self = useRef<HTMLFormElement>(null);
  useFormFocus(self);
  const canSave = !busy && text.length <= MAX_HIGHLIGHT_NOTE;
  return (
    <form
      ref={self}
      className="showcase-hl-edit"
      aria-label="Highlight manually"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (canSave) onSave(text);
      }}
    >
      <IconStarFilled size={14} className="showcase-hl-icon" aria-hidden />
      <input
        className="field"
        aria-label="Note"
        placeholder="For the community managers: what to write about (optional)"
        maxLength={MAX_HIGHLIGHT_NOTE}
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            onCancel();
          }
        }}
      />
      <button type="submit" className="button primary" disabled={!canSave}>
        Highlight
      </button>
      <button type="button" className="button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

/** Just removed: one line with Undo, for a few seconds. */
function CommunityRemoved({ busy, onUndo, onGone }: { busy: boolean; onUndo: () => void; onGone: () => void }) {
  const [left, setLeft] = useState(UNDO_SECONDS);
  useEffect(() => {
    const t = setInterval(() => setLeft((x) => x - 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) onGone();
  }, [left, onGone]);
  return (
    <p className="showcase-hl-line removed" role="status">
      <span className="muted">Manual highlight removed.</span>
      <button type="button" className="link-button" disabled={busy} onClick={onUndo}>
        Undo
      </button>
      <span className="showcase-hl-meta">{Math.max(0, left)} s</span>
    </p>
  );
}

function PrLink({ p, withTitle = false }: { p: ReleasePr; withTitle?: boolean }) {
  const open = useOpenPr()(p.number);
  const link = p.githubOnly
    ? { href: p.url, target: '_blank', rel: 'noreferrer' }
    : { href: prPath(p.number), onClick: open };
  return (
    <a className={withTitle ? 'pr-title' : 'showcase-pr'} {...link} title={p.title}>
      {withTitle ? p.title : `#${p.number}`}
    </a>
  );
}

function LeftOut({ prs, onShow }: { prs: LeftOutPr[]; onShow: (p: LeftOutPr) => void }) {
  return (
    <details className="showcase-leftout">
      <summary className="fold">
        Left out <span className="muted">{prs.length}</span>
      </summary>
      <p className="muted showcase-leftout-lead">
        Internal PRs (CI, tests, docs, tooling…) and the ones hidden: Show puts one back among the entries.
      </p>
      <ul className="rows">
        {prs.map((p) => (
          <WorkRow
            key={p.number}
            kind="pr"
            prState="merged"
            title={p.title}
            number={p.number}
            url={p.url}
            panel={!p.githubOnly}
            tags={[<RowTag key="why">{p.why === 'hidden' ? 'hidden' : 'internal'}</RowTag>]}
            end={
              <button type="button" className="button showcase-hide" onClick={() => onShow(p)}>
                Show
              </button>
            }
          />
        ))}
      </ul>
    </details>
  );
}

/** The entry a plan names by one of its PRs, as the release reads now. */
const entryOf = (g: ShowcaseGroup, n: number) => g.entries.find((e) => e.prs.some((p) => p.number === n));
const named = (g: ShowcaseGroup, ns: readonly number[]) =>
  ns.map((n) => entryOf(g, n)).filter((e): e is ShowcaseEntry => !!e);

/**
 * A release's plan, the editors': ask for one, then use it (its headline as
 * edited here, its highlights and order everyone's), fold what it says is
 * one feature, or dismiss it. Each call waits on its own: the page's other
 * buttons stay free.
 */
function PlanPanel({
  g,
  drafting,
  count,
  folding,
  onFold,
}: {
  g: ShowcaseGroup;
  drafting: boolean;
  count: number;
  folding: boolean;
  onFold: (entries: ShowcaseEntry[], title: string, blurb: string) => void;
}) {
  const qc = useQueryClient();
  const release = encodeURIComponent(g.planKey);
  const plan = g.plan;
  const suggestion = plan?.suggestion ?? null;
  // A suggestion asked since the plan in use was: to read and use. Once used, only its folds still to do stay.
  const fresh = !!suggestion && (!plan?.acceptedAt || (plan.suggestedAt ?? '').localeCompare(plan.acceptedAt) > 0);
  const [headline, setHeadline] = useState(suggestion?.headline ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // A new suggestion brings its headline.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new suggestion resets what was typed.
  useEffect(() => setHeadline(suggestion?.headline ?? ''), [plan?.suggestedAt]);
  const act = async (what: string, call: () => Promise<unknown>) => {
    setBusy(what);
    setFailed(null);
    try {
      await call();
      await qc.invalidateQueries({ queryKey: ['showcase'] });
    } catch (err) {
      setFailed((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const ask = () =>
    act('plan', () => api(`/api/showcase/plans/${release}?count=${count}`, { method: 'POST', body: '{}' }));
  // A fold still to do: its entries still apart.
  const folds = (suggestion?.folds ?? [])
    .map((f) => ({ ...f, of: [...new Set(named(g, f.entries))] }))
    .filter((f) => f.of.length >= 2);
  const foldsList = folds.length ? (
    <div>
      <span className="muted">One feature, in several entries</span>
      <ul className="showcase-plan-folds">
        {folds.map((f) => (
          <li key={f.entries.join('-')}>
            <b>{f.title}</b>
            <span className="muted"> from {f.of.map((e) => `“${e.draft?.title ?? e.title}”`).join(', ')}</span>
            <button
              type="button"
              className="button showcase-plan-small"
              disabled={folding}
              onClick={() => onFold(f.of, f.title, f.blurb)}
            >
              <IconStack2 size={14} aria-hidden /> Fold these
            </button>
          </li>
        ))}
      </ul>
    </div>
  ) : null;
  return (
    <section className="showcase-plan" aria-label="Release plan">
      {plan?.accepted ? (
        <p className="showcase-plan-in-use muted">
          Plan in use{plan.acceptedBy ? `, by ${plan.acceptedBy}` : ''}: its headline, highlights and order are
          everyone's.
          {plan.headlineHeld
            ? ' Its headline is kept from the readers: an entry it was planned with is held until released.'
            : ''}{' '}
          <button
            type="button"
            className="button showcase-plan-small"
            disabled={!!busy}
            onClick={() => act('drop', () => api(`/api/showcase/plans/${release}`, { method: 'DELETE' }))}
          >
            Stop using it
          </button>
        </p>
      ) : null}
      {drafting ? (
        <button type="button" className="button" disabled={!!busy} onClick={ask}>
          <IconWand size={14} aria-hidden />{' '}
          {busy === 'plan' ? 'Planning…' : suggestion || plan?.accepted ? 'Plan again' : 'Plan this release'}
        </button>
      ) : null}
      {fresh && suggestion ? (
        <div className="card showcase-plan-suggestion">
          <p className="muted">
            Suggested{plan?.suggestedBy ? `, asked by ${plan.suggestedBy}` : ''}: readers see nothing of it until it is
            used.
          </p>
          <label className="idea-field">
            <span>Headline</span>
            <input
              className="field"
              value={headline}
              maxLength={HEADLINE_MAX}
              onChange={(ev) => setHeadline(ev.target.value)}
            />
          </label>
          {suggestion.highlights.length ? (
            <div>
              <span className="muted">Highlights</span>
              <ol className="showcase-plan-list">
                {named(g, suggestion.highlights).map((e) => (
                  <li key={e.prs[0]?.number}>{e.draft?.title ?? e.title}</li>
                ))}
              </ol>
            </div>
          ) : null}
          <details>
            <summary className="fold muted">Order, what users notice most first</summary>
            <ol className="showcase-plan-list">
              {named(g, suggestion.order).map((e) => (
                <li key={e.prs[0]?.number}>{e.draft?.title ?? e.title}</li>
              ))}
            </ol>
          </details>
          {foldsList}
          <div className="idea-actions">
            <button
              type="button"
              className="button primary"
              disabled={!!busy || !headline.trim()}
              onClick={() =>
                act('use', () =>
                  api(`/api/showcase/plans/${release}/accepted`, {
                    method: 'PUT',
                    // The suggestion read here: another asked for meanwhile is refused, to be read first.
                    body: JSON.stringify({ headline, suggestedAt: plan?.suggestedAt }),
                  }),
                )
              }
            >
              Use this plan
            </button>
            <button
              type="button"
              className="button"
              disabled={!!busy}
              onClick={() =>
                act('dismiss', () => api(`/api/showcase/plans/${release}/suggestion`, { method: 'DELETE' }))
              }
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}
      {!fresh && foldsList ? (
        <div className="card showcase-plan-suggestion">
          {foldsList}
          <div className="idea-actions">
            <button
              type="button"
              className="button showcase-plan-small"
              disabled={!!busy}
              onClick={() =>
                act('dismiss', () => api(`/api/showcase/plans/${release}/suggestion`, { method: 'DELETE' }))
              }
            >
              Dismiss these folds
            </button>
          </div>
        </div>
      ) : null}
      {failed ? (
        <p className="tone-danger showcase-plan-failed" role="alert">
          {failed}
        </p>
      ) : null}
    </section>
  );
}

/**
 * A hint to draft an auto entry again with: sent, it waits for the new
 * draft (a few seconds), and says here why when there is none.
 */
function HintForm({
  id,
  onRedraft,
  onCancel,
}: {
  id: string;
  onRedraft: (hint: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [hint, setHint] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const self = useRef<HTMLFormElement>(null);
  useFormFocus(self);
  return (
    <form
      ref={self}
      id={id}
      className="showcase-hint"
      aria-label="Redraft with a hint"
      // Escape closes it, as it does the highlight's line.
      onKeyDown={(ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          onCancel();
        }
      }}
      onSubmit={async (ev) => {
        ev.preventDefault();
        setDrafting(true);
        setFailed(null);
        try {
          await onRedraft(hint);
        } catch (err) {
          setFailed((err as Error).message);
        } finally {
          setDrafting(false);
        }
      }}
    >
      <input
        className="field"
        aria-label="Hint"
        value={hint}
        maxLength={HINT_MAX}
        placeholder="A hint (optional): shorter, mention the keybind…"
        onChange={(ev) => setHint(ev.target.value)}
        // biome-ignore lint/a11y/noAutofocus: opened by the reader's own click, to type at once.
        autoFocus
      />
      <button className="button primary" type="submit" disabled={drafting}>
        {drafting ? 'Drafting…' : 'Redraft'}
      </button>
      <button className="button" type="button" onClick={onCancel} disabled={drafting}>
        Cancel
      </button>
      {failed ? (
        <p className="showcase-hint-failed tone-danger" role="alert">
          {failed}
        </p>
      ) : null}
    </form>
  );
}

function EntryForm({
  draft,
  onSave,
  onCancel,
  busy,
}: {
  draft: Draft;
  onSave: (d: Draft) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [d, setD] = useState(draft);
  const self = useRef<HTMLFormElement>(null);
  useFormFocus(self);
  const name = draft.at === null ? 'Fold into one entry' : draft.id === null ? 'Write the entry' : 'Edit the entry';
  return (
    <form
      ref={self}
      className="card idea-form showcase-form"
      aria-label={name}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(d);
      }}
    >
      {draft.folding ? (
        <p className="showcase-form-what">
          Fold {plural(draft.folding.length, 'entry', 'entries')} into one: {draft.folding.join(', ')}
        </p>
      ) : null}
      <div className="showcase-form-row">
        <label className="idea-field">
          <span>Section</span>
          <select className="field" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Kind })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {sectionName(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="idea-field showcase-form-title">
          <span>Title</span>
          <input
            className="field"
            value={d.title}
            maxLength={TITLE_MAX}
            required
            placeholder="What a user notices, in a line"
            onChange={(e) => setD({ ...d, title: e.target.value })}
          />
        </label>
      </div>
      <label className="idea-field">
        <span>Blurb</span>
        <textarea
          className="field"
          rows={3}
          value={d.blurb}
          maxLength={BLURB_MAX}
          placeholder="Why it matters to them, in a sentence or two (optional)"
          onChange={(e) => setD({ ...d, blurb: e.target.value })}
        />
      </label>
      <fieldset className="showcase-form-prs">
        <legend className="muted">Tells of</legend>
        {d.prs.map((p) => (
          <span key={p.number} className="chip" title={p.title}>
            #{p.number}
            {d.prs.length > 1 ? (
              <button
                type="button"
                className="chip-remove"
                aria-label={`Take #${p.number} out`}
                onClick={() => setD({ ...d, prs: d.prs.filter((x) => x.number !== p.number) })}
              >
                <IconX size={12} aria-hidden />
              </button>
            ) : null}
          </span>
        ))}
      </fieldset>
      <label className="showcase-held">
        <input type="checkbox" checked={d.held} onChange={(e) => setD({ ...d, held: e.target.checked })} />
        Held until released: readers see it here once its release is out (a security fix; Releases still lists its PRs)
      </label>
      <div className="idea-actions">
        <button className="button primary" type="submit" disabled={busy || !d.title.trim()}>
          Save
        </button>
        <button className="button" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type Tag = { label: string; tone: string; title: string } | null;

const DROPPED_TITLE = 'readers no longer see it. Take it off, or keep it while you decide.';

const STATUS_TAG: Record<RoadmapItem['status'], Tag> = {
  planned: null,
  'in-progress': { label: 'In progress', tone: 'tone-muted', title: 'Its issue is in progress on the board' },
  shared: {
    label: 'Shipped with another item',
    tone: 'tone-warn',
    title:
      'A PR naming its issue also names another item, whose entry took it: readers no longer see this one. Take it off, or edit that entry.',
  },
  dropped: {
    label: 'Closed without a merge',
    tone: 'tone-warn',
    title: `Its issue closed with no PR merged for it: ${DROPPED_TITLE}`,
  },
};

const WORKS_TAG: Record<WorksItem['status'], Tag> = {
  open: null,
  dropped: { label: 'Closed without a merge', tone: 'tone-warn', title: `Its PR closed unmerged: ${DROPPED_TITLE}` },
};

/** What each list of picked items says and where it writes: the roadmap's issues, In the works' PRs. */
const PICKED = {
  roadmap: {
    heading: 'On the roadmap',
    icon: IconMapRoute,
    when: 'planned, not promised',
    hint: 'Open issues you pick, in your words: each moves to its release once a PR for it merges.',
    add: 'Add an issue',
    empty: 'Nothing on it yet.',
    api: '/api/showcase/roadmap',
    anchor: 'roadmap',
    takeOff: 'Take it off the roadmap',
    copy: 'Copy the roadmap as Markdown, ready to post',
    markdown: (items: Item[], titlesOnly: boolean) => roadmapMarkdown(items as RoadmapItem[], { titlesOnly }),
    form: { number: 'Issue', add: 'Add an issue to the roadmap', edit: 'Edit the roadmap item' },
    lookUp: (n: number) => `/api/issues/${n}`,
  },
  works: {
    heading: 'In the works',
    icon: IconHammer,
    when: 'being built now',
    hint: 'Open PRs you pick, in your words: each becomes its entry in the next release once it merges.',
    add: 'Add a PR',
    empty: 'Nothing in the works yet.',
    api: '/api/showcase/works',
    anchor: 'works',
    takeOff: 'Take it out of In the works',
    copy: 'Copy In the works as Markdown, ready to post',
    markdown: (items: Item[], titlesOnly: boolean) => worksMarkdown(items as WorksItem[], { titlesOnly }),
    form: { number: 'PR', add: 'Add a PR to In the works', edit: 'Edit the In the works item' },
    lookUp: (n: number) => `/api/prs/${n}`,
  },
} as const;

type What = keyof typeof PICKED;
type Item = RoadmapItem | WorksItem;

/** A picked item, as both lists show it: its number (null when the reader's access hides it). */
const viewOf = (what: What, x: Item) =>
  what === 'roadmap'
    ? { ...(x as RoadmapItem), n: (x as RoadmapItem).issue, tag: STATUS_TAG[(x as RoadmapItem).status] }
    : {
        ...(x as WorksItem),
        n: (x as WorksItem).pr,
        tag: WORKS_TAG[(x as WorksItem).status],
        forCommunity: null,
      };

/** The Feature idea an entry's or an item's issue came from: its idea on the Ideas page, and its score. */
function IdeaTag({ idea }: { idea: ShowcaseEntry['idea'] }) {
  if (!idea) return null;
  const to = `/ideas#idea-${idea.id}`;
  return (
    <a
      className="tag tone-muted showcase-idea"
      href={to}
      onClick={follow(to)}
      title={`From the Feature idea “${idea.title}”, voted ${idea.score > 0 ? '+' : ''}${idea.score}`}
    >
      <IconBulb size={12} aria-hidden /> Feature idea · {idea.score > 0 ? '+' : ''}
      {idea.score}
    </a>
  );
}

/** A roadmap item or an In the works item being written: a new one (its number typed) or one changed. */
interface RoadmapDraft {
  issue: string;
  isNew: boolean;
  kind: Kind;
  title: string;
  blurb: string;
}

/**
 * What the editors picked, in their words: on the roadmap, open issues
 * (planned, not promised), each leaving once a PR naming its issue merges,
 * that PR's entry taking its words; In the works, open PRs, each becoming
 * its own entry once it merges (src/widgets/showcase.ts).
 */
function Picked({
  what,
  items,
  canEdit,
  canHighlight,
  titlesOnly,
  run,
  busy,
}: {
  what: What;
  items: Item[];
  canEdit: boolean;
  canHighlight: boolean;
  titlesOnly: boolean;
  run: Run;
  busy: boolean;
}) {
  const [draft, setDraft] = useState<RoadmapDraft | null>(null);
  // The item whose Take off asks first, under it.
  const [asking, setAsking] = useState<number | null>(null);
  const [highlighting, setHighlighting] = useState<number | null>(null);
  const [removed, setRemoved] = useState<Record<number, CommunityHighlight>>({});
  const setBy = useSetBy();
  // An item being edited left the list (its PR merged, someone took it off): its form goes, Add is back.
  const editing = draft && !draft.isNew ? Number(draft.issue) : null;
  const gone = editing !== null && !items.some((x) => viewOf(what, x).n === editing);
  useEffect(() => {
    if (gone) setDraft(null);
  }, [gone]);
  if (!items.length && !canEdit) return null;
  const say = PICKED[what];
  const Icon = say.icon;
  const here: Run = (call) => run(call, what);
  const save = async (d: RoadmapDraft) => {
    const words = { kind: d.kind, title: d.title, blurb: d.blurb };
    const path = `${say.api}/${Number(d.issue)}`;
    // A new item is added (refused when it is there already); one there has its words changed.
    const ok = await here(() =>
      d.isNew ? api(path, { method: 'POST', body: JSON.stringify(words) }) : put(path, words),
    );
    if (ok) setDraft(null);
  };
  const form = (d: RoadmapDraft) => (
    <RoadmapForm what={what} draft={d} onSave={save} onCancel={() => setDraft(null)} busy={busy} />
  );
  const views = items.map((x) => viewOf(what, x));
  return (
    <section
      className={`card page-section release showcase-roadmap showcase-${say.anchor}`}
      id={`showcase-${say.anchor}`}
    >
      <header className="card-head">
        <h2 className="showcase-roadmap-title">
          <Icon size={16} className="muted" aria-hidden /> {say.heading}
        </h2>
        <span className="muted release-when">{say.when}</span>
        <span className="count">{plural(views.filter((i) => i.status !== 'dropped').length, 'item')}</span>
        {items.length ? <CopyText text={() => say.markdown(items, titlesOnly)} title={say.copy} /> : null}
      </header>
      <div className="card-body showcase-body">
        <FailedLine at={what} />
        {canEdit && !draft ? (
          <div className="showcase-fold-bar">
            <span className="muted">{say.hint}</span>
            <button
              type="button"
              className="button"
              id={`add-${say.anchor}`}
              onClick={() => setDraft({ issue: '', isNew: true, kind: 'new', title: '', blurb: '' })}
            >
              <IconPlus size={14} aria-hidden /> {say.add}
            </button>
          </div>
        ) : null}
        {draft?.isNew ? form(draft) : null}
        {!items.length ? <p className="empty">{say.empty}</p> : null}
        {KINDS.map((kind) => {
          const of = views.filter((r) => r.kind === kind);
          if (!of.length) return null;
          return (
            <section key={kind} className="showcase-kind" aria-label={sectionName(kind)}>
              <h3 className={`showcase-kind-title kind-${kind}`}>{sectionName(kind)}</h3>
              <ul className="showcase-entries">
                {of.map((r, i) => {
                  // A reader the issue or PR is hidden from has its words, not its number.
                  const n = r.n;
                  const key = n ?? `hidden-${i}`;
                  if (draft && !draft.isNew && Number(draft.issue) === n) return <li key={key}>{form(draft)}</li>;
                  const tag = r.tag;
                  const hl = communityParts({
                    h: r.forCommunity,
                    n: n ?? 0,
                    canHighlight: canHighlight && n !== null,
                    canEdit,
                    editing: n !== null && highlighting === n,
                    onEditing: (on) => setHighlighting(on ? n : null),
                    removed: n !== null ? (removed[n] ?? null) : null,
                    onRemoved: (h) =>
                      n !== null && setRemoved(({ [n]: _, ...rest }) => (h ? { ...rest, [n]: h } : rest)),
                    run: here,
                    busy,
                    setBy,
                  });
                  return (
                    <li
                      key={key}
                      id={n !== null ? `showcase-${say.anchor}-${n}` : undefined}
                      tabIndex={-1}
                      className={`showcase-entry${hl.lit}`}
                    >
                      <div className="showcase-entry-head">
                        {r.url ? (
                          <span className="showcase-entry-prs">
                            <a className="showcase-pr" href={r.url} target="_blank" rel="noreferrer">
                              #{n}
                            </a>
                          </span>
                        ) : null}
                        <b className="showcase-entry-title">{r.title}</b>
                        {tag ? (
                          <span className={`tag ${tag.tone}`} title={tag.title}>
                            {tag.label}
                          </span>
                        ) : null}
                        <IdeaTag idea={r.idea} />
                        {hl.tag}
                        {!canEdit && hl.star ? <span className="showcase-entry-actions">{hl.star}</span> : null}
                        {canEdit ? (
                          <span className="showcase-entry-actions">
                            {hl.star}
                            <button
                              type="button"
                              className="icon-button"
                              title="Edit"
                              onClick={() =>
                                setDraft({
                                  issue: String(n),
                                  isNew: false,
                                  kind: r.kind,
                                  title: r.title,
                                  blurb: r.blurb,
                                })
                              }
                            >
                              <IconPencil size={14} aria-label="Edit" />
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              title={say.takeOff}
                              onClick={() => setAsking(n)}
                            >
                              <IconTrash size={14} aria-label="Take it off" />
                            </button>
                          </span>
                        ) : null}
                      </div>
                      {n !== null && asking === n ? (
                        <ConfirmLine
                          text={`${say.takeOff}: “${r.title}”?`}
                          yes="Take it off"
                          busy={busy}
                          onNo={() => setAsking(null)}
                          onYes={() => {
                            setAsking(null);
                            void here(() => api(`${say.api}/${n}`, { method: 'DELETE' }));
                          }}
                        />
                      ) : null}
                      {hl.edit}
                      {r.blurb && !titlesOnly ? <p className="showcase-blurb">{r.blurb}</p> : null}
                      {hl.note}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}

function RoadmapForm({
  what,
  draft,
  onSave,
  onCancel,
  busy,
}: {
  what: What;
  draft: RoadmapDraft;
  onSave: (d: RoadmapDraft) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [d, setD] = useState(draft);
  const self = useRef<HTMLFormElement>(null);
  // Opened by Add, which the form replaces: back to Add, drawn again.
  useFormFocus(self, `add-${PICKED[what].anchor}`);
  // The number typed now, for a title read after another was typed.
  const typed = useRef(d.issue);
  typed.current = d.issue;
  const say = PICKED[what];
  // The issue's or the PR's own title, as a start, once its number is typed.
  const [filled, setFilled] = useState<string | null>(null);
  const prefill = async () => {
    const n = Number(d.issue);
    // The title is the editor's once they wrote one; one prefilled follows the number typed.
    if (!Number.isSafeInteger(n) || n <= 0 || (d.title.trim() && d.title !== filled)) return;
    // An issue answers its title; a PR, in its summary.
    const got = await api<{ title?: string; summary?: { title?: string } }>(say.lookUp(n)).catch(() => null);
    const raw = got?.summary?.title ?? got?.title;
    // A PR's title without its type, as its auto entry reads.
    const title = raw && what === 'works' ? autoTitle(raw) : raw;
    // Another number typed while it was read: that one's title, not this one's.
    if (!title || Number(typed.current) !== n) return;
    setD((x) => (x.title.trim() && x.title !== filled ? x : { ...x, title }));
    setFilled(title);
  };
  const valid = /^[1-9]\d{0,8}$/.test(d.issue) && !!d.title.trim();
  return (
    <form
      ref={self}
      className="card idea-form showcase-form"
      aria-label={d.isNew ? say.form.add : say.form.edit}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(d);
      }}
    >
      <div className="showcase-form-row">
        <label className="idea-field showcase-form-issue">
          <span>{say.form.number}</span>
          <input
            className="field"
            inputMode="numeric"
            value={d.issue}
            readOnly={!d.isNew}
            required
            placeholder="#"
            onChange={(e) => setD({ ...d, issue: e.target.value.replace(/^#/, '').trim() })}
            onBlur={() => void prefill()}
          />
        </label>
        <label className="idea-field">
          <span>Section</span>
          <select className="field" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Kind })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {sectionName(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="idea-field showcase-form-title">
          <span>Title</span>
          <input
            className="field"
            value={d.title}
            maxLength={TITLE_MAX}
            required
            placeholder="What a user will notice, in a line"
            onChange={(e) => setD({ ...d, title: e.target.value })}
          />
        </label>
      </div>
      <label className="idea-field">
        <span>Blurb</span>
        <textarea
          className="field"
          rows={3}
          value={d.blurb}
          maxLength={BLURB_MAX}
          placeholder="Why it will matter to them (optional)"
          onChange={(e) => setD({ ...d, blurb: e.target.value })}
        />
      </label>
      <div className="idea-actions">
        <button className="button primary" type="submit" disabled={busy || !valid}>
          Save
        </button>
        <button className="button" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
