// A PR at its own address, /pr/<number>: what the side panel shows, as a page
// to share or keep open. Merged and closed PRs too, so a link never dead-ends.

import { IconArrowLeft } from '@tabler/icons-react';
import { useEffect } from 'react';
import { Shell } from './Pages';
import { Detail, prError, usePrDetail } from './PrPanel';
import { follow } from './route';
import { setPageTitle } from './title';
import { Pending } from './widgets';

export function PrPage({ number }: { number: number }) {
  const { data, error } = usePrDetail(number);
  const title = data?.summary.title;
  useEffect(() => {
    setPageTitle(title ? `#${number} ${title}` : `PR #${number}`);
    return () => {
      setPageTitle(null);
    };
  }, [number, title]);
  return (
    // The bar names it ("#42 feat(ui): …"): the page opens on its lead, the panel's content under it.
    <Shell lead={`PR #${number}`} github={data ? data.summary.url : null}>
      <section className="card page-card">
        <div className="page-body">
          {error ? (
            (error as Error).message === 'missing' ? (
              <p className="empty">{prError(error, number)}</p>
            ) : (
              <Pending error={error} />
            )
          ) : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <Detail number={number} d={data} asPage /> : null}
        </div>
      </section>
    </Shell>
  );
}

export function MissingPage({ path }: { path: string }) {
  useEffect(() => {
    setPageTitle('Page not found');
    return () => {
      setPageTitle(null);
    };
  }, []);
  return (
    <main className="page">
      <section className="card page-card">
        <header className="card-head">
          <a className="icon-button" href="/" title="Back to your start page" onClick={follow('/')}>
            <IconArrowLeft size={16} />
          </a>
          <h2>Nothing at {path}</h2>
        </header>
        <p className="empty">The Hub has no page here.</p>
      </section>
    </main>
  );
}
