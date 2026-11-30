// The Start page: where `/` leads in this browser, chosen in Settings; by
// default, the home of your roles (web/src/nav.ts homeOf). Kept per device,
// as the theme and the density are.

const KEY = 'hub-start-page';

/** The page chosen, or null: by your roles. */
export function savedStart(): string | null {
  try {
    return localStorage.getItem(KEY) || null;
  } catch {
    return null;
  }
}

export function saveStart(path: string | null) {
  try {
    if (path) localStorage.setItem(KEY, path);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: `/` keeps leading to the home of your roles.
  }
}

/**
 * Where `/` leads: the page chosen, when it is still one their access
 * leaves something in (`pages`), else their roles' home.
 */
export function startOf(chosen: string | null, pages: readonly { path: string }[], home: string): string {
  return chosen && chosen !== '/' && pages.some((p) => p.path === chosen) ? chosen : home;
}
