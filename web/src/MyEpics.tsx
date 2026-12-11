// "Your epics" (src/widgets/my-epics.ts): the epics of the reader's Areas,
// on Today's side column and on Contribute, only for someone who has some.
// One row each: its name, how much is closed, a thin progress line and how
// many issues are left to take. A row opens in place, one at a time: what
// else moves in it, the first issues to take (each opens its panel) and the
// epic's page. Epics sharing a title's prefix ("1.0 Crashes: …") sit under
// it, their names read without it.

import { IconArrowRight, IconBrandGithubFilled, IconChevronRight } from '@tabler/icons-react';
import { useState } from 'react';
import { useOpenIssue } from './IssuePanel';
import { epicPath, follow, issuePath } from './route';
import { Ago } from './time';
import type { MyEpic } from './types';

/** A title's prefix before ": ", and the rest; no prefix without one. */
const split = (title: string): { group: string | null; name: string } => {
  const at = title.indexOf(': ');
  return at > 0 ? { group: title.slice(0, at), name: title.slice(at + 2) } : { group: null, name: title };
};

/** The epics in order, under the prefixes two or more of them share. */
function groupsOf(epics: MyEpic[]): { group: string | null; items: { epic: MyEpic; name: string }[] }[] {
  const count = new Map<string, number>();
  for (const e of epics) {
    const g = split(e.title).group;
    if (g) count.set(g, (count.get(g) ?? 0) + 1);
  }
  const out: { group: string | null; items: { epic: MyEpic; name: string }[] }[] = [];
  for (const e of epics) {
    const { group, name } = split(e.title);
    const shared = group && (count.get(group) ?? 0) > 1 ? group : null;
    const last = out[out.length - 1];
    const item = { epic: e, name: shared ? name : e.title };
    if (last && last.group === shared) last.items.push(item);
    else out.push({ group: shared, items: [item] });
  }
  return out;
}

export function MyEpics({ epics }: { epics: MyEpic[] | undefined }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!epics?.length) return null;
  const toTake = epics.reduce((n, e) => n + e.toTake, 0);
  return (
    <section className="side-panel my-epics" aria-labelledby="my-epics">
      <header className="my-epics-head">
        <h3 id="my-epics" className="my-epics-title">
          Your epics
        </h3>
        <span className="my-epics-total">{toTake} to take</span>
      </header>
      {groupsOf(epics).map((g) => (
        <div key={`${g.group ?? ''}-${g.items[0]?.epic.number}`} className="my-epics-group">
          {g.group ? <p className="my-epics-label">{g.group}</p> : null}
          <ul className="my-epics-list">
            {g.items.map(({ epic, name }) => (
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
      ))}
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
