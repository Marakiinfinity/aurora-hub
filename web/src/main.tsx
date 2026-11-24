import { IconLogout } from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useLive } from './live';
import { Activity, Board, Builds, Milestones, Tasks } from './phase2';
import type { SessionUser, WidgetId } from './types';
import { Decisions, Me, Outside, Queue, Review, Waiting } from './widgets';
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
];
const client = new QueryClient({ defaultOptions: { queries: { retry: 2, refetchOnWindowFocus: false } } });

function App() {
  const live = useLive(WIDGETS);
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
        {me ? (
          <span className="user">
            {me.avatarUrl ? <img src={`${me.avatarUrl}${me.avatarUrl.includes('?') ? '&' : '?'}s=48`} alt="" /> : null}
            {me.login}
          </span>
        ) : null}
        <form method="post" action="/auth/logout">
          <button type="submit" className="icon-button" title="Sign out">
            <IconLogout size={18} />
          </button>
        </form>
      </header>
      <main className="grid">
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
    </>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
