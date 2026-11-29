// The Ship page (/ship): the PR pipeline as lanes, each PR once, from
// waiting on its author to the merge queue, then what has landed on main
// since the last nightly, and the nightly. The lanes come computed from the
// server (src/widgets/ship.ts); this only draws them.

import { IconAlertTriangleFilled, IconRocket } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { ChangeMark } from './changes';
import { useLens } from './lens';
import { PersonLink } from './PersonLink';
import { useOpenPr } from './PrPanel';
import { prPath } from './route';
import { Ago, Since } from './time';
import { setPageTitle } from './title';
import type { PrView, ShipCard, ShipLane, ShipModel } from './types';
import { useWidget } from './widgets';

const ciTone = { None: 'muted', Ok: 'success', Fail: 'danger', Run: 'amber' } as const;

export function ShipPage({ me }: { me: string | null }) {
  const { data, error } = useWidget<ShipModel<PrView>>('ship');
  // Your own PRs only: where yours are, and which of them are stuck.
  const [mine, setMine] = useState(false);
  const lens = useLens();
  useEffect(() => {
    setPageTitle('Ship');
    return () => {
      setPageTitle(null);
    };
  }, []);
  if (error && !data) return <p className="empty page">The pipeline could not be read ({String(error)}).</p>;
  if (!data) return <p className="empty page">Loading…</p>;
  // Mine and the shared filter narrow the lanes, and their counts with them.
  const lanes =
    mine || lens.active
      ? data.lanes.map((l) => {
          const items = l.items.filter(
            (c) => (!mine || c.pr.author?.toLowerCase() === me?.toLowerCase()) && lens.matches(c.pr),
          );
          return { ...l, items, slow: count(items, 'slow'), stuck: count(items, 'stuck') };
        })
      : data.lanes;
  const open = lanes.reduce((n, l) => n + l.items.length, 0);
  const stuck = lanes.reduce((n, l) => n + l.stuck, 0);
  return (
    <main className="ship">
      <header className="ship-head">
        <h2>
          <IconRocket size={18} /> Ship
        </h2>
        <span className="muted">
          {open} PR{open === 1 ? '' : 's'} on the way
          {stuck ? (
            <>
              , <span className="tone-danger">{stuck} stuck</span>
            </>
          ) : null}
          {data.onHold && !mine ? `, ${data.onHold} on hold` : ''}
        </span>
        <span className="spacer" />
        {me ? (
          <button
            type="button"
            className={`button${mine ? ' primary' : ''}`}
            aria-pressed={mine}
            onClick={() => setMine(!mine)}
          >
            Mine
          </button>
        ) : null}
      </header>
      <div className="lanes">
        {lanes.map((l) => (
          <Lane key={l.id} lane={l} />
        ))}
        <Landed data={data} />
      </div>
    </main>
  );
}

const count = (items: ShipCard<PrView>[], age: ShipCard<PrView>['age']) => items.filter((c) => c.age === age).length;

function Lane({ lane }: { lane: ShipLane<PrView> }) {
  return (
    <section className="lane" aria-labelledby={`lane-${lane.id}`}>
      <header className="lane-head">
        <h3 id={`lane-${lane.id}`}>{lane.label}</h3>
        <span className="count">{lane.items.length}</span>
      </header>
      <p className="lane-hint">
        Waits on {lane.hint}
        {lane.stuck ? (
          <span className="tag tone-danger">
            <IconAlertTriangleFilled size={11} /> {lane.stuck} stuck
          </span>
        ) : null}
        {lane.slow ? <span className="tag tone-amber">{lane.slow} slow</span> : null}
      </p>
      {lane.items.length ? (
        <ol className="lane-cards">
          {lane.items.map((c) => (
            <Card key={c.pr.number} card={c} />
          ))}
        </ol>
      ) : (
        <p className="empty">None.</p>
      )}
    </section>
  );
}

function Card({ card }: { card: ShipCard<PrView> }) {
  const { pr } = card;
  const open = useOpenPr()(pr.number);
  return (
    <li className={`ship-card age-${card.age}`}>
      <a href={prPath(pr.number)} onClick={open} title={pr.title}>
        <span className="pr-number">#{pr.number}</span> {pr.title}
      </a>
      <div className="pr-meta">
        <span className="author">{pr.author ? <PersonLink login={pr.author} /> : 'ghost'}</span>
        <span className="tag tone-muted">{card.why}</span>
        {pr.conflicting ? <span className="tag tone-danger">needs rebase</span> : null}
        <ChangeMark number={pr.number} />
        <span className={`ago age-${card.age}`} title="In this lane since">
          <Ago at={card.since} />
        </span>
      </div>
    </li>
  );
}

function Landed({ data }: { data: ShipModel<PrView> }) {
  const main = data.main;
  return (
    <section className="lane lane-landed" aria-labelledby="lane-landed">
      <header className="lane-head">
        <h3 id="lane-landed">On main</h3>
        <span className="count">{data.landed.length}</span>
      </header>
      <p className="lane-hint">
        {main ? (
          <>
            CI <span className={`tag tone-${ciTone[main.ci.state]}`}>{main.ci.label}</span>
          </>
        ) : (
          'No CI read for main yet'
        )}
        {data.nightly ? ' · since the last nightly' : ''}
      </p>
      {data.landed.length ? (
        <ol className="lane-cards">
          {data.landed.map((m) => (
            <li key={m.number} className="ship-card landed">
              <LandedLink number={m.number} title={m.title} />
              <div className="pr-meta">
                <span className="author">{m.author ?? 'ghost'}</span>
                <span className="ago">
                  <Ago at={m.at} />
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="empty">Nothing merged since.</p>
      )}
      {data.nightly || data.stable ? <h3 className="lane-sub">Releases</h3> : null}
      {data.nightly ? <Release label="Nightly" r={data.nightly} /> : null}
      {data.stable ? <Release label="Stable" r={data.stable} /> : null}
    </section>
  );
}

function Release({ label, r }: { label: string; r: NonNullable<ShipModel<PrView>['nightly']> }) {
  return (
    <p className="release">
      <b>{label}</b>{' '}
      {r.url ? (
        <a href={r.url} target="_blank" rel="noreferrer">
          {r.tag}
        </a>
      ) : (
        r.tag
      )}{' '}
      <span className="muted">
        <Since at={r.publishedAt} />
      </span>
    </p>
  );
}

/** A merged PR: its side panel, as for the open ones. */
function LandedLink({ number, title }: { number: number; title: string }) {
  const open = useOpenPr()(number);
  return (
    <a href={prPath(number)} title={title} onClick={open}>
      <span className="pr-number">#{number}</span> {title}
    </a>
  );
}
