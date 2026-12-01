// Releases (/releases): what each stable release brought, the newest first,
// and what has merged since the latest, not released yet. For each PR: what
// it is, when it merged, who made it and who merged it. The Hub groups them
// (src/widgets/releases.ts, /api/releases); the page draws them, and reads
// further back when asked. A push of the builds widget means a merge or a
// release may have come: the list is asked again.

import { IconBrandGithubFilled, IconTag } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { plural } from './Pulse';
import { prPath, signIn } from './route';
import { Ago } from './time';
import { setPageTitle } from './title';
import type { BuildsModel, ReleaseGroup, ReleasePr, ReleasesModel } from './types';
import { useWidget } from './widgets';

/** The releases the page shows first, and how many more each "Show older" reads. */
const FIRST = 5;
const MORE = 10;

/** The `count` newest stable releases; asked again when the builds widget changes (a merge, a release). */
export function useReleases(count: number) {
  const { data: builds } = useWidget<BuildsModel>('builds');
  return useQuery<ReleasesModel>({
    queryKey: ['releases', count, builds?.computedAt],
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      const r = await fetch(`/api/releases?count=${count}`, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as ReleasesModel;
    },
  });
}

/** "29 Nov, 14:03": when, as a date to read in a list of releases. */
const when = (at: string) =>
  new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function ReleasesPage() {
  const [count, setCount] = useState(FIRST);
  const { data, error, isFetching } = useReleases(count);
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
  return (
    <main className="page releases">
      <p className="muted">
        What each stable release brought: the PRs merged since the release before it. Nightlies and file packs are left
        out.
      </p>
      <section className="card page-section release unreleased">
        <header className="card-head">
          <h2>{data.releases.length ? 'Not released yet' : 'Merged, no stable release yet'}</h2>
          {data.releases[0] ? (
            <span className="muted release-when">
              since {data.releases[0].tag}, <Ago at={data.releases[0].publishedAt} /> ago
            </span>
          ) : null}
          <span className="count">{plural(data.unreleased.total, 'PR')}</span>
        </header>
        <div className="card-body">
          <Prs prs={data.unreleased.prs} total={data.unreleased.total} empty="Nothing merged since." />
        </div>
      </section>
      {data.releases.map((r) => (
        <Release key={r.tag} r={r} />
      ))}
      {data.older ? (
        <button type="button" className="button more" disabled={isFetching} onClick={() => setCount((n) => n + MORE)}>
          {isFetching ? 'Reading…' : `Show older (${plural(data.older, 'release')} more)`}
        </button>
      ) : null}
    </main>
  );
}

function Release({ r }: { r: ReleaseGroup }) {
  return (
    <section className="card page-section release" id={`release-${r.tag}`}>
      <header className="card-head">
        <IconTag size={16} className="tone-teal" />
        <h2>{r.name && r.name !== r.tag && !r.name.endsWith(r.tag) ? `${r.tag} · ${r.name}` : r.tag}</h2>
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
      <div className="card-body">
        <Prs prs={r.prs} total={r.total} empty="No PR merged in it." />
      </div>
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
  return (
    <li className="pr status-success">
      <div className="pr-head">
        <a className="pr-number" href={prPath(p.number)} onClick={open}>
          #{p.number}
        </a>
        <a className="pr-title" href={prPath(p.number)} onClick={open} title={p.title}>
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
