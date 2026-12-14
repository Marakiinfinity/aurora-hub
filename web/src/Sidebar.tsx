// The shell's navigation (web/src/nav.ts): a sidebar with the Me, Team and
// Project zones and a footer (Priorities, Access, Settings, the status);
// an icon rail on a narrower screen; on a phone, a tab bar at the bottom whose Menu opens the
// same sidebar as a drawer.

import {
  IconLayoutGrid,
  IconLogout,
  IconMenu2,
  IconSearch,
  IconSettingsFilled,
  IconUsersGroup,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { HAT_NAME, type NavPage, type NavRole, type navFor, type RoleView } from './nav';
import { PAGE_ICONS } from './navIcons';
import { follow, useNavigations } from './route';
import { openSearch } from './Search';
import { StatusButton } from './Status';
import { TEAM_PATH } from './Team';
import { Avatar } from './WorkRow';

export interface ShellProps {
  zones: ReturnType<typeof navFor>;
  tabs: NavPage[];
  /** The entry the current page is, marked. */
  current?: string;
  /** Your Act now count, on your home's entry. */
  act: number;
  actOn?: string;
  /** A community manager's Showcase to-do count, on the Showcase's entry (src/widgets/showcase.ts). */
  todo: number;
  live: 'live' | 'connecting' | 'offline';
  login?: string;
  /** A planner, with the planner role in view: the Team page at the foot. */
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

function Count({ n, what = 'to act on now' }: { n: number; what?: string }) {
  return n ? (
    <span className="nav-count" title={`${n} ${what}`}>
      <span className="visually-hidden">, </span>
      {n}
      <span className="visually-hidden"> {what}</span>
    </span>
  ) : null;
}

const SHOWCASE_ID = 'showcase';

/** An entry's count: Act now on the home's, the to-do on the Showcase's. */
function CountOf({ id, p }: { id: string; p: Pick<ShellProps, 'act' | 'actOn' | 'todo'> }) {
  if (id === p.actOn) return <Count n={p.act} />;
  if (id === SHOWCASE_ID) return <Count n={p.todo} what="to do on the Showcase" />;
  return null;
}

function Entry({ p, on, count }: { p: NavPage; on: boolean; count: ReactNode }) {
  const Icon = PAGE_ICONS[p.id] ?? IconLayoutGrid;
  return (
    <a className="nav-item" href={p.path} aria-current={on ? 'page' : undefined} onClick={follow(p.path)}>
      <Icon size={18} className="nav-icon" aria-hidden />
      <span className="nav-label">{p.label}</span>
      {count}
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

/** The rail's entries are icons: each one's name beside it under the pointer and on keyboard focus. */
function RailTip() {
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const shown = useRef<HTMLElement | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const side = ref.current?.closest<HTMLElement>('.side');
    if (!side) return;
    // The rail's widths (web/src/style.css): wider, the names are written; narrower, it is the phone's menu.
    const rail = matchMedia('(min-width: 721px) and (max-width: 1199px)');
    const show = (e: Event) => {
      const item = (e.target as Element).closest<HTMLElement>('.nav-item, .side-brand');
      const text = item?.querySelector('.nav-label')?.textContent;
      if (!rail.matches || !item || !text) return;
      if (e.type === 'focusin' && !item.matches(':focus-visible')) return;
      shown.current = item;
      place(text);
    };
    const place = (text: string) => {
      const r = shown.current?.getBoundingClientRect();
      if (r) setTip({ text, top: r.top + r.height / 2, left: r.right + 8 });
    };
    // The list scrolled under it (by the wheel, or to bring a focused entry into view): it follows.
    const follow = () => {
      const text = shown.current?.querySelector('.nav-label')?.textContent;
      if (text) place(text);
    };
    const hide = () => {
      shown.current = null;
      setTip(null);
    };
    side.addEventListener('pointerover', show);
    side.addEventListener('focusin', show);
    side.addEventListener('pointerleave', hide);
    side.addEventListener('focusout', hide);
    side.addEventListener('scroll', follow, true);
    return () => {
      side.removeEventListener('pointerover', show);
      side.removeEventListener('focusin', show);
      side.removeEventListener('pointerleave', hide);
      side.removeEventListener('focusout', hide);
      side.removeEventListener('scroll', follow, true);
    };
  }, []);
  return (
    <span
      ref={ref}
      className="rail-tip"
      aria-hidden
      hidden={!tip}
      style={tip ? { top: tip.top, left: tip.left } : undefined}
    >
      {tip?.text}
    </span>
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
                  <Entry p={pg} on={pg.id === p.current} count={<CountOf id={pg.id} p={p} />} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="side-foot">
        {p.planner ? (
          <a
            className="nav-item"
            href={TEAM_PATH}
            onClick={follow(TEAM_PATH)}
            aria-label="Team: who signs in, the Team Focus, who sees what"
            aria-current={path.startsWith(TEAM_PATH) ? 'page' : undefined}
          >
            <IconUsersGroup size={18} className="nav-icon" aria-hidden />
            <span className="nav-label">Team</span>
          </a>
        ) : null}
        <button type="button" className="nav-item" onClick={p.onSettings}>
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
      <RailTip />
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
      <nav className="tab-bar" aria-label="Quick links">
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
              <CountOf id={pg.id} p={p} />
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
