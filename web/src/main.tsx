import { IconLogout, IconRefresh, IconSettingsFilled } from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Board, Tasks } from './browse';
import { useLive } from './live';
import { Activity, Builds, Milestones } from './phase2';
import { Settings } from './Settings';
import type { SessionUser, WidgetId } from './types';
import { useHubUpdated } from './update';
import { Decisions, Me, Outside, Queue, Review, Waiting } from './widgets';
import { Work } from './work';
import './style.css';

const WIDGETS: WidgetId[] = [
  'decisions',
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

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const { data: me } = useQuery<SessionUser>({
    queryKey: ['me'],
    queryFn: () => fetch('/api/me').then((r) => r.json()),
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
        <button type="button" className="icon-button" title="Settings" onClick={() => setSettings(true)}>
          <IconSettingsFilled size={18} />
        </button>
        <form method="post" action="/auth/logout">
          <button type="submit" className="icon-button" title="Sign out">
            <IconLogout size={18} />
          </button>
        </form>
      </header>
      <main className="grid">
        <Work />
        <Builds />
        <Decisions />
        <Me />
        <Queue />
        <Review />
        <Waiting />
        <Board />
        <Outside />
        <Milestones />
        <Tasks />
        <Activity />
      </main>
      <Settings open={settings} onClose={() => setSettings(false)} />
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
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
