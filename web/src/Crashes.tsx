// The Crashes card: crash reports grouped by the triage's signature
// (src/widgets/crashes.ts). The server groups and orders them; this draws.

import { IconBugFilled } from '@tabler/icons-react';
import { Ago } from './time';
import type { CrashesModel, CrashIssueView } from './types';
import { Card, Pending, useWidget } from './widgets';

function IssueLine({ i }: { i: CrashIssueView }) {
  return (
    <li>
      <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
        #{i.number}
      </a>{' '}
      {i.title}
      {i.createdAt ? (
        <span className="ago">
          {' '}
          <Ago at={i.createdAt} />
        </span>
      ) : null}
    </li>
  );
}

export function Crashes() {
  const { data, error } = useWidget<CrashesModel>('crashes');
  return (
    <Card title="Crashes" icon={<IconBugFilled size={18} />} tone="warn" count={data?.groups.length}>
      {!data ? (
        <Pending error={error} />
      ) : (
        <>
          {data.groups.length ? (
            <ul className="milestones crashes">
              {data.groups.map((g) => (
                <li key={g.signature}>
                  <div className="pr-head">
                    <a className="pr-number" href={g.reference.url} target="_blank" rel="noreferrer">
                      #{g.reference.number}
                    </a>
                    <a
                      className="pr-title"
                      href={g.reference.url}
                      target="_blank"
                      rel="noreferrer"
                      title={g.reference.title}
                    >
                      {g.reference.title}
                    </a>
                    <span
                      className={`tag ${g.recent ? 'tone-warn' : 'tone-muted'}`}
                      title={`${g.reports} report${g.reports === 1 ? '' : 's'}, ${g.recent} in the last 7 days`}
                    >
                      ×{g.reports}
                    </span>
                  </div>
                  <div className="pr-meta muted">
                    {g.last ? (
                      <span>
                        last <Ago at={g.last} />
                      </span>
                    ) : null}
                    {g.recent ? <span className="tone-warn">{g.recent} this week</span> : null}
                    {g.versions.length ? (
                      <span title={g.versions.join(', ')}>
                        {g.versions.slice(0, 3).join(', ')}
                        {g.versions.length > 3 ? '…' : ''}
                      </span>
                    ) : null}
                    {g.systems.length ? <span>{g.systems.join(', ')}</span> : null}
                    <code title="The crash triage's signature">{g.signature}</code>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No crash the triage has grouped.</p>
          )}
          {data.unsigned.length ? (
            <>
              <h3 title="Labelled without a signature: a module without an id. Group them by hand.">No signature</h3>
              <ul className="issues">
                {data.unsigned.map((i) => (
                  <IssueLine key={i.number} i={i} />
                ))}
              </ul>
            </>
          ) : null}
          {data.waiting.length ? (
            <>
              <h3>Waiting for the triage</h3>
              <ul className="issues">
                {data.waiting.map((i) => (
                  <IssueLine key={i.number} i={i} />
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </Card>
  );
}
