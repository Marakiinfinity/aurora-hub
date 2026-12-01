// The shell's navigation (web/src/nav.ts): a sidebar with the Me, Team and
// Project zones and a footer (Priorities, Access, Settings, the status);
// an icon rail on a narrower screen; on a phone, a tab bar at the bottom whose Menu opens the
// same sidebar as a drawer.

import {
  IconLayoutGrid,
  IconListNumbers,
  IconLogout,
  IconMenu2,
  IconSearch,
  IconSettingsFilled,
  IconShieldLock,
} from '@tabler/icons-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ACCESS_PATH } from './Access';
import { HAT_NAME, type NavPage, type NavRole, type navFor, type RoleView } from './nav';
import { PAGE_ICONS } from './navIcons';
import { PRIORITIES_PATH } from './Priorities';
import { follow, useNavigations } from './route';
import { openSearch } from './Search';
import { StatusButton } from './Status';
import { Avatar } from './WorkRow';

export interface ShellProps {
  zones: ReturnType<typeof navFor>;
  tabs: NavPage[];
  /** The entry the current page is, marked. */
  current?: string;
  /** Your Act now count, on your home's entry. */
  act: number;
  actOn?: string;
  live: 'live' | 'connecting' | 'offline';
  login?: string;
  priorities: boolean;
  planner: boolean;
  onSettings: () => void;
  /** The role selector (web/src/roleView.ts): their roles, none with one alone. */
  roleView: {
    hats: NavRole[];
    view: RoleView;
    /** Act now's count of each role, and of all of them. */
    act: Partial<Record<NavRole, number>>;
    all: number;
    pick: (v: RoleView) => void;
  };
  /** The page's address. */
  path: string;
  /** Where the logo leads: the Start page, or the roles' home. */
  start: string;
}

function Count({ n }: { n: number }) {
  return n ? (
    <span className="nav-count" title={`${n} to act on now`}>
      <span className="visually-hidden">, </span>
      {n}
      <span className="visually-hidden"> to act on now</span>
    </span>
  ) : null;
}

function Entry({ p, on, count }: { p: NavPage; on: boolean; count: number }) {
  const Icon = PAGE_ICONS[p.id] ?? IconLayoutGrid;
  return (
    <a
      className="nav-item"
      href={p.path}
      aria-current={on ? 'page' : undefined}
      // The rail shows the icon alone: its name on hover.
      title={p.label}
      onClick={follow(p.path)}
    >
      <Icon size={18} className="nav-icon" aria-hidden />
      <span className="nav-label">{p.label}</span>
      <Count n={count} />
    </a>
  );
}

/**
 * Your roles, one button each and All last: the one pressed narrows the
 * sidebar, the homes, Today and Pulse to that role's own. Each says its Act
 * now count, so a role not shown still tells you when it needs you.
 */
function RoleSelector({ hats, view, act, all, pick }: ShellProps['roleView']) {
  if (!hats.length) return null;
  const options: { v: RoleView; label: string; n: number }[] = [
    ...hats.map((h) => ({ v: h, label: HAT_NAME[h], n: act[h] ?? 0 })),
    { v: 'all' as const, label: 'All', n: all },
  ];
  return (
    <fieldset className="role-switcher">
      <legend className="visually-hidden">Show the views of</legend>
      {options.map((o) => (
        <button key={o.v} type="button" className="role-home" aria-pressed={view === o.v} onClick={() => pick(o.v)}>
          {o.label}
          {o.n ? (
            <span className="role-count">
              <span className="visually-hidden">, </span>
              {o.n}
              <span className="visually-hidden"> to act on now</span>
            </span>
          ) : null}
        </button>
      ))}
    </fieldset>
  );
}

/** Your link to the Hub's state: Live, Connecting or Reconnecting. */
export const liveText = (live: ShellProps['live']) =>
  live === 'live' ? 'Live' : live === 'connecting' ? 'Connecting' : 'Reconnecting';

export function Sidebar(p: ShellProps) {
  // Its own ids: the phone's menu draws a second sidebar while the first is hidden.
  const id = useId();
  const path = p.path;
  return (
    <div className="side-inner">
      <a className="side-brand" href={p.start} onClick={follow(p.start)} title="Aurora Hub">
        <svg
          className="brand-mark"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden
        >
          <path d="M3 17c3-8 7-12 9-12s6 4 9 12" strokeLinecap="round" />
          <path d="M7 17c2-4 3.5-6 5-6s3 2 5 6" strokeLinecap="round" />
        </svg>
        <span className="nav-label">Aurora Hub</span>
      </a>
      <RoleSelector {...p.roleView} />
      <nav className="side-nav" aria-label="Pages">
        {p.zones.map((z) => (
          <div key={z.id} className="nav-zone">
            <span className="zone-label" id={`${id}-${z.id}`}>
              {z.label}
            </span>
            <ul aria-labelledby={`${id}-${z.id}`}>
              {z.pages.map((pg) => (
                <li key={pg.id}>
                  <Entry p={pg} on={pg.id === p.current} count={pg.id === p.actOn ? p.act : 0} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="side-foot">
        {p.priorities ? (
          <a
            className="nav-item"
            href={PRIORITIES_PATH}
            onClick={follow(PRIORITIES_PATH)}
            title="Priorities: how Today is ordered"
            aria-label="Priorities: how Today is ordered"
            aria-current={path === PRIORITIES_PATH ? 'page' : undefined}
          >
            <IconListNumbers size={18} className="nav-icon" aria-hidden />
            <span className="nav-label">Priorities</span>
          </a>
        ) : null}
        {p.planner ? (
          <a
            className="nav-item"
            href={ACCESS_PATH}
            onClick={follow(ACCESS_PATH)}
            title="Access: who sees what"
            aria-label="Access: who sees what"
            aria-current={path === ACCESS_PATH ? 'page' : undefined}
          >
            <IconShieldLock size={18} className="nav-icon" aria-hidden />
            <span className="nav-label">Access</span>
          </a>
        ) : null}
        <button type="button" className="nav-item" title="Settings" onClick={p.onSettings}>
          <IconSettingsFilled size={18} className="nav-icon" aria-hidden />
          <span className="nav-label">Settings</span>
        </button>
        <div className="side-status">
          <StatusButton />
          {/* The rail keeps the dot; its words on hover. */}
          <span className={`live live-${p.live}`} title={p.live === 'live' ? 'Updates arrive live' : 'Reconnecting…'}>
            <span className="live-text">{liveText(p.live)}</span>
          </span>
        </div>
        {p.login ? (
          <div className="side-user">
            <Avatar login={p.login} />
            <form method="post" action="/auth/logout">
              <button type="submit" className="icon-button" title="Sign out">
                <IconLogout size={18} />
              </button>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** On a phone: a home, two more pages, search, and the menu with everything. */
export function TabBar(p: ShellProps) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const navigations = useNavigations();
  // A page picked in the menu leads away: the menu closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on each navigation, which `navigations` counts.
  useEffect(() => setMenu(false), [navigations]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (menu && !d.open) d.showModal();
    if (!menu && d.open) d.close();
  }, [menu]);
  // A click beside the drawer, on its backdrop, closes it.
  useEffect(() => {
    const d = ref.current;
    const outside = (e: MouseEvent) => {
      if (e.target === d) setMenu(false);
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, []);
  return (
    <>
      <nav className="tab-bar" aria-label="Tabs">
        {p.tabs.map((pg) => {
          const Icon = PAGE_ICONS[pg.id] ?? IconLayoutGrid;
          return (
            <a
              key={pg.id}
              href={pg.path}
              aria-current={pg.id === p.current ? 'page' : undefined}
              onClick={follow(pg.path)}
            >
              <Icon size={22} className="nav-icon" aria-hidden />
              {pg.short ?? pg.label}
              <Count n={pg.id === p.actOn ? p.act : 0} />
            </a>
          );
        })}
        <button type="button" onClick={openSearch}>
          <IconSearch size={22} className="nav-icon" aria-hidden />
          Search
        </button>
        <button type="button" aria-expanded={menu} onClick={() => setMenu(true)}>
          <IconMenu2 size={22} className="nav-icon" aria-hidden />
          Menu
        </button>
      </nav>
      <dialog
        ref={ref}
        className="side-drawer"
        aria-label="Menu"
        // Its own close only: the Hub status opened from it closes into it.
        onClose={(e) => {
          if (e.target === e.currentTarget) setMenu(false);
        }}
      >
        {menu ? <Sidebar {...p} /> : null}
      </dialog>
    </>
  );
}
