// The merge queue card: the queued PRs by position with live timers, as the
// aurora-tools PR panel shows them (time since each joined the queue), plus
// the run of its merge group and how long a group usually takes.

import { IconGitMergeQueue } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { LensLeftOut } from './lens';
import { PrRow } from './PrRow';
import type { MergeQueueModel, PrView } from './types';
import { Card, Pending, useWidget } from './widgets';

/** "4:07", "1h12": Format-Duration of scripts/tools/prs.ps1. */
export function formatDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Re-renders every second while mounted: the timers move. */
function useSecond() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
}

function Timer({ since }: { since: string }) {
  useSecond();
  return (
    <time className="timer" dateTime={since} title={new Date(since).toLocaleString()}>
      {formatDuration(Date.now() - Date.parse(since))}
    </time>
  );
}

const STAGE = {
  merging: 'merging',
  tests: 'testing',
  queued: 'waiting its turn',
  blocked: 'blocked: it cannot merge',
  auto: 'auto-merge on: joins the queue once ready',
} as const;

export function MergeQueue() {
  const { data, error } = useWidget<MergeQueueModel<PrView>>('mergequeue');
  return (
    <Card
      title="Merge queue"
      icon={<IconGitMergeQueue size={18} />}
      tone="teal"
      count={data?.items.filter((i) => i.place).length}
    >
      {!data ? (
        <Pending error={error} />
      ) : !data.items.length ? (
        <p className="empty">The merge queue is empty.</p>
      ) : (
        <>
          <ul className="rows">
            {data.items.map((i) => (
              <PrRow key={i.pr.number} pr={i.pr}>
                <div className="pr-meta queue-times">
                  <span className={i.stage === 'blocked' ? 'tone-danger' : 'muted'}>{STAGE[i.stage]}</span>
                  {i.since ? (
                    <span title="Time in the queue">
                      in queue <Timer since={i.since} />
                    </span>
                  ) : null}
                  {i.run ? (
                    <a href={i.run.url ?? i.pr.url} target="_blank" rel="noreferrer" title="Its merge group's CI">
                      {i.run.running ? (
                        <>
                          CI <Timer since={i.run.startedAt} />
                          {data.typicalMinutes ? <span className="muted"> of ~{data.typicalMinutes} min</span> : null}
                        </>
                      ) : i.run.failed ? (
                        <span className="tone-danger">CI failed ({i.run.failed})</span>
                      ) : (
                        // Healthy is not shouted: muted, as on every other row.
                        <span className="muted">CI passed</span>
                      )}
                    </a>
                  ) : null}
                  {i.run?.running && i.run.failed ? <span className="tone-danger">{i.run.failed} failed</span> : null}
                </div>
              </PrRow>
            ))}
          </ul>
          <LensLeftOut prs={data.items.map((i) => i.pr)} />
          {data.typicalMinutes ? (
            <p className="footnote">A merge group usually takes about {data.typicalMinutes} min to test and merge.</p>
          ) : null}
        </>
      )}
    </Card>
  );
}
