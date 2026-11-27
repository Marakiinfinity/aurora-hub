import {
  IconEye,
  IconLayoutGridFilled,
  IconListNumbers,
  IconLogout,
  IconRefresh,
  IconSettingsFilled,
} from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Board, Tasks } from './browse';
import { CardSlotProvider, useLayout } from './layout';
import { useLive } from './live';
import { MergeQueue } from './MergeQueue';
import { openPriorities, Priorities } from './Priorities';
import { PrPanelProvider } from './PrPanel';
import { Activity, Builds, Milestones } from './phase2';
import { Settings } from './Settings';
import { StatusButton } from './Status';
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
  'tasks',
  'activity',
  'work',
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
  tasks: { title: 'Tasks', Component: Tasks },
  activity: { title: 'Activity', Component: Activity },
};

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState(false);
  const layout = useLayout(Object.keys(CARDS));
  const { data: me } = useQuery<SessionUser>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  return (
    <>
      <header className="bar">
        <h1>Aurora Hub</h1>
        <span className={`live live-${live}`} title={live === 'live' ? 'Updates arrive live' : 'Reconnecting…'}>
          {live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting' : 'Reconnecting'}
        </span>
        <span className="spacer" />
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
        <button
          type="button"
          className={`icon-button${editing ? ' active' : ''}`}
          title="Arrange the cards"
          aria-pressed={editing}
          onClick={() => setEditing(!editing)}
        >
          <IconLayoutGridFilled size={18} />
        </button>
        <StatusButton />
        <button
          type="button"
          className="icon-button"
          title="Priorities: how My queue is ordered"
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
      {editing ? (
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
      <main className="grid">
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
      <Settings open={settings} onClose={() => setSettings(false)} />
      <Priorities />
    </>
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
        <App />
      </PrPanelProvider>
    </QueryClientProvider>
  </StrictMode>,
);
