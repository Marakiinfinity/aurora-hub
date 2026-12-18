// The MCP tools' answers as Markdown, for an agent that reads text (the
// JSON stays the structured content): short, one line per item, every title
// and name from GitHub made inert, and the note that they are data written
// by others first. Pure functions of what the read API answers.

import { TASK_STATE_WORDS } from '../domain/plan-tasks.js';
import { askedForSteps } from '../domain/pr-description.js';
import type { Similar } from '../ideas/store.js';
import { inert, UNTRUSTED_NOTE } from '../widgets/agent-today.js';
import type { BenchItem, BenchModel } from '../widgets/bench.js';
import type { ContributeModel, ContributePerson } from '../widgets/contribute.js';
import type { LiveAgent } from '../widgets/live-agents.js';
import type { PrView } from '../widgets/model.js';
import type { IssueDetail } from '../widgets/pages.js';
import type { QaPageModel } from '../widgets/qa.js';
import type { ReleasePr, ReleasesModel } from '../widgets/releases.js';
import type { BoardAnswer } from './browse.js';
import type { IdeasAnswer } from './ideas.js';
import type { PrDetail } from './pr-detail.js';
import type { SearchAnswer } from './search.js';

/** Lines listed at most in one section: the rest is counted, the JSON holds it all. */
export const LIST_MAX = 15;

/** The description check's Markdown as plain words: its emphasis and links dropped, so one escape is enough. */
const plain = (md: string) => md.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);
const ref = (n: number, url: string) => `[#${n}](${url})`;
const join = (parts: (string | null | false | undefined)[], sep = ' · ') => parts.filter(Boolean).join(sep);
const names = (list: string[]) => list.map(inert).join(', ');

/** "Claude on it now: ann on desk (2 working, 1 waiting)": another agent may already be doing it. */
function agentsText(list: LiveAgent[]): string | null {
  if (!list.length) return null;
  const one = (a: LiveAgent) =>
    `${inert(a.login)} on ${inert(a.machine)} (${join([a.working > 0 && `${a.working} working`, a.waiting > 0 && `${a.waiting} waiting`], ', ')})`;
  return `Claude on it now: ${list.map(one).join('; ')}`;
}

/** The page: its heading, the note, then its parts (empty parts left out), one blank line between. */
function doc(title: string, ...parts: (string | null)[]): string {
  return `${[`# ${title}`, `_${UNTRUSTED_NOTE}_`, ...parts.filter((p): p is string => !!p)].join('\n\n')}\n`;
}

/** A section of one line per item, at most LIST_MAX, or null with no item. */
/** `total`: how many there are when the API sent fewer rows than that (it caps them too). */
function section<T>(heading: string, items: readonly T[], line: (t: T) => string, total = items.length): string | null {
  if (!items.length) return null;
  const shown = items.slice(0, LIST_MAX).map((t) => `- ${line(t)}`);
  const left = Math.max(total, items.length) - Math.min(items.length, LIST_MAX);
  if (left > 0) shown.push(`- … and ${left} more`);
  return `## ${heading}\n\n${shown.join('\n')}`;
}

/** A PR as the cards place it: its CI, review and queue in words, and what holds it. */
export function prLine(p: PrView): string {
  return join([
    `${ref(p.number, p.url)} ${inert(p.title)}`,
    p.author ? `by ${inert(p.author)}` : null,
    p.draft && 'draft',
    p.ci.label && `CI: ${inert(p.ci.label)}`,
    p.review.label && `review: ${inert(p.review.label)}`,
    p.queue.state !== '' && p.queue.label && `queue: ${inert(p.queue.label)}`,
    p.conflicting && 'conflicts with its base',
    // The other waits (a draft, red CI) are said already.
    p.waiting === 'CHANGES ASKED' && 'changes asked',
  ]);
}

export function issueMarkdown(i: IssueDetail): string {
  const facts = join([
    i.state === 'closed' ? `closed${i.stateReason ? ` (${i.stateReason.replace('_', ' ')})` : ''}` : 'open',
    i.status && `board: ${inert(i.status)}`,
    i.type && `type: ${inert(i.type)}`,
    i.priority && `priority: ${inert(i.priority)}`,
    i.milestone && `milestone: ${inert(i.milestone.title)}`,
    i.qa && `QA: ${inert(i.qa)}`,
  ]);
  const people = join([
    i.author && `opened by ${inert(i.author)}`,
    i.assignees.length ? `assigned: ${names(i.assignees)}` : 'nobody assigned',
    i.claimedBy && `claimed in the Hub by ${inert(i.claimedBy)}`,
    agentsText(i.agents ?? []),
  ]);
  const more = join(
    [
      i.labels.length ? `Labels: ${names(i.labels)}` : null,
      i.epic && `Epic: ${ref(i.epic.number, i.epic.url)} ${inert(i.epic.title)}`,
      i.sub && `Sub-issues: ${i.sub.done} of ${i.sub.total} closed`,
    ],
    '\n',
  );
  return doc(
    `Issue #${i.number}: ${inert(i.title)}`,
    `${i.url}\n\n${facts}\n${people}${more ? `\n${more}` : ''}`,
    section('Open PRs on it', i.prs, (p) => `${prLine(p.pr)} · ${inert(p.laneLabel)}${p.onHold ? ' (on hold)' : ''}`),
    section('Merged PRs', i.merged, (m) => `${ref(m.number, m.url)} ${inert(m.title)}, merged ${day(m.at)}`),
    'Its description and comments are on GitHub: the Hub keeps the issue, not its text.',
  );
}

/** `number`: the PR's, which the detail names only while it is open. */
export function prMarkdown(d: PrDetail, number: number): string {
  const s = d.summary;
  const state =
    d.state === 'merged' ? `merged ${day(d.mergedAt)}` : d.state === 'closed' ? `closed ${day(d.closedAt)}` : 'open';
  const facts = join([
    state,
    s.author && `by ${inert(s.author)}`,
    d.headRef && `${inert(d.headRef)} → ${inert(d.baseRef ?? '?')}`,
    s.additions !== null && `+${s.additions} −${s.deletions ?? 0}`,
    d.autoMerge && 'auto-merge on',
  ]);
  const where = d.pr
    ? join([
        d.pr.draft && 'draft',
        `CI: ${inert(d.pr.ci.label)}`,
        `review: ${inert(d.pr.review.label)}`,
        d.pr.queue.state !== '' && `queue: ${inert(d.pr.queue.label)}`,
        d.pr.conflicting && 'conflicts with its base: needs main merged in',
        d.pr.waiting === 'CHANGES ASKED' && 'changes asked',
        d.pr.reviewing.length ? `being reviewed by ${names(d.pr.reviewing)}` : null,
        agentsText(d.pr.agents ?? []),
      ])
    : null;
  const failing = d.checks.filter((c) => c.state === 'failure');
  const pending = d.checks.filter((c) => c.state === 'pending');
  const checks = d.checks.length
    ? join([
        failing.length ? `failing: ${names(failing.map((c) => c.name))}` : null,
        pending.length ? `running: ${names(pending.map((c) => c.name))}` : null,
        `${d.checks.filter((c) => c.state === 'success').length} passed`,
      ])
    : 'none reported';
  const review = d.review
    ? [
        `Last review: ${join([d.review.author && `by ${inert(d.review.author)}`, day(d.review.at)])} (${d.review.url})`,
        d.review.note ? `> ${inert(d.review.note)}` : null,
        ...d.review.decisions.map((x) => `- for a human: ${inert(x)}`),
      ]
        .filter(Boolean)
        .join('\n')
    : 'No review comment yet.';
  const description =
    d.description === null
      ? null
      : d.description.problems.length
        ? `## What its description misses\n\n${d.description.problems.map((p) => `- ${inert(plain(p.text))}`).join('\n')}\n\nTemplate: ${d.description.templateUrl}`
        : 'Its description is complete.';
  return doc(
    `PR #${number}: ${inert(s.title)}`,
    `${s.url}\n\n${facts}${where ? `\n${where}` : ''}\nChecks: ${checks}${s.labels.length ? `\nLabels: ${names(s.labels)}` : ''}`,
    `## Review\n\n${review}`,
    description,
    section('Closes', d.closes, (i) => `${ref(i.number, i.url)} ${inert(i.title)} (${i.state})`),
    section('Refers to', d.refs, (i) => `${ref(i.number, i.url)} ${inert(i.title)} (${i.state})`),
  );
}

export function searchMarkdown(a: SearchAnswer): string {
  const total = a.prs.length + a.issues.length + a.milestones.length + a.tasks.length + a.people.length;
  return doc(
    'Search',
    total ? null : 'Nothing matches.',
    section('Pull requests', a.prs, (p) =>
      join([
        `${ref(p.number, p.url)} ${inert(p.title)}`,
        p.state,
        p.draft && 'draft',
        p.author && `by ${inert(p.author)}`,
      ]),
    ),
    section('Issues', a.issues, (i) =>
      join([
        `${ref(i.number, i.url)} ${inert(i.title)}`,
        i.state,
        i.status && inert(i.status),
        i.assignees.length ? `assigned: ${names(i.assignees)}` : null,
      ]),
    ),
    section('Milestones', a.milestones, (m) =>
      join([
        `[${inert(m.title)}](${m.url})`,
        m.state,
        `${m.closed} closed, ${m.open} open`,
        m.dueOn && `due ${day(m.dueOn)}`,
      ]),
    ),
    section(
      'Tasks',
      a.tasks,
      (t) => `[${t.identifier}](${t.url}) ${TASK_STATE_WORDS[t.state]}: ${inert(t.title)} (${inert(t.section)})`,
    ),
    section('People', a.people, (p) => inert(p)),
  );
}

const offerWhy = (o: ContributePerson['offered'][number]) =>
  o.why.from === 'planner' ? `offered by ${inert(o.why.by)}` : `in your area ${inert(o.why.label)}`;

function personParts(p: ContributePerson, own: boolean): (string | null)[] {
  return [
    section(own ? 'Offered to you, best first' : `Offered to ${inert(p.login)}`, p.offered, (o) =>
      join([`${ref(o.number, o.url)} ${inert(o.title)}`, o.priority && `priority ${inert(o.priority)}`, offerWhy(o)]),
    ),
    section(own ? 'You claimed' : 'Claimed', p.claimed, (c) =>
      join([
        `${ref(c.number, c.url)} ${inert(c.title)}`,
        `since ${day(c.claimedAt)}`,
        c.github === 'hub-only'
          ? 'not assigned on GitHub yet'
          : c.github === 'failed'
            ? 'GitHub assignment failed'
            : null,
        c.quiet &&
          `quiet since ${day(c.quiet.since)}${c.quiet.releaseAt ? `, released ${day(c.quiet.releaseAt)}` : ''}`,
        c.prs.length ? `PRs: ${c.prs.map((x) => `#${x.number}`).join(', ')}` : 'no PR yet',
      ]),
    ),
    section(own ? 'Assigned to you on GitHub' : 'Assigned on GitHub', p.theirs, (t) =>
      join([
        `${ref(t.number, t.url)} ${inert(t.title)}`,
        t.status && inert(t.status),
        t.prs.length ? `PRs: ${t.prs.map((x) => `#${x.number}`).join(', ')}` : 'no PR yet',
      ]),
    ),
  ];
}

/**
 * `login`: only that person's part, a planner's own included (for the
 * prompts); otherwise a planner gets everyone's in short, anyone else theirs.
 */
export function contributeMarkdown(m: ContributeModel, login?: string): string {
  if (m.planner && !login)
    return doc(
      'Contribute: everyone’s',
      m.people.length ? null : 'Nobody has offers, claims or PRs.',
      ...m.people.map((p) =>
        join(
          [
            `## ${inert(p.login)}`,
            `${p.offered.length} offered · ${p.claimed.length} claimed · ${p.theirs.length} assigned · ${p.prs.length} open PRs`,
            ...p.claimed.slice(0, LIST_MAX).map((c) => `- claimed ${ref(c.number, c.url)} ${inert(c.title)}`),
            p.claimed.length > LIST_MAX ? `- … and ${p.claimed.length - LIST_MAX} more` : null,
          ],
          '\n',
        ),
      ),
      section(
        'Offerable (nobody on it)',
        m.offerable,
        (o) => `#${o.number} ${inert(o.title)}${o.status ? ` · ${inert(o.status)}` : ''}`,
      ),
    );
  const me = login ? m.people.find((p) => p.login.toLowerCase() === login.toLowerCase()) : m.people[0];
  const own = me ? personParts(me, true).filter((x): x is string => !!x) : [];
  // A planner's model explains nobody's PRs (`yours` is null): theirs, as the cards place them.
  const prs = m.yours
    ? section('Your open PRs, whose move it is', m.yours.prs, (e) =>
        join([
          prLine(e.pr),
          `${inert(e.status.lead)}${e.status.then ? ` ${inert(e.status.then)}` : ''}`,
          e.track.now === 'you'
            ? 'your move'
            : e.track.now === 'team'
              ? "the team's move"
              : e.track.now === 'line'
                ? 'waiting in line'
                : null,
          e.description?.length ? `description misses: ${e.description.map((x) => inert(plain(x))).join('; ')}` : null,
        ]),
      )
    : section('Your open PRs', me?.prs ?? [], prLine);
  return doc(
    'Contribute',
    ...(own.length || prs ? [...own, prs] : ['Nothing offered to you, claimed, assigned or open.']),
  );
}

const score = (i: { score: { up: number; down: number; net: number } }) =>
  `${i.score.net >= 0 ? '+' : ''}${i.score.net} (${i.score.up} up, ${i.score.down} down)`;

export function ideasMarkdown(a: IdeasAnswer): string {
  const open = a.ideas.filter((i) => i.state === 'voting');
  const rest = a.ideas.filter((i) => i.state !== 'voting');
  return doc(
    'Feature ideas',
    `A planner approves an idea; votes never do. Areas an idea picks from: ${a.areas.map((x) => `\`${x}\``).join(', ') || 'none set'}.${
      a.canVote ? '' : ' You read them; the team proposes and votes.'
    }`,
    section('Being voted on', open, (i) =>
      join([
        `idea ${i.id}: ${inert(i.title)}`,
        score(i),
        `by ${inert(i.author)}`,
        i.areas.map(inert).join(', '),
        i.mine ? `your vote ${i.mine > 0 ? 'up' : 'down'}` : null,
      ]),
    ),
    section('Decided', rest, (i) =>
      join([
        `idea ${i.id}: ${inert(i.title)}`,
        i.stage.replace('-', ' '),
        i.approvedBy && `approved by ${inert(i.approvedBy)}`,
        i.issue && `issue ${ref(i.issue.number, i.issue.url)} (${i.issue.state})`,
        i.prs.length ? `PRs: ${i.prs.map((p) => `#${p.number} ${p.state}`).join(', ')}` : null,
        i.declined && `declined by ${inert(i.declined.by)}: ${inert(i.declined.reason)}`,
      ]),
    ),
  );
}

export function similarMarkdown(s: Similar, title?: string): string {
  return doc(
    title ? `Like “${inert(title)}”` : 'Like this title',
    s.issues.length || s.ideas.length ? null : 'Nothing looks like it: no open issue, no idea.',
    section('Open issues', s.issues, (i) => `${ref(i.number, i.url)} ${inert(i.title)}`),
    section('Ideas', s.ideas, (i) => `idea ${i.id}: ${inert(i.title)} (${i.stage.replace('-', ' ')})`),
  );
}

export function proposedMarkdown(r: { id: number; similar: Similar }): string {
  return doc(
    `Idea ${r.id} proposed`,
    'It starts with no vote: its author votes on the Ideas page, and the team decides.',
    ...(r.similar.issues.length || r.similar.ideas.length
      ? [
          'These look like it: say so to the person, who may withdraw it on the Ideas page.',
          section('Open issues', r.similar.issues, (i) => `${ref(i.number, i.url)} ${inert(i.title)}`),
          section(
            'Ideas',
            r.similar.ideas.filter((i) => i.id !== r.id),
            (i) => `idea ${i.id}: ${inert(i.title)}`,
          ),
        ]
      : []),
  );
}

const build = (b: { tag: string; name: string | null; url: string | null; publishedAt: string | null } | null) =>
  b
    ? `${b.url ? `[${inert(b.name || b.tag)}](${b.url})` : inert(b.name || b.tag)}${b.publishedAt ? ` (${day(b.publishedAt)})` : ''}`
    : null;

function benchLine(i: BenchItem): string {
  return (
    join([
      `${ref(i.number, i.url)} ${inert(i.title)}`,
      i.status && inert(i.status),
      i.closed && 'closed at release, still to test',
      i.fix
        ? `fix ${ref(i.fix.number, i.fix.url)}${i.fix.mergedAt ? ` merged ${day(i.fix.mergedAt)}` : ' still open'}`
        : 'no fix PR',
      i.nightly ? `in nightly ${build(i.nightly)}` : i.stable ? `in ${build(i.stable)}` : null,
      i.since && `waiting since ${day(i.since)}`,
      i.epic && `epic: ${inert(i.epic)}`,
      i.run && `your test under way${i.run.total ? `: ${i.run.done} of ${i.run.total} steps` : ''}`,
      i.fix && !i.fix.steps.length && i.fix.notApplicable && `no test steps: “${inert(i.fix.notApplicable)}”`,
      i.fix &&
        !i.fix.steps.length &&
        !i.fix.notApplicable &&
        !i.drafted &&
        askedForSteps(i.fix.createdAt) &&
        'gives no test steps',
      i.drafted &&
        `test steps drafted by the Hub, not by the PR's author, from ${i.drafted.prNumber ? `PR #${i.drafted.prNumber}` : 'the issue'}`,
    ]) + benchSteps(i)
  );
}

/** The fix PR's How to test, else the Hub's draft, as the bench shows it: one numbered line per step, under its issue. */
const benchSteps = (i: BenchItem) =>
  (i.fix?.steps.length ? i.fix.steps : (i.drafted?.steps ?? []))
    .map((s) => `\n  ${s.number}. ${inert(s.step)}${s.expect ? ` Expect: ${inert(s.expect)}` : ''}`)
    .join('');

/** The reader's Test bench, then the QA page's counts. */
export function qaMarkdown(m: QaPageModel & { bench: BenchModel }): string {
  const b = m.bench;
  const t = m.totals;
  return doc(
    `Test bench for ${inert(b.login)}`,
    join(
      [
        b.latest.nightly &&
          `Latest nightly: ${build(b.latest.nightly)}, carrying ${b.latest.inNightly} of your ready fixes`,
        b.latest.stable && `Latest stable: ${build(b.latest.stable)}`,
        `QA: ${t.open} open (${t.unnamed} with no QA named), ${t.doneRecent} done in ${m.days} days`,
      ],
      '\n',
    ),
    b.ready.length || b.notInBuild.length || b.coming.length ? null : 'Nothing given to you to test.',
    section('Ready to test: the fix is in a build', b.ready, benchLine),
    section('Fixed, not in a build yet', b.notInBuild, benchLine),
    section('Coming: not ready to test yet', b.coming, benchLine),
    section('Crashes since the latest nightly', b.crashes, (c) =>
      join([`[${inert(c.title)}](${c.url})`, `${c.reports} reports`, c.isNew && 'new']),
    ),
  );
}

const releasePr = (p: ReleasePr) =>
  join([`${ref(p.number, p.url)} ${inert(p.title)}`, p.author && `by ${inert(p.author)}`, `merged ${day(p.mergedAt)}`]);

/** A heading always, so a release whose PRs are all hidden (a bot's, or not the reader's to see) still shows. */
function group(heading: string, prs: ReleasePr[], total: number): string {
  return section(heading, prs, releasePr, total) ?? `## ${heading}\n\nNo PR${total ? ' the reader may see' : ''}.`;
}

export function releasesMarkdown(m: ReleasesModel): string {
  return doc(
    'Releases',
    group(
      m.releases.length
        ? `Merged since the latest release (${m.unreleased.total})`
        : `Merged, no stable release yet (${m.unreleased.total})`,
      m.unreleased.prs,
      m.unreleased.total,
    ),
    ...m.releases.map((r) =>
      group(
        `${inert(r.name || r.tag)}, ${day(r.publishedAt)} (${r.total} PR${r.total === 1 ? '' : 's'})${r.url ? ` ${r.url}` : ''}`,
        r.prs,
        r.total,
      ),
    ),
    m.older ? `${m.older} older stable releases: ask for more with \`count\`.` : null,
  );
}

/** A list's key as the `board` tool takes it, with its label when they differ. */
const listName = (l: { key: string; label: string }) =>
  l.key === l.label ? inert(l.label) : `${inert(l.label)} (\`${l.key}\`)`;

export function boardMarkdown(a: BoardAnswer, list: string): string {
  const known = a.lists.find((l) => l.key === list);
  return doc(
    `Board: ${known ? inert(known.label) : inert(list)} (${a.total})`,
    a.lists.length ? `Lists: ${a.lists.map((l) => `${listName(l)} ${l.count}`).join(' · ')}` : null,
    known || !a.lists.length ? null : `No list is named “${inert(list)}”: give one of the lists above as \`list\`.`,
    known && !a.items.length ? 'No issue here.' : null,
    section(
      list === 'Triage' ? 'Issues, oldest first' : 'Issues, by Priority',
      a.items,
      (i) =>
        join([
          `${ref(i.number, i.url)} ${inert(i.title)}`,
          list === 'all' || list === 'epics' ? i.status && inert(i.status) : null,
          i.type && inert(i.type),
          i.priority && inert(i.priority),
          i.assignees.length ? `assigned: ${names(i.assignees)}` : 'nobody assigned',
          i.sub && `${i.sub.done}/${i.sub.total} sub-issues closed`,
          i.pr && `PR ${ref(i.pr.number, i.pr.url)}`,
        ]),
      a.total,
    ),
  );
}

/** A draft kept for its person (#101, PR 10): where they read and post it. */
export function draftedMarkdown(d: { issue: number; draft: { kind: string } }): string {
  const where =
    d.draft.kind === 'report'
      ? `the test page of #${d.issue} (/qa/test/${d.issue})`
      : `the panel of issue #${d.issue}, and their Today`;
  return `Drafted ${d.draft.kind === 'report' ? 'a QA report' : `a ${d.draft.kind}`} on #${d.issue}. It waits in ${where} for your person to read, edit and post, or discard; nothing is on GitHub until they post it.\n`;
}
