// My machines (/machines): your PCs that run a reporter (opt-in, for devs and
// contributors: docs/reporter.md), each with its reporter and version, when
// it last reported, and its tasks and Claude sessions, waiting ones first;
// work at risk (commits on no remote, files left uncommitted) and what the
// reporter tells of its setup (Claude's hook, agent rules behind main).
// Drawn from the Work in progress model (src/widgets/work.ts: you, as the
// card has you) and the Hub status' reporters (their versions); no rule of
// its own. With no reporter, how to set one up: nothing else needs one.

import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { type Ask, AskList, useAsks } from './asks';
import { useForgetPc } from './forgetPc';
import { linkHint, reporterKind, setupNotes, silentMs } from './format';
import { Reporter } from './Settings';
import { OpenSession, useSessionLinks } from './sessionLinks';
import { Since } from './time';
import { setPageTitle } from './title';
import type {
  Collision,
  PrView,
  TaskRisk,
  TodayModel,
  WorkMachine,
  WorkModel,
  WorkPerson,
  WorkSession,
  WorkTask,
} from './types';
import { prReason, type RowProps, WorkRow } from './WorkRow';
import { Pending, useWidget } from './widgets';

interface StatusReporters {
  reporters: { login: string; machine: string; version: string | null; reportedAt: string }[];
}

export function MachinesPage({ login }: { login?: string }) {
  const { data, error, dataUpdatedAt } = useWidget<WorkModel>('work');
  const receivedAt = useReceivedAt(dataUpdatedAt);
  // Your tasks' collisions come with your Today, yours alone (src/widgets/collisions.ts).
  const { data: today } = useWidget<TodayModel>('today');
  const collisions = (today?.groups ?? [])
    .flatMap((g) => g.items)
    .flatMap((i) => (i.reason === 'collision' ? (i.collisions ?? []) : []));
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
  // Your sessions connected to Remote Control open at claude.ai (./sessionLinks.tsx).
  const mine = data?.people.find((p) => p.login.toLowerCase() === login?.toLowerCase());
  const sessionKeys = mine
    ? [
        ...mine.tasks.flatMap((t) => t.sessions.map((s) => `${t.machine}/${s.id}`)),
        ...mine.mainSessions.flatMap((m) => m.sessions.map((s) => `${m.machine}/${s.id}`)),
      ]
    : [];
  const links = useSessionLinks(sessionKeys.join(' '), sessionKeys.length > 0);
  // What they wait on, which you may answer from here (./asks.tsx).
  const asks = useAsks(sessionKeys.length > 0);
  if (!data || !login)
    return (
      <main className="page machines">
        <Pending error={error} />
      </main>
    );
  const same = (a: string | null | undefined) => a?.toLowerCase() === login.toLowerCase();
  const me = data.people.find((p) => same(p.login));
  const machines = me?.machines ?? [];
  const version = (machine: string) =>
    status?.reporters.find((r) => same(r.login) && r.machine === machine)?.version ?? null;
  // Sessions on a PC that reports, from the desktop app or the script, none of them with a link (once
  // the links are read): how to get them, an update first for a reporter too old to send them.
  const online = (m: WorkMachine) => Date.now() - Date.parse(m.reportedAt) <= data.offlineMs;
  const reporting = machines.filter((m) => online(m) && version(m.machine));
  const reportingSessions = reporting.flatMap((m) => sessionKeys.filter((k) => k.startsWith(`${m.machine}/`)));
  const noLink = links.ready && reportingSessions.length > 0 && !sessionKeys.some((k) => links.link(...splitKey(k)));
  const hint = linkHint(reporting.map((m) => version(m.machine)));
  return (
    // With no PC yet, the set-up reads at a reading width; with PCs, their lanes take the room.
    <main className={`page machines${!me || !machines.length ? ' none' : ''}`}>
      <p className="page-lead">
        Optional. With a reporter on your PC, Today shows your Claude sessions that wait for you, the reviews you are in
        the middle of and work with no PR yet. It sends names, times and counts, never code.
      </p>
      {!me || !machines.length ? (
        <section className="machine none">
          <h2 className="machine-title none">No reporter on any of your PCs</h2>
          <Reporter />
        </section>
      ) : (
        <>
          {noLink ? (
            <p className="muted machine-hint">
              {hint.update ? `${hint.update}, then turn` : 'Turn'} on <b>Enable Remote Control for all sessions</b> in
              Claude Code (<code>/config</code>, v2.1.199 or later): your sessions then open at claude.ai with{' '}
              <b>Open session</b>, here and on Today{hint.tray ? ', and a waiting one from the tray' : ''}.
            </p>
          ) : null}
          {machines.map((m) => (
            <Machine
              key={m.machine}
              link={(id: string) => links.link(m.machine, id)}
              asksOf={(id: string) => asks.of(m.machine, id)}
              person={me}
              m={m}
              version={version(m.machine)}
              collisions={collisions.filter((c) => c.machine === m.machine)}
              offline={Date.now() - Date.parse(m.reportedAt) > data.offlineMs}
              // By the Hub's clock, which decides: a browser clock ahead, or put forward since, would offer it early.
              forgettable={silentMs(m.reportedAt, data.computedAt, receivedAt, performance.now()) > data.offlineMs}
            />
          ))}
          <details className="machine-add">
            <summary className="fold">Another PC</summary>
            <Reporter />
          </details>
        </>
      )}
    </main>
  );
}

/**
 * When the model read at `stamp` reached the page, on the browser's steady clock
 * (performance.now()): correcting the PC's clock doesn't move it, so the time since
 * counts a PC's silence truly (./format.ts silentMs).
 */
function useReceivedAt(stamp: number): number {
  const [got, setGot] = useState(() => ({ stamp, at: performance.now() }));
  // Another model: noted while rendering, for this render to count from it already.
  const now = got.stamp === stamp ? got : { stamp, at: performance.now() };
  if (now !== got) setGot(now);
  return now.at;
}

function Machine({
  person,
  m,
  version,
  offline,
  forgettable,
  collisions,
  link,
  asksOf,
}: {
  link: (session: string) => string | null;
  asksOf: (session: string) => Ask[];
  person: WorkPerson;
  m: WorkMachine;
  version: string | null;
  offline: boolean;
  /** Silent long enough by the Hub's clock for it to be forgotten. */
  forgettable: boolean;
  collisions: Collision[];
}) {
  const { machine, reportedAt } = m;
  const id = useId();
  // An offline PC alone: one still reporting would come back at its next report.
  const forget = useForgetPc({ machine, offline: offline && forgettable });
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
        {forget.button}
      </header>
      {forget.line}
      <Setup m={m} version={version} />
      {tasks.length || main.length ? (
        <ul className="rows">
          {ordered.map((t) => (
            <TaskRow
              key={t.name}
              t={t}
              offline={offline}
              collisions={collisions.filter((c) => c.task === t.name)}
              link={offline ? null : link(rowSession(t.sessions)?.id ?? '')}
              asks={offline ? [] : t.sessions.flatMap((s) => asksOf(s.id))}
            />
          ))}
          {main.map((s) => (
            <SessionRow
              key={s.id}
              s={s}
              machine={machine}
              offline={offline}
              link={offline ? null : link(s.id)}
              asks={offline ? [] : asksOf(s.id)}
            />
          ))}
        </ul>
      ) : (
        <p className="empty">No task and no Claude session on it now.</p>
      )}
    </section>
  );
}

/** What the PC's reporter tells of its setup, when something needs doing (the script before version 10 tells nothing). */
function Setup({ m, version }: { m: WorkMachine; version: string | null }) {
  const notes = setupNotes(m, version);
  if (!notes.length) return null;
  return (
    <ul className="machine-setup">
      {notes.map((n) => (
        <li key={n} className="tone-amber">
          {n}
        </li>
      ))}
    </ul>
  );
}

/** " for 30 hours", " for 2 days": how long since, for a sentence. */
function since(at: string | null): string {
  if (!at) return '';
  const h = Math.max(1, Math.floor((Date.now() - Date.parse(at)) / 3600_000));
  return h < 48 ? ` for ${h} hours` : ` for ${Math.floor(h / 24)} days`;
}

/** A task's work at risk, in words: what to do, and how much only this PC holds. */
export function riskText(r: TaskRisk, t: Pick<WorkTask, 'upstream'>): string {
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  if (r.kind === 'unpushed')
    return `${t.upstream === 'none' ? 'Never pushed' : 'Push it'}: ${n(r.commits, 'commit')} only on this PC`;
  return `Commit it: ${n(r.files, 'file')} uncommitted, untouched${since(r.since)}`;
}

/** What a Hub tool call did, in a few words; null for one that names no issue or PR. */
const HUB_WORDS: Record<string, (n: number) => string> = {
  issue: (n) => `read #${n}`,
  pull_request: (n) => `read PR #${n}`,
  draft: (n) => `drafted on #${n}`,
  discard_draft: (n) => `discarded a draft on #${n}`,
};

/** A task's latest calls to the Hub's MCP tools (its sessions'), newest first, each once: "read #904, drafted on #904". */
export function hubCalls(sessions: WorkSession[], max = 3): string | null {
  const calls = sessions
    .flatMap((s) => s.hub ?? [])
    .filter((c) => c.number != null && HUB_WORDS[c.tool])
    .sort((a, b) => b.at.localeCompare(a.at));
  const words: string[] = [];
  for (const c of calls) {
    const w = HUB_WORDS[c.tool]?.(c.number as number);
    if (w && !words.includes(w)) words.push(w);
    if (words.length >= max) break;
  }
  return words.length ? `on the Hub: ${words.join(', ')}` : null;
}

/**
 * The status line a task's agents set (set_status), in their words: “writing
 * the gaze tests”. A working or waiting session's first, the newest.
 */
function statusLine(sessions: WorkSession[]): string | null {
  const live = (x: WorkSession) => (x.state === 'idle' ? 0 : 1);
  const s = sessions
    .filter((x) => x.status)
    .sort((a, b) => live(b) - live(a) || (b.status?.at ?? '').localeCompare(a.status?.at ?? ''))[0]?.status;
  return s ? `“${s.text}”` : null;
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

/** The people a task's row names its collisions with, at most. */
const SHOWN_COLLISIONS = 3;

/** "bo", "bo and cy", "bo, cy and 3 others", as src/widgets/collisions.ts peopleWords (not bundled here). */
function peopleWords(logins: string[]): string {
  if (logins.length <= 2) return logins.join(' and ');
  const rest = logins.length - 2;
  return `${logins.slice(0, 2).join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
}

/**
 * "bo (fix/hud-904, PR #45) is on #904 too, and changes src/hud.rs +1 too":
 * someone else's work this task runs into.
 */
function collisionText(c: Collision): string {
  const where = [...c.tasks.map((t) => t.branch ?? t.name), ...c.prs.map((n) => `PR #${n}`)];
  const on = c.issues.length ? `is on ${c.issues.map((n) => `#${n}`).join(', ')} too` : null;
  const shown = c.paths.slice(0, 3);
  const more = c.pathCount - shown.length;
  const files = c.pathCount ? `changes ${shown.join(', ')}${more > 0 ? ` +${more}` : ''} too` : null;
  const what = [on, files].filter(Boolean).join(', and ') || 'is on the same work';
  return `${c.with}${where.length ? ` (${[...new Set(where)].join(', ')})` : ''} ${what}`;
}

const splitKey = (k: string): [string, string] => {
  const at = k.lastIndexOf('/');
  return [k.slice(0, at), k.slice(at + 1)];
};

/**
 * The session a task's line speaks of, and opens: the one waiting, else working, else the latest. Another
 * of its sessions, connected or not, is never what its button opens.
 */
export function rowSession(sessions: WorkSession[]): WorkSession | undefined {
  const rank = { waiting: 0, working: 1, idle: 2 } as const;
  return [...sessions].sort(
    (a, b) => rank[a.state] - rank[b.state] || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''),
  )[0];
}

function TaskRow({
  t,
  offline,
  collisions,
  link,
  asks,
}: {
  t: WorkTask;
  offline: boolean;
  collisions: Collision[];
  link: string | null;
  asks: Ask[];
}) {
  const waiting = offline ? undefined : t.sessions.find((s) => s.state === 'waiting');
  const pr: PrView | null = t.pr ?? null;
  const risk = t.risks[0];
  const reason: RowProps['reason'] = waiting
    ? sessionReason(waiting, offline)
    : risk
      ? { text: riskText(risk, t), tone: 'amber' }
      : collisions.length
        ? { text: `Running into ${peopleWords(collisions.map((c) => c.with))}`, tone: 'amber' }
        : pr
          ? (prReason(pr) ?? { text: `PR #${pr.number}` })
          : t.review
            ? { text: `Reviewing #${t.review.number}` }
            : { text: 'No PR yet', tone: 'amber' };
  const detail: ReactNode[] = [
    t.branch,
    // The first few by name: a task every translation PR runs into would fill the row.
    ...collisions.slice(0, SHOWN_COLLISIONS).map(collisionText),
    collisions.length > SHOWN_COLLISIONS
      ? `and ${collisions.length - SHOWN_COLLISIONS} more ${collisions.length - SHOWN_COLLISIONS === 1 ? 'person' : 'people'}`
      : null,
    // A risk already counts them: "Never pushed: 3 commits", "4 files uncommitted".
    t.ahead && !t.risks.some((r) => r.kind === 'unpushed')
      ? `${t.ahead} commit${t.ahead === 1 ? '' : 's'} ahead`
      : null,
    t.changedFiles && !t.risks.some((r) => r.kind === 'uncommitted')
      ? `${t.changedFiles} file${t.changedFiles === 1 ? '' : 's'} changed`
      : null,
    // A second risk, or the one a waiting session's reason hides.
    ...t.risks.filter((r) => r !== (waiting ? undefined : risk)).map((r) => riskText(r, t)),
    // Not for a review checkout (someone else's branch) nor a merged one (gone on the remote).
    t.rulesBehind?.length && !t.review && t.upstream !== 'gone' ? 'agent rules behind main: merge main' : null,
    statusLine(t.sessions),
    hubCalls(t.sessions),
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
      end={link ? <OpenSession url={link} what={`${t.name} · ${t.machine}`} /> : null}
    >
      <AskList asks={asks} />
    </WorkRow>
  );
}

function SessionRow({
  s,
  machine,
  offline,
  link,
  asks,
}: {
  s: WorkSession;
  machine: string;
  offline: boolean;
  link: string | null;
  asks: Ask[];
}) {
  const reason = sessionReason(s, offline);
  return (
    <WorkRow
      kind="session"
      title="main checkout"
      rail={reason?.tone ?? null}
      reason={reason ?? { text: 'Idle' }}
      detail={
        [
          s.reviewing ? `on #${s.reviewing.number} ${s.reviewing.title}` : s.pr ? `on #${s.pr}` : null,
          statusLine([s]),
          hubCalls([s]),
        ]
          .filter(Boolean)
          .join(' · ') || null
      }
      since={s.lastAt}
      sinceTitle="Last event"
      end={link ? <OpenSession url={link} what={`main checkout · ${machine}`} /> : null}
    >
      <AskList asks={asks} />
    </WorkRow>
  );
}
