// The web app's pages, each with its own address so it can be shared and the
// browser's Back works. The Hub serves the same page at each of these paths
// (APP_PAGES in src/auth/routes.ts); this decides what it shows.

import { type MouseEvent, useSyncExternalStore } from 'react';
import { CARD_PAGES, NAV } from './nav';

/** A planner's View as of `login`: their home, read only. */
export const viewAsPath = (login: string) => `/plan/as/${encodeURIComponent(login)}`;

/** The planners' Offers: Contribute as a planner has it, under the Control room. */
export const OFFERS_PATH = '/plan/offers';

/** The planners' closing queue: the QAs' Passes waiting for a planner (#183). */
export const CLOSING_PATH = '/plan/closing';

/** The Team page's tabs: the roster, who sees what, the ways in, the history. */
export const TEAM_TABS = ['people', 'access', 'sources', 'history'] as const;
export type TeamTab = (typeof TEAM_TABS)[number];
/** The Team page, at a tab. */
export const teamPath = (tab: TeamTab = 'people') => (tab === 'people' ? '/plan/team' : `/plan/team/${tab}`);

export type Route =
  /** `/`: your home, or the Start page you chose. */
  | { page: 'home' }
  | { page: 'pulse' }
  | { page: 'machines' }
  | { page: 'agents' }
  | { page: 'releases' }
  /** What is coming and what each release brought, in words a user reads (web/src/Showcase.tsx). */
  | { page: 'showcase' }
  | { page: 'reviews' }
  /** Their own pull requests (web/src/MyPrs.tsx). */
  | { page: 'my-prs' }
  /** The team's feature ideas, voted on (web/src/Ideas.tsx). */
  | { page: 'ideas' }
  | { page: 'plan' }
  /** The Control room's steering pages: the Team page at a tab, Offers (the planners' Contribute). */
  | { page: 'team'; tab: TeamTab }
  /** The Team page's two pages before it, sent on to it. */
  | { page: 'priorities' }
  | { page: 'access' }
  | { page: 'offers' }
  /** The closing queue (web/src/Closing.tsx). */
  | { page: 'closing' }
  /** A planner's View as: someone's home, read only (web/src/viewAs.tsx). */
  | { page: 'view-as'; login: string }
  | { page: 'pulls' }
  /** Ship's old address: sent on to Pull requests, its filter with it. */
  | { page: 'ship' }
  | { page: 'today' }
  | { page: 'qa' }
  /** A QA's test of an issue (web/src/TestRun.tsx). */
  | { page: 'qa-test'; number: number }
  | { page: 'contribute' }
  /** A page of dashboard cards (web/src/nav.ts): People, Builds, Board… */
  | { page: 'cards'; path: string }
  | { page: 'pr'; number: number }
  | { page: 'issue'; number: number }
  | { page: 'person'; login: string }
  | { page: 'epic'; number: number }
  | { page: 'milestone'; number: number }
  | { page: 'missing'; path: string };

export function parseRoute(path: string): Route {
  if (path === '/' || path === '') return { page: 'home' };
  if (path === '/pulse') return { page: 'pulse' };
  if (path === '/machines') return { page: 'machines' };
  if (path === '/agents') return { page: 'agents' };
  if (path === '/releases') return { page: 'releases' };
  if (path === '/showcase') return { page: 'showcase' };
  if (path === '/reviews') return { page: 'reviews' };
  if (path === '/my-prs') return { page: 'my-prs' };
  if (path === '/ideas') return { page: 'ideas' };
  if (path === '/plan') return { page: 'plan' };
  if (path === '/plan/team') return { page: 'team', tab: 'people' };
  const tab = /^\/plan\/team\/(access|sources|history)$/.exec(path);
  if (tab) return { page: 'team', tab: tab[1] as TeamTab };
  if (path === '/plan/priorities') return { page: 'priorities' };
  if (path === '/plan/access') return { page: 'access' };
  if (path === OFFERS_PATH) return { page: 'offers' };
  if (path === CLOSING_PATH) return { page: 'closing' };
  const viewAs = /^\/plan\/as\/([A-Za-z0-9-]{1,39})$/.exec(path);
  if (viewAs) return { page: 'view-as', login: viewAs[1] as string };
  if (path === '/ship') return { page: 'ship' };
  if (path === '/pulls') return { page: 'pulls' };
  if (path === '/today') return { page: 'today' };
  if (path === '/qa') return { page: 'qa' };
  const test = /^\/qa\/test\/([1-9]\d{0,8})$/.exec(path);
  if (test) return { page: 'qa-test', number: Number(test[1]) };
  if (path === '/contribute') return { page: 'contribute' };
  if (CARD_PAGES[path]) return { page: 'cards', path };
  // As APP_PAGES has it: PR numbers start at 1.
  const pr = /^\/pr\/([1-9]\d{0,8})$/.exec(path);
  if (pr) return { page: 'pr', number: Number(pr[1]) };
  const issue = /^\/issue\/([1-9]\d{0,8})$/.exec(path);
  if (issue) return { page: 'issue', number: Number(issue[1]) };
  const epic = /^\/epic\/([1-9]\d{0,8})$/.exec(path);
  if (epic) return { page: 'epic', number: Number(epic[1]) };
  const milestone = /^\/milestone\/([1-9]\d{0,8})$/.exec(path);
  if (milestone) return { page: 'milestone', number: Number(milestone[1]) };
  const person = /^\/person\/([A-Za-z0-9-]{1,39})$/.exec(path);
  if (person) return { page: 'person', login: person[1] as string };
  return { page: 'missing', path };
}

const listeners = new Set<() => void>();
const onPop = () => {
  navigations++;
  // Back to a view: its filter is the one its address carries.
  if (LENS_VIEWS.includes(location.pathname)) lens = new URLSearchParams(location.search).get('f') ?? '';
  for (const f of listeners) f();
};

// The shared filter (src/domain/lens.ts): kept while moving around, and in
// the address of the views it narrows, so a filtered view can be shared.
// The pages whose PRs it narrows (Pull requests, People, Builds: `lens` in nav.ts).
const LENS_VIEWS = NAV.filter((p) => p.lens).map((p) => p.path);
/** Whether the shared filter narrows this page's PRs, and so shows its bar. */
export const isLensView = (path: string) => LENS_VIEWS.includes(path);
let lens = new URLSearchParams(location.search).get('f') ?? '';
/** `path` (its own query kept) with the filter, on the views it narrows. */
function withLens(path: string): string {
  const u = new URL(path, location.origin);
  if (lens && LENS_VIEWS.includes(u.pathname) && !u.searchParams.has('f')) u.searchParams.set('f', lens);
  // A place on the page (`/ideas#idea-7`) goes with it: the page brings it into view.
  return u.pathname + u.search + u.hash;
}

/** The filter's text. */
export function useLensText(): string {
  return useSyncExternalStore(subscribe, () => lens);
}

export function setLens(text: string) {
  lens = text.trim();
  if (LENS_VIEWS.includes(location.pathname)) setParams({ f: lens || null });
  else for (const f of listeners) f();
}

/**
 * A page's own state in its address (a view, a sort, a list, a search), so
 * it can be shared, saved and gone back to: `null` or '' takes a parameter
 * out. In place: Back goes to the page before, not to each change.
 */
export function setParams(changes: Record<string, string | null>) {
  // The filter is the shared one: what it is in force too.
  if ('f' in changes) lens = (changes.f ?? '').trim();
  const p = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(changes)) {
    if (v == null || v === '') p.delete(k);
    else p.set(k, v);
  }
  const search = p.toString();
  history.replaceState(null, '', `${location.pathname}${search ? `?${search}` : ''}`);
  for (const f of listeners) f();
}

/** Sent when a saved view replaces the page's parameters: fields drop what was typed and not applied. */
export const VIEW_APPLIED = 'hub-view-applied';

/** The page's address parameters (`?a=b`), re-read on every change. */
export function useSearchString(): string {
  return useSyncExternalStore(subscribe, () => location.search);
}

/** One of the page's address parameters, `fallback` while it has none. */
export function useParam(name: string, fallback = ''): string {
  return new URLSearchParams(useSearchString()).get(name) ?? fallback;
}
// Once for the page: one listener per subscriber, removed as each left,
// would take Back and Forward away from the others (a PR row leaving the
// dashboard, say).
addEventListener('popstate', onPop);
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};

// Every navigation, the same page again included: what closes the side panel
// even when its link leads to the page under it.
let navigations = 0;

/** Goes to `path`; `replace`: in place of the current entry, so Back skips it (a redirect). */
export function navigate(path: string, replace = false) {
  navigations++;
  const to = withLens(path);
  const samePage = new URL(to, location.origin).pathname === location.pathname;
  // A link to the page you are on (the sidebar, a g key) leaves its view and sort as they are;
  // one with an address of its own (`/pulls?f=…`) sets them, in place.
  if (samePage && !path.includes('?')) {
    // nothing to change
  } else if (to !== location.pathname + location.search) {
    if (replace || samePage) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    if (!samePage) scrollTo(0, 0);
  }
  // A filter in the address it leads to is the one in force.
  const f = new URL(to, location.origin).searchParams.get('f');
  if (LENS_VIEWS.includes(new URL(to, location.origin).pathname)) lens = f ?? lens;
  for (const g of listeners) g();
}

/** A number that changes on each navigation, Back and Forward too. */
export function useNavigations(): number {
  return useSyncExternalStore(subscribe, () => navigations);
}

/** The current path; re-renders on navigate() and Back/Forward. */
export function usePath(): string {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

/** The current page. */
export function useRoute(): Route {
  return parseRoute(usePath());
}

/** A click on a link to a Hub page: navigates in place, unless a new tab was asked for. */
export function follow(path: string) {
  return (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };
}

export const prPath = (n: number) => `/pr/${n}`;
export const issuePath = (n: number) => `/issue/${n}`;
export const personPath = (login: string) => `/person/${encodeURIComponent(login)}`;
export const epicPath = (n: number) => `/epic/${n}`;
export const milestonePath = (n: number) => `/milestone/${n}`;

/** To sign-in, and back to this page after. */
export function signIn() {
  location.assign(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
}
