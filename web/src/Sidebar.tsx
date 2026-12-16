// The shell's navigation (web/src/nav.ts): a sidebar with the Me, Team and
// Project zones and a footer (Priorities, Access, Settings, the status);
// an icon rail on a narrower screen; on a phone, a tab bar at the bottom whose Menu opens the
// same sidebar as a drawer.

import {
  IconLayoutGrid,
  IconLogout,
  IconMenu2,
  IconSearch,
  IconSettings,
  IconUsersGroup,
  IconX,
} from '@tabler/icons-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { BrandMark } from './BrandMark';
import { forgetNav } from './lastNav';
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
  /** In the phone's menu: closes it. */
  onClose?: () => void;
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
function roleOptions({ hats, act, all }: ShellProps['roleView']): { v: RoleView; label: string; n: number }[] {
  return [
    ...hats.map((h) => ({ v: h, label: HAT_NAME[h], n: act[h] ?? 0 })),
    { v: 'all' as const, label: 'All', n: all },
  ];
}

function RoleSelector(p: ShellProps['roleView']) {
  const { hats, view, pick } = p;
  if (!hats.length) return null;
  const options = roleOptions(p);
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

/**
 * The role selector on the rail, where the words don't fit: the role in view (its initial, or
 * All) and its count, a button that opens the roles as a menu beside the rail.
 */
function RailRoles(p: ShellProps['roleView']) {
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  if (!p.hats.length) return null;
  const options = roleOptions(p);
  const cur = options.find((o) => o.v === p.view) ?? options[options.length - 1];
  // On the top layer, so the rail's own scroll doesn't cut it; placed beside its button.
  const open = () => {
    const m = menu.current;
    const r = opener.current?.getBoundingClientRect();
    if (!m || !r) return;
    m.style.top = `${r.top}px`;
    m.style.left = `${r.right + 8}px`;
    m.showPopover();
    m.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  };
  const choose = (v: RoleView) => {
    p.pick(v);
    menu.current?.hidePopover();
    opener.current?.focus();
  };
  // Up and down move between the roles, as in any menu.
  const keys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  return (
    <div className="rail-roles">
      <button
        ref={opener}
        type="button"
        className="rail-role"
        aria-haspopup="menu"
        aria-label={`The views of ${cur.label}${cur.n ? `, ${cur.n} to act on now` : ''}: change`}
        onClick={open}
      >
        {cur.v === 'all' || cur.label.length <= 2 ? cur.label : cur.label[0]}
        {cur.n ? <span className="nav-count">{cur.n}</span> : null}
      </button>
      <div
        ref={menu}
        popover="auto"
        role="menu"
        aria-label="Show the views of"
        className="rail-role-menu"
        onKeyDown={keys}
      >
        {options.map((o) => (
          <button
            key={o.v}
            type="button"
            role="menuitemradio"
            aria-checked={p.view === o.v}
            onClick={() => choose(o.v)}
          >
            {o.label}
            {o.n ? (
              <span className="nav-count">
                <span className="visually-hidden">, </span>
                {o.n}
                <span className="visually-hidden"> to act on now</span>
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The rail's entries are icons: each one's name beside it under the pointer and on keyboard focus. */
function RailTip() {
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const shown = useRef<HTMLElement | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // On the top layer: the sidebar is sticky, so its own z-index can't lift the name over the page.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const open = el.matches(':popover-open');
    if (tip && !open) el.showPopover();
    if (!tip && open) el.hidePopover();
  }, [tip]);
  useEffect(() => {
    const side = ref.current?.closest<HTMLElement>('.side');
    if (!side) return;
    // The rail (web/src/style.css): the sidebar shown, and too narrow for the names.
    const rail = () => side.offsetWidth > 0 && side.offsetWidth < 100;
    const show = (e: Event) => {
      const item = (e.target as Element).closest<HTMLElement>('.nav-item, .side-brand');
      const text = item?.querySelector('.nav-label')?.textContent;
      if (!rail() || !item || !text) return;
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
    <div
      ref={ref}
      popover="manual"
      className="rail-tip"
      aria-hidden
      style={tip ? { top: tip.top, left: tip.left } : undefined}
    >
      {tip?.text}
    </div>
  );
}

export function Sidebar(p: ShellProps) {
  // Its own ids: the phone's menu draws a second sidebar while the first is hidden.
  const id = useId();
  const path = p.path;
  return (
    <div className="side-inner">
      <a className="side-brand" href={p.start} onClick={follow(p.start)} title="Aurora Hub">
        <BrandMark size={24} />
        <span className="nav-label">Aurora Hub</span>
      </a>
      {p.onClose ? (
        <button type="button" className="icon-button drawer-close" aria-label="Close the menu" onClick={p.onClose}>
          <IconX size={18} aria-hidden />
        </button>
      ) : null}
      <RoleSelector {...p.roleView} />
      <RailRoles {...p.roleView} />
      <nav className="side-nav" aria-label="Pages">
        {p.zones.map((z) => (
          <div key={z.id} className={`nav-zone zone-${z.id}`}>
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
            className="nav-item zone-plan"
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
          <IconSettings size={18} className="nav-icon" aria-hidden />
          <span className="nav-label">Settings</span>
        </button>
        <StatusButton socket={p.live} />
        {p.login ? (
          <div className="side-user">
            <Avatar login={p.login} />
            <form method="post" action="/auth/logout" onSubmit={forgetNav}>
              <button type="submit" className="icon-button" aria-label="Sign out" title="Sign out">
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
  // A count the tab bar doesn't show: the home's or the Showcase's off the bar, or another role's.
  const off = (id: string | undefined) => !!id && !p.tabs.some((t) => t.id === id);
  const waits =
    (off(p.actOn) && p.act > 0) ||
    (off(SHOWCASE_ID) && p.todo > 0) ||
    (p.roleView.view !== 'all' && p.roleView.all > p.act);
  // A page picked in the menu leads away: the menu closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on each navigation, which `navigations` counts.
  useEffect(() => setMenu(false), [navigations]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (menu && !d.open) {
      d.showModal();
      // On its close button: a tap on the first thing in it would lead away.
      d.querySelector<HTMLElement>('.drawer-close')?.focus();
    }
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
              className={`zone-${pg.zone}`}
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
        <button type="button" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          <IconMenu2 size={22} className="nav-icon" aria-hidden />
          Menu
          {waits ? (
            <>
              <span className="menu-dot" />
              <span className="visually-hidden">, something waits in it</span>
            </>
          ) : null}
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
        onCancel={(e) => {
          if (e.target === e.currentTarget) setMenu(false);
        }}
      >
        {menu ? <Sidebar {...p} onClose={() => setMenu(false)} /> : null}
      </dialog>
    </>
  );
}
