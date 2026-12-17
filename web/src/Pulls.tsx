// The Pull requests page (/pulls): every open PR once, one row each, placed
// in the pipeline on the server (src/widgets/pulls.ts). Views narrow it (the
// stuck ones, contributors', those needing a decision, yours), the shared
// filter too (lens.tsx, with `lane:` terms of its own), and it sorts by lane,
// time in lane, Priority or the last update: all of it in the address and its
// filter bar (FilterBar.tsx), so a view can be shared or saved. It replaces Ship and the dashboard's five PR cards: a decision's
// notes stay under its row, and the Contributors' view keeps the outside
// contributors' runs to approve, descriptions and review slots.

import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { agentsTag, agentsText } from './agents';
import { FilterBar, FilterEmpty } from './FilterBar';
import { useStars } from './Highlight';
import { lensNote, useLens, useLensDraft } from './lens';
import { setParams, useParam } from './route';
import { setPageTitle } from './title';
import type { DecisionsModel, PrView, PullLane, PullRow, PullsModel, SessionUser } from './types';
import { prReason, Tag, WorkRow } from './WorkRow';
import { InlineCode, Outside, Pending, useWidget } from './widgets';

type View = 'all' | 'stuck' | 'outside' | 'decision' | 'mine';
type Sort = 'lane' | 'since' | 'priority' | 'updated';

const VIEWS: { id: View; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'stuck', label: 'Stuck' },
  { id: 'outside', label: 'From contributors' },
  { id: 'decision', label: 'Needs a decision' },
  { id: 'mine', label: 'Mine' },
];
const SORTS: { id: Sort; label: string }[] = [
  { id: 'lane', label: 'Lane' },
  { id: 'since', label: 'Longest in its lane' },
  { id: 'priority', label: 'Priority' },
  { id: 'updated', label: 'Last updated' },
];

export function PullsPage() {
  const { data, error } = useWidget<PullsModel<PrView>>('pulls');
  const decisions = useWidget<DecisionsModel>('decisions').data;
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  const lens = useLens();
  const [draft, setDraft] = useLensDraft();
  // The view and the sort are in the address, with the filter: a link or a saved view gives them back.
  const viewParam = useParam('view', 'all');
  const sortParam = useParam('sort', 'lane');
  const view: View = VIEWS.some((v) => v.id === viewParam) ? (viewParam as View) : 'all';
  const sort: Sort = SORTS.some((s) => s.id === sortParam) ? (sortParam as Sort) : 'lane';
  const setView = (v: View) => setParams({ view: v === 'all' ? null : v });
  const setSort = (s: Sort) => setParams({ sort: s === 'lane' ? null : s });
  useEffect(() => {
    setPageTitle('Pull requests');
    return () => setPageTitle(null);
  }, []);
  if (!data)
    return (
      <main className="page pulls">
        <Pending error={error} />
      </main>
    );

  const login = me?.login.toLowerCase();
  const notes = new Map((decisions?.items ?? []).map((d) => [d.pr.number, d]));
  const inView: Record<View, (r: PullRow<PrView>) => boolean> = {
    all: () => true,
    stuck: (r) => r.age === 'stuck',
    outside: (r) => r.pr.outside,
    // Its lane, and a ⚠️ or ❌ review still waiting under red CI or changes asked, as the card had them.
    decision: (r) => r.lane === 'decision' || notes.has(r.pr.number),
    mine: (r) => !!login && r.pr.author?.toLowerCase() === login,
  };
  // Mine waits until the Hub knows who you are.
  const views = VIEWS.filter((v) => v.id !== 'mine' || login);
  // The shared filter narrows every view, and their counts with it; `lane:` terms the lanes.
  const filtered = data.rows.filter((r) => lens.matches(r.pr) && lens.laneMatches(r.lane));
  const rows = sorted(filtered.filter(inView[view]), sort);
  const count = (v: View) => filtered.filter(inView[v]).length;
  const label = (lane: PullLane) => data.lanes.find((l) => l.id === lane)?.label ?? lane;
  const held = filtered.filter((r) => r.lane === 'held').length;

  const drawn = (r: PullRow<PrView>) => (
    <PullItem key={r.pr.number} r={r} lane={label(r.lane)} grouped={sort === 'lane'} note={notes.get(r.pr.number)} />
  );
  return (
    <main className="page pulls">
      <p className="page-lead pulls-summary">
        {/* With a filter on, how many it leaves of all, not a count that reads as if nothing were open. */}
        {lens.active ? (
          <>
            {filtered.length} of {data.rows.length} open PRs match the filter ·{' '}
            <button type="button" className="link-button" onClick={() => setDraft('')}>
              Clear
            </button>
            {' · '}
          </>
        ) : null}
        {filtered.length - held} open in the pipeline
        {count('stuck') ? (
          <>
            {' · '}
            <span className="tone-danger">{count('stuck')} stuck</span>
          </>
        ) : null}
        {count('decision') ? ` · ${count('decision')} need${count('decision') === 1 ? 's' : ''} a decision` : ''}
        {held ? ` · ${held} on hold` : ''}
      </p>
      <FilterBar
        label="Filter the PRs"
        text={draft}
        onText={setDraft}
        placeholder="Filter by words or author:me…"
        help={
          <>
            Words match titles, branches and labels. <code>author:me</code> <code>label:render</code>{' '}
            <code>lane:review</code> <code>is:draft</code>; a <code>-</code> before one leaves it out.
          </>
        }
        results={`${rows.length} PR${rows.length === 1 ? '' : 's'}`}
        views={views.map((v) => ({ id: v.id, label: v.label, count: v.id === 'all' ? undefined : count(v.id) }))}
        view={view}
        onView={(id) => setView(id as View)}
        sort={
          <label className="pulls-sort">
            Sort by{' '}
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        }
        note={lensNote(lens, true)}
      />
      {!rows.length ? (
        lens.active ? (
          <FilterEmpty text={draft} onClear={() => setDraft('')} />
        ) : (
          <p className="empty">{view === 'all' ? 'No open PR.' : 'No PR in this view.'}</p>
        )
      ) : sort === 'lane' ? (
        // By lane: a heading each, with how many are slow and stuck.
        data.lanes
          .map((l) => ({ l, items: rows.filter((r) => r.lane === l.id) }))
          .filter((g) => g.items.length)
          .map(({ l, items }) => (
            <section key={l.id} className="pulls-lane" aria-labelledby={`lane-${l.id}`}>
              <h2 id={`lane-${l.id}`}>
                {/* Read aloud as "To review: 4 PRs, 4 stuck", not "To review 44 stuck". */}
                {l.label}{' '}
                <span className="count">
                  <span className="visually-hidden">: </span>
                  {items.length}
                  <span className="visually-hidden"> PR{items.length === 1 ? '' : 's'}</span>
                </span>
                <LaneAges items={items} />
              </h2>
              <ul className="rows">{items.map(drawn)}</ul>
            </section>
          ))
      ) : (
        <ul className="rows">{rows.map(drawn)}</ul>
      )}
      {/* The outside contributors' runs to approve, descriptions and review slots: no row says them all. */}
      {view === 'outside' ? <Outside /> : null}
    </main>
  );
}

function LaneAges({ items }: { items: PullRow<PrView>[] }) {
  const slow = items.filter((r) => r.age === 'slow').length;
  const stuck = items.filter((r) => r.age === 'stuck').length;
  return (
    <>
      {slow ? (
        <span className="lane-age age-slow">
          <span className="visually-hidden">, </span>
          {slow} slow
        </span>
      ) : null}
      {stuck ? (
        <span className="lane-age age-stuck">
          <span className="visually-hidden">, </span>
          {stuck} stuck
        </span>
      ) : null}
    </>
  );
}

/** One PR: what it waits on, its lane and why, its Priority, who reviews it; aged in its lane. */
function PullItem({
  r,
  lane,
  grouped,
  note,
}: {
  r: PullRow<PrView>;
  lane: string;
  /** Under its lane's heading: the row needn't name the lane. */
  grouped: boolean;
  note?: DecisionsModel['items'][number];
}) {
  const pr = r.pr;
  const starOf = useStars();
  // Held: why it is held. Runs a maintainer must approve come first, as in a maintainer's work
  // (nothing else moves until they do); then what it waits on. A healthy PR says nothing under its
  // lane's heading, and its lane in a list sorted otherwise.
  const reason =
    r.lane === 'held'
      ? { text: r.why }
      : r.why === 'runs to approve'
        ? { text: 'Runs to approve', tone: 'amber' as const }
        : (prReason(pr) ??
          // A contributor's PR the description check holds: theirs to fill in, said where it's listed.
          (pr.labels.includes('needs-description')
            ? { text: 'Fill in the description', tone: 'amber' as const }
            : grouped
              ? null
              : { text: lane }));
  const tags: ReactNode[] = [];
  if (r.priority)
    tags.push(
      <Tag
        key="p"
        tone={r.priority === 'Urgent' ? 'danger' : 'muted'}
        title="Board Priority of the issues it closes or refers to"
      >
        {r.priority}
      </Tag>,
    );
  // Its lane says it once reviewed; before, the tag says a founder's approval comes after the review.
  if (pr.founderReview === 'waiting' && r.lane !== 'founder')
    tags.push(
      <Tag key="f" tone="warn" title="GitHub won't merge it before a founder approves it">
        founder review
      </Tag>,
    );
  if (pr.reviewing.length)
    tags.push(
      <Tag key="r" tone="teal" title="Reviewing it now: a Claude session or a review checkout">
        {pr.reviewing.join(', ')} reviewing
      </Tag>,
    );
  const agents = agentsTag(pr.agents ?? []);
  if (agents)
    tags.push(
      <Tag key="a" tone="teal" title={`Claude sessions on it now: ${agentsText(pr.agents)}`}>
        {agents}
      </Tag>,
    );
  // At most two show: the Priority, a founder review, who reviews it, Claude on it, then Contributor.
  if (pr.outside) tags.push(<Tag key="o">Contributor</Tag>);
  // The lane, unless its heading or the reason says it; a conflict under another reason.
  const detail = [
    grouped || !reason || reason.text === lane || r.lane === 'held' ? null : lane,
    pr.conflicting && reason?.text !== 'Conflicts with main' ? 'needs a rebase' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <WorkRow
      kind="pr"
      prState={pr.queue.state ? 'queue' : pr.draft ? 'draft' : 'open'}
      title={pr.title}
      number={pr.number}
      url={pr.url}
      rail={reason?.tone ?? null}
      reason={reason}
      detail={detail || null}
      tags={tags}
      person={pr.author}
      since={r.lane === 'held' ? pr.updatedAt : r.since}
      age={r.age}
      sinceTitle={r.lane === 'held' ? 'Last updated' : 'In this lane since'}
      dim={r.lane === 'held'}
      end={starOf(pr.number, pr.title)}
    >
      {note && (note.note || note.decisions.length) ? (
        <ul className="decisions">
          {note.note ? (
            <li className="note">
              <InlineCode text={note.note} />
            </li>
          ) : null}
          {note.decisions.map((d) => (
            <li key={d}>
              <InlineCode text={d} />
            </li>
          ))}
        </ul>
      ) : null}
      {/* The way to the review, after its bullets: a link, not one of them. */}
      {note?.reviewUrl ? (
        <a className="review-link" href={note.reviewUrl} target="_blank" rel="noreferrer">
          Read the review
        </a>
      ) : null}
    </WorkRow>
  );
}

const time = (s: string | null) => (s ? Date.parse(s) : Number.POSITIVE_INFINITY);

/** The rows in the order picked; the server's order (lane, then the longest in it) breaks ties. */
export function sorted<R extends PullRow<PrView>>(rows: R[], by: Sort): R[] {
  if (by === 'lane') return rows;
  const at = new Map(rows.map((r, i) => [r, i]));
  const tie = (a: R, b: R) => (at.get(a) ?? 0) - (at.get(b) ?? 0);
  const out = [...rows];
  // Held ones have no time in a lane: last.
  const heldLast = (a: R, b: R) => Number(a.lane === 'held') - Number(b.lane === 'held');
  if (by === 'since') out.sort((a, b) => heldLast(a, b) || time(a.since) - time(b.since) || tie(a, b));
  if (by === 'updated') out.sort((a, b) => b.pr.updatedAt.localeCompare(a.pr.updatedAt) || tie(a, b));
  if (by === 'priority')
    out.sort(
      (a, b) =>
        (a.priorityRank ?? Number.POSITIVE_INFINITY) - (b.priorityRank ?? Number.POSITIVE_INFINITY) || tie(a, b),
    );
  return out;
}
