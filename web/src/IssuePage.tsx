// An issue at its own address, /issue/<number>: what the side panel shows, as
// a page to share or keep open, like the PR page (PrPage.tsx). Closed issues
// too, so a link never dead-ends.

import { useEffect } from 'react';
import { IssueView, issueError, useIssueDetail } from './IssuePanel';
import { Shell } from './Pages';
import { setPageTitle } from './title';
import { Pending } from './widgets';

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
    // The bar names it ("#42 feat(ui): …"): the page opens on its lead, the panel's content under it.
    <Shell lead={`Issue #${number}`} github={data ? data.url : null}>
      <section className="card page-card">
        <div className="page-body">
          {error ? (
            (error as Error).message === 'missing' ? (
              <p className="empty">{issueError(error, number)}</p>
            ) : (
              <Pending error={error} />
            )
          ) : null}
          {!data && !error ? <p className="empty">Loading…</p> : null}
          {data ? <IssueView d={data} asPage /> : null}
        </div>
      </section>
    </Shell>
  );
}
