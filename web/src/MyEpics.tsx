// "Your epics" (src/widgets/my-epics.ts): the epics of the reader's Areas,
// on Today's side column and on Contribute, only for someone who has some.
// One row each: its name, how much is closed, a thin progress line and how
// many issues are left to take. A row opens in place, one at a time: what
// else moves in it, the first issues to take (each opens its panel) and the
// epic's page. Epics sharing a title's prefix ("1.0 Crashes: …") sit under it,
// once, with what they have left to take together, their names read without
// it; the other epics follow under "Other epics" (web/src/epicGroups.ts).

import { IconArrowRight, IconBrandGithubFilled, IconChevronRight } from '@tabler/icons-react';
import { useState } from 'react';
import { sectionsOf } from './epicGroups';
import { useOpenIssue } from './IssuePanel';
import { epicPath, follow, issuePath } from './route';
import { Ago } from './time';
import type { MyEpic } from './types';

export function MyEpics({ epics }: { epics: MyEpic[] | undefined }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!epics?.length) return null;
  const toTake = epics.reduce((n, e) => n + e.toTake, 0);
  const sections = sectionsOf(epics);
  // One section with no prefix is the plain list: no heading over it.
  const headed = sections.some((s) => s.group);
  return (
    <section className="side-panel my-epics" aria-labelledby="my-epics">
      <header className="my-epics-head">
        <h3 id="my-epics" className="my-epics-title">
          Your epics
        </h3>
        <span className="my-epics-total">{toTake} to take</span>
      </header>
      {sections.map((s) => {
        const label = s.group ?? 'Other epics';
        const id = `my-epics-${label.replace(/[^A-Za-z0-9]+/g, '-')}`;
        return (
          <div key={label} className="my-epics-section">
            {headed ? (
              <h4 id={id} className="my-epics-section-head">
                <span className="my-epics-label">{label}</span>
                <span className="my-epics-section-n" title={`${s.toTake} to take`}>
                  {s.toTake}
                </span>
              </h4>
            ) : null}
            <ul className="my-epics-list" aria-labelledby={headed ? id : undefined}>
              {s.items.map(({ epic, name }) => (
                <EpicRow
                  key={epic.number}
                  epic={epic}
                  name={name}
                  open={open === epic.number}
                  onToggle={() => setOpen(open === epic.number ? null : epic.number)}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

function EpicRow({
  epic: e,
  name,
  open,
  onToggle,
}: {
  epic: MyEpic;
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  const openIssue = useOpenIssue();
  const moving = [
    { n: e.inProgress, label: 'in progress', tone: 'progress' },
    { n: e.withQa, label: 'with the QA', tone: 'qa' },
    { n: e.waitingReporter, label: 'waiting on the reporter', tone: 'waiting' },
  ].filter((m) => m.n > 0);
  return (
    <li className={`my-epic${open ? ' open' : ''}`}>
      <button
        type="button"
        className="my-epic-top"
        aria-expanded={open}
        aria-label={`${e.title}: ${e.toTake} to take`}
        onClick={onToggle}
      >
        <span className="my-epic-text">
          <span className="my-epic-name">{name}</span>
          <span className="my-epic-sub">
            {e.done}/{e.total} closed
          </span>
        </span>
        <span className="my-epic-take">
          <b className="my-epic-take-n">{e.toTake}</b>
          <small className="my-epic-take-l">to take</small>
        </span>
      </button>
      <div className="my-epic-meter" role="img" aria-label={`${e.percent}% closed`}>
        <span style={{ width: `${e.percent}%` }} />
      </div>
      {open ? (
        <div className="my-epic-body">
          {moving.length ? (
            <div className="my-epic-chips">
              {moving.map((m) => (
                <span key={m.tone} className="my-epic-chip">
                  <i className={`my-epic-dot my-epic-dot-${m.tone}`} aria-hidden="true" />
                  {m.n} {m.label}
                </span>
              ))}
            </div>
          ) : null}
          {e.next.length ? (
            <>
              <p className="my-epics-label">Next to take</p>
              <ol className="my-epic-next" aria-label={`Next to take in ${e.title}`}>
                {e.next.map((i) => (
                  <li key={i.number}>
                    <a className="my-epic-issue" href={issuePath(i.number)} onClick={openIssue(i.number)}>
                      <span className="my-epic-issue-text">
                        <span className="my-epic-issue-title">
                          <span className="pr-number">#{i.number}</span> {i.title}
                        </span>
                        <span className="my-epic-issue-meta">
                          {i.priority ? (
                            <span
                              className={
                                i.priority === 'Urgent' ? 'tone-danger' : i.priority === 'High' ? 'tone-warn' : ''
                              }
                            >
                              {i.priority} ·{' '}
                            </span>
                          ) : null}
                          waiting <Ago at={i.since} />
                        </span>
                      </span>
                      <IconChevronRight size={14} aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ol>
            </>
          ) : null}
          <div className="my-epic-actions">
            <a className="button my-epic-open" href={epicPath(e.number)} onClick={follow(epicPath(e.number))}>
              Open the epic <IconArrowRight size={15} aria-hidden="true" />
            </a>
            <a
              className="icon-button my-epic-github"
              href={e.url}
              target="_blank"
              rel="noreferrer"
              title="On GitHub"
              aria-label={`#${e.number} on GitHub`}
            >
              <IconBrandGithubFilled size={16} />
            </a>
          </div>
        </div>
      ) : null}
    </li>
  );
}
