// Today (/today): what needs you now, by stage, from your work as the Hub
// computes it (src/widgets/my-work.ts, src/widgets/today.ts), pushed live.
// The rows are shared with My queue and a person's page: the same items,
// drawn the same way.

import { IconAlertTriangleFilled, IconListNumbers, IconSunHigh } from '@tabler/icons-react';
import { type ReactNode, useEffect } from 'react';
import { openPriorities } from './Priorities';
import { setPageTitle } from './title';
import type { TodayGroup, TodayModel, TodaySession, WorkItem } from './types';
import { prReason, reasonOf, Tag, WorkRow } from './WorkRow';
import { focusText, useWidget } from './widgets';

const HINTS: Record<TodayGroup['id'], string> = {
  act: 'Your sessions and PRs waiting on you, the reviews you are in or that came back to you, your tests, and your part as a maintainer or planner.',
  next: 'The next PRs for you to review, and your issues to pick up: Todo, urgent ones in Triage, your claims.',
  flight:
    'Your work under way: In progress issues (quiet ones first), PRs waiting for a decision, ready or in the merge queue.',
  others:
    'Waiting on someone else: your PRs in review or waiting for a slot, your issues with the QA, changes you asked for.',
};

/** What a hat is called on a tag. */
const ROLE_NAME: Record<WorkItem['role'], string> = {
  dev: 'Dev',
  qa: 'QA',
  contributor: 'Contributor',
  planner: 'Planner',
};

export function TodayPage() {
  const { data, error } = useWidget<TodayModel>('today');
  useEffect(() => {
    setPageTitle('Today');
    return () => {
      setPageTitle(null);
    };
  }, []);
  if (error && !data) return <p className="empty page">Today could not be read ({String(error)}).</p>;
  if (!data) return <p className="empty page">Loading…</p>;
  const focus = focusText(data.focus);
  return (
    <main className="page today">
      <header className="page-head">
        <h2>
          <IconSunHigh size={18} /> Today
        </h2>
        <span className="muted">{data.count ? `${data.count} to act on now` : 'Nothing waits on you now'}</span>
      </header>
      <p className="focus today-focus">
        <IconListNumbers size={14} />
        <span>
          Each stage by Priority, then {focus ? `${focus}, then ` : ''}time waiting; your sessions first, and the next
          reviews in their own order.
        </span>
        <button type="button" className="link-button" onClick={openPriorities}>
          Priorities
        </button>
      </p>
      {data.mainRed ? (
        <p className="today-alert">
          <IconAlertTriangleFilled size={15} /> main's CI is red
          {data.mainRed.failed.length ? `: ${data.mainRed.failed.join(', ')}` : ''}.
        </p>
      ) : null}
      {data.groups.map((g) => (
        <section key={g.id} className="card page-section" aria-labelledby={`today-${g.id}`}>
          <header className="card-head">
            <h2 id={`today-${g.id}`}>{g.label}</h2>
            <span className="count">{g.items.length}</span>
          </header>
          <div className="card-body">
            <p className="hint today-hint">{HINTS[g.id]}</p>
            {!g.items.length ? (
              <p className="empty">Nothing here now.</p>
            ) : g.folded ? (
              <details className="today-more">
                <summary>
                  {g.items.length} item{g.items.length === 1 ? '' : 's'}
                </summary>
                <WorkList items={g.items} roles={data.tagRoles} />
              </details>
            ) : (
              <WorkList items={g.items} roles={data.tagRoles} />
            )}
          </div>
        </section>
      ))}
      {data.parked ? (
        // On the page, between cards: a footnote's margins, not a card's hint.
        <p className="footnote">
          {data.parked} parked
          {data.parked > data.limited ? ': drafts and PRs on hold' : ''}
          {data.limited
            ? `${data.parked > data.limited ? ', and' : ':'} ${data.limited} left out by the limits of your profile or the team focus`
            : ''}
          .
        </p>
      ) : null}
    </main>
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
}: {
  items: WorkItem[];
  roles?: boolean;
  theirs?: boolean;
}) {
  return (
    <ul className="rows">
      {items.map((i) => (
        <ItemRow key={i.key} item={i} roles={roles} theirs={theirs} />
      ))}
    </ul>
  );
}

/** Where a waiting session runs, and what it waits for. */
function sessionDetail(s: TodaySession): string {
  const what = { question: 'a question', permission: 'an approval', reply: 'a reply' } as const;
  const place = `${s.task ?? 'main checkout'} · ${s.machine}`;
  return s.waitingFor ? `${what[s.waitingFor]}, ${place}` : place;
}

function ItemRow({ item: i, roles, theirs }: { item: WorkItem; roles: boolean; theirs: boolean }) {
  const reason = reasonOf(i, theirs);
  // At most two tags: the hat when there are several, then the Priority, or the entry that placed it.
  const tags: ReactNode[] = [];
  if (roles)
    tags.push(
      <Tag key="role" tone="violet">
        {ROLE_NAME[i.role]}
      </Tag>,
    );
  if (i.rank?.priority)
    tags.push(
      <Tag key="p" tone={i.rank.priority === 'Urgent' ? 'danger' : 'muted'} title="Board Priority">
        {i.rank.priority}
      </Tag>,
    );
  else if (i.rank?.label)
    tags.push(
      <Tag key="l" tone="violet" title={i.rank.review ? 'Placed by the PR review entry' : 'Placed by this label'}>
        {i.rank.label}
      </Tag>,
    );
  // One detail: what the reason leaves out.
  const pr = i.pr;
  // A planner's items say what is wrong (no Priority, stuck on red CI…): their own words.
  const detail =
    i.relation === 'planner'
      ? i.why
      : pr
        ? (() => {
            // What the PR waits on, unless the reason already says it (the same state, the same colour).
            const state = prReason(pr);
            return state && state.text !== reason.text && (state.tone ?? null) !== (reason.tone ?? null)
              ? state.text
              : null;
          })()
        : i.session
          ? sessionDetail(i.session)
          : i.kind === 'task'
            ? `${i.tasks[0]?.machine ?? ''}${i.why === 'Open a PR?' ? '' : ` · ${i.why}`}`
            : i.milestone
              ? i.why
              : i.issue
                ? [
                    i.issue.status && i.issue.status !== reason.text ? i.issue.status : null,
                    i.issue.prs.length ? i.issue.prs.map((n) => `PR #${n}`).join(', ') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || null
                : null;
  const title =
    pr?.title ??
    i.issue?.title ??
    i.session?.pr?.title ??
    i.milestone?.title ??
    i.tasks[0]?.branch ??
    i.tasks[0]?.name ??
    '';
  return (
    <WorkRow
      kind={i.kind}
      prState={pr ? (pr.queue.state ? 'queue' : pr.draft ? 'draft' : 'open') : undefined}
      title={i.session && !i.session.pr ? (i.session.task ?? 'main checkout') : title}
      number={pr?.number ?? i.issue?.number ?? i.session?.pr?.number ?? null}
      url={pr?.url ?? i.issue?.url ?? i.milestone?.url ?? null}
      rail={reason.tone ?? null}
      reason={reason}
      detail={detail}
      tags={tags}
      person={i.person ?? pr?.author ?? null}
      since={i.since}
      age={i.age}
      sinceTitle="Waiting since"
    />
  );
}
