// A PR at its own address, /pr/<number>: what the side panel shows, as a page
// to share or keep open. Merged and closed PRs too, so a link never dead-ends.

import { IconArrowLeft, IconBrandGithubFilled } from '@tabler/icons-react';
import { useEffect } from 'react';
import { Detail, prError, usePrDetail } from './PrPanel';
import { follow } from './route';
import { setPageTitle } from './title';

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
    <main className="page">
      <section className="card page-card">
        <header className="card-head">
          <a className="icon-button" href="/" title="Back to your start page" onClick={follow('/')}>
            <IconArrowLeft size={16} />
          </a>
          <h2>PR #{number}</h2>
          {data ? (
            <a className="button" href={data.summary.url} target="_blank" rel="noreferrer">
              <IconBrandGithubFilled size={16} />
              GitHub
            </a>
          ) : null}
        </header>
        <div className="page-body">
          {error ? <p className="empty">{prError(error, number)}</p> : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <Detail number={number} d={data} /> : null}
        </div>
      </section>
    </main>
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
