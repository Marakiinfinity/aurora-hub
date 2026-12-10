// The Showcase (/showcase, #146): what is coming in the next release and
// what each release brought, in words a user reads. The community managers
// and the planners write it here: an entry tells of one or more merged PRs,
// under the release of the newest; what no entry tells of waits under To
// write, and internal PRs are left out (src/widgets/showcase.ts). Everyone
// else reads the entries. Each release copies as a Markdown changelog.

import {
  IconBrandGithubFilled,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconLock,
  IconPencil,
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

/** An entry being written: new (its PRs picked under To write) or one changed. */
interface Draft {
  id: number | null;
  kind: Kind;
  title: string;
  blurb: string;
  held: boolean;
  prs: ReleasePr[];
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
          ? ' Pick PRs under To write to tell of them in one entry; internal ones (CI, tests, docs…) are left out until you show them.'
          : ''}
      </p>
      {failed ? (
        <p className="empty tone-danger" role="alert">
          {failed}
        </p>
      ) : null}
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

/** A release, or the next one: its entries, and for an editor what waits and what is left out. */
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
  const [draft, setDraft] = useState<Draft | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const body = useId();
  const title = g.tag && g.name && g.name !== g.tag && !g.name.endsWith(g.tag) ? `${g.tag} · ${g.name}` : g.tag;
  const counted = g.entries.length;
  // A reader can't write: their count is the entries', what is left is said in the body.
  const waiting = canEdit ? g.toWrite.length : 0;
  const write = (prs: ReleasePr[]) =>
    setDraft({ id: null, kind: suggestedKind(prs.map((p) => p.title)), title: '', blurb: '', held: false, prs });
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
          {plural(counted, 'entry', 'entries')}
          {waiting ? `, ${waiting} to write` : ''}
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
          {draft && draft.id === null ? (
            <EntryForm
              draft={draft}
              onCancel={() => setDraft(null)}
              onSave={async (d) => {
                if (
                  await run(() => api('/api/showcase/entries', { method: 'POST', body: JSON.stringify(payload(d)) }))
                ) {
                  setDraft(null);
                  setPicked([]);
                }
              }}
              busy={busy}
            />
          ) : null}
          <Entries
            entries={g.entries}
            canEdit={canEdit}
            editing={draft?.id ?? null}
            onEdit={(e) => setDraft({ ...e })}
            editor={
              draft && draft.id !== null ? (
                <EntryForm
                  draft={draft}
                  onCancel={() => setDraft(null)}
                  onSave={async (d) => {
                    const ok = await run(() =>
                      api(`/api/showcase/entries/${d.id}`, { method: 'PATCH', body: JSON.stringify(payload(d)) }),
                    );
                    if (ok) setDraft(null);
                  }}
                  busy={busy}
                />
              ) : null
            }
            onDelete={(e) => {
              if (window.confirm(`Delete “${e.title}”? Its PRs go back to To write.`))
                void run(() => api(`/api/showcase/entries/${e.id}`, { method: 'DELETE' }));
            }}
          />
          {!canEdit && g.untold ? (
            <p className="muted showcase-untold">{plural(g.untold, 'more change')} not written up yet.</p>
          ) : null}
          {canEdit ? (
            <ToWrite
              prs={g.toWrite}
              picked={picked}
              onPick={setPicked}
              onWrite={() => write(g.toWrite.filter((p) => picked.includes(p.number)))}
              onHide={(n) => void run(() => put(`/api/showcase/prs/${n}`, { mark: 'hidden' }))}
              writing={!!draft}
            />
          ) : null}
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

const payload = (d: Draft) => ({
  kind: d.kind,
  title: d.title,
  blurb: d.blurb,
  held: d.held,
  prs: d.prs.map((p) => p.number),
});

function CopyMarkdown({ g }: { g: ShowcaseGroup }) {
  const [copied, setCopied] = useState(false);
  if (!g.entries.length) return null;
  return (
    <button
      type="button"
      className="button showcase-copy"
      title="Copy its entries as a Markdown changelog, ready to post"
      aria-label={copied ? 'Copied' : 'Copy as Markdown'}
      onClick={async () => {
        await navigator.clipboard.writeText(showcaseMarkdown(g));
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
  editing,
  editor,
  onEdit,
  onDelete,
}: {
  entries: ShowcaseEntry[];
  canEdit: boolean;
  editing: number | null;
  editor: React.ReactNode;
  onEdit: (e: ShowcaseEntry) => void;
  onDelete: (e: ShowcaseEntry) => void;
}) {
  if (!entries.length) return <p className="empty">Nothing written yet.</p>;
  return (
    <>
      {KINDS.map((kind) => {
        const of = entries.filter((e) => e.kind === kind);
        if (!of.length) return null;
        return (
          <section key={kind} className="showcase-kind" aria-label={KIND_TITLES[kind]}>
            <h3 className={`showcase-kind-title kind-${kind}`}>{KIND_TITLES[kind]}</h3>
            <ul className="showcase-entries">
              {of.map((e) =>
                e.id === editing ? (
                  <li key={e.id}>{editor}</li>
                ) : (
                  <li key={e.id} className="showcase-entry">
                    <div className="showcase-entry-head">
                      <b>{e.title}</b>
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
                          <button type="button" className="icon-button" title="Delete" onClick={() => onDelete(e)}>
                            <IconTrash size={14} aria-label="Delete" />
                          </button>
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
                ),
              )}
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

function ToWrite({
  prs,
  picked,
  onPick,
  onWrite,
  onHide,
  writing,
}: {
  prs: ReleasePr[];
  picked: number[];
  onPick: (n: number[]) => void;
  onWrite: () => void;
  onHide: (n: number) => void;
  writing: boolean;
}) {
  return (
    <section className="showcase-towrite" aria-label="To write">
      <div className="showcase-towrite-head">
        <h3>To write</h3>
        <button type="button" className="button primary" disabled={!picked.length || writing} onClick={onWrite}>
          Write an entry{picked.length ? ` (${plural(picked.length, 'PR')})` : ''}
        </button>
      </div>
      {prs.length ? (
        <ul className="prs showcase-towrite-list">
          {prs.map((p) => (
            <li key={p.number} className="pr">
              <label className="showcase-pick">
                <input
                  type="checkbox"
                  checked={picked.includes(p.number)}
                  onChange={(e) =>
                    onPick(e.target.checked ? [...picked, p.number] : picked.filter((n) => n !== p.number))
                  }
                  aria-label={`Pick #${p.number}`}
                />
                <span className="pr-number">#{p.number}</span>
              </label>
              <PrLink p={p} withTitle />
              <button type="button" className="button showcase-hide" onClick={() => onHide(p.number)}>
                Hide
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Every PR is told of or left out.</p>
      )}
    </section>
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
  return (
    <form
      className="card idea-form showcase-form"
      aria-label={d.id === null ? 'New entry' : 'Edit the entry'}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(d);
      }}
    >
      <div className="showcase-form-row">
        <label className="idea-field">
          <span>Kind</span>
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
        Held until released: readers see it once its release is out (a security fix)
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
