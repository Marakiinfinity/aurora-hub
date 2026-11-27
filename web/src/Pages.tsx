// The person, epic and milestone pages (/person/<login>, /epic/<n>,
// /milestone/<n>): each gathers what the cards scatter, computed on the Hub
// (src/widgets/pages.ts). Names, epics and milestones link here from the
// cards, the side panel, Ship and search. And the QA page (/qa), from the
// bar's views: the issues given to a QA (src/widgets/qa.ts).

import { IconArrowLeft, IconBrandGithubFilled, IconFilter, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { epicPath, follow, navigate, prPath, setLens, signIn } from './route';
import { Ago, Since } from './time';
import type {
  EpicPageModel,
  IssueGroup,
  MilestonePageModel,
  PageIssue,
  PersonModel,
  PlacedPr,
  PrView,
  QaIssue,
  QaPageModel,
} from './types';

/** A page's data; refreshed every minute and when the Hub pushes a change (live.ts). */
function usePage<T>(path: string) {
  return useQuery<T>({
    queryKey: ['page', path],
    staleTime: 10_000,
    refetchInterval: 60_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as T;
    },
  });
}

function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · Aurora Hub`;
    return () => {
      document.title = 'Aurora Hub';
    };
  }, [title]);
}

/** Someone's names, comma separated, each to their page. */
function People({ logins }: { logins: string[] }) {
  return (
    <>
      {logins.map((l, k) => (
        <span key={l}>
          {k ? ', ' : ''}
          <PersonLink login={l} />
        </span>
      ))}
    </>
  );
}

function Shell({
  title,
  github,
  children,
  actions,
}: {
  title: ReactNode;
  github?: string | null;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <main className="page">
      <header className="page-head">
        <a className="icon-button" href="/" title="Back to the dashboard" onClick={follow('/')}>
          <IconArrowLeft size={16} />
        </a>
        <h2>{title}</h2>
        {actions}
        {github ? (
          <a className="button" href={github} target="_blank" rel="noreferrer">
            <IconBrandGithubFilled size={16} />
            GitHub
          </a>
        ) : null}
      </header>
      {children}
    </main>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="card page-section">
      <header className="card-head">
        <h2>{title}</h2>
        {count != null ? <span className="count">{count}</span> : null}
      </header>
      <div className="card-body">{children}</div>
    </section>
  );
}

function Status({ error, what, invalid }: { error: unknown; what: string; invalid?: string }) {
  if (!error) return <p className="empty">Loading…</p>;
  const code = (error as Error).message;
  if (code === '404') return <p className="empty">The Hub doesn't have {what}.</p>;
  if (code === '400') return <p className="empty">{invalid ?? `That address names no ${what}.`}</p>;
  // The reader's access leaves it out (src/access/).
  if (code === '403') return <p className="empty">Not in your access: a planner decides who sees {what}.</p>;
  return (
    <p className="empty">
      {what} could not be read ({code}).
    </p>
  );
}

function Meter({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="page-meter">
      <div className="meter">
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="muted">
        {pct}% · {done} closed of {total}
      </span>
    </div>
  );
}

/** An open PR with its lane, as on Ship. */
function PlacedRow({ p }: { p: PlacedPr }) {
  const open = useOpenPr()(p.pr.number);
  return (
    <li className={`pr status-${p.pr.status}`}>
      <div className="pr-head">
        <a className="pr-number" href={prPath(p.pr.number)} onClick={open}>
          #{p.pr.number}
        </a>
        <a className="pr-title" href={prPath(p.pr.number)} onClick={open} title={p.pr.title}>
          {p.pr.title}
        </a>
      </div>
      <div className="pr-meta">
        <span className={`tag ${p.onHold ? 'tone-muted' : 'tone-violet'}`}>{p.onHold ? 'ON HOLD' : p.laneLabel}</span>
        <span className="tag tone-muted">{p.why}</span>
        {p.pr.conflicting ? <span className="tag tone-danger">needs rebase</span> : null}
        <span className={`ago age-${p.age}`} title="In this lane since">
          <Ago at={p.since} />
        </span>
      </div>
    </li>
  );
}

function PrLine({ pr }: { pr: PrView }) {
  const open = useOpenPr()(pr.number);
  return (
    <li className={`pr status-${pr.status}`}>
      <div className="pr-head">
        <a className="pr-number" href={prPath(pr.number)} onClick={open}>
          #{pr.number}
        </a>
        <a className="pr-title" href={prPath(pr.number)} onClick={open} title={pr.title}>
          {pr.title}
        </a>
      </div>
      <div className="pr-meta">
        {pr.author ? <PersonLink login={pr.author} /> : null}
        <span className="ago">
          <Ago at={pr.updatedAt} />
        </span>
      </div>
    </li>
  );
}

function IssueRow({ i }: { i: PageIssue }) {
  const epic = i.type === 'Epic';
  return (
    <li className="pr">
      <div className="pr-head">
        <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
          #{i.number}
        </a>
        {epic ? (
          <a className="pr-title" href={epicPath(i.number)} onClick={follow(epicPath(i.number))} title={i.title}>
            {i.title}
          </a>
        ) : (
          <a className="pr-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
            {i.title}
          </a>
        )}
      </div>
      <div className="pr-meta">
        {i.type ? <span className="tag tone-muted">{i.type}</span> : null}
        {i.sub ? (
          <span className="muted">
            {i.sub.done}/{i.sub.total} done
          </span>
        ) : null}
        {i.assignees.length ? (
          <span className="author">
            <People logins={i.assignees} />
          </span>
        ) : (
          <span className="muted">nobody</span>
        )}
        {i.pr ? <IssuePr p={i.pr} /> : null}
        <span className="ago">{i.state === 'closed' ? <Ago at={i.closedAt} /> : <Ago at={i.updatedAt} />}</span>
      </div>
    </li>
  );
}

function IssuePr({ p }: { p: PlacedPr }) {
  const open = useOpenPr()(p.pr.number);
  return (
    <a className={`tag tone-violet`} href={prPath(p.pr.number)} onClick={open} title={`${p.pr.title}: ${p.laneLabel}`}>
      PR #{p.pr.number} · {p.laneLabel}
    </a>
  );
}

function Groups({ groups, empty }: { groups: IssueGroup[]; empty: string }) {
  if (!groups.length) return <p className="empty">{empty}</p>;
  return (
    <>
      {groups.map((g) => (
        <div key={g.status}>
          <h3>
            {g.status} <span className="muted">{g.items.length}</span>
          </h3>
          <ul className="prs">
            {g.items.map((i) => (
              <IssueRow key={i.number} i={i} />
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function Issues({ items, empty }: { items: PageIssue[]; empty: string }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <ul className="prs">
      {items.map((i) => (
        <IssueRow key={i.number} i={i} />
      ))}
    </ul>
  );
}

/** A due date, in the future as much as the past: "Since" only counts back. */
const dueDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const countOf = (groups: IssueGroup[]) => groups.reduce((n, g) => n + g.items.length, 0);

export function PersonPage({ login }: { login: string }) {
  const { data, error } = usePage<PersonModel>(`/api/people/${encodeURIComponent(login)}`);
  useTitle(data?.login ?? login);
  const who = data?.login ?? login;
  return (
    <Shell
      title={
        <span className="person-title">
          {who}
          {data?.lastActive ? (
            <span className="muted">
              {' '}
              · last active <Since at={data.lastActive} />
            </span>
          ) : null}
        </span>
      }
      github={`https://github.com/${encodeURIComponent(who)}`}
      actions={
        <a
          className="button"
          href={`/ship?f=${encodeURIComponent(`author:${who}`)}`}
          title="Ship, filtered to their PRs"
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            setLens(`author:${who}`);
            navigate('/ship');
          }}
        >
          Their PRs on Ship
        </a>
      }
    >
      {!data ? (
        <Status error={error} what={`anyone called ${login}`} invalid={`${login} is not a GitHub login.`} />
      ) : (
        <>
          <Section title="Their PRs" count={data.prs.length}>
            {data.prs.length ? (
              <ul className="prs">
                {data.prs.map((p) => (
                  <PlacedRow key={p.pr.number} p={p} />
                ))}
              </ul>
            ) : (
              <p className="empty">No open PR.</p>
            )}
          </Section>
          <Section title="Reviewing" count={data.reviewing.length}>
            {data.reviewing.length ? (
              <>
                <h3>Now</h3>
                <ul className="prs">
                  {data.reviewing.map((p) => (
                    <PrLine key={p.number} pr={p} />
                  ))}
                </ul>
              </>
            ) : null}
            <h3>Next</h3>
            {data.next.length ? (
              <ul className="prs">
                {data.next.map((p) => (
                  <PrLine key={p.number} pr={p} />
                ))}
              </ul>
            ) : (
              <p className="empty">
                {data.nextLimited ? 'Nothing within their limits.' : 'Nothing waits for a review from them.'}
              </p>
            )}
            {data.nextLimited ? (
              <p className="hint lens-hidden">
                {data.nextLimited} left out by the limits of their profile or the team focus
              </p>
            ) : null}
          </Section>
          <Section title="Issues" count={countOf(data.issues)}>
            <Groups groups={data.issues} empty="No open issue assigned." />
            {data.epics.length ? (
              <>
                <h3>Epics</h3>
                <Issues items={data.epics} empty="" />
              </>
            ) : null}
          </Section>
          {data.work?.tasks.length ? (
            <Section title="Agent tasks" count={data.work.tasks.length}>
              <ul className="prs">
                {data.work.tasks.map((t) => (
                  <li key={`${t.machine}/${t.name}`} className="pr">
                    <div className="pr-head">
                      <span className="pr-title">{t.name}</span>
                    </div>
                    <div className="pr-meta">
                      <span className="muted">{t.machine}</span>
                      {t.pr ? <TaskPr number={t.pr.number} /> : null}
                      {t.sessions.some((s) => s.state === 'waiting') ? (
                        <span className="tag tone-amber">waiting for them</span>
                      ) : null}
                      <span className="ago">
                        <Ago at={t.lastActivityAt} />
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
          <Section title="Merged lately" count={data.merged.length}>
            {data.merged.length ? (
              <ul className="prs">
                {data.merged.map((m) => (
                  <MergedLine key={m.number} m={m} />
                ))}
              </ul>
            ) : (
              <p className="empty">Nothing merged yet.</p>
            )}
          </Section>
        </>
      )}
    </Shell>
  );
}

function TaskPr({ number }: { number: number }) {
  const open = useOpenPr()(number);
  return (
    <a className="tag tone-violet" href={prPath(number)} onClick={open}>
      PR #{number}
    </a>
  );
}

function MergedLine({ m }: { m: PersonModel['merged'][number] }) {
  const open = useOpenPr()(m.number);
  return (
    <li className="pr status-success">
      <div className="pr-head">
        <a className="pr-number" href={prPath(m.number)} onClick={open}>
          #{m.number}
        </a>
        <a className="pr-title" href={prPath(m.number)} onClick={open} title={m.title}>
          {m.title}
        </a>
      </div>
      <div className="pr-meta">
        <span className="ago">
          <Ago at={m.at} />
        </span>
      </div>
    </li>
  );
}

export function EpicPage({ number }: { number: number }) {
  const { data, error } = usePage<EpicPageModel>(`/api/epics/${number}`);
  useTitle(data ? `${data.epic.title}` : `Epic #${number}`);
  return (
    <Shell title={data ? `Epic #${number} · ${data.epic.title}` : `Epic #${number}`} github={data?.epic.url}>
      {!data ? (
        <Status error={error} what={`epic #${number}`} />
      ) : (
        <>
          <section className="card page-section">
            <div className="card-body page-summary">
              {data.epic.sub ? <Meter done={data.epic.sub.done} total={data.epic.sub.total} /> : null}
              <p className="muted">
                {data.epic.state === 'closed' ? 'Closed. ' : ''}
                {data.people.length ? (
                  <>
                    Open work with{' '}
                    {data.people.map((p, k) => (
                      <span key={p.login}>
                        {k ? ', ' : ''}
                        <PersonLink login={p.login} /> ({p.open})
                      </span>
                    ))}
                  </>
                ) : (
                  'Nobody is assigned its open issues.'
                )}
              </p>
            </div>
          </section>
          <Section title="Open" count={countOf(data.open)}>
            <Groups groups={data.open} empty="No open sub-issue." />
          </Section>
          <Section title="Closed lately" count={data.closed.length}>
            <Issues items={data.closed} empty="None closed yet." />
          </Section>
        </>
      )}
    </Shell>
  );
}

export function MilestonePage({ number }: { number: number }) {
  const { data, error } = usePage<MilestonePageModel>(`/api/milestones/${number}`);
  useTitle(data ? data.milestone.title : `Milestone #${number}`);
  const m = data?.milestone;
  return (
    <Shell title={m ? m.title : `Milestone #${number}`} github={m?.url}>
      {!data || !m ? (
        <Status error={error} what={`milestone #${number}`} />
      ) : (
        <>
          <section className="card page-section">
            <div className="card-body page-summary">
              <Meter done={m.closed} total={m.open + m.closed} />
              <p className="muted">
                {m.state === 'closed' ? 'Closed. ' : ''}
                {m.dueOn ? (
                  <span className={m.overdue ? 'tone-danger' : ''}>
                    Due {dueDate(m.dueOn)}
                    {m.overdue ? ', overdue' : ''}.{' '}
                  </span>
                ) : (
                  'No due date. '
                )}
                {data.people.length ? (
                  <>
                    Open work with{' '}
                    {data.people.map((p, k) => (
                      <span key={p.login}>
                        {k ? ', ' : ''}
                        <PersonLink login={p.login} /> ({p.open})
                      </span>
                    ))}
                  </>
                ) : null}
              </p>
            </div>
          </section>
          {data.epics.length ? (
            <Section title="Epics" count={data.epics.length}>
              <Issues items={data.epics} empty="" />
            </Section>
          ) : null}
          <Section title="Open" count={countOf(data.open)}>
            <Groups groups={data.open} empty="No open issue." />
          </Section>
          <Section title="Closed lately" count={data.closed.length}>
            <Issues items={data.closed} empty="None closed yet." />
          </Section>
        </>
      )}
    </Shell>
  );
}

/** An issue given to a QA: its board column, who works on it, and its QA when the list isn't theirs. */
function QaRow({ i, showQa }: { i: QaIssue; showQa?: boolean }) {
  return (
    <li className="pr">
      <div className="pr-head">
        <a className="pr-number" href={i.url} target="_blank" rel="noreferrer">
          #{i.number}
        </a>
        <a className="pr-title" href={i.url} target="_blank" rel="noreferrer" title={i.title}>
          {i.title}
        </a>
      </div>
      <div className="pr-meta">
        {i.status ? <span className="tag tone-muted">{i.status}</span> : null}
        {i.unlabelled ? (
          <span className="tag tone-warn" title="A QA is named on the board, but the issue lacks the qa-assigned label">
            no qa-assigned label
          </span>
        ) : null}
        {showQa ? (
          i.qa ? (
            <span className="author">
              QA <PersonLink login={i.qa} />
            </span>
          ) : (
            <span className="muted">no QA named</span>
          )
        ) : null}
        {i.assignees.length ? (
          <span className="author">
            <People logins={i.assignees} />
          </span>
        ) : null}
        <span className="ago" title={i.closedAt ? 'Closed' : 'Updated'}>
          <Ago at={i.closedAt ?? i.updatedAt} />
        </span>
      </div>
    </li>
  );
}

const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function QaPage() {
  const { data, error } = usePage<QaPageModel>('/api/qa');
  // One QA's issues only: their row's filter button.
  const [who, setWho] = useState<string | null>(null);
  useTitle('QA');
  const open = data?.open.filter((g) => !who || same(g.qa, who)) ?? [];
  const done = data?.done.filter((i) => !who || same(i.qa, who)) ?? [];
  const t = data?.totals;
  const chosen = who ? data?.people.find((p) => same(p.login, who)) : undefined;
  return (
    <Shell
      title="QA"
      actions={
        who ? (
          <button
            type="button"
            className="button"
            aria-label={`${who} only: show every QA's issues`}
            title="Show every QA's issues"
            onClick={() => setWho(null)}
          >
            <IconX size={16} />
            {who} only
          </button>
        ) : null
      }
    >
      {!data || !t ? (
        <Status error={error} what="the QA issues" />
      ) : (
        <>
          <section className="card page-section">
            <div className="card-body page-summary">
              {chosen ? (
                <p className="muted">
                  <PersonLink login={chosen.login} /> tests {chosen.open} open {chosen.open === 1 ? 'issue' : 'issues'};{' '}
                  {chosen.doneRecent} done in the last {data.days} days, {chosen.doneAll} in all.
                </p>
              ) : null}
              <p className="muted">
                {chosen ? 'Every QA: ' : ''}
                {t.open} open {t.open === 1 ? 'issue' : 'issues'} with a QA
                {t.unnamed ? <span className="tone-warn">, {t.unnamed} with none named on the board</span> : null}.{' '}
                {t.doneRecent} done in the last {data.days} days, {t.doneAll} in all.
              </p>
            </div>
          </section>
          <Section title="QAs" count={data.people.length}>
            {data.people.length ? (
              <table className="qa-people">
                <thead>
                  <tr>
                    <th>QA</th>
                    <th title="Open issues the board names them for">Testing</th>
                    <th title={`Closed and Done in the last ${data.days} days`}>Done, {data.days} days</th>
                    <th title="Closed and Done, as far back as GitHub has them">Done, all</th>
                    <th>Last done</th>
                    <th aria-label="Filter" />
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.login} className={same(p.login, who) ? 'selected' : undefined}>
                      <td>
                        <PersonLink login={p.login} />
                      </td>
                      <td>{p.open}</td>
                      <td>{p.doneRecent}</td>
                      <td>{p.doneAll}</td>
                      <td className="muted">{p.lastDoneAt ? <Ago at={p.lastDoneAt} /> : 'never'}</td>
                      <td>
                        <button
                          type="button"
                          className={`icon-button${same(p.login, who) ? ' active' : ''}`}
                          title={`Only ${p.login}'s issues`}
                          aria-pressed={same(p.login, who)}
                          onClick={() => setWho(same(p.login, who) ? null : p.login)}
                        >
                          <IconFilter size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="empty">No QA is named on the board yet.</p>
            )}
          </Section>
          <Section title="Open" count={open.reduce((n, g) => n + g.items.length, 0)}>
            {open.length ? (
              open.map((g) => (
                <div key={g.qa ?? ''}>
                  <h3>
                    {g.qa ? <PersonLink login={g.qa} /> : <span className="tone-warn">No QA named</span>}{' '}
                    <span className="muted">{g.items.length}</span>
                  </h3>
                  <ul className="prs">
                    {g.items.map((i) => (
                      <QaRow key={i.number} i={i} />
                    ))}
                  </ul>
                </div>
              ))
            ) : (
              <p className="empty">No open issue given to {who ?? 'a QA'}.</p>
            )}
          </Section>
          <Section title={`Done in the last ${data.days} days`} count={done.length}>
            {done.length ? (
              <ul className="prs">
                {done.map((i) => (
                  <QaRow key={i.number} i={i} showQa={!who} />
                ))}
              </ul>
            ) : (
              <p className="empty">None done lately.</p>
            )}
          </Section>
        </>
      )}
    </Shell>
  );
}
