// Releases (/releases): what each stable release brought, the newest first,
// and what has merged since the latest, not released yet. For each PR: what
// it is, when it merged, who made it and who merged it. The Hub groups them
// (src/widgets/releases.ts, /api/releases); the page draws them, and reads
// further back when asked. Each release's list is folded to its line until
// opened (the owner's choice); what is not released yet is open. The builds
// widget's merges and latest stable release changing means a merge or a
// release came: the list is asked again.

import { IconBrandGithubFilled, IconChevronDown, IconChevronRight, IconTag } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { plural } from './Pulse';
import { prPath, signIn } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { BuildsModel, ReleaseGroup, ReleasePr, ReleasesModel } from './types';
import { useViewAs, viewedPath } from './viewAs';
import { useWidget } from './widgets';

/** The releases shown first (folded, a line each), how many more "Show older" reads, and the most the Hub gives. */
const FIRST = 10;
const MORE = 10;
const MAX = 200;

/**
 * The `count` newest stable releases with every PR merged in each, whatever
 * the reader's access; `brief`: their counts only. Not on every push of
 * the builds widget (CI and the runners change it all the time): only when
 * its merges or its latest stable release do.
 */
export function useReleases(count: number, brief = false) {
  const { data: builds } = useWidget<BuildsModel>('builds');
  const path = viewedPath(useViewAs(), `/api/releases?count=${count}${brief ? '&brief=1' : ''}`);
  return useQuery<ReleasesModel>({
    queryKey: ['releases', path, builds?.stable?.tag, builds?.landed?.length, builds?.landed?.[0]?.number],
    placeholderData: keepPreviousData,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as ReleasesModel;
    },
  });
}

/** "29 Nov, 14:03", with the year when it isn't this one: a date to read in a list of releases. */
function when(at: string) {
  const d = new Date(at);
  return d.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ReleasesPage() {
  const [count, setCount] = useState(FIRST);
  const { data: fresh, error, isFetching } = useReleases(count);
  // A read that fails (Show older, a merge) leaves the list it had, and says so.
  const last = useRef<ReleasesModel | undefined>(undefined);
  if (fresh) last.current = fresh;
  const data = fresh ?? last.current;
  useEffect(() => {
    setPageTitle('Releases');
    return () => setPageTitle(null);
  }, []);
  if (!data)
    return (
      <p className="empty page">
        {error ? `The releases could not be read (${(error as Error).message}).` : 'Loading…'}
      </p>
    );
  const latest = data.releases[0];
  return (
    <main className="page releases">
      <p className="page-lead">
        What each stable release brought: the PRs merged since the release before it. Nightlies and file packs are left
        out.
      </p>
      {error ? <p className="empty tone-danger">The releases could not be read again: reload the page.</p> : null}
      <section className="card page-section release unreleased">
        <header className="card-head">
          <h2>{latest ? 'Not released yet' : 'Merged, no stable release yet'}</h2>
          {latest ? (
            <span className="muted release-when">
              since {latest.tag}, <Since at={latest.publishedAt} />
            </span>
          ) : null}
          <span className="count">{plural(data.unreleased.total, 'PR')}</span>
        </header>
        <div className="card-body">
          <Prs
            prs={data.unreleased.prs}
            total={data.unreleased.total}
            empty={latest ? 'Nothing merged since.' : 'Nothing merged yet.'}
          />
        </div>
      </section>
      {data.releases.map((r, i) => (
        <Release key={r.tag} r={r} oldest={!data.older && i === data.releases.length - 1} />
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
      ) : data.older ? (
        <p className="empty">{plural(data.older, 'older release')} on GitHub.</p>
      ) : null}
    </main>
  );
}

/**
 * A release, folded to its line (tag, date, count) until opened. `oldest`: the
 * first stable release the Hub knows, which holds every merge it read before it.
 */
function Release({ r, oldest }: { r: ReleaseGroup; oldest: boolean }) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const title = r.name && r.name !== r.tag && !r.name.endsWith(r.tag) ? `${r.tag} · ${r.name}` : r.tag;
  return (
    <section className={`card page-section release${open ? '' : ' folded'}`} id={`release-${r.tag}`}>
      <header className="card-head">
        {/* One button in the heading, its name the release's: aria-expanded says which way it is. */}
        <h2>
          <button
            type="button"
            className="release-toggle"
            aria-expanded={open}
            aria-controls={open ? body : undefined}
            title={open ? 'Fold to its line' : 'Show its PRs'}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <IconChevronDown size={14} aria-hidden /> : <IconChevronRight size={14} aria-hidden />}
            <IconTag size={16} className="tone-teal" aria-hidden />
            {title}
          </button>
        </h2>
        <time className="muted release-when" dateTime={r.publishedAt} title={new Date(r.publishedAt).toLocaleString()}>
          released {when(r.publishedAt)}
        </time>
        <span className="count">{plural(r.total, 'PR')}</span>
        {r.url ? (
          <a className="icon-button" href={r.url} target="_blank" rel="noreferrer" title={`${r.tag} on GitHub`}>
            <IconBrandGithubFilled size={16} />
          </a>
        ) : null}
      </header>
      {open ? (
        <div className="card-body" id={body}>
          {oldest ? (
            <p className="muted release-note">
              The oldest release the Hub knows: it holds every merge the Hub read before it, not only its own.
            </p>
          ) : null}
          <Prs prs={r.prs} total={r.total} empty="No PR merged in it." />
        </div>
      ) : null}
    </section>
  );
}

function Prs({ prs, total, empty }: { prs: ReleasePr[]; total: number; empty: string }) {
  if (!prs.length) return <p className="empty">{empty}</p>;
  return (
    <ul className="prs release-prs">
      {prs.map((p) => (
        <Merged key={p.number} p={p} />
      ))}
      {total > prs.length ? <li className="muted more-rows">and {total - prs.length} more</li> : null}
    </ul>
  );
}

function Merged({ p }: { p: ReleasePr }) {
  const open = useOpenPr()(p.number);
  // One the reader's access hides opens on GitHub: the Hub's panel would say there is no such PR.
  const link = p.githubOnly
    ? { href: p.url, target: '_blank', rel: 'noreferrer' }
    : { href: prPath(p.number), onClick: open };
  return (
    // Merged is every row's state here: no rail, as a healthy row has none (docs/design.md).
    <li className="pr">
      <div className="pr-head">
        <a className="pr-number" {...link}>
          #{p.number}
        </a>
        <a className="pr-title" {...link} title={p.title}>
          {p.title}
        </a>
      </div>
      <div className="pr-meta">
        <span>
          <span className="muted">by </span>
          {p.author ? <PersonLink login={p.author} /> : 'ghost'}
        </span>
        <span>
          <span className="muted">merged by </span>
          {p.mergedBy ? <PersonLink login={p.mergedBy} /> : <span className="muted">unknown</span>}
        </span>
        <time className="ago" dateTime={p.mergedAt} title={new Date(p.mergedAt).toLocaleString()}>
          {when(p.mergedAt)}
        </time>
      </div>
    </li>
  );
}
