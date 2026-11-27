import {
  IconEye,
  IconFilter,
  IconLayoutGridFilled,
  IconListNumbers,
  IconLogout,
  IconRefresh,
  IconSettingsFilled,
} from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Board, Tasks } from './browse';
import { Crashes } from './Crashes';
import { ChangesChip, ChangesProvider } from './changes';
import { CardSlotProvider, useLayout } from './layout';
import { LensBar } from './lens';
import { useLive } from './live';
import { MergeQueue } from './MergeQueue';
import { useMasonry } from './masonry';
import { EpicPage, MilestonePage, PersonPage, QaPage } from './Pages';
import { openPriorities, Priorities } from './Priorities';
import { MissingPage, PrPage } from './PrPage';
import { PrPanelProvider } from './PrPanel';
import { Activity, Builds, Epics, Milestones } from './phase2';
import { follow, navigate, setLens, useLensText, useRoute } from './route';
import { Search } from './Search';
import { Settings } from './Settings';
import { ShipPage } from './Ship';
import { StatusButton } from './Status';
import { TodayPage } from './Today';
import type { SessionUser, WidgetId } from './types';
import { useHubUpdated } from './update';
import { Decisions, Me, Outside, Queue, Review, Waiting } from './widgets';
import { Work } from './work';
import './style.css';

const WIDGETS: WidgetId[] = [
  'decisions',
  'mergequeue',
  'me',
  'queue',
  'review',
  'waiting',
  'outside',
  'builds',
  'board',
  'milestones',
  'epics',
  'crashes',
  'tasks',
  'activity',
  'work',
  'ship',
  'today',
];
const client = new QueryClient({ defaultOptions: { queries: { retry: 2, refetchOnWindowFocus: false } } });

/** Every card, in its default order. */
const CARDS: Record<string, { title: string; Component: () => ReactNode }> = {
  work: { title: 'Work in progress', Component: Work },
  builds: { title: 'Build health', Component: Builds },
  mergequeue: { title: 'Merge queue', Component: MergeQueue },
  decisions: { title: 'Needs a decision', Component: Decisions },
  me: { title: 'My queue', Component: Me },
  queue: { title: 'Ready to merge', Component: Queue },
  review: { title: 'To review', Component: Review },
  waiting: { title: 'Waiting on the author', Component: Waiting },
  board: { title: 'Board', Component: Board },
  outside: { title: 'Outside contributors', Component: Outside },
  milestones: { title: 'Milestones', Component: Milestones },
  epics: { title: 'Epics', Component: Epics },
  crashes: { title: 'Crashes', Component: Crashes },
  tasks: { title: 'Tasks', Component: Tasks },
  activity: { title: 'Activity', Component: Activity },
};

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState(false);
  const [lensOpen, setLensOpen] = useState(false);
  const lensText = useLensText();
  const layout = useLayout(Object.keys(CARDS));
  const route = useRoute();
  const dashboard = route.page === 'dashboard';
  const searchCards = Object.entries(CARDS).map(([id, c]) => ({
    id,
    title: c.title,
    hidden: layout.hidden.includes(id),
  }));
  // A card from search: shown and unfolded if need be, then brought into view.
  const onCard = (id: string) => {
    navigate('/');
    if (layout.hidden.includes(id) || layout.collapsed(id)) layout.reveal(id);
    // Once the dashboard is drawn and its masonry placed (web/src/masonry.ts):
    // scrolled any earlier, the card would move away under the view.
    const started = Date.now();
    const bring = () => {
      const el = document.getElementById(`card-${id}`);
      const placed = !!document.querySelector('main.grid.masonry');
      const waited = Date.now() - started;
      if (!el || (!placed && waited < 1000)) {
        if (waited < 3000) setTimeout(bring, 50);
        return;
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1600);
    };
    setTimeout(bring, 0);
  };
  const { data: me } = useQuery<SessionUser>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  return (
    <>
      <header className="bar">
        <h1>
          <a href="/" onClick={follow('/')}>
            Aurora Hub
          </a>
        </h1>
        <nav className="views" aria-label="Views">
          <a href="/today" aria-current={route.page === 'today' ? 'page' : undefined} onClick={follow('/today')}>
            Today
          </a>
          <a href="/" aria-current={dashboard ? 'page' : undefined} onClick={follow('/')}>
            Dashboard
          </a>
          <a href="/ship" aria-current={route.page === 'ship' ? 'page' : undefined} onClick={follow('/ship')}>
            Ship
          </a>
          <a href="/qa" aria-current={route.page === 'qa' ? 'page' : undefined} onClick={follow('/qa')}>
            QA
          </a>
        </nav>
        <span className={`live live-${live}`} title={live === 'live' ? 'Updates arrive live' : 'Reconnecting…'}>
          {live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting' : 'Reconnecting'}
        </span>
        <span className="spacer" />
        <ChangesChip />
        <Search cards={searchCards} onCard={onCard} />
        {updated ? (
          <span className="update" role="status">
            The Hub was updated.
            <button type="button" className="button primary" onClick={() => location.reload()}>
              <IconRefresh size={16} />
              Reload
            </button>
          </span>
        ) : null}
        {me ? (
          <span className="user">
            {me.avatarUrl ? <img src={`${me.avatarUrl}${me.avatarUrl.includes('?') ? '&' : '?'}s=48`} alt="" /> : null}
            {me.login}
          </span>
        ) : null}
        {dashboard || route.page === 'ship' ? (
          <button
            type="button"
            className={`icon-button${lensOpen || lensText ? ' active' : ''}`}
            title={lensText ? 'Clear the filter' : 'Filter the PRs: a person, a label, words'}
            aria-pressed={lensOpen || !!lensText}
            onClick={() => {
              // On: the bar shows while a filter is set, so the button clears it.
              if (lensText) setLens('');
              setLensOpen(!(lensOpen || lensText));
            }}
          >
            <IconFilter size={18} />
          </button>
        ) : null}
        {dashboard ? (
          <button
            type="button"
            className={`icon-button${editing ? ' active' : ''}`}
            title="Arrange the cards"
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            <IconLayoutGridFilled size={18} />
          </button>
        ) : null}
        <StatusButton />
        <button
          type="button"
          className="icon-button"
          title="Priorities: how My queue and Today are ordered"
          onClick={openPriorities}
        >
          <IconListNumbers size={18} />
        </button>
        <button type="button" className="icon-button" title="Settings" onClick={() => setSettings(true)}>
          <IconSettingsFilled size={18} />
        </button>
        <form method="post" action="/auth/logout">
          <button type="submit" className="icon-button" title="Sign out">
            <IconLogout size={18} />
          </button>
        </form>
      </header>
      {dashboard || route.page === 'ship' ? (
        <LensBar open={lensOpen} onClose={() => setLensOpen(false)} ship={route.page === 'ship'} />
      ) : null}
      {dashboard && editing ? (
        <div className="layout-bar">
          <span>Move or hide cards: kept in this browser.</span>
          {layout.hidden.length ? (
            <span className="chips">
              Hidden:
              {layout.hidden.map((id) => (
                <button key={id} type="button" className="chip" title="Show it again" onClick={() => layout.show(id)}>
                  {CARDS[id]?.title ?? id} <IconEye size={13} />
                </button>
              ))}
            </span>
          ) : null}
          <span className="spacer" />
          <button type="button" className="button" onClick={layout.reset}>
            Reset
          </button>
          <button type="button" className="button primary" onClick={() => setEditing(false)}>
            Done
          </button>
        </div>
      ) : null}
      {route.page === 'dashboard' ? (
        <Dashboard layout={layout} editing={editing} />
      ) : route.page === 'today' ? (
        <TodayPage />
      ) : route.page === 'ship' ? (
        <ShipPage me={me?.login ?? null} />
      ) : route.page === 'qa' ? (
        <QaPage />
      ) : route.page === 'person' ? (
        <PersonPage login={route.login} />
      ) : route.page === 'epic' ? (
        <EpicPage number={route.number} />
      ) : route.page === 'milestone' ? (
        <MilestonePage number={route.number} />
      ) : route.page === 'pr' ? (
        <PrPage number={route.number} />
      ) : (
        <MissingPage path={route.path} />
      )}
      <Settings open={settings} onClose={() => setSettings(false)} />
      <Priorities />
    </>
  );
}

/** The cards, in your layout. Its own component: the grid comes back after a PR page, and the masonry with it. */
function Dashboard({ layout, editing }: { layout: ReturnType<typeof useLayout>; editing: boolean }) {
  const grid = useRef<HTMLElement>(null);
  useMasonry(grid);
  return (
    <main className="grid" ref={grid}>
      {layout.visible.map((id, i) => {
        const Card = CARDS[id]?.Component;
        if (!Card) return null;
        return (
          <CardSlotProvider
            key={id}
            slot={{
              id,
              editing,
              collapsed: layout.collapsed(id),
              first: i === 0,
              last: i === layout.visible.length - 1,
              toggle: () => layout.toggle(id),
              move: (by) => layout.move(id, by),
              hide: () => layout.hide(id),
            }}
          >
            <Card />
          </CardSlotProvider>
        );
      })}
    </main>
  );
}

// Installable app and offline page; not in `npm run web:dev`, where Vite serves the files.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // No service worker (a private window, an old browser): the page works without it.
    });
  });
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <PrPanelProvider>
        <ChangesProvider>
          <App />
        </ChangesProvider>
      </PrPanelProvider>
    </QueryClientProvider>
  </StrictMode>,
);
