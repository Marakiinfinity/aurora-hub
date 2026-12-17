// One row for every list (docs/design.md, "The row"): line 1 the state's
// icon, the title and the number; line 2 what to do or what it waits on, in
// a few words, then one detail; at the end at most two tags, whose it is
// (an avatar) and how long it has been so, coloured only when slow or stuck.
// The rail on the left is the state's colour; a healthy row has none, and
// healthy states (CI OK, review pending) aren't written. A click opens the
// side panel, for a PR or an issue; Ctrl, Cmd or a middle click, GitHub.

import {
  IconAlertCircleFilled,
  IconBug,
  IconCircleDot,
  IconFlag,
  IconGitBranch,
  IconGitMerge,
  IconGitPullRequest,
  IconGitPullRequestDraft,
  IconMapPin,
  IconMessageCircleQuestion,
  IconStarFilled,
  IconTag,
  IconTestPipe,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { agentsTag, agentsText } from './agents';
import { announceArrival } from './announce';
import { ChangeMark } from './changes';
import { useOpenIssue } from './IssuePanel';
import { useLens } from './lens';
import { useProfiles } from './names';
import { useOpenPr } from './PrPanel';
import { plainWhy } from './plainWhy';
import { follow, personPath, prPath } from './route';
import { Ago } from './time';
import type { PrView, WorkItem } from './types';
import { useViewAs } from './viewAs';

/** A state's colour: the rail, the reason (docs/design.md, Colour means something). */
export type Tone = 'danger' | 'warn' | 'amber' | 'teal' | 'violet';
/** A reason may also wait (muted words) or bring good news (green), with no rail. */
export type ReasonTone = Tone | 'muted' | 'success';
export type Age = 'fresh' | 'slow' | 'stuck';

export interface RowProps {
  kind: 'pr' | 'issue' | 'session' | 'task' | 'test' | 'epic' | 'milestone' | 'crash' | 'release';
  /** A PR's icon: open, draft, queued or merged. */
  prState?: 'open' | 'draft' | 'queue' | 'merged';
  /** The Hub's own page of it (an epic's, a milestone's): its title leads there, GitHub on a modified click. */
  page?: string;
  title: string;
  number?: number | null;
  /** GitHub's address: a modified click goes there. */
  url?: string | null;
  /** False: no side panel (the reader's access hides it there), a click goes to GitHub. */
  panel?: boolean;
  /** A state's rail; a reason's muted or green tone draws none (waiting words, good news). */
  rail?: ReasonTone | null;
  /** What to do, or what it waits on: a few words. */
  reason?: { text: string; tone?: ReasonTone | null } | null;
  /** One detail after the reason. */
  detail?: ReactNode;
  /** Never more than two: the rest is in the side panel. */
  tags?: ReactNode[];
  person?: string | null;
  since?: string | null;
  age?: Age;
  /** What the age counts from, for its title. */
  sinceTitle?: string;
  /** Under the row: a card's own note. */
  children?: ReactNode;
  /** At the row's very end, after its tags and age: a control for the row itself (Today's Claim). */
  end?: ReactNode;
  /** Highlighted by the planners: the reason ends with a green star, the note on hover. */
  highlight?: { note: string | null } | null;
  /**
   * A highlight or an Urgent issue of the page's highest Priority with one (web/src/moving.ts
   * `movingOf`): a highlight's moving edge and sheen, an Urgent issue's pulse.
   */
  moving?: boolean;
  /** An Urgent issue: a red rail and tint and a filled alert icon; it pulses when it moves, highlighted or not. */
  urgent?: boolean;
  dim?: boolean;
}

const ICONS = {
  issue: IconCircleDot,
  session: IconMessageCircleQuestion,
  task: IconGitBranch,
  test: IconTestPipe,
  epic: IconMapPin,
  milestone: IconFlag,
  crash: IconBug,
  release: IconTag,
};
const PR_ICONS = {
  open: IconGitPullRequest,
  draft: IconGitPullRequestDraft,
  queue: IconGitMerge,
  merged: IconGitMerge,
};

/** How long a list takes to draw its first rows: one added after that arrived live. */
const SETTLED_MS = 800;
/**
 * A row that shows up within this of a click or a key came from the reader (a filter, a fold, a
 * page the click asked for), not from a push.
 */
const INPUT_MS = 3000;
let lastInput = 0;
if (typeof window !== 'undefined')
  for (const type of ['pointerdown', 'keydown', 'click'])
    window.addEventListener(
      type,
      () => {
        lastInput = performance.now();
      },
      { capture: true, passive: true },
    );

/**
 * Marks a row that arrives in a list already on screen (pushed over the websocket): it slides in
 * with a brief glow (style.css .row-arrive). The list remembers when its first row was drawn; a
 * row the reader's own click or key brought (a filter, a fold) doesn't count.
 */
function useArrival() {
  const ref = useRef<HTMLLIElement>(null);
  const [arrived, setArrived] = useState(false);
  useLayoutEffect(() => {
    const list = ref.current?.parentElement;
    if (!list) return;
    const now = performance.now();
    const since = Number(list.dataset.since);
    if (!since) list.dataset.since = String(now);
    else if (now - since > SETTLED_MS && now - lastInput > INPUT_MS) setArrived(true);
  }, []);
  // Once played, the class goes: a row moved by a re-sort never plays it again.
  const done = () => setArrived(false);
  return [ref, arrived, done] as const;
}

/** A row's icon: a PR's by its state, an Urgent issue's alert, else its kind's (Today's next action draws it too). */
export function rowIcon(kind: RowProps['kind'], prState: RowProps['prState'], urgent = false) {
  return kind === 'pr' ? PR_ICONS[prState ?? 'open'] : urgent ? IconAlertCircleFilled : ICONS[kind];
}

/** A title's tooltip only when it is cut: the whole title, never a copy of what shows. */
const titleIfCut = (full: string) => (e: { currentTarget: HTMLElement }) => {
  const el = e.currentTarget;
  el.title = el.scrollWidth > el.clientWidth ? full : '';
};

export function WorkRow(p: RowProps) {
  const [arrival, arrived, arrivedDone] = useArrival();
  // Seen arriving, and heard: a screen reader is told once.
  useEffect(() => {
    if (arrived) announceArrival(p.title);
  }, [arrived, p.title]);
  const openPr = useOpenPr();
  const openIssue = useOpenIssue();
  // Under View as, the planner's own visits would mark someone else's rows: none.
  const viewed = useViewAs();
  const Icon = rowIcon(p.kind, p.prState, p.urgent);
  const rail = p.urgent ? 'danger' : p.rail === 'muted' || p.rail === 'success' ? null : p.rail;
  // A state's tone; a merged PR is good news, green; else the row's violet (style.css .row-icon).
  const iconTone = rail ?? (p.kind === 'pr' && p.prState === 'merged' ? 'success' : null);
  // An Urgent issue keeps its own look when highlighted too: the pulse, never the highlight's edge.
  const motion = p.moving ? (p.urgent ? ' moving' : p.highlight ? ' lit moving' : '') : '';
  const n = p.number ?? null;
  // A PR or an issue opens its side panel; the rest goes to GitHub, when there is an address.
  const open =
    n == null || p.panel === false
      ? undefined
      : p.kind === 'pr'
        ? openPr(n)
        : p.kind === 'issue' || p.kind === 'test' || p.kind === 'crash'
          ? openIssue(n)
          : undefined;
  // GitHub's page, for a modified click and for rows with no panel; the Hub's own page of a PR when that is all there is.
  const href =
    p.panel === false ? (p.url ?? undefined) : (p.url ?? (n != null && p.kind === 'pr' ? prPath(n) : undefined));
  const external = !!href && /^https?:/.test(href);
  const title = p.page ? (
    <a
      className="row-title"
      href={p.page}
      onClick={(e) => {
        // GitHub on a modified click, as every row's title.
        if ((e.ctrlKey || e.metaKey) && p.url) {
          e.preventDefault();
          window.open(p.url, '_blank', 'noopener,noreferrer');
          return;
        }
        follow(p.page as string)(e);
      }}
      onPointerEnter={titleIfCut(p.title)}
      onFocus={titleIfCut(p.title)}
    >
      {p.title}
    </a>
  ) : href ? (
    <a
      className="row-title"
      href={href}
      onClick={open}
      onPointerEnter={titleIfCut(p.title)}
      onFocus={titleIfCut(p.title)}
      {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
    >
      {p.title}
    </a>
  ) : (
    <span className="row-title" onPointerEnter={titleIfCut(p.title)}>
      {p.title}
    </span>
  );
  return (
    <li
      ref={arrival}
      onAnimationEnd={arrived ? arrivedDone : undefined}
      className={`row${rail ? ` rail-${rail}` : ''}${p.urgent ? ' urgent' : ''}${p.dim ? ' dim' : ''}${motion}${arrived ? ' row-arrive' : ''}`}
    >
      <div className="row-main">
        <div className="row-line">
          <Icon size={16} className={`row-icon${iconTone ? ` tone-${iconTone}` : ''}`} aria-hidden />
          {title}
          {n != null ? <span className="row-number">#{n}</span> : null}
          {n != null && p.kind === 'pr' && !viewed ? <ChangeMark number={n} /> : null}
        </div>
        {p.reason || p.detail || p.highlight ? (
          <div className="row-line row-sub">
            {p.reason || p.highlight ? (
              <span className={`row-reason${p.reason?.tone ? ` tone-${p.reason.tone}` : ''}`}>
                {p.reason?.text}
                {p.highlight ? <HighlightMark note={p.highlight.note} /> : null}
              </span>
            ) : null}
            {p.detail ? <span className="row-detail">{p.detail}</span> : null}
          </div>
        ) : null}
        {p.children}
      </div>
      <div className="row-end">
        {(p.tags ?? []).slice(0, 2)}
        {p.person ? <Avatar login={p.person} /> : null}
        {/* No time known (a PR whose opening wasn't read): no empty age. */}
        {p.since ? (
          <span className={`row-age${p.age && p.age !== 'fresh' ? ` age-${p.age}` : ''}`} title={p.sinceTitle}>
            <Ago at={p.since} />
          </span>
        ) : null}
        {p.end}
      </div>
    </li>
  );
}

/** The green star after a highlighted row's reason: its note on hover; never colour or movement alone. */
export function HighlightMark({ note }: { note: string | null }) {
  return (
    <span className="hl-mark" role="img" aria-label="highlighted" title={note ? `Highlighted: ${note}` : 'Highlighted'}>
      <IconStarFilled size={13} aria-hidden />
    </span>
  );
}

/** A soft tag; at most two on a row. */
export function Tag({
  tone,
  title,
  className,
  children,
}: {
  tone?: ReasonTone;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={`tag tone-${tone ?? 'muted'}${className ? ` ${className}` : ''}`} title={title}>
      {children}
    </span>
  );
}

/** Whose it is: their initial in a colour of their own, and their login, to their page. */
export function Avatar({ login }: { login: string }) {
  const { nameOf } = useProfiles();
  const name = nameOf(login);
  return (
    <a className="avatar" href={personPath(login)} onClick={follow(personPath(login))} title={`@${login}`}>
      <AvatarDot login={login} />
      <span className="avatar-login">{name}</span>
    </a>
  );
}

/** Their initial in a colour of their own, alone: inside another link, where a link can't be. */
export function AvatarDot({ login }: { login: string }) {
  const { nameOf } = useProfiles();
  // The colour stays theirs whatever they are called; the initial follows their name.
  let h = 0;
  for (const c of login.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    // Bright, and the same lightness at every hue (OKLCH): the white initial reads at about 5:1 on any of them.
    <span className="avatar-dot" style={{ background: `oklch(0.52 0.15 ${h})` }} aria-hidden>
      {[...nameOf(login)][0]?.toUpperCase()}
    </span>
  );
}

/** What a PR's row says it waits on; nothing when all is well. */
export function prReason(pr: PrView): RowProps['reason'] {
  if (pr.queue.state === 'Blocked') return { text: 'Blocked in the merge queue', tone: 'danger' };
  if (pr.queue.state) return { text: plainWhy(pr.queue.label), tone: 'teal' };
  if (pr.draft) return { text: 'Draft' };
  if (pr.waiting === 'CI FAIL') return { text: 'Red CI', tone: 'danger' };
  if (pr.conflicting) return { text: 'Conflicts with main', tone: 'danger' };
  if (pr.waiting === 'CHANGES ASKED') return { text: 'Changes asked', tone: 'warn' };
  if (pr.review.state === 'Warn' || pr.review.state === 'Fail') return { text: 'Needs a decision', tone: 'warn' };
  // Reviewed, but GitHub won't merge it before a founder approves (the Viewer's code owners).
  if (pr.review.state === 'Ok' && pr.founderReview === 'waiting') return { text: 'Waiting on a founder', tone: 'warn' };
  if (pr.review.state === 'Ok') return { text: 'Ready to merge' };
  if (pr.ci.state === 'Run') return { text: 'CI running' };
  return null;
}

/** A PR in any list: the cards, the side panel's lists. */
export function PrRow({
  pr,
  children,
  dim,
  theirs,
}: {
  pr: PrView;
  children?: ReactNode;
  dim?: boolean;
  /** In a section of the author's own (Offers): no avatar and no Contributor hat, it's all them. */
  theirs?: boolean;
}) {
  // The shared filter (lens.tsx): a PR it leaves out isn't drawn.
  if (!useLens().matches(pr)) return null;
  const reason = prReason(pr);
  const tags: ReactNode[] = [];
  if (pr.reviewing.length)
    tags.push(
      <Tag key="reviewing" tone="teal" title="Reviewing it now: a Claude session or a review checkout">
        {pr.reviewing.join(', ')} reviewing
      </Tag>,
    );
  const agents = agentsTag(pr.agents ?? []);
  if (agents)
    tags.push(
      <Tag key="agents" tone="teal" title={`Claude sessions on it now: ${agentsText(pr.agents)}`}>
        {agents}
      </Tag>,
    );
  if (pr.outside && !theirs) tags.push(<Tag key="outside">Contributor</Tag>);
  return (
    <WorkRow
      kind="pr"
      prState={pr.queue.state ? 'queue' : pr.draft ? 'draft' : 'open'}
      title={pr.title}
      number={pr.number}
      url={pr.url}
      rail={reason?.tone ?? null}
      reason={reason}
      // A conflict under another reason still needs a rebase.
      detail={pr.conflicting && reason?.text !== 'Conflicts with main' ? 'needs a rebase' : null}
      tags={tags}
      person={theirs ? null : pr.author}
      since={pr.updatedAt}
      sinceTitle="Last updated"
      dim={dim}
    >
      {children}
    </WorkRow>
  );
}

/** What each reason of a person's work asks, in words, and the state's colour. */
const REASONS: Record<WorkItem['reason'], { text: string; tone?: Tone; theirs?: string }> = {
  session: { text: 'Answer Claude', tone: 'amber', theirs: 'Claude waits for them' },
  'ci-failed': { text: 'Fix red CI', tone: 'danger', theirs: 'Red CI' },
  'changes-asked': { text: 'Make the changes', tone: 'warn', theirs: 'Changes asked' },
  conflict: { text: 'Rebase', tone: 'danger', theirs: 'Conflicts with main' },
  reviewing: { text: 'Finish your review', tone: 'amber', theirs: 'Reviewing it' },
  're-review': { text: 'Review it again', tone: 'amber', theirs: 'Back for their re-review' },
  'to-test': { text: 'Test it', tone: 'teal', theirs: 'Waiting for their test' },
  'qa-failed': { text: 'Fix what failed', tone: 'danger', theirs: 'Failed QA' },
  collision: { text: 'Talk it over', tone: 'amber', theirs: 'Running into someone' },
  'agent-draft': { text: 'Read the draft', tone: 'amber', theirs: 'A draft waits for them' },
  'runs-to-approve': { text: 'Approve its runs', tone: 'amber', theirs: 'Runs for them to approve' },
  decision: { text: 'Decide', tone: 'warn', theirs: 'For them to decide' },
  'to-merge': { text: 'Merge it', tone: 'amber', theirs: 'For them to merge' },
  'founder-review': { text: 'Approve on GitHub', tone: 'amber', theirs: 'For a founder to approve' },
  'queue-blocked': { text: 'Unblock the queue', tone: 'danger', theirs: 'Blocked in the merge queue' },
  'queue-stuck': { text: 'Check the queue', tone: 'danger', theirs: 'Stuck in the merge queue' },
  triage: { text: 'Triage it', tone: 'warn', theirs: 'For them to triage' },
  'nobody-on-it': { text: 'Find someone for it', tone: 'amber', theirs: 'Nobody on it' },
  'claim-quiet': { text: 'Check on the claim', tone: 'amber', theirs: 'A claim gone quiet' },
  'qa-quiet': { text: 'Check with the QA', tone: 'amber', theirs: 'QA gone quiet' },
  'no-qa': { text: 'Name a QA', tone: 'amber', theirs: 'No QA named' },
  'reporter-answered': { text: 'Move it on', tone: 'amber', theirs: 'The reporter answered' },
  'no-answer': { text: 'Nudge the reporter, or close it', tone: 'amber', theirs: 'No answer' },
  'todo-untouched': { text: 'Check on it', tone: 'amber', theirs: 'Untouched' },
  'offer-quiet': { text: 'Offer it to someone else', tone: 'amber', theirs: 'Offer not taken' },
  'offer-next': { text: 'Offer them the next issue', tone: 'amber', theirs: 'Free for the next issue' },
  'blocked-session': { text: 'Unblock them', tone: 'danger', theirs: 'Someone blocked' },
  'stuck-pr': { text: 'Unstick it', tone: 'danger', theirs: 'Stuck' },
  'stuck-issue': { text: 'Check on it', tone: 'danger', theirs: 'Untouched' },
  'next-review': { text: 'Review it', theirs: 'Next for them to review' },
  todo: { text: 'Pick it up', theirs: 'Todo' },
  // The rail, tint, icon and Urgent tag say urgent already.
  urgent: { text: 'Start it', tone: 'danger', theirs: 'Urgent, not started' },
  claimed: { text: 'Start it', theirs: 'Claimed' },
  'area-open': { text: 'Unassigned' },
  offered: { text: 'Offered to you', theirs: 'Offered' },
  highlighted: { text: 'Look at it', theirs: 'Highlighted for them' },
  'in-progress': { text: 'In progress' },
  'awaits-decision': { text: 'Waiting for a decision', tone: 'warn' },
  'awaits-founder': { text: 'Waiting on a founder', tone: 'warn' },
  ready: { text: 'Ready to merge' },
  'merge-queue': { text: 'In the merge queue', tone: 'teal' },
  'no-pr': { text: 'Open a PR', tone: 'amber', theirs: 'No PR yet' },
  // As My PRs and Today's side card say it.
  'in-review': { text: 'Waiting for a review' },
  'runs-pending': { text: 'Runs to approve' },
  slot: { text: 'Waiting for a review slot' },
  'with-qa': { text: 'With the QA', tone: 'teal' },
  'with-reporter': { text: 'With the reporter' },
  'with-author': { text: 'With the author' },
  draft: { text: 'Draft' },
  'on-hold': { text: 'On hold' },
};

/** A reason in words, for someone else: how their page says it. */
export const reasonWords = (reason: WorkItem['reason']) => REASONS[reason].theirs ?? REASONS[reason].text;

/** The words of a reason: for the reader (Today), or for someone else (their page). */
export function reasonOf(i: WorkItem, theirs = false): NonNullable<RowProps['reason']> {
  const r = REASONS[i.reason];
  // A quiet issue In progress is the reader's to move or hand over.
  if (i.reason === 'in-progress' && i.flags.quiet)
    return { text: theirs ? 'Gone quiet' : 'Quiet: push it or hand it over', tone: 'amber' };
  // Highlighted for them by name with nobody on it: theirs to claim, as an open issue of their areas.
  if (i.reason === 'highlighted' && i.flags.claimable) return { text: 'Unassigned', tone: null };
  // A collision they saw: In flight until it grows.
  if (i.reason === 'collision' && i.flags.seen)
    return { text: theirs ? 'Running into someone' : 'Seen: still running into them', tone: null };
  // Their contributor's PR: they are its reviewer of record.
  if (i.reason === 'next-review' && i.flags.record)
    return { text: theirs ? 'Their contributor' : 'Review it: your contributor', tone: null };
  return { text: theirs ? (r.theirs ?? r.text) : r.text, tone: r.tone ?? null };
}

/** Days left until `until`, at least one while it hasn't come. */
const daysLeft = (until: string) => Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 86_400_000));

/** "for 2 more days", "for 1 more day": how long a PR waits for its reviewer of record alone. */
export const forMoreDays = (until: string) => {
  const n = daysLeft(until);
  return `for ${n} more day${n === 1 ? '' : 's'}`;
};

/**
 * A PR to review with a reviewer of record, in words: theirs alone for how
 * long yet, or open to every reviewer since when. Null without one.
 */
export function recordWords(i: WorkItem, theirs = false): string | null {
  const r = i.record;
  if (!r) return null;
  if (Date.parse(r.until) > Date.now())
    return i.flags.record ? `${theirs ? 'theirs' : 'yours'} alone ${forMoreDays(r.until)}` : null;
  return `open to every reviewer since ${new Date(r.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}
