import {
  IconEye,
  IconFilter,
  IconLayoutGridFilled,
  IconListNumbers,
  IconLogout,
  IconRefresh,
  IconSettingsFilled,
  IconShieldLock,
} from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LOGIN_ROLE } from '../../src/access/access';
import { AccessWindow, openAccess } from './Access';
import { Board, Tasks } from './browse';
import { Crashes } from './Crashes';
import { ChangesChip, ChangesProvider } from './changes';
import { IssuePanelHost, IssuePanelProvider } from './IssuePanel';
import { CardSlotProvider, useLayout } from './layout';
import { LensBar } from './lens';
import { useLive } from './live';
import { MergeQueue } from './MergeQueue';
import { useMasonry } from './masonry';
import { ContributePage, EpicPage, MilestonePage, PersonPage, QaPage } from './Pages';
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
import { setActCount } from './title';
import type { Access, MeModel, SessionUser, WidgetId } from './types';
import { useHubUpdated } from './update';
import { Decisions, Me, Outside, Queue, Review, useWidget, Waiting } from './widgets';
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

/** What a card shows: PRs, issues, both, or neither (CI, milestones' counts, TASKS.md). */
type CardKind = 'prs' | 'issues' | 'both' | null;

/** Every card, in its default order. */
const CARDS: Record<string, { title: string; Component: () => ReactNode; kind: CardKind }> = {
  work: { title: 'Work in progress', Component: Work, kind: 'both' },
  builds: { title: 'Build health', Component: Builds, kind: null },
  mergequeue: { title: 'Merge queue', Component: MergeQueue, kind: 'prs' },
  decisions: { title: 'Needs a decision', Component: Decisions, kind: 'prs' },
  me: { title: 'My queue', Component: Me, kind: 'both' },
  queue: { title: 'Ready to merge', Component: Queue, kind: 'prs' },
  review: { title: 'To review', Component: Review, kind: 'prs' },
  waiting: { title: 'Waiting on the author', Component: Waiting, kind: 'prs' },
  board: { title: 'Board', Component: Board, kind: 'issues' },
  outside: { title: 'Outside contributors', Component: Outside, kind: 'prs' },
  milestones: { title: 'Milestones', Component: Milestones, kind: null },
  epics: { title: 'Epics', Component: Epics, kind: 'issues' },
  crashes: { title: 'Crashes', Component: Crashes, kind: 'issues' },
  tasks: { title: 'Tasks', Component: Tasks, kind: null },
  activity: { title: 'Activity', Component: Activity, kind: 'both' },
};

/**
 * The cards someone's access leaves something in. The server sends nothing
 * it leaves out (src/access/): a card it empties is only left off the page.
 */
function cardsFor(access: Access | null | undefined): string[] {
  const prs = access?.prs.level !== 'none' || !!access?.prs.labels.length;
  const issues = access?.issues.level !== 'none' || !!access?.issues.labels.length;
  const shows: Record<NonNullable<CardKind>, boolean> = { prs, issues, both: prs || issues };
  return Object.entries(CARDS)
    .filter(([, c]) => !c.kind || shows[c.kind])
    .map(([id]) => id);
}

/** /api/me: the user, and what they see. */
type MeAnswer = SessionUser & { access: Access | null };

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState(false);
  const [lensOpen, setLensOpen] = useState(false);
  const lensText = useLensText();
  const { data: me } = useQuery<MeAnswer>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  const access = me?.access;
  // Your Act now count: on Today's link, the tab title and the app's icon; nothing at zero.
  const act = useWidget<MeModel>('me').data?.counts?.act ?? 0;
  useEffect(() => setActCount(act), [act]);
  const cards = cardsFor(access);
  const layout = useLayout(Object.keys(CARDS));
  const route = useRoute();
  const dashboard = route.page === 'dashboard';
  const seesPrs = access?.prs.level !== 'none' || !!access?.prs.labels.length;
  const seesQa = access?.qa !== 'none';
  // The planners offer issues there; a contributor takes them.
  const contributes = access?.from === 'planner' || !!me?.roles.includes(LOGIN_ROLE);
  // Someone who is only a contributor starts on their view: the dashboard holds little of theirs.
  const onlyContributes =
    !!me && access?.from !== 'planner' && me.roles.length > 0 && me.roles.every((r) => r === LOGIN_ROLE);
  useEffect(() => {
    if (onlyContributes && location.pathname === '/' && !location.search) navigate('/contribute', true);
  }, [onlyContributes]);
  const searchCards = cards.map((id) => ({
    id,
    title: CARDS[id]?.title ?? id,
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
            {act ? (
              <span className="nav-count" title={`${act} to act on now`}>
                <span className="visually-hidden">, </span>
                {act}
                <span className="visually-hidden"> to act on now</span>
              </span>
            ) : null}
          </a>
          <a href="/" aria-current={dashboard ? 'page' : undefined} onClick={follow('/')}>
            Dashboard
          </a>
          {seesPrs ? (
            <a href="/ship" aria-current={route.page === 'ship' ? 'page' : undefined} onClick={follow('/ship')}>
              Ship
            </a>
          ) : null}
          {seesQa ? (
            <a href="/qa" aria-current={route.page === 'qa' ? 'page' : undefined} onClick={follow('/qa')}>
              QA
            </a>
          ) : null}
          {contributes ? (
            <a
              href="/contribute"
              aria-current={route.page === 'contribute' ? 'page' : undefined}
              onClick={follow('/contribute')}
            >
              Contribute
            </a>
          ) : null}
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
        {(dashboard || route.page === 'ship') && seesPrs ? (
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
        {access?.from === 'planner' ? (
          <button type="button" className="icon-button" title="Access: who sees what" onClick={openAccess}>
            <IconShieldLock size={18} />
          </button>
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
        <Dashboard layout={layout} editing={editing} cards={cards} />
      ) : route.page === 'today' ? (
        <TodayPage />
      ) : route.page === 'ship' ? (
        <ShipPage me={me?.login ?? null} />
      ) : route.page === 'qa' ? (
        <QaPage />
      ) : route.page === 'contribute' ? (
        <ContributePage />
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
      {access?.from === 'planner' ? <AccessWindow /> : null}
    </>
  );
}

/** The cards, in your layout. Its own component: the grid comes back after a PR page, and the masonry with it. */
function Dashboard({
  layout,
  editing,
  cards,
}: {
  layout: ReturnType<typeof useLayout>;
  editing: boolean;
  /** The cards their access leaves something in. */
  cards: string[];
}) {
  const grid = useRef<HTMLElement>(null);
  useMasonry(grid);
  const visible = layout.visible.filter((id) => cards.includes(id));
  return (
    <main className="grid" ref={grid}>
      {visible.map((id, i) => {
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
              last: i === visible.length - 1,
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
      {/* The issue panel opens PRs and the PR panel opens issues: both are drawn inside both providers. */}
      <IssuePanelProvider>
        <PrPanelProvider>
          <ChangesProvider>
            <App />
          </ChangesProvider>
          <IssuePanelHost />
        </PrPanelProvider>
      </IssuePanelProvider>
    </QueryClientProvider>
  </StrictMode>,
);
