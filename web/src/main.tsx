import { IconFilter, IconRefresh } from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccessPage } from './Access';
import { Board, Tasks } from './browse';
import { ControlRoomPage } from './ControlRoom';
import { Crashes } from './Crashes';
import { ChangesChip, ChangesProvider } from './changes';
import { IssuePanelHost, IssuePanelProvider } from './IssuePanel';
import { LensBar } from './lens';
import { useLive } from './live';
import { MachinesPage } from './Machines';
import { MergeQueue } from './MergeQueue';
import {
  CARD_PAGES,
  homeOf,
  type NavPage,
  navAt,
  navFor,
  navRoles,
  searchFor,
  seesOf,
  switcherOf,
  tabsFor,
} from './nav';
import { ContributePage, EpicPage, MilestonePage, PersonPage, QaPage } from './Pages';
import { PrioritiesPage } from './Priorities';
import { MissingPage, PrPage } from './PrPage';
import { PrPanelProvider } from './PrPanel';
import { PullsPage } from './Pulls';
import { PulsePage } from './Pulse';
import { Activity, Builds, Epics, Milestones } from './phase2';
import { isLensView, navigate, OFFERS_PATH, setLens, useLensText, usePath, useRoute } from './route';
import { Search } from './Search';
import { Settings } from './Settings';
import { liveText, Sidebar, TabBar } from './Sidebar';
import { savedStart, startOf } from './startPage';
import { TodayPage } from './Today';
import { setActCount, setPageTitle } from './title';
import type { Access, MeModel, SessionUser, WidgetId } from './types';
import { useHubUpdated } from './update';
import { ViewAsPage } from './ViewAsPage';
import { useWidget } from './widgets';
import { Work } from './work';
import './style.css';
import { paletteActions } from './actions';
import { useKeyboard } from './keys';

const WIDGETS: WidgetId[] = [
  'decisions',
  'mergequeue',
  'me',
  'outside',
  'builds',
  'board',
  'milestones',
  'epics',
  'crashes',
  'tasks',
  'activity',
  'work',
  'pulls',
  'today',
];
const client = new QueryClient({ defaultOptions: { queries: { retry: 2, refetchOnWindowFocus: false } } });

/** What a card shows: PRs, issues, both, or neither (CI, milestones' counts, TASKS.md). */
type CardKind = 'prs' | 'issues' | 'both' | null;

/** Every card, in its default order. */
const CARDS: Record<string, { Component: () => ReactNode; kind: CardKind }> = {
  work: { Component: Work, kind: 'both' },
  builds: { Component: Builds, kind: null },
  mergequeue: { Component: MergeQueue, kind: 'prs' },
  board: { Component: Board, kind: 'issues' },
  milestones: { Component: Milestones, kind: null },
  epics: { Component: Epics, kind: 'issues' },
  crashes: { Component: Crashes, kind: 'issues' },
  tasks: { Component: Tasks, kind: null },
  activity: { Component: Activity, kind: 'both' },
};

/**
 * The cards someone's access leaves something in. The server sends nothing
 * it leaves out (src/access/): a card it empties is only left off the page.
 */
function cardsFor(access: Access | null | undefined): string[] {
  const sees = seesOf(access);
  return Object.entries(CARDS)
    .filter(([, c]) => !c.kind || sees[c.kind])
    .map(([id]) => id);
}

/** /api/me: the user, and what they see. */
type MeAnswer = SessionUser & { access: Access | null };

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [settingsAt, setSettingsAt] = useState<'keyboard' | null>(null);
  const openSettings = useCallback((at: 'keyboard' | null = null) => {
    setSettingsAt(at);
    setSettings(true);
  }, []);
  const keyboardHelp = useCallback(() => openSettings('keyboard'), [openSettings]);
  useKeyboard(keyboardHelp);
  const [lensOpen, setLensOpen] = useState(false);
  const lensText = useLensText();
  const { data: me, isError: meFailed } = useQuery<MeAnswer>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  const access = me?.access;
  // Your Act now count: on your home's entry in the sidebar, the tab title and the app's icon; nothing at zero.
  const act = useWidget<MeModel>('me').data?.counts?.act ?? 0;
  useEffect(() => setActCount(act), [act]);
  const cards = cardsFor(access);
  const route = useRoute();
  const seesPrs = seesOf(access).prs;
  // Which pages the sidebar offers them (web/src/nav.ts): none until /api/me answers, not a guess;
  // if it can't answer, a dev's, so the pages stay in reach (the server still shows only what they may see).
  const known = !!me || meFailed;
  const roles = navRoles(me?.roles ?? [], access);
  const zones = known ? navFor(roles, access) : [];
  const offered = zones.flatMap((z) => z.pages);
  const tabs = known ? tabsFor(roles, access) : [];
  const searchPages = known ? searchFor(roles, access) : [];
  const path = usePath();
  // View as belongs to the Control room: its entry is marked there.
  const here: NavPage | undefined = navAt(route.page === 'view-as' ? '/plan' : path, offered);
  // Your Act now count: on Today's entry, where it is counted (else the first of Me: a QA's bench, a
  // contributor's Contribute), the tab title and the app's icon.
  const actOn = (offered.find((p) => p.id === 'today') ?? offered.find((p) => p.zone === 'me'))?.id;
  const lensView = isLensView(path);
  // Your roles' home (web/src/nav.ts): where `/` leads unless a Start page is chosen in Settings,
  // what Pulse's You tile opens, and the switcher's homes.
  const homePath = homeOf(roles, access);
  const home = { path: homePath, label: navAt(homePath, offered)?.label ?? 'Today' };
  const switcher = known ? switcherOf(roles, access) : [];
  // Where `/` leads: the logo goes straight there, no `/` in the history to come back to.
  const start = startOf(savedStart(), searchPages, homePath);
  const shell = {
    zones,
    tabs,
    current: here?.id,
    act,
    actOn,
    live,
    login: me?.login,
    // Priorities: a dev reads them, a planner edits them (docs/priorities.md).
    priorities: !!me && (roles.has('dev') || roles.has('planner')),
    planner: access?.from === 'planner',
    onSettings: () => openSettings(),
    switcher,
    path,
    start: known ? start : '/',
  };
  return (
    <div className="shell">
      <aside className="side">
        <Sidebar {...shell} />
      </aside>
      <div className="content">
        <header className="bar">
          <h1>{route.page === 'view-as' ? 'View as' : (here?.label ?? 'Aurora Hub')}</h1>
          {/* On a phone the sidebar is in the menu: the live dot stays in sight here. */}
          <span className={`bar-live live-${live}`} title={liveText(live)}>
            <span className="visually-hidden">{liveText(live)}</span>
          </span>
          <span className="spacer" />
          <ChangesChip />
          <Search pages={searchPages} actions={paletteActions(openSettings)} />
          {updated ? (
            <span className="update" role="status">
              The Hub was updated.
              <button type="button" className="button primary" onClick={() => location.reload()}>
                <IconRefresh size={16} />
                Reload
              </button>
            </span>
          ) : null}
          {lensView && seesPrs ? (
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
        </header>
        {lensView ? (
          <LensBar open={lensOpen} onClose={() => setLensOpen(false)} counts={route.page === 'pulls'} />
        ) : null}
        {route.page === 'home' ? (
          // Once the Hub knows who you are: your Start page, or your roles' home.
          known ? (
            <Redirect to={start} />
          ) : null
        ) : route.page === 'pulse' ? (
          <PulsePage roles={roles} home={home} />
        ) : route.page === 'machines' ? (
          <MachinesPage login={me?.login} />
        ) : route.page === 'plan' ? (
          <ControlRoomPage />
        ) : route.page === 'today' ? (
          <TodayPage />
        ) : route.page === 'pulls' ? (
          <PullsPage />
        ) : route.page === 'ship' ? (
          // Ship is retired: Pull requests has its lanes (navigate keeps the filter).
          <Redirect to="/pulls" />
        ) : route.page === 'qa' ? (
          <QaPage />
        ) : route.page === 'contribute' ? (
          // A planner's Contribute is their Offers, under the Control room: once the Hub knows who they are.
          !known ? null : access?.from === 'planner' ? (
            <Redirect to={OFFERS_PATH} />
          ) : (
            <ContributePage />
          )
        ) : route.page === 'offers' ? (
          <ContributePage />
        ) : route.page === 'priorities' ? (
          <PrioritiesPage />
        ) : route.page === 'access' ? (
          <AccessPage />
        ) : route.page === 'view-as' ? (
          <ViewAsPage key={route.login} login={route.login} />
        ) : route.page === 'cards' ? (
          <CardPage path={route.path} cards={cards} />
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
      </div>
      <TabBar {...shell} />
      <Settings
        open={settings}
        at={settingsAt}
        onClose={() => {
          setSettings(false);
          setSettingsAt(null);
        }}
        pages={searchPages.map((p) => ({ path: p.path, label: p.label }))}
        home={home}
      />
    </div>
  );
}

/** Sends an old address on to its page, in place of it in the history. */
function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to]);
  return null;
}

/** A card's own page (web/src/nav.ts): its cards one above the other, those their access leaves something in. */
function CardPage({ path, cards }: { path: string; cards: string[] }) {
  const page = CARD_PAGES[path];
  const ids = (page?.cards ?? []).filter((id) => cards.includes(id));
  // Its name in the tab, as the other pages have theirs.
  useEffect(() => {
    setPageTitle(page?.label ?? null);
    return () => setPageTitle(null);
  }, [page]);
  return (
    <main className="card-page">
      {ids.length ? (
        ids.map((id) => {
          const Card = CARDS[id]?.Component;
          return Card ? <Card key={id} /> : null;
        })
      ) : (
        <p className="empty">Your access leaves nothing on this page.</p>
      )}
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
