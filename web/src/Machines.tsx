// My machines (/machines): your PCs that run a reporter (opt-in, for devs and
// contributors: docs/reporter.md), each with its reporter and version, when
// it last reported, and its tasks and Claude sessions, waiting ones first.
// Drawn from the Work in progress model (src/widgets/work.ts: you, as the
// card has you) and the Hub status' reporters (their versions); no rule of
// its own. With no reporter, how to set one up: nothing else needs one.

import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { reporterKind } from './format';
import { Reporter } from './Settings';
import { Since } from './time';
import { setPageTitle } from './title';
import type { PrView, WorkModel, WorkPerson, WorkSession, WorkTask } from './types';
import { prReason, type RowProps, WorkRow } from './WorkRow';
import { useWidget } from './widgets';

interface StatusReporters {
  reporters: { login: string; machine: string; version: string | null; reportedAt: string }[];
}

export function MachinesPage({ login }: { login?: string }) {
  const { data, error } = useWidget<WorkModel>('work');
  // The same query as the status button: the reporters' versions.
  const { data: status } = useQuery<StatusReporters>({
    queryKey: ['status'],
    queryFn: async () => {
      const r = await fetch('/api/status');
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as StatusReporters;
    },
  });
  useEffect(() => {
    setPageTitle('My machines');
    return () => setPageTitle(null);
  }, []);
  // A PC that stops reporting sends nothing: the clock marks it offline, as Work in progress does.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (error && !data) return <p className="empty page">Your machines could not be read ({String(error)}).</p>;
  if (!data || !login) return <p className="empty page">Loading…</p>;
  const same = (a: string | null | undefined) => a?.toLowerCase() === login.toLowerCase();
  const me = data.people.find((p) => same(p.login));
  const machines = me?.machines ?? [];
  const version = (machine: string) =>
    status?.reporters.find((r) => same(r.login) && r.machine === machine)?.version ?? null;
  return (
    <main className="page machines">
      <p className="muted">
        Optional. Your PCs report their tasks and Claude sessions: names, times and counts, never paths, files or code.
      </p>
      {!me || !machines.length ? (
        <section className="machine none">
          <h2 className="machine-title none">No reporter on any of your PCs</h2>
          <p>
            With one, Today shows your Claude sessions that wait for you, the reviews you are in the middle of, and work
            that has no PR yet. Everything else works without it.
          </p>
          <Reporter />
        </section>
      ) : (
        <>
          {machines.map((m) => (
            <Machine
              key={m.machine}
              person={me}
              machine={m.machine}
              reportedAt={m.reportedAt}
              version={version(m.machine)}
              offline={Date.now() - Date.parse(m.reportedAt) > data.offlineMs}
            />
          ))}
          <details className="machine-add">
            <summary>Another PC</summary>
            <Reporter />
          </details>
        </>
      )}
    </main>
  );
}

function Machine({
  person,
  machine,
  reportedAt,
  version,
  offline,
}: {
  person: WorkPerson;
  machine: string;
  reportedAt: string;
  version: string | null;
  offline: boolean;
}) {
  const id = useId();
  const tasks = person.tasks.filter((t) => t.machine === machine);
  const main = person.mainSessions.find((s) => s.machine === machine)?.sessions ?? [];
  // An offline PC's sessions are their last known state, not waiting now: Today leaves them out too.
  const waiting = offline
    ? 0
    : [...tasks.flatMap((t) => t.sessions), ...main].filter((s) => s.state === 'waiting').length;
  // Waiting ones first, then the latest.
  const ordered = [...tasks].sort(
    (a, b) =>
      Number(b.sessions.some((s) => s.state === 'waiting')) - Number(a.sessions.some((s) => s.state === 'waiting')) ||
      (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''),
  );
  return (
    <section className={`machine${offline ? ' offline' : ''}`} aria-labelledby={id}>
      <header className="machine-head">
        <span className="machine-dot" aria-hidden />
        <h2 className="machine-title" id={id}>
          {machine}
        </h2>
        <span className="muted">
          {reporterKind(version)} · reported <Since at={reportedAt} />
          {offline ? ' · offline' : ''}
        </span>
        <span className="spacer" />
        {waiting ? (
          <span className="tone-amber">
            {waiting} session{waiting === 1 ? '' : 's'} wait{waiting === 1 ? 's' : ''} for you
          </span>
        ) : null}
      </header>
      {tasks.length || main.length ? (
        <ul className="rows">
          {ordered.map((t) => (
            <TaskRow key={t.name} t={t} offline={offline} />
          ))}
          {main.map((s) => (
            <SessionRow key={s.id} s={s} offline={offline} />
          ))}
        </ul>
      ) : (
        <p className="empty">No task and no Claude session on it now.</p>
      )}
    </section>
  );
}

/** A session's state, in words: what to do when it waits, quiet otherwise; an offline PC's, as last known. */
function sessionReason(s: WorkSession, offline: boolean): RowProps['reason'] {
  if (offline)
    return s.state === 'idle' ? null : { text: `Last known: ${s.state === 'waiting' ? 'waiting' : 'working'}` };
  if (s.state === 'waiting') {
    const what = { question: 'a question', permission: 'an approval', reply: 'a reply' } as const;
    return { text: s.waitingFor ? `Answer Claude: ${what[s.waitingFor]}` : 'Answer Claude', tone: 'amber' };
  }
  return s.state === 'working' ? { text: 'Claude is working' } : null;
}

function TaskRow({ t, offline }: { t: WorkTask; offline: boolean }) {
  const waiting = offline ? undefined : t.sessions.find((s) => s.state === 'waiting');
  const pr: PrView | null = t.pr ?? null;
  const reason: RowProps['reason'] = waiting
    ? sessionReason(waiting, offline)
    : pr
      ? (prReason(pr) ?? { text: `PR #${pr.number}` })
      : t.review
        ? { text: `Reviewing #${t.review.number}` }
        : { text: 'No PR yet', tone: 'amber' };
  const detail: ReactNode[] = [
    t.branch,
    t.ahead ? `${t.ahead} commit${t.ahead === 1 ? '' : 's'} ahead` : null,
    t.changedFiles ? `${t.changedFiles} file${t.changedFiles === 1 ? '' : 's'} changed` : null,
    !waiting && !offline && t.sessions.some((s) => s.state === 'working') ? 'Claude is working' : null,
  ].filter(Boolean);
  return (
    <WorkRow
      kind="task"
      title={t.name}
      number={pr?.number ?? null}
      url={pr?.url ?? null}
      rail={reason?.tone ?? null}
      reason={reason}
      detail={detail.join(' · ') || null}
      since={t.lastActivityAt}
      sinceTitle="Last activity"
    />
  );
}

function SessionRow({ s, offline }: { s: WorkSession; offline: boolean }) {
  const reason = sessionReason(s, offline);
  return (
    <WorkRow
      kind="session"
      title="main checkout"
      rail={reason?.tone ?? null}
      reason={reason ?? { text: 'Idle' }}
      detail={s.reviewing ? `on #${s.reviewing.number} ${s.reviewing.title}` : s.pr ? `on #${s.pr}` : null}
      since={s.lastAt}
      sinceTitle="Last event"
    />
  );
}
