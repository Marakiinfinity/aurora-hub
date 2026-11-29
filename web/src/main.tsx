import { IconEye, IconFilter, IconLayoutGridFilled, IconRefresh } from '@tabler/icons-react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { type ReactNode, StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LOGIN_ROLE } from '../../src/access/access';
import { AccessWindow } from './Access';
import { Board, Tasks } from './browse';
import { Crashes } from './Crashes';
import { ChangesChip, ChangesProvider } from './changes';
import { IssuePanelHost, IssuePanelProvider } from './IssuePanel';
import { CardSlotProvider, useLayout } from './layout';
import { LensBar } from './lens';
import { useLive } from './live';
import { MergeQueue } from './MergeQueue';
import { useMasonry } from './masonry';
import { CARD_PAGES, NAV, type NavPage, navAt, navFor, navRoles, pageShows, seesOf, tabsFor } from './nav';
import { ContributePage, EpicPage, MilestonePage, PersonPage, QaPage } from './Pages';
import { Priorities } from './Priorities';
import { MissingPage, PrPage } from './PrPage';
import { PrPanelProvider } from './PrPanel';
import { Activity, Builds, Epics, Milestones } from './phase2';
import { isLensView, navigate, setLens, useLensText, usePath, useRoute } from './route';
import { Search } from './Search';
import { Settings } from './Settings';
import { ShipPage } from './Ship';
import { liveText, Sidebar, TabBar } from './Sidebar';
import { TodayPage } from './Today';
import { setActCount, setPageTitle } from './title';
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
  const sees = seesOf(access);
  return Object.entries(CARDS)
    .filter(([, c]) => !c.kind || sees[c.kind])
    .map(([id]) => id);
}

/** The cards with a page of their own: search leads there, not to the dashboard. */
const PAGED = new Set(Object.values(CARD_PAGES).flatMap((p) => p.cards ?? []));

/** /api/me: the user, and what they see. */
type MeAnswer = SessionUser & { access: Access | null };

function App() {
  const live = useLive(WIDGETS);
  const updated = useHubUpdated(live);
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState(false);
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
  const layout = useLayout(Object.keys(CARDS));
  const route = useRoute();
  const dashboard = route.page === 'dashboard';
  const seesPrs = seesOf(access).prs;
  // Which pages the sidebar offers them (web/src/nav.ts): none until /api/me answers, not a guess;
  // if it can't answer, a dev's, so the pages stay in reach (the server still shows only what they may see).
  const known = !!me || meFailed;
  const roles = navRoles(me?.roles ?? [], access);
  const zones = known ? navFor(roles, access) : [];
  const offered = zones.flatMap((z) => z.pages);
  const tabs = known ? tabsFor(roles, access) : [];
  // Search finds every page their access leaves something in, offered or not; one entry per address.
  const searchPages = [...offered, ...NAV.filter((p) => pageShows(p, access))].filter(
    (p, i, all) => all.findIndex((q) => q.path === p.path) === i,
  );
  const path = usePath();
  const here: NavPage | undefined = navAt(path, offered);
  // Your Act now count: on your home's entry (the first of Me), the tab title and the app's icon.
  const actOn = offered.find((p) => p.zone === 'me')?.id;
  const lensView = isLensView(path);
  // Someone who is only a contributor starts on their view: the dashboard holds little of theirs.
  const onlyContributes =
    !!me && access?.from !== 'planner' && me.roles.length > 0 && me.roles.every((r) => r === LOGIN_ROLE);
  useEffect(() => {
    if (onlyContributes && location.pathname === '/' && !location.search) navigate('/contribute', true);
  }, [onlyContributes]);
  // Search's cards: those with no page of their own, on the dashboard.
  const searchCards = cards
    .filter((id) => !PAGED.has(id))
    .map((id) => ({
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
    onSettings: () => setSettings(true),
  };
  return (
    <div className="shell">
      <aside className="side">
        <Sidebar {...shell} />
      </aside>
      <div className="content">
        <header className="bar">
          <h1>{here?.label ?? 'Aurora Hub'}</h1>
          {/* On a phone the sidebar is in the menu: the live dot stays in sight here. */}
          <span className={`bar-live live-${live}`} title={liveText(live)}>
            <span className="visually-hidden">{liveText(live)}</span>
          </span>
          <span className="spacer" />
          <ChangesChip />
          <Search pages={searchPages} cards={searchCards} onCard={onCard} />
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
        </header>
        {lensView ? <LensBar open={lensOpen} onClose={() => setLensOpen(false)} ship={route.page === 'ship'} /> : null}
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
      <Settings open={settings} onClose={() => setSettings(false)} />
      <Priorities />
      {access?.from === 'planner' ? <AccessWindow /> : null}
    </div>
  );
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
