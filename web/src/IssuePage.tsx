// An issue at its own address, /issue/<number>: what the side panel shows, as
// a page to share or keep open, like the PR page (PrPage.tsx). Closed issues
// too, so a link never dead-ends.

import { IconArrowLeft, IconBrandGithubFilled } from '@tabler/icons-react';
import { useEffect } from 'react';
import { IssueView, issueError, useIssueDetail } from './IssuePanel';
import { follow } from './route';
import { setPageTitle } from './title';

export function IssuePage({ number }: { number: number }) {
  const { data, error } = useIssueDetail(number);
  const title = data?.title;
  useEffect(() => {
    setPageTitle(title ? `#${number} ${title}` : `Issue #${number}`);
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
          <h2>Issue #{number}</h2>
          {data ? (
            <a className="button" href={data.url} target="_blank" rel="noreferrer">
              <IconBrandGithubFilled size={16} />
              GitHub
            </a>
          ) : null}
        </header>
        <div className="page-body">
          {error ? <p className="empty">{issueError(error, number)}</p> : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <IssueView d={data} /> : null}
        </div>
      </section>
    </main>
  );
}
