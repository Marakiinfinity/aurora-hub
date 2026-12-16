// My PRs (/my-prs; src/widgets/my-prs.ts, /api/my-prs): a dev's own pull
// requests, open ones by whose move it is, as Contribute shows a
// contributor's (its rows, web/src/YourPrs.tsx), each with its CI and who
// claimed its review; and, folded, the ones merged in the last 30 days, by
// whom, with the builds that carry them. Read again whenever their Today is
// pushed: a PR changed.

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { same } from '../../src/domain/review-claims';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { CI_TEXT } from './Reviews';
import { prPath, signIn } from './route';
import { Since } from './time';
import { setPageTitle } from './title';
import type { MyMergedPr, MyPr, MyPrsModel, TodayModel } from './types';
import { Tag, type Tone } from './WorkRow';
import { Empty, Pending, useWidget } from './widgets';
import { GROUPS, YourPr } from './YourPrs';

/** A red CI is red; running is just said; a green one isn't written (docs/design.md, "Colour means something"). */
const CI_TONE: Record<string, Tone | 'muted'> = { Fail: 'danger', Run: 'muted' };

export function MyPrsPage() {
  setPageTitle('My PRs');
  const { data: today } = useWidget<TodayModel>('today');
  const path = '/api/my-prs';
  const { data, error } = useQuery<MyPrsModel>({
    queryKey: ['my-prs', path, today?.computedAt],
    placeholderData: keepPreviousData,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch(path, { signal });
      if (r.status === 401) signIn();
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as MyPrsModel;
    },
  });
  if (!data)
    return (
      <main className="page my-prs-page">
        <Pending error={error} />
      </main>
    );
  const count = (g: string) => data.prs.filter((p) => p.group === g).length;
  const s = data.slots;
  return (
    <main className="page my-prs-page">
      <p className="page-lead my-prs-lead">
        {data.prs.length} open
        {GROUPS.filter((g) => g.id !== 'parked' && count(g.id)).map(
          (g) => ` · ${count(g.id)} ${g.id === 'you' ? 'need you' : g.label.toLowerCase()}`,
        )}
        {s ? ` · ${s.inReview} of ${s.limit} review slots taken` : ''}.
      </p>

      <section className="card my-prs-section" aria-labelledby="my-prs-open">
        <h2 id="my-prs-open">Open</h2>
        {data.prs.length ? (
          GROUPS.filter((g) => count(g.id)).map((g) => (
            <div key={g.id} className="your-group">
              <h3 className={`your-group-label${g.tone ? ` tone-${g.tone}` : ''}`}>{g.label}</h3>
              <ul className="rows">
                {data.prs
                  .filter((p) => p.group === g.id)
                  .map((p) => (
                    <YourPr key={p.pr.number} p={p} chips={<Chips p={p} />} />
                  ))}
              </ul>
            </div>
          ))
        ) : (
          <Empty>No open pull request.</Empty>
        )}
      </section>

      <details className="card my-prs-section">
        {/* A summary is a button to screen readers: its words, not a heading inside it. */}
        <summary className="fold my-prs-summary">
          Merged in the last {data.mergedDays} days ({data.merged.length})
        </summary>
        {data.merged.length ? (
          <ul className="my-prs-merged">
            {data.merged.map((m) => (
              <Merged key={m.number} m={m} me={data.login} />
            ))}
          </ul>
        ) : (
          <Empty>None.</Empty>
        )}
      </details>
    </main>
  );
}

/** Its CI, who claimed its review (stale or not), and a re-review held for its last reviewer. */
function Chips({ p }: { p: MyPr }) {
  const ci = p.pr.ci.state;
  return (
    <>
      {/* Said by the status line already (red CI, a conflict): no tag to say it again. */}
      {ci === 'Ok' || p.reason === 'ci-failed' ? null : (
        <Tag tone={CI_TONE[ci] ?? 'muted'}>{CI_TEXT[ci] ?? p.pr.ci.label}</Tag>
      )}
      {p.pr.conflicting && p.reason !== 'conflict' ? <Tag tone="danger">Conflict with main</Tag> : null}
      {p.claims.map((c) => (
        <Tag
          key={c.login}
          // Stale is slow: amber; a fresh claim is a fact, not a state to colour.
          tone={c.stale ? 'amber' : 'muted'}
          title={c.stale ? 'No word from them on it for a while: the claim went stale' : undefined}
        >
          Review claimed by {c.login}
          {c.since ? (
            <>
              {' '}
              <Since at={c.since} />
            </>
          ) : null}
          {c.stale ? ' · stale' : ''}
        </Tag>
      ))}
      {p.hold && !p.claims.length ? (
        <Tag title={`Held for them until ${new Date(p.hold.until).toLocaleString()}`}>
          Re-review held for {p.hold.reviewer}
        </Tag>
      ) : null}
      {/* Only while it waits for a review: one reviewed, back with its author or parked needs no claim. */}
      {p.claimRead && !p.claims.length && !p.hold && p.reason === 'in-review' ? (
        <Tag>Review not claimed yet</Tag>
      ) : null}
    </>
  );
}

/** A merged one: when and by whom, and the first nightly and stable release that carry it. */
function Merged({ m, me }: { m: MyMergedPr; me: string }) {
  const openPr = useOpenPr();
  const build = (b: MyMergedPr['nightly']) =>
    b?.url ? (
      <a href={b.url} target="_blank" rel="noreferrer">
        {b.tag}
      </a>
    ) : (
      b?.tag
    );
  return (
    <li className="my-prs-row">
      <a className="pr-number" href={prPath(m.number)} onClick={openPr(m.number)}>
        #{m.number}
      </a>{' '}
      <span className="my-prs-title">{m.title}</span>
      <span className="muted my-prs-meta">
        {' '}
        merged <Since at={m.mergedAt} />
        {m.mergedBy && !same(m.mergedBy, me) ? (
          <>
            {' '}
            by <PersonLink login={m.mergedBy} />
          </>
        ) : m.mergedBy ? (
          ' by you'
        ) : null}
        {' · '}
        {m.stable ? (
          <>in {build(m.stable)}</>
        ) : m.nightly ? (
          <>in {build(m.nightly)}, no stable release yet</>
        ) : (
          'not released yet'
        )}
      </span>
    </li>
  );
}
