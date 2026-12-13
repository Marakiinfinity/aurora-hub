// My machines (/machines): your PCs that run a reporter (opt-in, for devs and
// contributors: docs/reporter.md), each with its reporter and version, when
// it last reported, and its tasks and Claude sessions, waiting ones first;
// work at risk (commits on no remote, files left uncommitted) and what the
// desktop app tells of its setup (Claude's hook, agent rules behind main).
// Drawn from the Work in progress model (src/widgets/work.ts: you, as the
// card has you) and the Hub status' reporters (their versions); no rule of
// its own. With no reporter, how to set one up: nothing else needs one.

import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { type Ask, AskList, useAsks } from './asks';
import { reporterKind } from './format';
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
import { useWidget } from './widgets';

interface StatusReporters {
  reporters: { login: string; machine: string; version: string | null; reportedAt: string }[];
}

export function MachinesPage({ login }: { login?: string }) {
  const { data, error } = useWidget<WorkModel>('work');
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
  if (error && !data) return <p className="empty page">Your machines could not be read ({String(error)}).</p>;
  if (!data || !login) return <p className="empty page">Loading…</p>;
  const same = (a: string | null | undefined) => a?.toLowerCase() === login.toLowerCase();
  const me = data.people.find((p) => same(p.login));
  const machines = me?.machines ?? [];
  const version = (machine: string) =>
    status?.reporters.find((r) => same(r.login) && r.machine === machine)?.version ?? null;
  // Sessions on a desktop app's PC that reports, none of them with a link (once the links are read):
  // how to get them, an update first for an app too old to send them.
  const online = (m: WorkMachine) => Date.now() - Date.parse(m.reportedAt) <= data.offlineMs;
  const apps = machines.filter((m) => online(m) && version(m.machine)?.startsWith('app-'));
  const appSessions = apps.flatMap((m) => sessionKeys.filter((k) => k.startsWith(`${m.machine}/`)));
  const noLink = links.ready && appSessions.length > 0 && !sessionKeys.some((k) => links.link(...splitKey(k)));
  const tooOld = apps.some((m) => !sendsLinks(version(m.machine)));
  return (
    <main className="page machines">
      <p className="page-lead">
        Optional. Your PCs report their tasks and Claude sessions: names, times and counts, the files they change that
        main has (to tell you when someone else changes them too), the agent rule files main changed, the issues your
        agents read on the Hub and the status they set, never code.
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
          {noLink ? (
            <p className="muted machine-hint">
              {tooOld ? `Update the desktop app to ${LINKS_FROM} or later, then turn` : 'Turn'} on{' '}
              <b>Enable Remote Control for all sessions</b> in Claude Code (<code>/config</code>, v2.1.199 or later):
              your sessions then open at claude.ai with <b>Open session</b>, here and on Today, and a waiting one from
              the tray.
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

function Machine({
  person,
  m,
  version,
  offline,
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
  collisions: Collision[];
}) {
  const { machine, reportedAt } = m;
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
      <Setup m={m} />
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

/** What the desktop app tells of the PC's setup, when something needs doing; nothing from the script. */
function Setup({ m }: { m: WorkMachine }) {
  const notes: string[] = [];
  if (m.hook === 'off')
    notes.push("Claude's hook is off: its sessions don't show here. Turn it on in the desktop app's settings.");
  if (m.hook === 'partial')
    notes.push("Claude's hook is only partly set (an older version's): restart the desktop app to set it again.");
  if (m.rulesBehind?.length)
    notes.push(
      `The main checkout's agent rules are behind main (${m.rulesBehind.join(', ')}): agents started there follow the old ones until it is up to date with main.`,
    );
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

/** The desktop app's first version to send a session's Remote Control id. */
const LINKS_FROM = '0.3.0';
/** Whether a desktop app's version (`app-0.3.0`) sends them. */
function sendsLinks(v: string | null): boolean {
  const [a = 0, b = 0, c = 0] = (v?.replace(/^app-/, '') ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [x = 0, y = 0, z = 0] = LINKS_FROM.split('.').map(Number);
  return a !== x ? a > x : b !== y ? b > y : c >= z;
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
