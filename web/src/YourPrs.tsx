// A contributor's own work on Contribute (src/widgets/your-prs.ts): their
// pull requests by whose move it is, each with its status in one plain
// sentence and a progress track; beside them their review slots, their
// machines (a reporter's, opt-in) and, until their first merge, a guide.
// No team-only term on these.

import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { sessionWhy, TRACK } from '../../src/domain/plain-words';
import { MyEpics } from './MyEpics';
import { follow } from './route';
import { Since } from './time';
import type { ExplainedPr, MyEpic, PrGroup, YourWork } from './types';
import { Tag, type Tone, WorkRow } from './WorkRow';

/** Whose move it is, in the order they are listed: also the My PRs page's (web/src/MyPrs.tsx). */
export const GROUPS: { id: PrGroup; label: string; tone: Tone | null }[] = [
  { id: 'you', label: 'Needs you', tone: 'amber' },
  { id: 'team', label: 'With the team', tone: null },
  { id: 'line', label: 'In line', tone: null },
  { id: 'parked', label: 'Not in review yet', tone: null },
];
const MACHINES = '/machines';

export function YourPrs({ yours }: { yours: YourWork }) {
  const count = (g: PrGroup) => yours.prs.filter((p) => p.group === g).length;
  return (
    <section className="your-prs" aria-labelledby="your-prs">
      <header className="your-prs-head">
        <h2 id="your-prs">Your pull requests</h2>
        <span className="muted">{yours.prs.length} open</span>
        <span className="spacer" />
        {GROUPS.filter((g) => g.id !== 'parked' && count(g.id)).map((g) => (
          <Tag key={g.id} tone={g.tone ?? 'muted'}>
            {count(g.id)} {g.label.toLowerCase()}
          </Tag>
        ))}
      </header>
      {yours.sessions.length ? (
        <div className="your-group">
          <h3 className="your-group-label tone-amber">Claude waits for you</h3>
          <ul className="rows">
            {yours.sessions.map((s) => (
              <WorkRow
                key={`${s.machine}-${s.task ?? ''}-${s.startedAt ?? ''}`}
                kind="session"
                title={sessionWhy(s.waitingFor).replace(/^a/, 'A')}
                rail="amber"
                detail={[s.machine, s.task, s.pr ? `PR #${s.pr.number}` : null].filter(Boolean).join(' · ')}
                since={s.since}
                sinceTitle="Waiting since"
              />
            ))}
          </ul>
        </div>
      ) : null}
      {yours.prs.length ? (
        GROUPS.filter((g) => count(g.id)).map((g) => (
          <div key={g.id} className="your-group">
            <h3 className={`your-group-label${g.tone ? ` tone-${g.tone}` : ''}`}>{g.label}</h3>
            <ul className="rows">
              {yours.prs
                .filter((p) => p.group === g.id)
                .map((p) => (
                  <YourPr key={p.pr.number} p={p} />
                ))}
            </ul>
          </div>
        ))
      ) : (
        <p className="stage-empty">
          <b>No open pull request.</b> <span className="muted">Claim an issue below, then open one.</span>
        </p>
      )}
    </section>
  );
}

/** One of their PRs: its status sentence and track; `chips`, more beside its own (My PRs: CI, the review claim). */
/** Broken (red CI, a conflict) is red, as on Today; another move of theirs amber; nobody else's coloured. */
const BROKEN = new Set(['ci-failed', 'conflict']);

export function YourPr({ p, chips }: { p: ExplainedPr; chips?: ReactNode }) {
  const tone: Tone | null = p.group === 'you' ? (BROKEN.has(p.reason) ? 'danger' : 'amber') : null;
  const [open, setOpen] = useState(false);
  return (
    <WorkRow
      kind="pr"
      prState={p.pr.draft ? 'draft' : p.reason === 'merge-queue' ? 'queue' : 'open'}
      title={p.pr.title}
      number={p.pr.number}
      url={p.pr.url}
      rail={tone}
      detail={
        <span className={`your-status${tone ? ` tone-${tone}` : ''}`}>
          {p.status.lead}
          {p.status.at ? (
            <>
              {' '}
              <Since at={p.status.at} />
            </>
          ) : null}
          {p.status.then}
        </span>
      }
      since={p.openedAt}
      sinceTitle="Opened"
    >
      <div className="your-pr-more">
        {p.agent || p.description || chips ? (
          <div className="your-chips">
            {chips}
            {p.agent ? <Tag tone="teal">Your agent is on it · {p.agent}</Tag> : null}
            {p.description ? (
              <button
                type="button"
                className="tag tone-amber your-desc"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {open ? <IconChevronDown size={12} aria-hidden /> : <IconChevronRight size={12} aria-hidden />}
                Description: {p.description.length} {p.description.length === 1 ? 'part' : 'parts'} missing
              </button>
            ) : null}
          </div>
        ) : null}
        <Track done={p.track.done} now={p.track.now} broken={BROKEN.has(p.reason)} />
      </div>
      {open && p.description ? (
        <ul className="your-desc-list" id={`desc-${p.pr.number}`}>
          {p.description.map((d) => (
            <li key={d}>{d}</li>
          ))}
          <li className="muted">The check's comment on the PR says how to fix each.</li>
        </ul>
      ) : null}
    </WorkRow>
  );
}

/**
 * Opened, Checks, Review, Ready, Merged: the steps done in green, and the next one amber when it is
 * theirs, violet when the team's, grey in line, red when the PR is broken: the one track of a PR, on
 * My PRs, Contribute and Today's side card.
 */
export function Track({ done, now, broken }: { done: number; now: ExplainedPr['track']['now']; broken: boolean }) {
  const label = `${TRACK.slice(0, done).join(', ') || 'Nothing'} done${now ? `; ${TRACK[done]} next` : ''}`;
  return (
    <div className="track" role="img" aria-label={label} title={label}>
      <div className="track-bar">
        {TRACK.map((s, i) => (
          <span
            key={s}
            className={`track-step${i < done ? ' done' : i === done && now ? ` now-${now}${broken ? ' broken' : ''}` : ''}`}
          />
        ))}
      </div>
      {/* The next step's name in ink and bold: done and next differ by more than their hue. */}
      <div className="track-labels" aria-hidden>
        {TRACK.map((s, i) => (
          <span key={s} className={i === done && now ? 'track-now' : undefined}>
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Beside them: their review slots, their machines, and the guide until a first merge. */
/** The side column; `epics`: the reader's "Your epics", first when they have area epics. */
export function YourSide({ yours, epics }: { yours: YourWork; epics?: MyEpic[] }) {
  const s = yours.slots;
  return (
    <aside className="your-side" aria-labelledby="your-side">
      <h2 id="your-side" className="visually-hidden">
        Around your work
      </h2>
      <MyEpics epics={epics} />
      {s ? (
        <section className="side-panel" aria-labelledby="your-slots">
          <h3 id="your-slots">Your review slots</h3>
          <p className="your-big">
            {s.inReview} of {s.limit}
          </p>
          <p className="muted">
            Up to {s.limit} of your pull requests are reviewed at once.
            {s.waiting.length
              ? ` ${s.waiting.map((n) => `#${n}`).join(', ')} ${s.waiting.length === 1 ? 'waits' : 'wait'} in line and ${s.waiting.length === 1 ? 'comes' : 'come'} back on ${s.waiting.length === 1 ? 'its' : 'their'} own when a slot frees up.`
              : ' None waits in line.'}
          </p>
        </section>
      ) : null}
      <section className="side-panel" aria-labelledby="your-machines">
        <h3 id="your-machines">
          <a href={MACHINES} onClick={follow(MACHINES)}>
            My machines
          </a>
        </h3>
        {yours.machines.length ? (
          <ul className="your-machines">
            {yours.machines.map((m) => (
              <li key={m.machine} className="your-machines-row">
                <span className={`dot ${m.online ? 'tone-teal' : 'tone-muted'}`} aria-hidden />
                <span className="your-machine">{m.machine}</span>
                <span className="muted">
                  {[m.tasks.join(', ') || null, m.working ? 'Claude working' : null, m.online ? null : 'offline']
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            Optional:{' '}
            <a className="prose-link" href={MACHINES} onClick={follow(MACHINES)}>
              the desktop app
            </a>{' '}
            shows your Claude sessions and work in progress here.
          </p>
        )}
      </section>
      {yours.merged ? null : (
        <section className="side-panel your-guide-panel" aria-labelledby="your-guide">
          <h3 id="your-guide">First time here?</h3>
          <ol className="your-guide">
            <li>
              Build the viewer on your machine
              {yours.repo ? (
                <>
                  {': '}
                  <a className="prose-link" href={`${yours.repo.url}#readme`} target="_blank" rel="noreferrer">
                    how
                  </a>
                </>
              ) : null}
              .
            </li>
            <li>Claim an issue offered to you: it is yours, nobody else can take it.</li>
            <li>
              Open a pull request from the template. Its title is <code>type(area): summary</code>, and the
              description's sections are checked.
            </li>
            {s ? (
              <li>
                Up to {s.limit} of your pull requests are reviewed at once; the others wait in line, and come back on
                their own.
              </li>
            ) : null}
          </ol>
          <p className="muted">This folds away after your first merged pull request.</p>
        </section>
      )}
    </aside>
  );
}
