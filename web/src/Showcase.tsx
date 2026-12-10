// The Showcase (/showcase, #146): what is coming in the next release and
// what each release brought, in words a user reads, in the sections of the
// Viewer's own release notes. Every merged PR has an entry: an auto one,
// from its title and its description's "What it is for", until a community
// manager or a planner edits it, or folds several into one (a project of
// several PRs). Internal PRs are left out (src/widgets/showcase.ts).
// Everyone else reads the entries. Each release copies as a Markdown
// changelog, its authors credited.

import {
  IconBrandGithubFilled,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconEyeOff,
  IconLock,
  IconMapRoute,
  IconPencil,
  IconPlus,
  IconStack2,
  IconTag,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import {
  BLURB_MAX,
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
} from '../../src/widgets/showcase';
import { api, put } from './Priorities';
import { useOpenPr } from './PrPanel';
import { plural } from './Pulse';
import { prPath } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { BuildsModel, ReleasePr } from './types';
import { useWidget } from './widgets';

const FIRST = 10;
const MORE = 10;
const MAX = 200;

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
}

type Run = (call: () => Promise<unknown>) => Promise<boolean>;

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
  const [failed, setFailed] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (call: () => Promise<unknown>) => call(),
    onSuccess: () => setFailed(null),
    onError: (e) => setFailed((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ['showcase'] }),
  });
  const run: Run = (call) =>
    change.mutateAsync(call).then(
      () => true,
      () => false,
    );
  if (!data)
    return (
      <p className="empty page">
        {error ? `The Showcase could not be read (${(error as Error).message}).` : 'Loading…'}
      </p>
    );
  const latest = data.releases[0];
  return (
    <main className="page releases showcase">
      <p className="muted">
        What is coming in the next release and what each one brought, in words a user reads.
        {data.canEdit
          ? ' Each merged PR starts as an auto entry, from its title and its “What it is for”: edit it, or tick several and fold them into one. Internal ones (CI, tests, docs, tooling…) are left out until you show them.'
          : ''}
      </p>
      {failed ? (
        <p className="empty tone-danger" role="alert">
          {failed}
        </p>
      ) : null}
      <Roadmap items={data.roadmap} canEdit={data.canEdit} run={run} busy={change.isPending} />
      <Group
        g={data.next}
        canEdit={data.canEdit}
        run={run}
        busy={change.isPending}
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
          run={run}
          busy={change.isPending}
          when={
            <time className="muted release-when" dateTime={g.publishedAt ?? undefined}>
              released {new Date(g.publishedAt as string).toLocaleDateString()}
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
    </main>
  );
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
  };
}

/** A release, or the next one: its entries, and for an editor what is left out. */
function Group({
  g,
  canEdit,
  run,
  busy,
  heading,
  when,
  startOpen = false,
}: {
  g: ShowcaseGroup;
  canEdit: boolean;
  run: Run;
  busy: boolean;
  heading?: React.ReactNode;
  when: React.ReactNode;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [opened, setDraft] = useState<Draft | null>(null);
  const [ticked, setPicked] = useState<string[]>([]);
  // Another editor's change can take an entry away (deleted, written, folded): its form and its tick go with it.
  const live = new Set(g.entries.map(keyOf));
  const draft = opened && (opened.at === null || live.has(opened.at)) ? opened : null;
  const picked = ticked.filter((k) => live.has(k));
  const body = useId();
  const title = g.tag && g.name && g.name !== g.tag && !g.name.endsWith(g.tag) ? `${g.tag} · ${g.name}` : g.tag;
  const auto = g.entries.filter((e) => e.auto).length;
  const save = async (d: Draft) => {
    const call =
      d.id === null
        ? () => api('/api/showcase/entries', { method: 'POST', body: JSON.stringify(payload(d)) })
        : () => api(`/api/showcase/entries/${d.id}`, { method: 'PATCH', body: JSON.stringify(payload(d)) });
    if (await run(call)) {
      setDraft(null);
      setPicked([]);
    }
  };
  const form = (d: Draft) => (
    <EntryForm key={d.at ?? 'fold'} draft={d} onCancel={() => setDraft(null)} onSave={save} busy={busy} />
  );
  const pickedEntries = g.entries.filter((e) => picked.includes(keyOf(e)));
  return (
    <section
      className={`card page-section release${open ? '' : ' folded'}`}
      id={g.tag ? `showcase-${g.tag}` : 'showcase-next'}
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
          {canEdit && auto ? `, ${auto} auto` : ''}
        </span>
        <CopyMarkdown g={g} />
        {g.url ? (
          <a className="icon-button" href={g.url} target="_blank" rel="noreferrer" title={`${g.tag} on GitHub`}>
            <IconBrandGithubFilled size={16} />
          </a>
        ) : null}
      </header>
      {open ? (
        <div className="card-body showcase-body" id={body}>
          {canEdit && g.entries.length > 1 ? (
            <div className="showcase-fold-bar">
              <span className="muted">
                {picked.length
                  ? `${plural(picked.length, 'entry', 'entries')} picked`
                  : 'Tick entries to fold them into one'}
              </span>
              <button
                type="button"
                className="button primary"
                disabled={pickedEntries.length < 2 || !!draft}
                onClick={() => setDraft(foldOf(pickedEntries))}
              >
                <IconStack2 size={14} aria-hidden /> Fold together
              </button>
            </div>
          ) : null}
          {draft && draft.at === null ? form(draft) : null}
          <Entries
            entries={g.entries}
            canEdit={canEdit}
            picked={picked}
            onPick={(k, on) => setPicked((p) => (on ? [...p, k] : p.filter((x) => x !== k)))}
            editing={draft?.at ?? null}
            editor={draft && draft.at !== null ? form(draft) : null}
            onEdit={(e) =>
              setDraft({
                id: e.id,
                at: keyOf(e),
                kind: e.kind,
                title: e.title,
                blurb: e.blurb,
                held: e.held,
                prs: e.prs,
                olderPrs: e.olderPrs,
                replaces: [],
              })
            }
            onHide={(e) => {
              setPicked((p) => p.filter((k) => k !== keyOf(e)));
              void run(() => put(`/api/showcase/prs/${e.prs[0]?.number}`, { mark: 'hidden' }));
            }}
            onDelete={(e) => {
              const back =
                e.prs.length > 1 ? 'Its PRs get their auto entries back.' : 'Its PR gets its auto entry back.';
              if (window.confirm(`Delete “${e.title}”? ${back}`)) {
                setPicked((p) => p.filter((k) => k !== keyOf(e)));
                void run(() => api(`/api/showcase/entries/${e.id}`, { method: 'DELETE' }));
              }
            }}
          />
          {canEdit && g.leftOut.length ? (
            <LeftOut
              prs={g.leftOut}
              onShow={(p) =>
                void run(() => put(`/api/showcase/prs/${p.number}`, { mark: p.why === 'hidden' ? null : 'shown' }))
              }
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function CopyMarkdown({ g }: { g: ShowcaseGroup }) {
  if (!g.entries.length) return null;
  return <CopyText text={() => showcaseMarkdown(g)} />;
}

/** Copy as Markdown: what `text` gives, ready to post. */
function CopyText({ text }: { text: () => string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="button showcase-copy"
      title="Copy its entries as a Markdown changelog, ready to post"
      aria-label={copied ? 'Copied' : 'Copy as Markdown'}
      onClick={async () => {
        await navigator.clipboard.writeText(text());
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      <IconCopy size={14} aria-hidden /> <span>{copied ? 'Copied' : 'Copy as Markdown'}</span>
    </button>
  );
}

function Entries({
  entries,
  canEdit,
  picked,
  onPick,
  editing,
  editor,
  onEdit,
  onHide,
  onDelete,
}: {
  entries: ShowcaseEntry[];
  canEdit: boolean;
  picked: string[];
  onPick: (key: string, on: boolean) => void;
  editing: string | null;
  editor: React.ReactNode;
  onEdit: (e: ShowcaseEntry) => void;
  onHide: (e: ShowcaseEntry) => void;
  onDelete: (e: ShowcaseEntry) => void;
}) {
  if (!entries.length) return <p className="empty">Nothing merged to tell of yet.</p>;
  return (
    <>
      {KINDS.map((kind) => {
        const of = entries.filter((e) => e.kind === kind);
        if (!of.length) return null;
        return (
          <section key={kind} className="showcase-kind" aria-label={KIND_TITLES[kind]}>
            <h3 className={`showcase-kind-title kind-${kind}`}>{KIND_TITLES[kind]}</h3>
            <ul className="showcase-entries">
              {of.map((e) => {
                const key = keyOf(e);
                if (key === editing) return <li key={key}>{editor}</li>;
                return (
                  <li key={key} className={`showcase-entry${e.auto ? ' auto' : ''}`}>
                    <div className="showcase-entry-head">
                      {canEdit ? (
                        <input
                          type="checkbox"
                          checked={picked.includes(key)}
                          onChange={(ev) => onPick(key, ev.target.checked)}
                          aria-label={`Pick “${e.title}”`}
                        />
                      ) : null}
                      <b className="showcase-entry-title">{e.title}</b>
                      {e.roadmap !== null ? (
                        <span
                          className="tag tone-teal"
                          title={`On the roadmap as #${e.roadmap} until it shipped: its words`}
                        >
                          <IconMapRoute size={12} aria-hidden /> From the roadmap
                        </span>
                      ) : canEdit && e.auto ? (
                        <span className="tag tone-muted" title="Made from its PR: edit it to write it in your words">
                          Auto
                        </span>
                      ) : null}
                      {e.held ? (
                        <span className="tag tone-warn" title="Readers see it once its release is out">
                          <IconLock size={12} aria-hidden /> Held until released
                        </span>
                      ) : null}
                      {canEdit ? (
                        <span className="showcase-entry-actions">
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
                    {e.blurb ? <p className="showcase-blurb">{e.blurb}</p> : null}
                    <div className="showcase-prs">
                      {e.prs.map((p) => (
                        <PrLink key={p.number} p={p} />
                      ))}
                    </div>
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
      <summary>Left out ({prs.length})</summary>
      <ul className="prs">
        {prs.map((p) => (
          <li key={p.number} className="pr">
            <span className="pr-number">#{p.number}</span>
            <PrLink p={p} withTitle />
            <span className="muted">{p.why === 'hidden' ? 'hidden' : 'internal'}</span>
            <button type="button" className="button showcase-hide" onClick={() => onShow(p)}>
              Show
            </button>
          </li>
        ))}
      </ul>
    </details>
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
  const name = draft.at === null ? 'Fold into one entry' : draft.id === null ? 'Write the entry' : 'Edit the entry';
  return (
    <form
      className="card idea-form showcase-form"
      aria-label={name}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(d);
      }}
    >
      <div className="showcase-form-row">
        <label className="idea-field">
          <span>Section</span>
          <select className="field" value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Kind })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_TITLES[k]}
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

/** A roadmap item being written: a new one (its issue typed) or one changed. */
interface RoadmapDraft {
  issue: string;
  isNew: boolean;
  kind: Kind;
  title: string;
  blurb: string;
}

const STATUS_TAG: Record<RoadmapItem['status'], { label: string; tone: string; title: string } | null> = {
  planned: null,
  'in-progress': { label: 'In progress', tone: 'tone-success', title: 'Its issue is in progress on the board' },
  dropped: {
    label: 'Closed without a merge',
    tone: 'tone-warn',
    title:
      'Its issue closed with no PR merged for it: readers no longer see it. Take it off, or keep it while you decide.',
  },
};

/**
 * What is planned, not promised: open issues an editor picked, in their
 * words. An item leaves once a PR naming its issue merges: that PR's entry
 * takes its words (src/widgets/showcase.ts).
 */
function Roadmap({ items, canEdit, run, busy }: { items: RoadmapItem[]; canEdit: boolean; run: Run; busy: boolean }) {
  const [draft, setDraft] = useState<RoadmapDraft | null>(null);
  if (!items.length && !canEdit) return null;
  const save = async (d: RoadmapDraft) => {
    const ok = await run(() =>
      put(`/api/showcase/roadmap/${Number(d.issue)}`, { kind: d.kind, title: d.title, blurb: d.blurb }),
    );
    if (ok) setDraft(null);
  };
  return (
    <section className="card page-section release showcase-roadmap" id="showcase-roadmap">
      <header className="card-head">
        <h2 className="showcase-roadmap-title">
          <IconMapRoute size={16} className="tone-teal" aria-hidden /> On the roadmap
        </h2>
        <span className="muted release-when">planned, not promised</span>
        <span className="count">{plural(items.filter((i) => i.status !== 'dropped').length, 'item')}</span>
        {items.length ? <CopyText text={() => roadmapMarkdown(items)} /> : null}
      </header>
      <div className="card-body showcase-body">
        {canEdit && !draft ? (
          <div className="showcase-fold-bar">
            <span className="muted">
              Open issues you pick, in your words: each moves to its release once a PR for it merges.
            </span>
            <button
              type="button"
              className="button primary"
              onClick={() => setDraft({ issue: '', isNew: true, kind: 'new', title: '', blurb: '' })}
            >
              <IconPlus size={14} aria-hidden /> Add an issue
            </button>
          </div>
        ) : null}
        {draft?.isNew ? <RoadmapForm draft={draft} onSave={save} onCancel={() => setDraft(null)} busy={busy} /> : null}
        {!items.length ? <p className="empty">Nothing on it yet.</p> : null}
        {KINDS.map((kind) => {
          const of = items.filter((r) => r.kind === kind);
          if (!of.length) return null;
          return (
            <section key={kind} className="showcase-kind" aria-label={KIND_TITLES[kind]}>
              <h3 className={`showcase-kind-title kind-${kind}`}>{KIND_TITLES[kind]}</h3>
              <ul className="showcase-entries">
                {of.map((r) => {
                  if (draft && !draft.isNew && Number(draft.issue) === r.issue)
                    return (
                      <li key={r.issue}>
                        <RoadmapForm draft={draft} onSave={save} onCancel={() => setDraft(null)} busy={busy} />
                      </li>
                    );
                  const tag = STATUS_TAG[r.status];
                  return (
                    <li key={r.issue} className="showcase-entry">
                      <div className="showcase-entry-head">
                        <b className="showcase-entry-title">{r.title}</b>
                        {tag ? (
                          <span className={`tag ${tag.tone}`} title={tag.title}>
                            {tag.label}
                          </span>
                        ) : null}
                        {canEdit ? (
                          <span className="showcase-entry-actions">
                            <button
                              type="button"
                              className="icon-button"
                              title="Edit"
                              onClick={() =>
                                setDraft({
                                  issue: String(r.issue),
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
                              title="Take it off the roadmap"
                              onClick={() => {
                                if (window.confirm(`Take “${r.title}” off the roadmap?`))
                                  void run(() => api(`/api/showcase/roadmap/${r.issue}`, { method: 'DELETE' }));
                              }}
                            >
                              <IconTrash size={14} aria-label="Take it off" />
                            </button>
                          </span>
                        ) : null}
                      </div>
                      {r.blurb ? <p className="showcase-blurb">{r.blurb}</p> : null}
                      {r.url ? (
                        <div className="showcase-prs">
                          <a className="showcase-pr" href={r.url} target="_blank" rel="noreferrer">
                            #{r.issue}
                          </a>
                        </div>
                      ) : null}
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
  draft,
  onSave,
  onCancel,
  busy,
}: {
  draft: RoadmapDraft;
  onSave: (d: RoadmapDraft) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [d, setD] = useState(draft);
  // The issue's own title, as a start, once its number is typed.
  const prefill = async () => {
    const n = Number(d.issue);
    if (!Number.isSafeInteger(n) || n <= 0 || d.title.trim()) return;
    const got = await api<{ title?: string }>(`/api/issues/${n}`).catch(() => null);
    const title = got?.title;
    if (title) setD((x) => (x.title.trim() ? x : { ...x, title }));
  };
  const valid = /^[1-9]\d{0,8}$/.test(d.issue) && !!d.title.trim();
  return (
    <form
      className="card idea-form showcase-form"
      aria-label={d.isNew ? 'Add an issue to the roadmap' : 'Edit the roadmap item'}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(d);
      }}
    >
      <div className="showcase-form-row">
        <label className="idea-field showcase-form-issue">
          <span>Issue</span>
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
                {KIND_TITLES[k]}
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
