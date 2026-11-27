// The web app's pages, each with its own address so it can be shared and the
// browser's Back works. The Hub serves the same page at each of these paths
// (APP_PAGES in src/auth/routes.ts); this decides what it shows.

import { type MouseEvent, useSyncExternalStore } from 'react';

export type Route =
  | { page: 'dashboard' }
  | { page: 'ship' }
  | { page: 'today' }
  | { page: 'pr'; number: number }
  | { page: 'person'; login: string }
  | { page: 'epic'; number: number }
  | { page: 'milestone'; number: number }
  | { page: 'missing'; path: string };

export function parseRoute(path: string): Route {
  if (path === '/' || path === '') return { page: 'dashboard' };
  if (path === '/ship') return { page: 'ship' };
  if (path === '/today') return { page: 'today' };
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
  for (const f of listeners) f();
};
const subscribe = (f: () => void) => {
  listeners.add(f);
  addEventListener('popstate', onPop);
  return () => {
    listeners.delete(f);
    removeEventListener('popstate', onPop);
  };
};

// Every navigation, the same page again included: what closes the side panel
// even when its link leads to the page under it.
let navigations = 0;

export function navigate(path: string) {
  navigations++;
  if (path !== location.pathname) {
    history.pushState(null, '', path);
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
  location.assign(`/signin?next=${encodeURIComponent(location.pathname)}`);
}
