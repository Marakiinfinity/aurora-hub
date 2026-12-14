// The search's actions (Ctrl+K): what the Hub can do for you from the
// keyboard, besides opening a page or a result. Matched by their words like
// the pages are.

import { forgetNav } from './lastNav';
import { HAT_NAME, type NavRole, type RoleView } from './nav';
import { saveDensity, saveTheme } from './Settings';

export interface Action {
  id: string;
  label: string;
  /** What else it answers to, and what it does. */
  hint: string;
  run: () => void;
}

/** Sign out as the sidebar's button does: a form posted, the session ended on the server. */
function signOut() {
  forgetNav();
  const f = document.createElement('form');
  f.method = 'post';
  f.action = '/auth/logout';
  document.body.append(f);
  f.submit();
}

/**
 * The role selector's choices, for the icon rail and the keyboard, where its
 * buttons are out of sight: none with one role.
 */
function roleActions(r: { hats: NavRole[]; pick: (v: RoleView) => void } | undefined): Action[] {
  if (!r?.hats.length) return [];
  return [
    ...r.hats.map((h) => ({
      id: `role-${h}`,
      label: `Show the ${HAT_NAME[h]} view`,
      hint: `role: only your ${HAT_NAME[h]} pages and work`,
      run: () => r.pick(h),
    })),
    {
      id: 'role-all',
      label: 'Show every role',
      hint: 'role: all your pages and work together',
      run: () => r.pick('all'),
    },
  ];
}

export function paletteActions(
  openSettings: (at?: 'keyboard' | null) => void,
  roles?: { hats: NavRole[]; pick: (v: RoleView) => void },
): Action[] {
  return [
    {
      id: 'settings',
      label: 'Settings',
      hint: 'theme, density, start page, notifications, tokens',
      run: () => openSettings(),
    },
    { id: 'keys', label: 'Keyboard shortcuts', hint: 'the keys the Hub answers', run: () => openSettings('keyboard') },
    { id: 'theme-dark', label: 'Dark theme', hint: 'theme', run: () => saveTheme('dark') },
    { id: 'theme-light', label: 'Light theme', hint: 'theme', run: () => saveTheme('light') },
    {
      id: 'theme-system',
      label: "The system's theme",
      hint: 'theme: follow the system',
      run: () => saveTheme('system'),
    },
    {
      id: 'compact',
      label: 'Compact density',
      hint: 'density: more rows on the screen',
      run: () => saveDensity('compact'),
    },
    {
      id: 'comfortable',
      label: 'Comfortable density',
      hint: 'density: more room',
      run: () => saveDensity('comfortable'),
    },
    ...roleActions(roles),
    {
      id: 'copy-link',
      label: "Copy this page's link",
      hint: 'share the address, its filter with it',
      // Without a clipboard (plain http) or refused: nothing copied, nothing thrown.
      run: () => void navigator.clipboard?.writeText(location.href).catch(() => undefined),
    },
    { id: 'reload', label: 'Reload the Hub', hint: 'refresh, after an update', run: () => location.reload() },
    { id: 'sign-out', label: 'Sign out', hint: 'log out, here', run: signOut },
  ];
}
