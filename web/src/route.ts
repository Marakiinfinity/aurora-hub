// The web app's pages, each with its own address so it can be shared and the
// browser's Back works. The Hub serves the same page at each of these paths
// (APP_PAGES in src/auth/routes.ts); this decides what it shows.

import { type MouseEvent, useSyncExternalStore } from 'react';
import { CARD_PAGES, NAV } from './nav';

/** A planner's View as of `login`: their home, read only. */
export const viewAsPath = (login: string) => `/plan/as/${encodeURIComponent(login)}`;

/** The planners' Offers: Contribute as a planner has it, under the Control room. */
export const OFFERS_PATH = '/plan/offers';

export type Route =
  /** `/`: your home, or the Start page you chose. */
  | { page: 'home' }
  | { page: 'pulse' }
  | { page: 'machines' }
  | { page: 'plan' }
  /** The Control room's steering pages: Priorities, Access, Offers (the planners' Contribute). */
  | { page: 'priorities' }
  | { page: 'access' }
  | { page: 'offers' }
  /** A planner's View as: someone's home, read only (web/src/viewAs.tsx). */
  | { page: 'view-as'; login: string }
  | { page: 'pulls' }
  /** Ship's old address: sent on to Pull requests, its filter with it. */
  | { page: 'ship' }
  | { page: 'today' }
  | { page: 'qa' }
  | { page: 'contribute' }
  /** A page of dashboard cards (web/src/nav.ts): People, Builds, Board… */
  | { page: 'cards'; path: string }
  | { page: 'pr'; number: number }
  | { page: 'person'; login: string }
  | { page: 'epic'; number: number }
  | { page: 'milestone'; number: number }
  | { page: 'missing'; path: string };

export function parseRoute(path: string): Route {
  if (path === '/' || path === '') return { page: 'home' };
  if (path === '/pulse') return { page: 'pulse' };
  if (path === '/machines') return { page: 'machines' };
  if (path === '/plan') return { page: 'plan' };
  if (path === '/plan/priorities') return { page: 'priorities' };
  if (path === '/plan/access') return { page: 'access' };
  if (path === OFFERS_PATH) return { page: 'offers' };
  const viewAs = /^\/plan\/as\/([A-Za-z0-9-]{1,39})$/.exec(path);
  if (viewAs) return { page: 'view-as', login: viewAs[1] as string };
  if (path === '/ship') return { page: 'ship' };
  if (path === '/pulls') return { page: 'pulls' };
  if (path === '/today') return { page: 'today' };
  if (path === '/qa') return { page: 'qa' };
  if (path === '/contribute') return { page: 'contribute' };
  if (CARD_PAGES[path]) return { page: 'cards', path };
  // As APP_PAGES has it: PR numbers start at 1.
  const pr = /^\/pr\/([1-9]\d{0,8})$/.exec(path);
  if (pr) return { page: 'pr', number: Number(pr[1]) };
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
const withLens = (path: string) => (lens && LENS_VIEWS.includes(path) ? `${path}?f=${encodeURIComponent(lens)}` : path);

/** The filter's text. */
export function useLensText(): string {
  return useSyncExternalStore(subscribe, () => lens);
}

export function setLens(text: string) {
  lens = text.trim();
  if (LENS_VIEWS.includes(location.pathname)) history.replaceState(null, '', withLens(location.pathname));
  for (const f of listeners) f();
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
  if (path !== location.pathname) {
    if (replace) history.replaceState(null, '', withLens(path));
    else history.pushState(null, '', withLens(path));
    scrollTo(0, 0);
  }
  for (const f of listeners) f();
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
export const personPath = (login: string) => `/person/${encodeURIComponent(login)}`;
export const epicPath = (n: number) => `/epic/${n}`;
export const milestonePath = (n: number) => `/milestone/${n}`;

/** To sign-in, and back to this page after. */
export function signIn() {
  location.assign(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
}
