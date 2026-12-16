// The sidebar of your last visit (your roles and what you see), drawn while /api/me answers:
// the page opens with its sidebar, not an empty one that fills in on every load. The Hub's
// answer replaces it as soon as it comes; signing out forgets it.

import type { Access } from './types';

export interface NavShape {
  roles: string[];
  access: Access | null;
}

const KEY = 'hub-last-nav';

export function lastNav(): NavShape | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && Array.isArray(v.roles) ? (v as NavShape) : undefined;
  } catch {
    return undefined;
  }
}

export function keepNav(shape: NavShape) {
  try {
    localStorage.setItem(KEY, JSON.stringify(shape));
  } catch {
    // No storage (a private window): the sidebar waits for the Hub, as before.
  }
}

export function forgetNav() {
  try {
    localStorage.removeItem(KEY);
    // Search's recent titles too (web/src/Search.tsx RECENT_KEY): the next person here mustn't read them.
    localStorage.removeItem('hub-search-recent');
  } catch {
    // Nothing kept.
  }
}
