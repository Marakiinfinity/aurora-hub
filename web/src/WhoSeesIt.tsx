// Who sees it (docs/priorities.md, "Highlights"): the planners' card under the
// highlight bar on the issue and PR pages and side panels. Names only, in four
// lines: near the top of someone's queue (their My queue card), further down
// (only on Today), the PR's author, and who could come across it through their
// Areas or the Team Focus. Each queue as its owner's Today has it, every role
// counted: a maintainer's merge, a planner's "nobody on it" (src/widgets/reach.ts).
// The planner reading it isn't listed: their own Today says it.

import { IconInfoCircle, IconStarFilled } from '@tabler/icons-react';
import { type ReactNode, useState } from 'react';
import { useHighlightPeople, useHighlights } from './Highlight';
import { usePlanner } from './HighlightBar';
import { useProfiles } from './names';
import { AvatarDot, reasonWords } from './WorkRow';
import { type InQueue, ordinal, whoSees, yourPlace } from './whoSees';

const HOW =
  "Where it is in each person's own Today, yours said apart. Can see it: devs whose Areas or the Team Focus bring it to them.";

/** The card for issue or PR `n`: nothing for anyone but a planner, nor on a closed or merged item. */
export function WhoSeesIt({ n, open }: { n: number; open: boolean }) {
  const me = usePlanner();
  const planner = !!me;
  const highlights = useHighlights(planner);
  const { nameOf } = useProfiles();
  const people = useHighlightPeople(n, planner && open);
  const [how, setHow] = useState(false);
  if (!planner || !open) return null;
  const lines = people.data ? whoSees(people.data, me?.login ?? null) : null;
  const queued = (list: InQueue[], top: boolean) =>
    list.map((p) => (
      <span key={p.login} className={`ws-who${top ? ' top' : ''}`} title={`@${p.login} · ${reasonWords(p.reason)}`}>
        {p.highlighted ? (
          <IconStarFilled size={12} className="ws-star" role="img" aria-label="highlighted for them" />
        ) : null}
        <AvatarDot login={p.login} />
        {nameOf(p.login)} <i>{ordinal(p.place)}</i>
      </span>
    ));
  const line = (label: string, pills: ReactNode, hint: string) => (
    <>
      <dt>{label}</dt>
      <dd>
        {pills}
        <span className="ws-hint">{hint}</span>
      </dd>
    </>
  );
  const nobody = lines && !lines.top.length && !lines.further.length && !lines.author && !lines.canSee.length;
  return (
    <section className="who-sees" aria-label={`Who sees #${n}`}>
      <h3 className="ws-head">
        Who sees it <span className="tag tone-muted ws-tag">Planners only</span>
        {/* Its rule on demand, as Today's stages say theirs: a tooltip alone, keyboard and touch never reach. */}
        <button
          type="button"
          className="icon-button bare"
          aria-label="How Who sees it reads"
          aria-expanded={how}
          aria-controls={`ws-how-${n}`}
          onClick={() => setHow(!how)}
        >
          <IconInfoCircle size={14} />
        </button>
      </h3>
      {how ? (
        <p className="hint stage-hint" id={`ws-how-${n}`}>
          {HOW}
        </p>
      ) : null}
      {people.isLoading ? <p className="empty">Reading the team…</p> : null}
      {people.error ? <p className="empty tone-danger">{people.error.message}</p> : null}
      {lines && !nobody ? (
        <dl className="ws">
          {lines.top.length ? line('Near the top', queued(lines.top, true), 'on their My queue card') : null}
          {lines.further.length ? line('Further down', queued(lines.further, false), 'only on Today') : null}
          {lines.author
            ? line(
                'Author',
                <span className="ws-who" title={`@${lines.author.login}`}>
                  <AvatarDot login={lines.author.login} />
                  {nameOf(lines.author.login)}
                </span>,
                reasonWords(lines.author.reason),
              )
            : null}
          {lines.canSee.length
            ? line(
                'Can see it',
                lines.canSee.map((p) => (
                  <span key={p.login} className="ws-who" title={`@${p.login}`}>
                    <AvatarDot login={p.login} />
                    {nameOf(p.login)} <i>{p.area}</i>
                  </span>
                )),
                'in their Areas or the Team Focus, not in their queue',
              )
            : null}
        </dl>
      ) : null}
      {nobody ? (
        <p className="empty">
          {lines?.mine
            ? `Nobody else has it in their queue, their Areas or the Team Focus; it's ${yourPlace(lines.mine)}.`
            : 'Nobody has it in their queue, their Areas or the Team Focus.'}
        </p>
      ) : lines?.mine ? (
        <p className="ws-note">Yours: {yourPlace(lines.mine)}.</p>
      ) : null}
      {people.data && !people.data.priority ? (
        <p className="ws-note">
          <IconInfoCircle size={14} className="ws-note-icon" aria-hidden />
          {highlights.has(n)
            ? 'No Priority: even highlighted, it stays below their prioritized work.'
            : 'No Priority: it comes after their prioritized work.'}
        </p>
      ) : null}
    </section>
  );
}
