import { IconRefresh } from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentsPage } from './AgentLanes';
import { Board, Tasks } from './browse';
import { ClosingPage } from './Closing';
import { ControlRoomPage } from './ControlRoom';
import { Crashes } from './Crashes';
import { ChangesChip, ChangesProvider } from './changes';
import { IdeasPage } from './Ideas';
import { IssuePage } from './IssuePage';
import { IssuePanelHost, IssuePanelProvider } from './IssuePanel';
import { keepNav, lastNav } from './lastNav';
import { CardsFilterBar } from './lens';
import { useLive } from './live';
import { MachinesPage } from './Machines';
import { MergeQueue } from './MergeQueue';
import { MyPrsPage } from './MyPrs';
import {
  CARD_PAGES,
  hatsOf,
  homeOf,
  type NavPage,
  navAt,
  navFor,
  navRoles,
  type RoleView,
  roleViewOf,
  searchFor,
  seesOf,
  tabsFor,
  viewPath,
  viewRoles,
} from './nav';
import { ContributePage, EpicPage, MilestonePage, PersonPage, QaPage } from './Pages';
import { MissingPage, PrPage } from './PrPage';
import { PrPanelProvider } from './PrPanel';
import { PullsPage } from './Pulls';
import { PulsePage } from './Pulse';
import { Activity, Builds, Epics, Milestones } from './phase2';
import { ReleasesPage } from './Releases';
import { ReviewsPage } from './Reviews';
import { actBy, RoleViewContext, saveRoleView, useSavedRoleView } from './roleView';
import { isLensView, navigate, OFFERS_PATH, teamPath, usePath, useRoute } from './route';
import { Search } from './Search';
import { Settings, type SettingsAt } from './Settings';
import { ShowcasePage } from './Showcase';
import { Sidebar, TabBar } from './Sidebar';
import { StatusButton } from './Status';
import { savedStart, startOf } from './startPage';
import { TeamPage } from './Team';
import { TestRunPage } from './TestRun';
import { TodayPage } from './Today';
import { setActCount, setPageTitle, usePageTitle } from './title';
import type { Access, MeModel, SessionUser, TodayModel, WidgetId } from './types';
import { useHubUpdated } from './update';
import { ViewAsPage } from './ViewAsPage';
import { CardAlone, CardFilter, useWidget } from './widgets';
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

/** How often the sidebar asks the Showcase's to-do again: a merge adds to it. */
const TODO_EVERY_MS = 2 * 60_000;

/** /api/me: the user, what they see, and an owner's planner switch (null for anyone else). */
type MeAnswer = SessionUser & { access: Access | null; owner: { planner: boolean } | null };

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [settingsAt, setSettingsAt] = useState<SettingsAt | null>(null);
  const openSettings = useCallback((at: SettingsAt | null = null) => {
    setSettingsAt(at);
    setSettings(true);
  }, []);
  // Back from GitHub's authorize page (/?settings=github), or asked by a page (openSettingsAt).
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('settings') === 'github') {
      openSettings('github');
      q.delete('settings');
      const rest = q.toString();
      history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
    }
    const asked = (e: Event) => openSettings((e as CustomEvent<SettingsAt>).detail);
    window.addEventListener('hub:settings', asked);
    return () => window.removeEventListener('hub:settings', asked);
  }, [openSettings]);
  const keyboardHelp = useCallback(() => openSettings('keyboard'), [openSettings]);
  useKeyboard(keyboardHelp);
  const { data: me, isError: meFailed } = useQuery<MeAnswer>({
    queryKey: ['me'],
    // An error body (401, or 503 while GitHub can't confirm membership) is not a user.
    queryFn: () => fetch('/api/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/me: ${r.status}`)))),
  });
  // Until /api/me answers, the sidebar of your last visit is drawn (web/src/lastNav.ts): drawn only,
  // never what a redirect, a home or Today goes by, which wait for the Hub's answer.
  const [kept] = useState(lastNav);
  useEffect(() => {
    if (me) keepNav({ roles: me.roles ?? [], access: me.access });
  }, [me]);
  const access = me?.access;
  // Your Act now count, of every role: the All button's, and the count when All is in view.
  const act = useWidget<MeModel>('me').data?.counts?.act ?? 0;
  const cards = cardsFor(access);
  const route = useRoute();
  const seesPrs = seesOf(access).prs;
  // Which pages the sidebar offers them (web/src/nav.ts): none until /api/me answers, not a guess;
  // if it can't answer, a dev's, so the pages stay in reach (the server still shows only what they may see).
  const known = !!me || meFailed;
  const allRoles = navRoles(me?.roles ?? [], access);
  // The role selector (web/src/roleView.ts): with several roles, the one picked narrows the views to its own.
  const savedView = useSavedRoleView();
  const hats = known ? hatsOf(allRoles, access) : [];
  const view = roleViewOf(savedView, hats);
  const roles = viewRoles(allRoles, view);
  const zones = known ? navFor(roles, access) : [];
  const offered = zones.flatMap((z) => z.pages);
  const tabs = known ? tabsFor(roles, access) : [];
  // What the shell draws meanwhile: the last visit's sidebar, tab bar and roles.
  const keptRoles = !known && kept ? navRoles(kept.roles, kept.access) : null;
  const keptHats = keptRoles && kept ? hatsOf(keptRoles, kept.access) : [];
  const keptView = roleViewOf(savedView, keptHats);
  const drawn =
    keptRoles && kept
      ? {
          zones: navFor(viewRoles(keptRoles, keptView), kept.access),
          tabs: tabsFor(viewRoles(keptRoles, keptView), kept.access),
          hats: keptHats,
          view: keptView,
          planner: kept.access?.from === 'planner' && viewRoles(keptRoles, keptView).has('planner'),
        }
      : { zones, tabs, hats, view, planner: access?.from === 'planner' && roles.has('planner') };
  // Search reaches every page of every role, the role picked's first: a link left behind is never lost.
  const searchPages = known
    ? [...offered, ...searchFor(allRoles, access)].filter((p, i, all) => all.findIndex((q) => q.path === p.path) === i)
    : [];
  const path = usePath();
  // A page the sidebar has no entry for (a PR, an issue, a person) names itself in the bar.
  const pageTitle = usePageTitle();
  // View as belongs to the Control room: its entry is marked there.
  // View as is the Control room's; the Team page's tabs are the Team page's.
  const here: NavPage | undefined = navAt(
    route.page === 'view-as'
      ? '/plan'
      : route.page === 'team'
        ? '/plan/team'
        : // A test is the Test bench's.
          route.page === 'qa-test'
          ? '/qa'
          : path,
    offered,
  );
  // Act now's count of each role, on its button; on the sidebar, the count of the role picked, as Today shows it.
  const actByRole = actBy(useWidget<TodayModel>('today').data, hats);
  const shown = view === 'all' ? act : (actByRole[view] ?? 0);
  // The tab title and the app's icon say what the sidebar says: the role in view's count, nothing at zero.
  useEffect(() => setActCount(shown), [shown]);
  // On Today's entry, where it is counted (else the first of Me: a QA's bench, a contributor's Contribute).
  const actOn = (offered.find((p) => p.id === 'today') ?? offered.find((p) => p.zone === 'me'))?.id;
  // A community manager's Showcase to-do, counted on its entry; their edits there ask again (its ['showcase'] key).
  const community = roles.has('community');
  const { data: todo } = useQuery<{ count: number }>({
    queryKey: ['showcase', 'todo'],
    queryFn: () => fetch('/api/showcase/todo').then((r) => (r.ok ? r.json() : { count: 0 })),
    enabled: community,
    refetchInterval: TODO_EVERY_MS,
  });
  const lensView = isLensView(path);
  // The home of the roles shown (web/src/nav.ts): where `/` leads unless a Start page is chosen in Settings,
  // and what Pulse's You tile opens.
  const homePath = homeOf(roles, access);
  const home = { path: homePath, label: navAt(homePath, offered)?.label ?? 'Today' };
  // Where `/` leads: the logo goes straight there, no `/` in the history to come back to. With a role
  // picked, a Start page outside its sidebar gives way to its home.
  const start = startOf(savedStart(), view === 'all' ? searchPages : offered, homePath);
  const pick = (v: RoleView) => {
    saveRoleView(v);
    const to = viewPath(path, viewRoles(allRoles, v), access);
    if (to !== path) navigate(to);
  };
  const shell = {
    zones: drawn.zones,
    tabs: drawn.tabs,
    current: here?.id,
    act: shown,
    actOn,
    todo: community ? (todo?.count ?? 0) : 0,
    live,
    login: me?.login,
    planner: drawn.planner,
    onSettings: () => openSettings(),
    roleView: { hats: drawn.hats, view: drawn.view, act: actByRole, all: act, pick },
    path,
    start: known ? start : '/',
  };
  return (
    <div className="shell">
      {/* Past the sidebar's twenty entries and the search to the page, for the keyboard. */}
      <a className="skip-link" href="#page">
        Skip to the page
      </a>
      <aside className="side">
        <Sidebar {...shell} />
      </aside>
      <RoleViewContext.Provider value={{ view, hats }}>
        <div className="content">
          <header className="bar">
            <h1>{route.page === 'view-as' ? 'View as' : (here?.label ?? pageTitle ?? 'Aurora Hub')}</h1>
            {/* On a phone the sidebar is in the menu: the Hub's state stays in sight here. */}
            <StatusButton socket={live} bar />
            <span className="spacer" />
            <ChangesChip />
            <Search pages={searchPages} actions={paletteActions(openSettings, shell.roleView)} />
            {updated ? (
              <span className="update" role="status">
                The Hub was updated.
                <button type="button" className="button primary" onClick={() => location.reload()}>
                  <IconRefresh size={16} />
                  Reload
                </button>
              </span>
            ) : null}
          </header>
          {/* The skip link's target: the page, whichever it is. */}
          <div id="page" tabIndex={-1}>
            {route.page === 'home' ? (
              // Once the Hub knows who you are: your Start page, or your roles' home.
              known ? (
                <Redirect to={start} />
              ) : null
            ) : route.page === 'pulse' ? (
              <PulsePage roles={roles} home={home} />
            ) : route.page === 'agents' ? (
              <AgentsPage />
            ) : route.page === 'machines' ? (
              <MachinesPage login={me?.login} />
            ) : route.page === 'releases' ? (
              <ReleasesPage />
            ) : route.page === 'showcase' ? (
              <ShowcasePage />
            ) : route.page === 'reviews' ? (
              <ReviewsPage />
            ) : route.page === 'my-prs' ? (
              <MyPrsPage />
            ) : route.page === 'ideas' ? (
              <IdeasPage />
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
            ) : route.page === 'qa-test' ? (
              <TestRunPage key={route.number} number={route.number} />
            ) : route.page === 'contribute' ? (
              // A planner's Contribute is their Offers, under the Control room: once the Hub knows who they are.
              !known ? null : access?.from === 'planner' ? (
                <Redirect to={OFFERS_PATH} />
              ) : (
                <ContributePage />
              )
            ) : route.page === 'offers' ? (
              <ContributePage />
            ) : route.page === 'closing' ? (
              <ClosingPage />
            ) : route.page === 'team' ? (
              <TeamPage tab={route.tab} />
            ) : route.page === 'priorities' ? (
              // The Team page has them now: its People, with the Focus at the top.
              <Redirect to={teamPath()} />
            ) : route.page === 'access' ? (
              <Redirect to={teamPath('access')} />
            ) : route.page === 'view-as' ? (
              <ViewAsPage key={route.login} login={route.login} />
            ) : route.page === 'cards' ? (
              <CardPage path={route.path} cards={cards} filter={lensView && seesPrs} />
            ) : route.page === 'person' ? (
              <PersonPage login={route.login} />
            ) : route.page === 'epic' ? (
              <EpicPage number={route.number} />
            ) : route.page === 'milestone' ? (
              <MilestonePage number={route.number} />
            ) : route.page === 'pr' ? (
              <PrPage number={route.number} />
            ) : route.page === 'issue' ? (
              <IssuePage number={route.number} />
            ) : (
              <MissingPage path={route.path} />
            )}
          </div>
        </div>
      </RoleViewContext.Provider>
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

/** A card page's lead line, where its cards don't say it themselves (People's card does, alone). */
const CARD_PAGE_LEADS: Record<string, string> = {
  '/builds': 'CI on main, the nightly and the release, the merge queue and the runners.',
};

/** The card pages of columns and long rows, in the wide frame (docs/design.md, "Pages"); the others read at 920 px. */
const WIDE_CARD_PAGES = new Set(['/board', '/people', '/builds']);

/** The card pages whose one card draws the filter beside its own lead line. */
const FILTER_BY_LEAD = new Set(['/people']);

/** A card's own page (web/src/nav.ts): its cards one above the other, those their access leaves something in. */
function CardPage({ path, cards, filter }: { path: string; cards: string[]; filter: boolean }) {
  const page = CARD_PAGES[path];
  const ids = (page?.cards ?? []).filter((id) => cards.includes(id));
  // One card alone: the bar names the page, so the card doesn't name it again.
  const alone = ids.length === 1;
  // Its name in the tab, as the other pages have theirs.
  useEffect(() => {
    setPageTitle(page?.label ?? null);
    return () => setPageTitle(null);
  }, [page]);
  return (
    <main className={`card-page${WIDE_CARD_PAGES.has(path) ? ' wide' : ''}`}>
      {CARD_PAGE_LEADS[path] && ids.length ? <p className="page-lead card-page-lead">{CARD_PAGE_LEADS[path]}</p> : null}
      {/* The PRs' filter, on the pages whose cards list PRs (People, Builds), for whoever sees PRs. On
          People the card puts it beside its lead line: the lead first, its tool to the right. */}
      {filter && ids.length && !FILTER_BY_LEAD.has(path) ? <CardsFilterBar key={path} /> : null}
      {ids.length ? (
        <CardAlone.Provider value={alone}>
          <CardFilter.Provider value={filter && FILTER_BY_LEAD.has(path) ? <CardsFilterBar key={path} /> : null}>
            {ids.map((id) => {
              const Card = CARDS[id]?.Component;
              return Card ? <Card key={id} /> : null;
            })}
          </CardFilter.Provider>
        </CardAlone.Provider>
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
