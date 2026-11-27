// The web app's pages, each with its own address so it can be shared and the
// browser's Back works. The Hub serves the same page at each of these paths
// (APP_PAGES in src/auth/routes.ts); this decides what it shows.

import { type MouseEvent, useSyncExternalStore } from 'react';

export type Route =
  | { page: 'dashboard' }
  | { page: 'ship' }
  | { page: 'pr'; number: number }
  | { page: 'missing'; path: string };

export function parseRoute(path: string): Route {
  if (path === '/' || path === '') return { page: 'dashboard' };
  if (path === '/ship') return { page: 'ship' };
  // As APP_PAGES has it: PR numbers start at 1.
  const pr = /^\/pr\/([1-9]\d{0,8})$/.exec(path);
  if (pr) return { page: 'pr', number: Number(pr[1]) };
  return { page: 'missing', path };
}

const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  addEventListener('popstate', f);
  return () => {
    listeners.delete(f);
    removeEventListener('popstate', f);
  };
};

export function navigate(path: string) {
  if (path === location.pathname) return;
  history.pushState(null, '', path);
  for (const f of listeners) f();
  scrollTo(0, 0);
}

/** The current page; re-renders on navigate() and Back/Forward. */
export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  return parseRoute(path);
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

/** To sign-in, and back to this page after. */
export function signIn() {
  location.assign(`/signin?next=${encodeURIComponent(location.pathname)}`);
}
