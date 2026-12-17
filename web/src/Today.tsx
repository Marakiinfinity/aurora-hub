// Today (/today): what needs you now, from your work as the Hub computes it
// (src/widgets/my-work.ts, src/widgets/today.ts), pushed live. A focus page:
// the next action on top, Act now and Up next in full, what is under way or
// waiting on others folded to a line, and beside them what you did today,
// your PRs through the pipeline, your machines and main. The rows are shared
// with a person's page: the same items, drawn the same way.

import { IconAlertTriangleFilled, IconCircleCheck, IconInfoCircle, IconListNumbers } from '@tabler/icons-react';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type Ask, AskList, useAsks } from './asks';
import { ClaimButton } from './ClaimButton';
import { ISSUES_FIRST, ISSUES_MORE, issueFold, weekWords } from './duty';
import { useStars } from './Highlight';
import { useOpenIssue } from './IssuePanel';
import { MyEpics } from './MyEpics';
import { isUrgent, movingOf } from './moving';
import { put } from './Priorities';
import { useOpenPr } from './PrPanel';
import { plainWhy } from './plainWhy';
import { todayIn, useRoleView, viewOfRole } from './roleView';
import { follow, issuePath, prPath, teamPath } from './route';
import { OpenSession, useSessionLinks } from './sessionLinks';
import { ReviewOnPc, StartOnPc } from './starts';
import { Ago } from './time';
import { setPageTitle } from './title';
import type {
  BuildsModel,
  PrView,
  PullsModel,
  TodayGroup,
  TodayModel,
  TodaySession,
  WorkItem,
  WorkModel,
} from './types';
import { useViewAs } from './viewAs';
import {
  forMoreDays,
  HighlightMark,
  prReason,
  reasonOf,
  recordWords,
  rowIcon,
  Tag,
  type Tone,
  WorkRow,
} from './WorkRow';
import { focusText, Pending, useWidget } from './widgets';
import { Track } from './YourPrs';

/** The My PRs page: the whole list, with the merged ones (web/src/MyPrs.tsx). */
const MY_PRS = '/my-prs';

/** The PRs held for their reviewer of record named under Up next; the rest counted, so it stays a note. */
const HELD_SHOWN = 5;

const HINTS: Record<TodayGroup['id'], string> = {
  act: 'Your sessions and PRs waiting on you, the reviews you are in or that came back to you, your tests, and your part as a maintainer or planner.',
  next: 'The next PRs for you to review, and your issues to pick up: Todo, urgent ones in Triage, your claims; then, to claim, the issues a planner offered you and, when the team offers them, the first ten open issues of your assigned labels and epics nobody is on.',
  flight:
    'Your work under way: In progress issues (quiet ones first), PRs waiting for a decision, ready or in the merge queue.',
  others:
    'Waiting on someone else: your PRs in review or waiting for a slot, your issues with the QA or waiting for their reporter, changes you asked for.',
};

/** What a hat is called on a tag. */
const ROLE_NAME: Record<WorkItem['role'], string> = {
  dev: 'Dev',
  maintainer: 'Maintainer',
  qa: 'QA',
  community: 'Community',
  contributor: 'Contributor',
  planner: 'Planner',
};

export function TodayPage() {
  const seenFirst = useRef<string | null | undefined>(undefined);
  const { data: whole, error } = useWidget<TodayModel>('today');
  // One role picked under the logo: its items alone (web/src/roleView.ts).
  const { view, hats } = useRoleView();
  const data = whole && todayIn(whole, view, hats);
  const viewAs = !!useViewAs();
  // A planner's stars: every highlight, theirs to change; under View as too, a new one starting on that person.
  const starOf = useStars();
  useEffect(() => {
    setPageTitle('Today');
    return () => {
      setPageTitle(null);
    };
  }, []);
  // The date and Done today move on at midnight, a push or not.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  // Your sessions that wait for you open at claude.ai while connected to Remote Control: yours alone, not under View as.
  const ownSessions = (whole?.groups ?? [])
    .flatMap((g) => g.items)
    .flatMap((i) => (i.reason === 'session' && i.session?.id ? [`${i.session.machine}/${i.session.id}`] : []))
    .join(' ');
  const links = useSessionLinks(ownSessions, !viewAs && ownSessions !== '');
  const sessionLink = (i: WorkItem) =>
    i.reason === 'session' && i.session ? links.link(i.session.machine, i.session.id) : null;
  // What they wait on, answered from here (./asks.tsx): yours alone, not under View as.
  const asks = useAsks(!viewAs && ownSessions !== '');
  const sessionAsks = (i: WorkItem): Ask[] =>
    i.reason === 'session' && i.session ? asks.of(i.session.machine, i.session.id) : [];
  const askRows = (i: WorkItem) => <AskList asks={sessionAsks(i)} />;
  if (!data)
    return (
      <main className="page today">
        <Pending error={error} />
      </main>
    );
  const group = (id: TodayGroup['id']) => data.groups.find((g) => g.id === id);
  const act = group('act')?.items ?? [];
  const next = group('next')?.items ?? [];
  const [first, ...rest] = act;
  const later = data.groups.filter((g) => g.folded);
  const count = (id: TodayGroup['id']) => group(id)?.items.length ?? 0;
  const focus = focusText(data.focus);
  // What they did, their PRs and their machines are a dev's and a contributor's (reporters are opt-in,
  // theirs): left out when a planner's or a QA's view is picked. A maintainer's view is a dev's too.
  const wears = (r: WorkItem['role']) =>
    view === 'all' ? data.roles.includes(r) : view === r || (view === 'maintainer' && r === 'dev');
  const reports = wears('dev') || wears('contributor');
  // What the reviewers named keep from their PRs to review: a dev's (or a maintainer's) business.
  const held = wears('dev') ? data.reviews : undefined;
  const reviewNotes =
    held && (held.quiet || held.held.length) ? (
      <ul className="review-notes">
        {held.quiet ? <li>No PRs suggested to review: the planners named the reviewers.</li> : null}
        {held.held.slice(0, HELD_SHOWN).map((h) => (
          <li key={h.number}>
            #{h.number} waits for its reviewer of record, {h.record.reviewer}, {forMoreDays(h.record.until)}
          </li>
        ))}
        {held.held.length > HELD_SHOWN ? (
          <li>And {held.held.length - HELD_SHOWN} more waiting for their reviewer of record.</li>
        ) : null}
      </ul>
    ) : null;
  // A review duty shows their PRs to review apart from their issues, in the view their PRs to review
  // show in: a dev's, or a contributor's for a reviewer without the dev hat (src/widgets/my-work.ts `hat`).
  const reviewHat = data.roles.includes('dev') || !data.roles.includes('contributor') ? 'dev' : 'contributor';
  const week = view === 'all' || viewOfRole(reviewHat, hats) === view ? data.reviewWeek : undefined;
  // An open issue of their areas, one a planner offered them, or one highlighted for them with nobody on it:
  // claimed from its row; not under View as, where it would be the planner's.
  const claimOf = (i: WorkItem) =>
    (i.reason === 'area-open' || i.reason === 'offered' || i.flags.claimable) && i.issue && !viewAs ? (
      <ClaimButton n={i.issue.number} />
    ) : null;
  // At a row's end: its Claim, then a planner's star; a collision's Seen it (not under View as, which leaves them out).
  const endOf = (i: WorkItem) => {
    const n = itemNumber(i);
    const star = i.pr || i.issue ? starOf(n, itemTitle(i)) : null;
    const claim = claimOf(i);
    const seen = i.reason === 'collision' && !i.flags.seen && !viewAs ? <SeenButton itemKey={i.key} /> : null;
    const link = sessionLink(i);
    const open = link && i.session ? <OpenSession url={link} what={sessionPlace(i.session)} /> : null;
    // An issue theirs or theirs to take: started on one of their PCs (./starts.tsx), not under View as,
    // nor while it waits on someone else (the QA, its reporter): nothing to start then.
    const start =
      i.kind === 'issue' &&
      i.issue &&
      !viewAs &&
      i.stage !== 'others' &&
      (STARTABLE.has(i.relation) || i.flags.claimable) ? (
        <StartOnPc n={i.issue.number} />
      ) : i.kind === 'pr' && i.pr && !viewAs && i.relation === 'reviewer' && REVIEWABLE.has(i.reason) ? (
        <ReviewOnPc n={i.pr.number} />
      ) : null;
    return claim || star || seen || open || start ? (
      <>
        {claim}
        {start}
        {seen}
        {open}
        {star}
      </>
    ) : null;
  };
  // A hat tag says which of their roles an item is for: in one role's view, only another role's items need one.
  const hatShown = (i: WorkItem) => view === 'all' || viewOfRole(i.role, hats) !== view;
  // Only the highest Priority with a highlight moves, across Act now and Up next.
  const moving = movingOf([...act, ...next]);
  return (
    <main className="page today">
      <p className="page-lead today-lead">
        <span className="lead-part">
          {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
        </span>{' '}
        · <span className="lead-part">{count('act')} to act on</span> ·{' '}
        <span className="lead-part">{count('next')} up next</span> ·{' '}
        <span className="lead-part">{count('flight')} in flight</span>
      </p>
      {data.mainRed ? (
        <p className="today-alert" role="status">
          <IconAlertTriangleFilled size={16} />
          <span className="today-alert-text">
            <b>main's CI is red</b>
            {data.mainRed.failed.length ? `: ${data.mainRed.failed.join(', ')}` : ''}. Everyone's business.
          </span>
        </p>
      ) : null}
      <div className="today-grid">
        <div className="today-main">
          {first ? (
            <NextAction
              key={first.key}
              seen={seenFirst}
              item={first}
              roles={data.tagRoles && hatShown(first)}
              link={sessionLink(first)}
              asks={sessionAsks(first)}
            />
          ) : null}
          {first ? null : (
            // Nothing waits on them: said warmly, where the next action would be.
            <p className="next-clear">
              <IconCircleCheck size={20} className="clear-check" aria-hidden /> All clear: nothing waits on you.
            </p>
          )}
          <Stage
            id="act"
            label="Act now"
            note={first ? (rest.length ? `${rest.length} more` : null) : null}
            // With the All clear line above, the empty stage says no more than that it is empty.
            empty={first ? 'Nothing else waits on you now.' : 'Nothing here.'}
            clear
          >
            {rest.length ? (
              <WorkList
                items={rest}
                roles={data.tagRoles}
                me={data.login}
                hat={hatShown}
                end={endOf}
                moving={moving}
                actions={askRows}
              />
            ) : null}
          </Stage>
          <Stage
            id="next"
            label="Up next"
            empty="Nothing to pick up next."
            tools={
              <span className="today-order">
                <IconListNumbers size={14} aria-hidden />
                Priority, then {focus ? `${focus}, then ` : ''}time waiting
                {/* The Priorities are the planners' alone: the order's rule is said to everyone. */}
                {data.planner && (view === 'all' || view === 'planner') ? (
                  <>
                    {' · set on the '}
                    <a className="link-button" href={teamPath()} onClick={follow(teamPath())}>
                      Team page
                    </a>
                  </>
                ) : null}
              </span>
            }
          >
            {week ? (
              <DutyLists
                items={next}
                week={week}
                notes={reviewNotes}
                list={(items) => (
                  <WorkList
                    items={items}
                    roles={data.tagRoles}
                    me={data.login}
                    hat={hatShown}
                    end={endOf}
                    moving={moving}
                    actions={askRows}
                  />
                )}
              />
            ) : next.length || reviewNotes ? (
              <>
                {next.length ? (
                  <WorkList
                    items={next}
                    roles={data.tagRoles}
                    me={data.login}
                    hat={hatShown}
                    end={endOf}
                    moving={moving}
                    actions={askRows}
                  />
                ) : null}
                {reviewNotes}
              </>
            ) : null}
          </Stage>
          {later.length || data.parked ? (
            <section className="today-later" aria-label="Later">
              {later.map((g) => (
                <details key={g.id} className="later-stage">
                  <summary className="fold">
                    <b className="later-name">{g.label}</b>
                    <span className="muted">
                      {g.items.length} · {glimpse(g.items)}
                    </span>
                  </summary>
                  <p className="hint">{HINTS[g.id]}</p>
                  <WorkList items={g.items} roles={data.tagRoles} me={data.login} hat={hatShown} end={endOf} />
                </details>
              ))}
              {data.parked ? (
                <p className="later-stage parked">
                  <b>Parked</b>
                  <span className="muted">
                    {data.parked}
                    {data.parked > data.limited ? ' · drafts and PRs on hold' : ''}
                    {data.limited ? ` · ${data.limited} left out by Team Focus only` : ''}
                  </span>
                </p>
              ) : null}
            </section>
          ) : null}
        </div>
        <aside className="today-side" aria-labelledby="today-side">
          <h2 id="today-side" className="visually-hidden">
            Around your work
          </h2>
          <MyEpics epics={data.epics} />
          {view === 'all' || reports ? <DoneToday done={data.done} /> : null}
          {view === 'all' || reports ? (
            <MyPrs
              login={data.login}
              to={viewAs ? null : wears('dev') ? MY_PRS : wears('contributor') ? '/contribute' : null}
            />
          ) : null}
          {reports ? <MyMachines login={data.login} /> : null}
          <MainPanel />
        </aside>
      </div>
    </main>
  );
}

/**
 * Up next for someone with a weekly review duty (src/domain/priorities.ts
 * `reviewWeek`): most PRs carry no Priority, so in one list they would sink
 * below every issue that has one. The Urgent issues first, then their PRs to
 * review and their issues apart, each under its heading: the PRs first while
 * their duty (or the team's switch) puts reviews first. The PRs' heading says
 * where the week stands; at an "up to" cap, that no more come until Monday.
 * The issues show 10 at first, then 10 more a click (`issueFold`).
 */
function DutyLists({
  items,
  week,
  notes,
  list,
}: {
  items: WorkItem[];
  week: NonNullable<TodayModel['reviewWeek']>;
  notes: ReactNode;
  list: (items: WorkItem[]) => ReactNode;
}) {
  // The issues past the first ISSUES_FIRST fold under a button, so a long list (every open issue of
  // their areas) never pushes the PRs out of sight; each click shows ISSUES_MORE more.
  const [shown, setShown] = useState(ISSUES_FIRST);
  const urgent = items.filter(isUrgent);
  const rest = items.filter((i) => !isUrgent(i));
  const prs = rest.filter((i) => i.reason === 'next-review');
  const issues = rest.filter((i) => i.reason !== 'next-review');
  const fold = issueFold(issues.length, shown);
  const prList = (
    <section key="prs" aria-labelledby="today-reviews">
      <header className="duty-head">
        <h3 id="today-reviews">PRs to review</h3>
        <span className="duty-pill">{weekWords(week.duty, week.done)}</span>
      </header>
      {prs.length ? list(prs) : null}
      {week.capped ? (
        <p className="duty-note">Your weekly review duty is reached: more PRs are suggested on Monday</p>
      ) : prs.length ? null : (
        <p className="duty-note">No PRs ready for your review.</p>
      )}
      {notes}
    </section>
  );
  const issueList = issues.length ? (
    <section key="issues" aria-labelledby="today-issues">
      <header className="duty-head">
        <h3 id="today-issues">Issues</h3>
      </header>
      {list(issues.slice(0, fold.visible))}
      {fold.more ? (
        <button type="button" className="button more duty-more" onClick={() => setShown(fold.visible + ISSUES_MORE)}>
          {fold.more}
        </button>
      ) : null}
    </section>
  ) : null;
  return (
    <>
      {urgent.length ? list(urgent) : null}
      {week.first ? [prList, issueList] : [issueList, prList]}
    </>
  );
}

/** Marks a collision seen: it moves to In flight until it grows (src/widgets/collisions.ts). */
function SeenButton({ itemKey }: { itemKey: string }) {
  const seen = useMutation({ mutationFn: () => put('/api/work/collisions/seen', { key: itemKey }) });
  return (
    <>
      {seen.error ? <span className="tone-danger">{seen.error.message}</span> : null}
      <button
        type="button"
        className="button"
        title="Leaves Act now for In flight; back if they run into more of your work"
        data-writes=""
        // Not after a success: a collision that grew again stays in Act now with this same button, which
        // must work again (a second mark only rewrites the first).
        disabled={seen.isPending}
        onClick={() => seen.mutate()}
      >
        Seen it
      </button>
    </>
  );
}

/** An issue's relations to the person that make it theirs to start on a PC: theirs, or theirs to claim. */
const STARTABLE = new Set<WorkItem['relation']>(['assignee', 'claimer', 'area', 'offered', 'highlight']);
/**
 * A PR's reasons that make it theirs to review on a PC: next for them, back to them. Not one they
 * are reviewing already: a session may be on it in its worktree.
 */
const REVIEWABLE = new Set<WorkItem['reason']>(['next-review', 're-review']);

/**
 * A stage: its heading, kept in view while its rows scroll, and what it holds
 * behind an info button; empty, one line (its tools still there).
 */
function Stage({
  id,
  label,
  note,
  empty,
  clear = false,
  tools,
  children,
}: {
  id: TodayGroup['id'];
  label: string;
  note?: string | null;
  empty: string;
  /** Empty is good news: a green check before its words. */
  clear?: boolean;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const [hint, setHint] = useState(false);
  if (!children)
    return (
      // Still a heading when empty: the page's outline doesn't change with the data.
      <section className="stage-empty" aria-labelledby={`today-${id}`}>
        <h2 id={`today-${id}`}>{label}</h2>{' '}
        {clear ? (
          <span className="stage-clear">
            <IconCircleCheck size={16} className="clear-check" aria-hidden />
            {empty}
          </span>
        ) : (
          <span className="muted">{empty}</span>
        )}
        <span className="spacer" />
        {tools}
      </section>
    );
  return (
    <section className="stage" aria-labelledby={`today-${id}`}>
      <header className="stage-head">
        <h2 id={`today-${id}`}>{label}</h2>
        {note ? <span className="muted">{note}</span> : null}
        <button
          type="button"
          className="icon-button bare"
          aria-label={`What ${label} holds`}
          aria-expanded={hint}
          aria-controls={`today-${id}-hint`}
          onClick={() => setHint(!hint)}
        >
          <IconInfoCircle size={15} />
        </button>
        <span className="spacer" />
        {tools}
      </header>
      {/* Under the heading, in the page's flow: nothing to cover or to close. */}
      {hint ? (
        <p className="hint stage-hint" id={`today-${id}-hint`}>
          {HINTS[id]}
        </p>
      ) : null}
      {children}
    </section>
  );
}

/** A folded stage's line: its first items, by number or name. */
function glimpse(items: WorkItem[]): string {
  const name = (i: WorkItem) => {
    const n = itemNumber(i);
    return n ? `#${n} ${itemTitle(i)}` : itemTitle(i);
  };
  const shown = items.slice(0, 2).map(name).join(', ');
  return items.length > 2 ? `${shown}, and ${items.length - 2} more` : shown;
}

/** The next action's button: the verb of its reason where one says it, else Open. */
const VERB: Partial<Record<WorkItem['reason'], string>> = {
  'ci-failed': 'Fix',
  'changes-asked': 'Fix',
  'qa-failed': 'Fix',
  conflict: 'Rebase',
  reviewing: 'Review',
  're-review': 'Review',
  'next-review': 'Review',
  'to-test': 'Test',
  decision: 'Decide',
  'to-merge': 'Merge',
  'founder-review': 'Approve',
  triage: 'Triage',
  urgent: 'Start',
  claimed: 'Start',
  todo: 'Start',
};

/** How long it has waited, in the words of where it is. */
const WAITS: Partial<Record<WorkItem['reason'], string>> = {
  'to-test': 'ready to test for',
  'with-qa': 'with the QA for',
};

/** Act now's first item, big: what to do, on what, since when, and the way to it. */
function NextAction({
  item: i,
  seen,
  roles,
  link,
  asks,
}: {
  item: WorkItem;
  /** The next action last drawn on this visit, if any: a new one rises into place, the first one doesn't. */
  seen: { current: string | null | undefined };
  roles: boolean;
  link: string | null;
  asks: Ask[];
}) {
  const reason = reasonOf(i);
  const NextIcon = rowIcon(
    i.kind,
    i.pr ? (i.pr.queue.state ? 'queue' : i.pr.draft ? 'draft' : 'open') : undefined,
    isUrgent(i),
  );
  // Decided when it is first drawn (it is keyed by its item, so a new one mounts anew): it rises only
  // when it replaces another on this visit, not on every visit (docs/design.md).
  const [rise] = useState(() => seen.current !== undefined && seen.current !== i.key);
  useEffect(() => {
    seen.current = i.key;
  }, [seen, i.key]);
  const viewAs = !!useViewAs();
  const openPr = useOpenPr();
  const openIssue = useOpenIssue();
  const n = itemNumber(i);
  // A PR or an issue opens its side panel; a session connected to Remote Control, the session itself.
  // A task, or a session not connected, is on a PC, which its detail names: nothing to open from here.
  const go = link ? (
    <OpenSession url={link} what={i.session ? sessionPlace(i.session) : 'Claude'} primary />
  ) : i.pr && n ? (
    <a className="button primary" href={prPath(n)} onClick={openPr(n)}>
      {VERB[i.reason] ?? 'Open'} #{n}
    </a>
  ) : i.issue && n ? (
    <a className="button primary" href={issuePath(n)} onClick={openIssue(n)}>
      {VERB[i.reason] ?? 'Open'} #{n}
    </a>
  ) : i.reason === 'collision' && !i.flags.seen && !viewAs ? (
    <SeenButton itemKey={i.key} />
  ) : null;
  const detail = itemDetail(i, reason.text, openPr);
  return (
    <section
      className={`next-action${reason.tone ? ` rail-${reason.tone}` : ''}${rise ? ' arrive' : ''}`}
      aria-labelledby="next-action"
    >
      {/* Its item's own icon, as its row draws it (a PR, an issue, a test), larger. */}
      <NextIcon size={20} className="next-icon" aria-hidden />
      <div className="next-body">
        <h2 id="next-action" className="next-label">
          Next action
          {roles ? (
            <>
              <span className="visually-hidden">, as </span>
              <Tag className="next-hat" title="Which of your hats">
                {ROLE_NAME[i.role]}
              </Tag>
            </>
          ) : null}
        </h2>
        <p className="next-what">
          {reason.text}
          {i.rank?.highlight ? <HighlightMark note={i.rank.highlight.note} /> : null}
        </p>
        <p className="next-on">
          {itemTitle(i)}
          {n ? <span className="muted"> #{n}</span> : null}
          {i.person ? <span className="muted"> · {i.person}</span> : null}
        </p>
        <p className="muted next-detail">
          {detail ? <span>{detail}</span> : null}
          {i.since ? (
            // Coloured as its row's age is: amber when slow, red when stuck.
            <span className={i.age && i.age !== 'fresh' ? `age-${i.age}` : undefined}>
              {WAITS[i.reason] ?? 'waiting'} <Ago at={i.since} />
            </span>
          ) : null}
        </p>
        <AskList asks={asks} />
      </div>
      {go}
    </section>
  );
}

/** What you did today: the PRs you reviewed, and the merges of PRs you wrote or merged, from midnight where you are. */
function DoneToday({ done }: { done: TodayModel['done'] }) {
  if (!done) return null;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const today = (at: string) => Date.parse(at) >= midnight.getTime();
  const reviewed = done.reviewed.filter((r) => today(r.at)).length;
  const merged = done.merged.filter((m) => today(m.at)).length;
  return (
    <section className={`side-panel${reviewed + merged ? ' done-some' : ''}`} aria-labelledby="done-today">
      <h3 id="done-today">Done today</h3>
      {reviewed + merged === 0 ? (
        <p className="muted">Nothing yet today.</p>
      ) : (
        <div className="done-counts">
          <span>
            <b className="done-n">{reviewed}</b> PR{reviewed === 1 ? '' : 's'} reviewed
          </span>
          <span>
            <b className="done-n">{merged}</b> PR{merged === 1 ? '' : 's'} merged
          </span>
        </div>
      )}
      {reviewed + merged ? <p className="done-kind">Nice work today, thank you.</p> : null}
    </section>
  );
}

/** The pipeline's steps, a PR's place among them. */
/**
 * Where an open PR of theirs stands on My PRs' track (src/widgets/your-prs.ts `track`), from the
 * pipeline's lane (src/domain/pipeline.ts) as Pull requests places it, and its words, as Today's
 * rows say them: Today's side card and My PRs show a PR the same way.
 */
function trackOf(r: PullsModel<PrView>['rows'][number]): {
  done: number;
  now: 'you' | 'team' | 'line' | null;
  broken: boolean;
  words: { text: string; tone?: Tone | null };
} {
  const pr = r.pr;
  const checked = pr.ci.state === 'Ok' ? 2 : 1;
  if (pr.draft) return { done: 1, now: null, broken: false, words: { text: 'Draft' } };
  if (r.lane === 'held') return { done: checked, now: 'line', broken: false, words: { text: r.why } };
  if (pr.waiting === 'CI FAIL')
    return { done: 1, now: 'you', broken: true, words: { text: 'Fix red CI', tone: 'danger' } };
  if (pr.conflicting) return { done: checked, now: 'you', broken: true, words: { text: 'Rebase', tone: 'danger' } };
  if (pr.waiting === 'CHANGES ASKED')
    return { done: 2, now: 'you', broken: false, words: { text: 'Make the changes', tone: 'warn' } };
  if (r.lane === 'decision') return { done: 2, now: 'team', broken: false, words: { text: 'Waiting for a decision' } };
  if (r.lane === 'founder') return { done: 3, now: 'team', broken: false, words: { text: 'Waiting on a founder' } };
  if (r.lane === 'ready') return { done: 4, now: 'team', broken: false, words: { text: 'Ready to merge' } };
  if (r.lane === 'queue') return { done: 4, now: 'team', broken: false, words: { text: 'In the merge queue' } };
  return { done: pr.ci.state === 'Run' ? 1 : 2, now: 'team', broken: false, words: { text: 'Waiting for a review' } };
}

/** Your open PRs, each on My PRs' track, as Pull requests places them. */
/** `to`: the page with the whole list, the reader's own (none under View as: it would be the planner's). */
function MyPrs({ login, to }: { login: string; to: string | null }) {
  const { data } = useWidget<PullsModel<PrView>>('pulls');
  const openPr = useOpenPr();
  const mine = (data?.rows ?? []).filter((r) => r.pr.author?.toLowerCase() === login.toLowerCase());
  if (!data || !mine.length) return null;
  return (
    <section className="side-panel" aria-labelledby="my-prs">
      <h3 id="my-prs">
        {to ? (
          <a href={to} onClick={follow(to)}>
            My PRs
          </a>
        ) : (
          'My PRs'
        )}
      </h3>
      <ul className="my-prs">
        {mine.map((r) => {
          const t = trackOf(r);
          return (
            <li key={r.pr.number} className="my-pr">
              <a href={prPath(r.pr.number)} onClick={openPr(r.pr.number)} className="my-pr-title" title={r.pr.title}>
                #{r.pr.number} {r.pr.title}
              </a>
              {/* Its state's colour, or muted when it is nobody's move of theirs: never both (.muted would win). */}
              <span className={`my-pr-why ${t.words.tone ? `tone-${t.words.tone}` : 'muted'}`}>{t.words.text}</span>
              <Track done={t.done} now={t.now} broken={t.broken} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Your PCs, a line each; one line to set a reporter up when you have none. */
function MyMachines({ login }: { login: string }) {
  const { data } = useWidget<WorkModel>('work');
  // A PC that stops reporting sends nothing: the clock marks it offline.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!data) return null;
  const me = data.people.find((p) => p.login.toLowerCase() === login.toLowerCase());
  const machines = me?.machines ?? [];
  return (
    <section className="side-panel" aria-labelledby="my-machines">
      <h3 id="my-machines">
        <a href="/machines" onClick={follow('/machines')}>
          My machines
        </a>
      </h3>
      {!me || !machines.length ? (
        <p className="muted">
          No reporter.{' '}
          <a href="/machines" onClick={follow('/machines')}>
            Set one up
          </a>{' '}
          to see your Claude sessions here.
        </p>
      ) : (
        <ul className="machine-lines">
          {machines.map((m) => {
            const offline = Date.now() - Date.parse(m.reportedAt) > data.offlineMs;
            const tasks = me.tasks.filter((t) => t.machine === m.machine);
            // Work only this PC holds: said even when it is off, as that is when it matters.
            const atRisk = tasks.filter((t) => t.risks.length).length;
            const sessions = [
              ...tasks.flatMap((t) => t.sessions),
              ...(me.mainSessions.find((s) => s.machine === m.machine)?.sessions ?? []),
            ];
            const waiting = sessions.filter((x) => x.state === 'waiting').length;
            const working = sessions.filter((x) => x.state === 'working').length;
            return (
              <li key={m.machine} className={`machine-line${offline ? ' offline' : ''}`}>
                <span className="machine-dot" aria-hidden />
                <span>{m.machine}</span>
                <span className={waiting && !offline ? 'tone-amber' : 'muted'}>
                  {offline
                    ? 'offline'
                    : waiting
                      ? `${waiting} waiting`
                      : working
                        ? `${working} agent${working === 1 ? '' : 's'} working`
                        : 'idle'}
                </span>
                {atRisk ? (
                  <span className="tone-amber" title="Commits on no remote, or files left uncommitted">
                    {atRisk} at risk
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** main: its CI, and the nightly. */
function MainPanel() {
  const { data } = useWidget<BuildsModel>('builds');
  const ci = data?.main?.ci;
  if (!data) return null;
  return (
    <section className="side-panel" aria-labelledby="main-panel">
      <h3 id="main-panel">
        <a href="/builds" onClick={follow('/builds')}>
          main
        </a>
      </h3>
      <p>
        {/* Good news in green after its dot; red when broken. */}
        <span className={ci?.state === 'Fail' ? 'tone-danger' : ci?.state === 'Ok' ? 'main-ok' : 'muted'}>
          {ci?.state === 'Ok' ? <span className="dot tone-success" aria-hidden /> : null}
          {ci ? (ci.state === 'Fail' ? 'CI red' : ci.state === 'Ok' ? 'CI green' : ci.label) : 'No CI read'}
        </span>
        <span className="muted">
          {data.nightly ? (
            <>
              {' · nightly '}
              {data.nightly.tag} <Ago at={data.nightly.publishedAt} />
            </>
          ) : (
            ' · no nightly yet'
          )}
        </span>
      </p>
    </section>
  );
}

/**
 * Items of a person's work, one row each (WorkRow). `roles`: tag each with
 * its hat (several hats). `theirs`: someone else's work, said so.
 */
export function WorkList({
  items,
  roles = false,
  theirs = false,
  actions,
  end,
  moving,
  me,
  hat,
}: {
  items: WorkItem[];
  roles?: boolean;
  theirs?: boolean;
  /** The reader: their own avatar isn't drawn on their own rows. */
  me?: string;
  /** Whether an item's hat is worth a tag: in one role's view, only another hat's items (else every one). */
  hat?: (item: WorkItem) => boolean;
  /** What can be done about an item from the row itself (the Control room's offers and claims). */
  actions?: (item: WorkItem) => ReactNode;
  /** A control at the row's very end, after its tags and age (Today's Claim). */
  end?: (item: WorkItem) => ReactNode;
  /** Whether a highlighted row moves (web/src/moving.ts `movingOf`): none, without. */
  moving?: (item: WorkItem) => boolean;
}) {
  return (
    <ul className="rows">
      {items.map((i) => (
        <ItemRow
          key={i.key}
          item={i}
          roles={roles && (hat?.(i) ?? true)}
          theirs={theirs}
          end={end?.(i)}
          moving={moving?.(i) ?? false}
          me={me}
        >
          {actions?.(i)}
        </ItemRow>
      ))}
    </ul>
  );
}

/** Where a session runs: its task (or the main checkout) and its PC. */
const sessionPlace = (s: TodaySession) => `${s.task ?? 'main checkout'} · ${s.machine}`;

/** Where a waiting session runs, and what it waits for. */
function sessionDetail(s: TodaySession): string {
  const what = { question: 'a question', permission: 'an approval', reply: 'a reply' } as const;
  const place = sessionPlace(s);
  return s.waitingFor ? `${what[s.waitingFor]}, ${place}` : place;
}

/** The reasons that say the board's Status already (Waiting Review, Waiting for user response). */
const STATUS_SAID = new Set<WorkItem['reason']>(['with-qa', 'to-test', 'with-reporter']);

/** The reasons whose words already say what the PR waits on. */
const SAYS_IT: Partial<Record<WorkItem['reason'], string>> = {
  'ci-failed': 'Red CI',
  'changes-asked': 'Changes asked',
  conflict: 'Conflicts with main',
  'awaits-decision': 'Needs a decision',
  decision: 'Needs a decision',
  'awaits-founder': 'Waiting on a founder',
  'founder-review': 'Waiting on a founder',
  ready: 'Ready to merge',
  'to-merge': 'Ready to merge',
};

const REVIEWS = new Set<WorkItem['reason']>(['next-review', 're-review', 'reviewing']);

/** What a PR in someone's work waits on, unless its reason says so; a conflict, whatever the reason. */
function prDetail(pr: PrView, reason: WorkItem['reason']): string | null {
  const state = prReason(pr)?.text ?? null;
  const parts = [
    state && state !== SAYS_IT[reason] && !(reason === 'merge-queue' && pr.queue.state) ? state : null,
    pr.conflicting && reason !== 'conflict' && state !== 'Conflicts with main' ? 'needs a rebase' : null,
    // Reviews leaves it out of the queue for that (web/src/Reviews.tsx): Today says why it may wait.
    REVIEWS.has(reason) && pr.labels.includes('needs-description') ? 'description incomplete' : null,
  ];
  return parts.filter(Boolean).join(' · ') || null;
}

/** What an item is about, for its row and the next action card. */
function itemTitle(i: WorkItem): string {
  if (i.session && !i.session.pr) return i.session.task ?? 'main checkout';
  return i.pr?.title ?? i.issue?.title ?? i.session?.pr?.title ?? i.tasks[0]?.branch ?? i.tasks[0]?.name ?? '';
}
const itemNumber = (i: WorkItem) => i.pr?.number ?? i.issue?.number ?? null;
const itemUrl = (i: WorkItem) => i.pr?.url ?? i.issue?.url ?? null;

/** One detail: what the reason leaves out; null when it leaves nothing out. */
function itemDetail(i: WorkItem, reasonText: string, openPr: ReturnType<typeof useOpenPr>, theirs = false): ReactNode {
  const pr = i.pr;
  const sessionPr = i.session?.pr ?? null;
  // A planner's items say what is wrong (no Priority, stuck on red CI…): their own words.
  if (i.relation === 'planner')
    return i.why ? plainWhy(i.why, i.since ? Math.floor((Date.now() - Date.parse(i.since)) / 86_400_000) : null) : null;
  // Unassigned, in their areas: only the label or epic of theirs it falls under, as a tag; they know why.
  if (i.reason === 'area-open') return <Tag tone="violet">{i.why}</Tag>;
  // A planner's pick: who offered it.
  if (i.reason === 'offered') return i.why;
  if (pr) return [prDetail(pr, i.reason), recordWords(i, theirs)].filter(Boolean).join(' · ') || null;
  if (i.session)
    return (
      <>
        {sessionDetail(i.session)}
        {sessionPr ? (
          <>
            {' · on '}
            {/* The PR it works on, in its panel: not a row's number, the PR may be an item of its own. */}
            <a href={sessionPr.number ? prPath(sessionPr.number) : undefined} onClick={openPr(sessionPr.number)}>
              #{sessionPr.number}
            </a>
          </>
        ) : null}
      </>
    );
  if (i.kind === 'task') return `${i.tasks[0]?.machine ?? ''}${i.why === 'Open a PR?' ? '' : ` · ${i.why}`}` || null;
  // Their agent's draft: what, and for a report the test page that posts it (the others, the issue's panel).
  if (i.reason === 'agent-draft' && i.draft && i.issue) {
    // Someone else's, under View as: their agent's, and only theirs to open.
    if (theirs) return i.why.replace(/^your agent/, 'their agent');
    const testPath = `/qa/test/${i.issue.number}`;
    return i.draft.kind === 'report' ? (
      <>
        {i.why}
        {' · '}
        <a href={testPath} onClick={follow(testPath)}>
          Open your test
        </a>
      </>
    ) : (
      `${i.why} · open it to read, post or discard`
    );
  }
  // Their fix failed the QA's test: who, and the report to read.
  if (i.reason === 'qa-failed' && i.report)
    return (
      <>
        {i.why}
        {i.issue?.prs.length ? ` · ${i.issue.prs.map((n) => `PR #${n}`).join(', ')}` : ''}
        {i.report.url ? (
          <>
            {' · '}
            <a href={i.report.url} target="_blank" rel="noreferrer">
              Read the report
            </a>
          </>
        ) : null}
      </>
    );
  if (i.issue)
    return (
      [
        // A QA's or a reporter's wait: its reason says where it stands, the board's Status would say it again.
        i.issue.status && i.issue.status !== reasonText && !STATUS_SAID.has(i.reason) ? i.issue.status : null,
        i.issue.prs.length ? i.issue.prs.map((n) => `PR #${n}`).join(', ') : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  return null;
}

function ItemRow({
  item: i,
  roles,
  theirs,
  end,
  moving = false,
  me,
  children,
}: {
  item: WorkItem;
  roles: boolean;
  theirs: boolean;
  end?: ReactNode;
  moving?: boolean;
  me?: string;
  children?: ReactNode;
}) {
  const reason = reasonOf(i, theirs);
  const openPr = useOpenPr();
  // At most two tags: the Priority, or the entry that placed it; then the hat when there are several.
  const tags: ReactNode[] = [];
  if (i.rank?.priority)
    tags.push(
      <Tag key="p" tone={i.rank.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
        {i.rank.priority}
      </Tag>,
    );
  // An issue of their areas names its label or epic on its line: not again here.
  else if (i.rank?.label && i.reason !== 'area-open')
    tags.push(
      <Tag key="l" title={i.rank.review ? 'Placed by the PR review entry' : 'Placed by this label'}>
        {i.rank.label}
      </Tag>,
    );
  if (roles)
    tags.push(
      <Tag key="role" className="tag-hat" title="Which of your hats">
        {ROLE_NAME[i.role]}
      </Tag>,
    );
  const pr = i.pr;
  return (
    <WorkRow
      kind={i.kind}
      prState={pr ? (pr.queue.state ? 'queue' : pr.draft ? 'draft' : 'open') : undefined}
      title={itemTitle(i)}
      number={itemNumber(i)}
      url={itemUrl(i)}
      rail={reason.tone ?? null}
      reason={reason}
      detail={itemDetail(i, reason.text, openPr, theirs)}
      tags={tags}
      person={((who) => (who && me && who.toLowerCase() === me.toLowerCase() ? null : who))(
        i.person ?? pr?.author ?? null,
      )}
      since={i.since}
      age={i.age}
      sinceTitle="Waiting since"
      end={end}
      highlight={i.rank?.highlight ?? null}
      moving={moving}
      urgent={isUrgent(i)}
    >
      {children}
    </WorkRow>
  );
}
