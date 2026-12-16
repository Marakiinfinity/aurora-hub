// The Crashes card: crash reports grouped by the triage's signature
// (src/widgets/crashes.ts). The server groups and orders them; this draws.

import { IconBug } from '@tabler/icons-react';
import type { CrashesModel, CrashIssueView } from './types';
import { Tag, WorkRow } from './WorkRow';
import { Card, Pending, useWidget } from './widgets';

/** A crash report not grouped (yet): the one row, opening its panel. */
function IssueLine({ i }: { i: CrashIssueView }) {
  return (
    <WorkRow kind="crash" title={i.title} number={i.number} url={i.url} since={i.createdAt} sinceTitle="Reported" />
  );
}

export function Crashes() {
  const { data, error } = useWidget<CrashesModel>('crashes');
  const reports = data?.groups.reduce((n, g) => n + g.recent, 0) ?? 0;
  return (
    <Card title="Crashes" icon={<IconBug size={18} />} tone="muted" count={data?.groups.length}>
      {!data ? (
        <Pending error={error} />
      ) : (
        <>
          <p className="page-lead">
            {data.groups.length} crash{data.groups.length === 1 ? '' : 'es'}
            {reports ? `, ${reports} report${reports === 1 ? '' : 's'} this week` : ''}
            {data.waiting.length ? ` · ${data.waiting.length} waiting for the crash triage` : ''}
          </p>
          {data.groups.length ? (
            <ul className="rows">
              {data.groups.map((g) => (
                <WorkRow
                  key={g.signature}
                  kind="crash"
                  title={g.reference.title}
                  number={g.reference.number}
                  url={g.reference.url}
                  // Recent reports are slow work piling up: amber, as on every page.
                  rail={g.recent ? 'amber' : null}
                  reason={g.recent ? { text: `${g.recent} this week`, tone: 'amber' } : null}
                  detail={
                    <>
                      {/* Three versions, and how many more: all of them on hover. */}
                      {g.versions.length ? (
                        <span title={g.versions.join(', ')}>
                          {g.versions.slice(0, 3).join(', ')}
                          {g.versions.length > 3 ? ` and ${g.versions.length - 3} more` : ''}
                        </span>
                      ) : null}
                      {g.versions.length && g.systems.length ? ' · ' : null}
                      {g.systems.length ? g.systems.join(', ') : null}{' '}
                      <code title="The crash triage's signature">{g.signature}</code>
                    </>
                  }
                  tags={[
                    <Tag
                      key="n"
                      title={`${g.reports} report${g.reports === 1 ? '' : 's'}, ${g.recent} in the last 7 days`}
                    >
                      {g.reports} report{g.reports === 1 ? '' : 's'}
                    </Tag>,
                  ]}
                  since={g.last}
                  sinceTitle="Last report"
                />
              ))}
            </ul>
          ) : (
            <p className="empty">No crash the triage has grouped.</p>
          )}
          {data.unsigned.length ? (
            <>
              <h3 title="Labelled without a signature: a module without an id. Group them by hand.">No signature</h3>
              <ul className="rows">
                {data.unsigned.map((i) => (
                  <IssueLine key={i.number} i={i} />
                ))}
              </ul>
            </>
          ) : null}
          {data.waiting.length ? (
            <>
              <h3>Waiting for the crash triage</h3>
              <ul className="rows">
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
