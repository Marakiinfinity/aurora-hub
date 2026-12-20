// The person, epic and milestone pages (/person/<login>, /epic/<n>,
// /milestone/<n>): each gathers what the cards scatter, computed on the Hub
// (src/widgets/pages.ts). Names, epics and milestones link here from the
// cards, the side panel, Pull requests and search. And the QA page (/qa), from the
// sidebar: the issues given to a QA (src/widgets/qa.ts). And the
// contributor view (/contribute): the issues offered to someone to take,
// theirs, and their PRs (src/widgets/contribute.ts); a planner offers issues
// there.

import {
  IconArrowLeft,
  IconBrandGithubFilled,
  IconChevronDown,
  IconChevronRight,
  IconFilter,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Bench, benchLead } from './Bench';
import { ClaimButton } from './ClaimButton';
import { ConfirmLine } from './ConfirmLine';
import { type Failed, FailedAt, FailedLine } from './FailedLine';
import { useProfiles } from './names';
import { PersonLink } from './PersonLink';
import { api, put } from './Priorities';
import { useOpenPr } from './PrPanel';
import { PrList } from './PrRow';
import { closedOf, dueDate } from './progress';
import { QaPicker } from './QaPicker';
import { epicPath, follow, navigate, prPath, setLens, signIn, teamPath, useNavigations } from './route';
import { type GrantAnswer, openSettingsAt } from './Settings';
import { WorkList } from './Today';
import { Ago, Since } from './time';
import { setPageTitle } from './title';
import type {
  BenchModel,
  ClaimedIssue,
  ContributeModel,
  ContributePerson,
  EpicPageModel,
  IssueGroup,
  MilestonePageModel,
  OfferableIssue,
  OfferedIssue,
  PageIssue,
  PersonModel,
  PlacedPr,
  QaAssign,
  QaIssue,
  QaPageModel,
  SessionUser,
  TheirIssue,
} from './types';
import { UndoLine } from './UndoLine';
import { useViewAs, viewedPath } from './viewAs';
import { AvatarDot, Tag, WorkRow } from './WorkRow';
import { Pending } from './widgets';
import { YourPrs, YourSide } from './YourPrs';

/** A page's data; refreshed every minute and when the Hub pushes a change (live.ts); someone's under View as. */
function usePage<T>(own: string) {
  const path = viewedPath(useViewAs(), own);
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

export function useTitle(title: string) {
  useEffect(() => {
    setPageTitle(title);
    return () => {
      setPageTitle(null);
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

/**
 * A page's frame: back, one muted lead line, its tools and GitHub. The bar names the page
 * (useTitle): the lead never repeats the name (docs/design.md, "Pages").
 */
export function Shell({
  lead,
  github,
  children,
  actions,
  back = true,
}: {
  lead?: ReactNode;
  github?: string | null;
  children: ReactNode;
  actions?: ReactNode;
  /** A page reached from a link (a person, an epic): Back. A sidebar page has none: the sidebar is its way out. */
  back?: boolean;
}) {
  // A navigation inside the Hub since it loaded: Back has somewhere of its own to go.
  const cameFromHub = useNavigations() > 0;
  return (
    <main className="page">
      <header className="page-head">
        {/* Back where the reader came from in the Hub (the Board, Pull requests…); the start page when they
            came straight here. */}
        {back ? (
          <a
            className="icon-button"
            href="/"
            aria-label="Back"
            title="Back"
            onClick={(e) => {
              if (cameFromHub) {
                e.preventDefault();
                history.back();
              } else follow('/')(e);
            }}
          >
            <IconArrowLeft size={16} />
          </a>
        ) : null}
        <p className="page-head-lead">{lead}</p>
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

/**
 * Whether a section is folded to its title: kept in this browser. It keeps the count it was folded at, and
 * unfolds for good once the count rises past it: something new is worth
 * seeing, and stays in view once seen.
 */
function useFolded(key: string | undefined, count = 0): [boolean, () => void] {
  const stored = key ? `hub-folded-${key}` : null;
  const [at, setAt] = useState<number | null>(() => {
    try {
      const v = stored ? localStorage.getItem(stored) : null;
      return v == null ? null : Number(v) || 0;
    } catch {
      return null;
    }
  });
  const folded = at != null && count <= at;
  const keep = (next: number | null) => {
    setAt(next);
    if (!stored) return;
    try {
      if (next == null) localStorage.removeItem(stored);
      else localStorage.setItem(stored, String(next));
    } catch {
      // storage blocked: kept until the page closes
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a rise in the count unfolds it.
  useEffect(() => {
    if (at != null && count > at) keep(null);
  }, [at, count]);
  return [folded, () => keep(folded ? null : count)];
}

/** A page's section; `fold`: a name to keep its folding by, for a button that folds it to its title. */
function Section({
  title,
  name,
  count,
  fold,
  children,
}: {
  title: ReactNode;
  /** Its name in words, when the title is more than words (an avatar and a name). */
  name?: string;
  count?: number;
  fold?: string;
  children: ReactNode;
}) {
  const [folded, toggle] = useFolded(fold, count);
  return (
    <section className={`card page-section${folded ? ' folded' : ''}`}>
      <header className="card-head">
        {fold ? (
          <button
            type="button"
            className="fold"
            aria-expanded={!folded}
            // One name; aria-expanded says which way it is.
            aria-label={`Fold ${name ?? (typeof title === 'string' ? title : '')}`}
            title={folded ? 'Unfold' : 'Fold to its title'}
            onClick={toggle}
          >
            {folded ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
          </button>
        ) : null}
        <h2>{title}</h2>
        {count != null ? <span className="count">{count}</span> : null}
      </header>
      {folded ? null : <div className="card-body">{children}</div>}
    </section>
  );
}

/**
 * A section of a contributor's Contribute, in the style of Your pull requests (web/src/YourPrs.tsx):
 * an open heading and its count, no card, so the page's sections read as one.
 */
function OpenSection({
  id,
  title,
  count,
  fold,
  children,
}: {
  id: string;
  title: string;
  count: number;
  fold?: string;
  children: ReactNode;
}) {
  const [folded, toggle] = useFolded(fold, count);
  return (
    <section className="your-prs" aria-labelledby={`contribute-${id}`}>
      <header className="your-prs-head">
        {fold ? (
          <button
            type="button"
            className="fold"
            aria-expanded={!folded}
            aria-label={`Fold ${title}`}
            title={folded ? 'Unfold' : 'Fold to its title'}
            onClick={toggle}
          >
            {folded ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
          </button>
        ) : null}
        <h2 id={`contribute-${id}`}>{title}</h2>
        <span className="muted">{count}</span>
      </header>
      {folded ? null : children}
    </section>
  );
}

/** Contribute's line under the greeting: where their work stands, in a few words. */
function helloLine(prs: number, offered: number) {
  const open = prs ? `${prs} pull request${prs === 1 ? '' : 's'} open` : 'No pull request open yet';
  const off = offered ? `${offered} issue${offered === 1 ? '' : 's'} offered to you` : 'nothing offered yet';
  return `${open}, ${off}.`;
}

export function Status({ error, what, invalid }: { error: unknown; what: string; invalid?: string }) {
  if (!error) return <p className="empty">Loading…</p>;
  const code = (error as Error).message;
  if (code === '404') return <p className="empty">The Hub doesn't have {what}.</p>;
  if (code === '400') return <p className="empty">{invalid ?? `That address names no ${what}.`}</p>;
  // The reader's access leaves it out (src/access/).
  if (code === '403') return <p className="empty">Not in your access: a planner decides who sees {what}.</p>;
  // Anything else (the server, the network): the Hub's one "This didn't load" with Reload.
  return <Pending error={error} />;
}

function Meter({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="page-meter">
      <div className="meter">
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="muted">{closedOf(done, total)}</span>
    </div>
  );
}

/** `end`: what the row ends with, as an epic's Claim. */
/** An issue of an epic's or a milestone's page, in the one row (docs/design.md, "The row"). */
function IssueRow({ i, end }: { i: PageIssue; end?: ReactNode }) {
  const epic = i.type === 'Epic';
  const closed = i.state === 'closed';
  const detail = [
    i.sub ? closedOf(i.sub.done, i.sub.total) : null,
    i.assignees.length > 1 ? i.assignees.slice(1).join(', ') : i.assignees.length ? null : 'nobody',
  ].filter(Boolean);
  return (
    <WorkRow
      kind={epic ? 'epic' : 'issue'}
      page={epic ? epicPath(i.number) : undefined}
      title={i.title}
      number={i.number}
      url={i.url}
      detail={
        detail.length || i.pr ? (
          <>
            {detail.join(' · ')}
            {detail.length && i.pr ? ' · ' : null}
            {i.pr ? <IssuePr p={i.pr} /> : null}
          </>
        ) : null
      }
      tags={i.type && !epic ? [<Tag key="t">{i.type}</Tag>] : []}
      person={i.assignees[0] ?? null}
      since={closed ? i.closedAt : i.updatedAt}
      sinceTitle={closed ? 'Closed' : 'Last updated'}
      dim={closed}
      end={end}
    />
  );
}

function IssuePr({ p }: { p: PlacedPr }) {
  const open = useOpenPr()(p.pr.number);
  return (
    <a href={prPath(p.pr.number)} onClick={open} title={`${p.pr.title}: ${p.laneLabel}`}>
      PR #{p.pr.number} · {p.laneLabel}
    </a>
  );
}

function Groups({ groups, empty, end }: { groups: IssueGroup[]; empty: string; end?: (i: PageIssue) => ReactNode }) {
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
              <IssueRow key={i.number} i={i} end={end?.(i)} />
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

const countOf = (groups: IssueGroup[]) => groups.reduce((n, g) => n + g.items.length, 0);

/** A person's work by stage, as their own Today has it (src/widgets/my-work.ts). */
const PERSON_STAGES = [
  ['act', 'Act now'],
  ['next', 'Up next'],
  ['flight', 'In flight'],
  ['others', 'Waiting on others'],
  ['parked', 'Parked'],
] as const;

export function PersonPage({ login }: { login: string }) {
  const { data, error } = usePage<PersonModel>(`/api/people/${encodeURIComponent(login)}`);
  const who = data?.login ?? login;
  const { nameOf } = useProfiles();
  const name = nameOf(who);
  useTitle(name);
  return (
    <Shell
      lead={
        <>
          {name !== who ? `@${who}` : null}
          {name !== who && data?.lastActive ? ' · ' : null}
          {data?.lastActive ? (
            <>
              last active <Since at={data.lastActive} />
            </>
          ) : null}
        </>
      }
      github={`https://github.com/${encodeURIComponent(who)}`}
      actions={
        <a
          className="button"
          href={`/pulls?f=${encodeURIComponent(`author:${who}`)}`}
          title="Pull requests, filtered to their PRs"
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            setLens(`author:${who}`);
            navigate('/pulls');
          }}
        >
          Their pull requests
        </a>
      }
    >
      {!data ? (
        <Status error={error} what={`anyone called ${login}`} invalid={`${login} is not a GitHub login.`} />
      ) : (
        <>
          {PERSON_STAGES.map(([stage, title]) => {
            const items = data.myWork.items.filter((i) => i.stage === stage);
            return (
              <Section key={stage} title={title} count={items.length}>
                {items.length ? (
                  <WorkList items={items} roles={data.myWork.roles.length > 1} theirs />
                ) : (
                  <p className="empty">Nothing here now.</p>
                )}
              </Section>
            );
          })}
          {data.epics.length ? (
            <Section title="Epics" count={data.epics.length}>
              <Issues items={data.epics} empty="" />
            </Section>
          ) : null}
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
    <a className="tag tone-muted" href={prPath(number)} onClick={open}>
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
  // A free one is claimed from its row; not under View as, where the claim would be the planner's.
  const viewAs = !!useViewAs();
  const claimable = new Set(viewAs ? [] : (data?.claimable ?? []));
  useTitle(data ? `${data.epic.title}` : `Epic #${number}`);
  return (
    <Shell lead={`Epic #${number}`} github={data?.epic.url}>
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
            <Groups
              groups={data.open}
              empty="No open sub-issue."
              end={(i) => (claimable.has(i.number) ? <ClaimButton n={i.number} /> : null)}
            />
          </Section>
          <Section title="Closed lately" count={data.closed.length}>
            <Issues items={data.closed} empty="None closed lately." />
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
    <Shell lead="Milestone" github={m?.url}>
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
            <Issues items={data.closed} empty="None closed lately." />
          </Section>
        </>
      )}
    </Shell>
  );
}

/**
 * An issue given to a QA: its board column, who works on it, and its QA when the list isn't theirs;
 * a planner's picker on one with none named.
 */
function QaRow({ i, showQa, assign }: { i: QaIssue; showQa?: boolean; assign?: QaAssign | null }) {
  return (
    <WorkRow
      kind="test"
      title={i.title}
      number={i.number}
      url={i.url}
      // No QA named: the one state of the list, a decision for a planner, orange; none left on a done one.
      reason={!i.qa && i.status !== 'Done' ? { text: 'No QA named', tone: 'warn' } : null}
      detail={
        i.assignees.length ? (
          <span className="muted">
            on it: <People logins={i.assignees} />
          </span>
        ) : null
      }
      tags={[
        i.status ? (
          // Done is good news, green; any other Status is a fact, muted.
          <Tag key="s" tone={i.status === 'Done' ? 'success' : undefined} title="Board Status">
            {i.status}
          </Tag>
        ) : null,
        i.unlabelled ? (
          <Tag key="l" tone="warn" title="A QA is named on the board, but the issue lacks the qa-assigned label">
            no qa-assigned label
          </Tag>
        ) : null,
      ].filter(Boolean)}
      person={showQa && i.qa ? i.qa : null}
      since={i.closedAt ?? i.updatedAt}
      sinceTitle={i.closedAt ? 'Closed' : 'Updated'}
      end={
        assign && !i.qa ? (
          <QaPicker
            number={i.number}
            current={null}
            options={assign.options}
            pending={assign.pending[i.number]}
            label={`QA of #${i.number}`}
          />
        ) : null
      }
    />
  );
}

const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The QA page, the Test bench: Mine, a QA's own bench (web/src/Bench.tsx);
 * Team, every QA's open and done issues. A QA starts on Mine, anyone else
 * on Team.
 */
export function QaPage() {
  const { data, error } = usePage<QaPageModel & { bench?: BenchModel; assign?: QaAssign | null }>('/api/qa');
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  const [tab, setTab] = useState<'mine' | 'team' | null>(null);
  // Under View as, the person's roles choose the tab, not the planner's.
  const viewed = useViewAs();
  const isQa = !!(viewed?.roles ?? me?.roles)?.includes('qa');
  const shown = tab ?? (isQa ? 'mine' : 'team');
  // One QA's issues only: their row's filter button.
  const [who, setWho] = useState<string | null>(null);
  // A planner's page is the team's QA, as their sidebar names it.
  const title = isQa ? 'Test bench' : 'QA';
  useTitle(title);
  const open = data?.open.filter((g) => !who || same(g.qa, who)) ?? [];
  const done = data?.done.filter((i) => !who || same(i.qa, who)) ?? [];
  const t = data?.totals;
  const chosen = who ? data?.people.find((p) => same(p.login, who)) : undefined;
  const benchOf = data?.bench?.login ?? '';
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  // The page's one lead line: the bench's counts, or the team's.
  const lead =
    !data || !t ? null : shown === 'mine' && data.bench ? (
      benchLead(data.bench)
    ) : chosen ? (
      <>
        <PersonLink login={chosen.login} /> tests {chosen.open} open {chosen.open === 1 ? 'issue' : 'issues'} ·{' '}
        {chosen.doneRecent} done in {data.days} days, {chosen.doneAll} in all
      </>
    ) : (
      <>
        {t.open} open {t.open === 1 ? 'issue' : 'issues'} with a QA
        {t.unnamed ? <span className="tone-warn">, {t.unnamed} with none named</span> : null} · {t.doneRecent} done in{' '}
        {data.days} days, {t.doneAll} in all
      </>
    );
  return (
    // A home page reached from the sidebar and the tab bar: no Back arrow.
    <Shell
      back={false}
      lead={lead}
      actions={
        <>
          <fieldset className="segmented" aria-label="Whose tests">
            {(['mine', 'team'] as const).map((t) => (
              <label key={t} className={shown === t ? 'active' : ''}>
                <input type="radio" name="qa-tab" value={t} checked={shown === t} onChange={() => setTab(t)} />
                {t === 'mine' ? 'Mine' : 'Team'}
              </label>
            ))}
          </fieldset>
          {shown === 'team' && who ? (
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
          ) : null}
        </>
      }
    >
      {!data || !t ? (
        <Status error={error} what="the QA issues" />
      ) : shown === 'mine' && data.bench ? (
        <Bench
          bench={data.bench}
          days={data.days}
          done={data.people.find((p) => same(p.login, benchOf))?.doneRecent ?? 0}
          ever={data.people.find((p) => same(p.login, benchOf))?.doneAll ?? 0}
          week={data.done.filter((i) => same(i.qa, benchOf) && i.closedAt && Date.parse(i.closedAt) > weekAgo).length}
        />
      ) : (
        <>
          <Section title="QAs" count={data.people.length}>
            {data.people.length ? (
              <table className="qa-people">
                <thead>
                  <tr>
                    <th scope="col">QA</th>
                    <th scope="col" title="Open issues the board names them for">
                      Testing
                    </th>
                    <th scope="col" title={`Closed and Done in the last ${data.days} days`}>
                      Done, {data.days} days
                    </th>
                    {/* On a phone, these two step back into the row's tooltip (style.css .qa-more). */}
                    <th scope="col" className="qa-more" title="Closed and Done, as far back as GitHub has them">
                      Done, all
                    </th>
                    <th scope="col" className="qa-more">
                      Last done
                    </th>
                    <th scope="col" aria-label="Filter" />
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr
                      key={p.login}
                      className={same(p.login, who) ? 'selected' : undefined}
                      title={`${p.doneAll} done in all${p.lastDoneAt ? `, the last ${new Date(p.lastDoneAt).toLocaleDateString()}` : ''}`}
                    >
                      <td>
                        <PersonLink login={p.login} />
                        {/* A phone hides the last two columns: the same, under the name (a tooltip never shows on touch). */}
                        <span className="qa-more-line muted">
                          {p.doneAll} in all · {p.lastDoneAt ? <Ago at={p.lastDoneAt} /> : 'never'}
                        </span>
                      </td>
                      <td>{p.open}</td>
                      <td>{p.doneRecent}</td>
                      <td className="qa-more">{p.doneAll}</td>
                      <td className="qa-more muted">{p.lastDoneAt ? <Ago at={p.lastDoneAt} /> : 'never'}</td>
                      <td>
                        <button
                          type="button"
                          className={`icon-button${same(p.login, who) ? ' active' : ''}`}
                          title={`Only ${p.login}'s issues`}
                          aria-label={`Only ${p.login}'s issues`}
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
                  <ul className="rows">
                    {g.items.map((i) => (
                      <QaRow key={i.number} i={i} assign={data.assign} />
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
              <ul className="rows">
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

const CONTRIBUTE = '/api/contribute';

/** Why an issue is offered: a planner's pick, or a label or an epic of their areas. */
function OfferedWhy({ i }: { i: OfferedIssue }) {
  return i.why.from === 'planner' ? (
    <span className="muted" title={`Offered ${new Date(i.why.at).toLocaleString()}`}>
      offered by <PersonLink login={i.why.by} />, <Since at={i.why.at} />
    </span>
  ) : (
    <span className="muted">matches {i.why.label}</span>
  );
}

/** A Priority on Contribute and Offers: Urgent in red, the others muted, as on Today and the Board. */
function PriorityTag({ priority }: { priority: string }) {
  return <span className={`tag ${priority === 'Urgent' ? 'tone-danger' : 'tone-muted'}`}>{priority}</span>;
}

function OfferedRow({
  i,
  planner,
  busy,
  readOnly,
  onClaim,
  onWithdraw,
}: {
  i: OfferedIssue;
  planner: boolean;
  busy: boolean;
  /** Under View as: no Claim, no Withdraw (they would be the planner's). */
  readOnly?: boolean;
  onClaim: () => void;
  onWithdraw: () => void;
}) {
  const urgent = i.priority === 'Urgent';
  return (
    <WorkRow
      kind="issue"
      title={i.title}
      number={i.number}
      url={i.url}
      urgent={urgent}
      moving={urgent}
      detail={<OfferedWhy i={i} />}
      tags={[
        i.priority ? <PriorityTag key="p" priority={i.priority} /> : null,
        i.status ? (
          <Tag key="s" title="Board Status">
            {i.status}
          </Tag>
        ) : null,
      ].filter(Boolean)}
      end={
        readOnly ? null : planner ? (
          i.why.from === 'planner' ? (
            <button
              type="button"
              className="button"
              aria-label={`Withdraw #${i.number}`}
              data-writes=""
              disabled={busy}
              onClick={onWithdraw}
            >
              Withdraw
            </button>
          ) : null
        ) : (
          <button
            type="button"
            className="button"
            aria-label={`Claim #${i.number}`}
            data-writes=""
            disabled={busy}
            onClick={onClaim}
          >
            Claim
          </button>
        )
      }
    >
      {/* A claim or a withdrawal that didn't go through says so under its row. */}
      <FailedLine at={`issue-${i.number}`} />
    </WorkRow>
  );
}

/**
 * Issues theirs, with the PRs closing or referring to them: assigned on GitHub, or claimed
 * (`release`: the button letting the claim go, with its label).
 */
function TheirRows({
  items,
  release,
}: {
  items: (TheirIssue | ClaimedIssue)[];
  /** `ask`: a release that can't be undone asks on a line under its row first (a planner's Release). */
  release?: { label: string; busy: boolean; onRelease: (n: number) => void; ask?: (n: number) => string };
}) {
  const [asking, setAsking] = useState<number | null>(null);
  return (
    <ul className="rows">
      {items.map((i) => {
        const urgent = i.priority === 'Urgent';
        return (
          <WorkRow
            key={i.number}
            kind="issue"
            title={i.title}
            number={i.number}
            url={i.url}
            urgent={urgent}
            moving={urgent}
            detail={
              <span className="their-detail">
                {'claimedAt' in i ? (
                  <span title={new Date(i.claimedAt).toLocaleString()}>
                    claimed <Since at={i.claimedAt} />
                  </span>
                ) : null}
                {i.prs.length ? (
                  i.prs.map((p) => (
                    <a key={p.number} href={prPath(p.number)} onClick={follow(prPath(p.number))}>
                      PR #{p.number}
                      {p.merged ? ' (merged)' : p.draft ? ' (draft)' : ''}
                    </a>
                  ))
                ) : (
                  <span>no PR yet</span>
                )}
                {'claimedAt' in i && i.github ? <ClaimOnGithub state={i.github} /> : null}
                {'claimedAt' in i && i.quiet ? <QuietClaim quiet={i.quiet} /> : null}
              </span>
            }
            tags={[
              i.priority ? <PriorityTag key="p" priority={i.priority} /> : null,
              i.status ? (
                <Tag key="s" title="Board Status">
                  {i.status}
                </Tag>
              ) : null,
            ].filter(Boolean)}
            end={
              release ? (
                <button
                  type="button"
                  className="button"
                  aria-label={`${release.label} #${i.number}`}
                  data-writes=""
                  disabled={release.busy}
                  onClick={() => (release.ask ? setAsking(i.number) : release.onRelease(i.number))}
                >
                  {release.label}
                </button>
              ) : null
            }
          >
            {release?.ask && asking === i.number ? (
              <ConfirmLine
                text={release.ask(i.number)}
                yes={release.label}
                busy={release.busy}
                onYes={() => {
                  setAsking(null);
                  release.onRelease(i.number);
                }}
                onNo={() => setAsking(null)}
              />
            ) : null}
            <FailedLine at={`issue-${i.number}`} />
          </WorkRow>
        );
      })}
    </ul>
  );
}

/** A planner offers someone an open issue nobody is assigned. */
function OfferForm({
  login,
  offerable,
  taken,
  busy,
  onOffer,
}: {
  login: string;
  offerable: OfferableIssue[];
  taken: Set<number>;
  busy: boolean;
  onOffer: (n: number) => void;
}) {
  const [n, setN] = useState('');
  const free = offerable.filter((i) => !taken.has(i.number));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (n) onOffer(Number(n));
    setN('');
  };
  return (
    <>
      <form className="token-form offer-form" onSubmit={submit} data-writes="">
        <select
          className="field"
          aria-label={`An issue to offer ${login}`}
          value={n}
          onChange={(e) => setN(e.target.value)}
        >
          <option value="">{free.length ? 'Pick an issue' : 'No unassigned issue'}</option>
          {free.map((i) => (
            <option key={i.number} value={i.number}>
              #{i.number} {i.title}
              {i.status ? ` (${i.status})` : ''}
            </option>
          ))}
        </select>
        <button type="submit" className="button" disabled={busy || !n}>
          Offer
        </button>
      </form>
      <FailedLine at={`offer-${login}`} />
    </>
  );
}

export function ContributePage() {
  const qc = useQueryClient();
  const { data, error } = usePage<ContributeModel>(CONTRIBUTE);
  // What didn't go through, and under which row or form it says so (docs/design.md).
  const [failed, setFailed] = useState<Failed>(null);
  // A withdrawal or a let-go just made, with Undo for a few seconds where it was (`at`).
  const [undo, setUndo] = useState<{ id: number; text: string; at: string; path: string } | null>(null);
  // A planner's is their Offers (OFFERS_PATH).
  const title = data?.planner ? 'Offers' : 'Contribute';
  useTitle(title);
  const { nameOf } = useProfiles();
  const change = useMutation({
    mutationFn: ({ path, method }: { path: string; method: 'PUT' | 'DELETE'; at: string }) =>
      method === 'PUT' ? put(path, {}) : api<null>(path, { method: 'DELETE' }),
    onMutate: () => setFailed(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['page', CONTRIBUTE] }),
    onError: (e: Error, v) => setFailed({ at: v.at, text: e.message }),
  });
  const offerPath = (n: number, login: string) => `${CONTRIBUTE}/offers/${n}/${encodeURIComponent(login)}`;
  const claimPath = (n: number) => `${CONTRIBUTE}/claims/${n}`;
  // Under View as the page is read only: nothing claimed, released or offered as the planner.
  const readOnly = !!useViewAs();
  // A planner's Release asks first: undoing it would make the claim theirs. A contributor's
  // Never mind is undone by claiming it again: the server holds the let-go's GitHub writes for that
  // while, so the claim comes back as it was (src/contribute/store.ts undoRelease).
  const release = (label: string, planner: boolean) => ({
    label,
    busy: change.isPending,
    ask: planner ? (n: number) => `Release #${n}? It is no longer theirs, and goes back to the offers.` : undefined,
    onRelease: (n: number) =>
      change.mutate(
        { path: claimPath(n), method: 'DELETE', at: `issue-${n}` },
        planner
          ? undefined
          : { onSuccess: () => setUndo({ id: Date.now(), text: `Let go: #${n}.`, at: 'claimed', path: claimPath(n) }) },
      ),
  });
  // The Undo, and in its place why it failed (taken meanwhile, or the network): never a line that just goes.
  const undoLine = (at: string) => (
    <>
      {undo?.at === at ? (
        <UndoLine
          key={undo.id}
          text={undo.text}
          busy={change.isPending}
          onUndo={() =>
            change.mutate(
              { path: undo.path, method: 'PUT', at: undo.at },
              { onSuccess: () => setUndo(null), onError: () => setUndo(null) },
            )
          }
          onGone={() => setUndo(null)}
        />
      ) : null}
      <FailedLine at={at} />
    </>
  );
  const offered = (p: ContributePerson, planner: boolean) =>
    p.offered.length ? (
      <ul className="rows">
        {p.offered.map((i) => (
          <OfferedRow
            readOnly={readOnly}
            key={i.number}
            i={i}
            planner={planner}
            busy={change.isPending}
            onClaim={() => change.mutate({ path: claimPath(i.number), method: 'PUT', at: `issue-${i.number}` })}
            onWithdraw={() =>
              change.mutate(
                { path: offerPath(i.number, p.login), method: 'DELETE', at: `issue-${i.number}` },
                {
                  onSuccess: () =>
                    setUndo({
                      id: Date.now(),
                      text: `Withdrawn: #${i.number}, offered to ${nameOf(p.login)}.`,
                      at: `offers-${p.login}`,
                      path: offerPath(i.number, p.login),
                    }),
                },
              )
            }
          />
        ))}
      </ul>
    ) : planner ? (
      <p className="empty">Nothing offered to {nameOf(p.login)} yet.</p>
    ) : (
      // Not the Board: a contributor sees their own work there, and what is offered to them here.
      <p className="empty">
        Nothing offered to you yet. A planner offers issues that match your areas: they land here as they come.
      </p>
    );
  const offeredCount = data?.people.reduce((t, p) => t + p.offered.length, 0) ?? 0;
  const claimedCount = data?.people.reduce((t, p) => t + p.claimed.length, 0) ?? 0;
  return (
    <FailedAt.Provider value={failed}>
      <Shell
        back={false}
        lead={
          data?.planner
            ? `${data.people.length} contributor${data.people.length === 1 ? '' : 's'} · ${offeredCount} offered · ${claimedCount} claimed`
            : null
        }
      >
        {!data ? (
          <Status error={error} what="the issues offered" />
        ) : (
          <>
            {data.planner ? (
              <details className="how-fold">
                <summary className="fold how-fold-head">How offers work</summary>
                <p className="hint">
                  The issues offered to each contributor: those a planner offered, then the Todo issues nobody is
                  assigned that carry one of their assigned labels or sit under one of their assigned epics (on the Team
                  page). A claim counts as the assignment in the Hub: the issue leaves everyone else's offers and goes
                  in the claimer's Today, until they let it go, you release it, or someone is assigned on GitHub.
                </p>
              </details>
            ) : null}
            {data.planner ? (
              data.people.length ? (
                data.people.map((p) => (
                  <Section
                    key={p.login}
                    title={
                      <span className="offers-who">
                        <AvatarDot login={p.login} />
                        {nameOf(p.login)}
                      </span>
                    }
                    name={nameOf(p.login)}
                    count={p.offered.length + p.claimed.length + p.theirs.length + p.prs.length}
                  >
                    {offered(p, true)}
                    {undoLine(`offers-${p.login}`)}
                    {readOnly ? null : (
                      <OfferForm
                        login={p.login}
                        offerable={data.offerable}
                        taken={new Set(p.offered.filter((i) => i.why.from === 'planner').map((i) => i.number))}
                        busy={change.isPending}
                        onOffer={(n) =>
                          change.mutate({ path: offerPath(n, p.login), method: 'PUT', at: `offer-${p.login}` })
                        }
                      />
                    )}
                    {p.claimed.length ? (
                      <>
                        <h3>
                          Claimed <span className="muted">{p.claimed.length}</span>
                        </h3>
                        <TheirRows items={p.claimed} release={readOnly ? undefined : release('Release', true)} />
                      </>
                    ) : null}
                    {p.theirs.length ? (
                      <>
                        <h3>
                          Assigned <span className="muted">{p.theirs.length}</span>
                        </h3>
                        <TheirRows items={p.theirs} />
                      </>
                    ) : null}
                    {p.prs.length ? (
                      <>
                        <h3>
                          Their PRs <span className="muted">{p.prs.length}</span>
                        </h3>
                        <PrList items={p.prs} empty="" theirs />
                      </>
                    ) : null}
                  </Section>
                ))
              ) : (
                <p className="empty">
                  No contributor yet: let someone sign in by their login, as contributor, on the{' '}
                  <a href={teamPath('sources')} onClick={follow(teamPath('sources'))}>
                    Team page
                  </a>
                  .
                </p>
              )
            ) : (
              data.people.map((p) => (
                <div key={p.login} className="contribute-mine">
                  <header className="contribute-hello">
                    {/* A warm, large greeting by their name: a first-timer's page (the owner's choice). */}
                    <h2>Hi {nameOf(p.login)}</h2>
                    <p className="muted">{helloLine(data.yours?.prs.length ?? p.prs.length, p.offered.length)}</p>
                  </header>
                  <div className="contribute-grid">
                    <div className="contribute-main">
                      {data.yours ? (
                        <YourPrs yours={data.yours} />
                      ) : (
                        <Section title="Your PRs" count={p.prs.length}>
                          <PrList items={p.prs} empty="No open PR of yours." />
                        </Section>
                      )}
                      <OpenSection
                        id="offered"
                        title="Offered to you"
                        count={p.offered.length}
                        fold="contribute-offered"
                      >
                        {offered(p, false)}
                      </OpenSection>
                      <OpenSection id="claimed" title="Claimed by you" count={p.claimed.length}>
                        {p.claimed.length ? (
                          <TheirRows items={p.claimed} release={readOnly ? undefined : release('Never mind', false)} />
                        ) : (
                          <p className="empty">Nothing claimed yet: claim an issue offered to you, and it is yours.</p>
                        )}
                        {undoLine('claimed')}
                      </OpenSection>
                      {p.theirs.length ? (
                        <OpenSection id="assigned" title="Assigned to you" count={p.theirs.length}>
                          <TheirRows items={p.theirs} />
                        </OpenSection>
                      ) : null}
                    </div>
                    {data.yours ? <YourSide yours={data.yours} epics={data.epics} /> : null}
                  </div>
                </div>
              ))
            )}
          </>
        )}
      </Shell>
    </FailedAt.Provider>
  );
}

/**
 * A claim gone quiet, and when the Hub releases it unless something moves on the issue (docs/writes.md):
 * a commit or PR naming it, a comment, any change to it.
 */
function QuietClaim({ quiet }: { quiet: NonNullable<ClaimedIssue['quiet']> }) {
  const since = new Date(quiet.since).toLocaleDateString();
  if (!quiet.releaseAt)
    return (
      <span
        className="tag tone-warn"
        title={`Nothing has moved on it since ${since}: a planner may ask where it stands.`}
      >
        quiet since <Since at={quiet.since} />
      </span>
    );
  const days = Math.ceil((Date.parse(quiet.releaseAt) - Date.now()) / 86_400_000);
  return (
    <span
      className="tag tone-warn"
      title={`Nothing has moved on it since ${since}. The Hub lets it go on ${new Date(quiet.releaseAt).toLocaleDateString()} unless something does: a PR that names it, a comment, any change to the issue.`}
    >
      quiet: released {days <= 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}
    </span>
  );
}

/** Where a claim's GitHub assignment stands (docs/writes.md). */
function ClaimOnGithub({ state }: { state: NonNullable<ClaimedIssue['github']> }) {
  const { data: me } = useQuery<{ grant?: GrantAnswer }>({ queryKey: ['me'], enabled: false });
  // Held on the Hub only, and the Hub could say "I'm taking this one." as them: the way to GitHub's assignment.
  const allow = state === 'hub-only' && !!me?.grant && !me.grant.given;
  const [tone, text, title] = {
    queued: ['tone-muted', 'assigning on GitHub…', 'The Hub is assigning you on GitHub'],
    assigned: ['tone-muted', 'assigned on GitHub', 'You are its assignee on GitHub'],
    'hub-only': [
      'tone-warn',
      'not assigned on GitHub',
      'GitHub assigns only people with write access, organisation members, or someone who commented on the issue. It stays your claim in the Hub.',
    ],
    failed: [
      'tone-warn',
      'not assigned on GitHub',
      "The assignment couldn't be made on GitHub; a planner sees why in the Team page's history. It stays your claim in the Hub.",
    ],
  }[state];
  return (
    <>
      <span className={`tag ${tone}`} title={title}>
        {text}
      </span>
      {allow ? (
        <button
          type="button"
          className="link-button"
          title="Let the Hub say “I'm taking this one.” on the issue as you: GitHub can then assign you"
          onClick={() => openSettingsAt('github')}
        >
          Allow it in Settings
        </button>
      ) : null}
    </>
  );
}
