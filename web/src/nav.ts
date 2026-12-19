// Which pages the sidebar offers whom: one table, read by the sidebar, the
// phone's tab bar and search. The roles only decide what is offered: a page
// left out still opens from a link or search, and what a page shows is the
// Access rule's, on the server (src/access/). A page whose cards the reader's
// access empties is left out, as Pulse leaves out such a tile.

import { type Hat, workRoles } from '../../src/access/access.js';
import type { Access } from './types.js';

/** The roles the pages are offered by: the hats (src/access/access.ts workRoles). */
export type NavRole = Hat;
export type Zone = 'me' | 'team' | 'project';
/** What a page needs the reader's access to leave something in. */
export type Needs = 'prs' | 'issues' | 'both' | 'qa' | null;

export interface NavPage {
  /** Unique; several entries may lead to one path (QA, for a QA and for a planner). */
  id: string;
  label: string;
  /** On the phone's tab bar, where a long label would wrap. */
  short?: string;
  path: string;
  zone: Zone;
  /** For search: what is on it. */
  hint: string;
  needs: Needs;
  /** Whom the sidebar offers it. */
  shows: (r: ReadonlySet<NavRole>) => boolean;
  /** Its place on the phone's tab bar, the lowest first; none: in the menu only. */
  tab?: number;
  /** The cards it shows, for a page of cards. */
  cards?: string[];
  /** It lists PRs the shared filter narrows (lens.tsx): the filter shows there. */
  lens?: true;
  /** Whom search and the Start page offer it, when not everyone its access leaves something to. */
  only?: (r: ReadonlySet<NavRole>) => boolean;
}

const any =
  (...roles: NavRole[]) =>
  (r: ReadonlySet<NavRole>) =>
    roles.some((x) => r.has(x));

/** Pulse, Builds, Releases and the Project zone are everyone's, whatever their roles: their access decides what each shows (Releases, every merged PR whatever it). */
const everyone = () => true;

export const NAV: NavPage[] = [
  {
    id: 'plan',
    label: 'Control room',
    short: 'Control',
    path: '/plan',
    zone: 'me',
    hint: 'the project at a glance: what needs you, Triage, each person’s load, steering',
    needs: null,
    shows: any('planner'),
    only: any('planner'),
    tab: 0,
  },
  {
    id: 'today',
    label: 'Today',
    path: '/today',
    zone: 'me',
    hint: 'what needs you now',
    needs: null,
    // A QA's home is the QA page; with another role, Today gathers both. A planner's own work is there too.
    shows: (r) => r.has('dev') || r.has('planner') || (r.has('qa') && r.size > 1),
    tab: 1,
  },
  {
    // A reviewer's queue (#101, PR 11b): the devs and the maintainers, as for review claims.
    id: 'reviews',
    label: 'Reviews',
    path: '/reviews',
    zone: 'me',
    hint: 'your review queue: re-reviews, crashes, fixes, the rest; what waits on you; stale claims',
    needs: 'prs',
    shows: any('dev', 'maintainer'),
  },
  {
    // Their own PRs by whose move it is, and the ones merged lately: a contributor's are on Contribute.
    id: 'my-prs',
    label: 'My PRs',
    path: '/my-prs',
    zone: 'me',
    hint: 'your pull requests by whose move it is, their review claims; merged lately, and the builds that carry them',
    needs: 'prs',
    shows: any('dev', 'maintainer'),
    // A contributor's are on Contribute (the owner's choice): search doesn't send them here either.
    only: any('dev', 'maintainer'),
  },
  {
    id: 'qa',
    // A QA's own: their bench. A planner's entry for the same page is QA, under Team.
    label: 'Test bench',
    path: '/qa',
    zone: 'me',
    hint: "the issues given to you to test, the builds that carry their fixes; each QA's issues",
    needs: 'qa',
    shows: any('qa'),
    tab: 1,
  },
  {
    id: 'contribute',
    label: 'Contribute',
    path: '/contribute',
    zone: 'me',
    hint: 'the issues offered to take, and yours',
    needs: null,
    shows: (r) => r.has('contributor') && !r.has('planner'),
    // A planner's Contribute is their Offers.
    only: (r) => !r.has('planner'),
    tab: 1,
  },
  {
    // A dev's and a contributor's PCs, when they run a reporter (opt-in: docs/reporter.md).
    id: 'machines',
    label: 'My machines',
    path: '/machines',
    zone: 'me',
    hint: "your PCs' reporters: their tasks, Claude sessions, version and last report",
    needs: null,
    shows: any('dev', 'contributor'),
  },
  {
    // A contributor's own lanes, under their PCs: the team's page shows them only theirs.
    id: 'my-agents',
    label: 'My agents',
    path: '/agents',
    zone: 'me',
    hint: 'your PCs over a day or two weeks: Claude sessions working, waiting, idle; your PRs opened and merged',
    needs: null,
    shows: (r) => r.has('contributor') && !r.has('dev') && !r.has('maintainer') && !r.has('planner'),
    only: (r) => r.has('contributor') && !r.has('dev') && !r.has('maintainer') && !r.has('planner'),
  },
  {
    id: 'pulse',
    label: 'Pulse',
    path: '/pulse',
    zone: 'team',
    // The dashboard's old name too: search finds it by either.
    hint: 'how the project is doing, at a glance: the dashboard, as tiles',
    needs: null,
    shows: everyone,
    tab: 4,
  },
  {
    id: 'pulls',
    label: 'Pull requests',
    short: 'PRs',
    path: '/pulls',
    zone: 'team',
    // Ship's old name too: search finds it by either.
    hint: "every open PR in the pipeline, as Ship's lanes had them: stuck, contributors', to decide",
    needs: 'prs',
    shows: any('dev', 'planner'),
    tab: 3,
    lens: true,
  },
  {
    id: 'people',
    label: 'People',
    path: '/people',
    zone: 'team',
    hint: "Work in progress: everyone's agents, worktrees, PRs and issues",
    needs: 'both',
    shows: any('dev', 'planner'),
    cards: ['work'],
    lens: true,
  },
  {
    // The PCs' Claude sessions over time (src/work/lanes.ts): the team's to the team (the owner's choice).
    id: 'agents',
    label: 'Agents',
    path: '/agents',
    zone: 'team',
    hint: "the team's PCs over a day or two weeks: Claude sessions working, waiting, idle; the PRs opened and merged",
    needs: null,
    shows: any('dev', 'maintainer', 'planner'),
    only: any('dev', 'maintainer', 'planner'),
  },
  {
    id: 'qa-team',
    label: 'QA',
    path: '/qa',
    zone: 'team',
    hint: "the issues given to a QA, each QA's done ones",
    needs: 'qa',
    shows: (r) => r.has('planner') && !r.has('qa'),
  },
  {
    // The QAs' Passes for a planner to close (#183, web/src/Closing.tsx).
    id: 'closing',
    label: 'To close',
    // web/src/route.ts CLOSING_PATH.
    path: '/plan/closing',
    zone: 'team',
    hint: 'the issues a QA passed, for a planner to close or send back',
    needs: null,
    shows: any('planner'),
    only: any('planner'),
  },
  {
    id: 'offers',
    label: 'Offers',
    // The planners' Contribute, under the Control room (web/src/route.ts OFFERS_PATH).
    path: '/plan/offers',
    zone: 'team',
    hint: 'the issues offered to contributors, and who took them',
    needs: null,
    shows: any('planner'),
    only: any('planner'),
  },
  {
    id: 'builds',
    label: 'Builds',
    path: '/builds',
    zone: 'team',
    hint: "Build health: main's CI, the nightly and the release; the merge queue",
    needs: null,
    shows: everyone,
    cards: ['builds', 'mergequeue'],
    lens: true,
  },
  {
    id: 'releases',
    label: 'Releases',
    path: '/releases',
    zone: 'team',
    hint: 'what each stable release brought: the PRs merged in it, when, who made and who merged each',
    // Every merged PR, whatever the reader's access (the owner's choice): everyone's.
    needs: null,
    shows: everyone,
  },
  {
    // In words a user reads (#146): everyone reads it; the planners and the community managers write it.
    id: 'showcase',
    label: 'Showcase',
    path: '/showcase',
    zone: 'team',
    hint: 'what is coming in the next release and what each one brought, in words a user reads; a changelog to copy',
    needs: null,
    shows: everyone,
    // Last: on a bar with room left, a community manager's, whose home it is.
    tab: 5,
  },
  {
    id: 'ideas',
    label: 'Ideas',
    path: '/ideas',
    zone: 'team',
    hint: 'feature ideas the team proposes and votes on; the approved ones become issues, followed to their merge',
    needs: null,
    // The team votes; a contributor still opens it from a link or search, read only.
    shows: any('dev', 'qa', 'community', 'planner'),
  },
  {
    id: 'board',
    label: 'Board',
    path: '/board',
    zone: 'project',
    hint: 'the project board, column by column',
    needs: 'issues',
    shows: everyone,
    tab: 2,
    cards: ['board'],
  },
  {
    id: 'epics',
    label: 'Epics and milestones',
    path: '/epics',
    zone: 'project',
    hint: 'the epics and the milestones, how far each is',
    needs: null,
    shows: everyone,
    cards: ['epics', 'milestones'],
  },
  {
    id: 'crashes',
    label: 'Crashes',
    path: '/crashes',
    zone: 'project',
    hint: 'crash reports, by crash, with their duplicates',
    needs: 'issues',
    shows: everyone,
    cards: ['crashes'],
  },
  {
    id: 'tasks',
    label: 'Tasks',
    path: '/tasks',
    zone: 'project',
    hint: "the Viewer's tasks in It's a Plan: what is left to do",
    needs: null,
    shows: everyone,
    cards: ['tasks'],
  },
  {
    // Not offered in the sidebar: search and a link open it.
    id: 'activity',
    label: 'Activity',
    path: '/activity',
    zone: 'team',
    hint: 'the latest merges, reviews and releases',
    needs: 'both',
    shows: () => false,
    cards: ['activity'],
  },
  // The Control room's steering page: at the sidebar's foot, not in its zones.
  {
    id: 'team-page',
    label: 'Team',
    path: '/plan/team',
    zone: 'team',
    hint: 'who signs in, the Team Focus and everyone’s assigned labels and epics (the priorities), who sees what (access)',
    needs: null,
    shows: () => false,
    // The planners' alone (the owner's decision).
    only: any('planner'),
  },
];

/** The pages of cards, by path: what the router shows at each. */
export const CARD_PAGES: Record<string, NavPage> = Object.fromEntries(
  NAV.filter((p) => p.cards).map((p) => [p.path, p]),
);

export const ZONES: { id: Zone; label: string }[] = [
  { id: 'me', label: 'Me' },
  { id: 'team', label: 'Team' },
  { id: 'project', label: 'Project' },
];

/**
 * The roles the pages are offered by: the hats the work engine gives
 * (src/access/access.ts workRoles), so the sidebar offers the pages of the
 * work Today holds. Any role but qa, contributor and planner is a dev's; a
 * planner by their role, or by `access` (what the server resolved).
 */
export function navRoles(roles: readonly string[], access: Pick<Access, 'from'> | null | undefined): Set<NavRole> {
  return new Set(workRoles(access?.from === 'planner' ? [...(roles ?? []), 'planner'] : roles));
}

/** What the reader's access leaves something in. */
export function seesOf(access: Access | null | undefined): Record<NonNullable<Needs>, boolean> {
  const prs = access?.prs.level !== 'none' || !!access?.prs.labels.length;
  const issues = access?.issues.level !== 'none' || !!access?.issues.labels.length;
  return { prs, issues, both: prs || issues, qa: access?.qa !== 'none' };
}

/** Whether the reader's access leaves the page anything to show. */
export function pageShows(p: NavPage, access: Access | null | undefined): boolean {
  return !p.needs || seesOf(access)[p.needs];
}

/** The sidebar: each zone with the pages it offers them, empty zones left out. */
export function navFor(roles: ReadonlySet<NavRole>, access: Access | null | undefined) {
  return ZONES.map((z) => ({
    ...z,
    pages: NAV.filter((p) => p.zone === z.id && p.shows(roles) && pageShows(p, access)),
  })).filter((z) => z.pages.length);
}

/** The phone's tab bar: their first three pages by `tab`, a home first. */
export function tabsFor(roles: ReadonlySet<NavRole>, access: Access | null | undefined): NavPage[] {
  return navFor(roles, access)
    .flatMap((z) => z.pages)
    .filter((p) => p.tab != null)
    .sort((a, b) => (a.tab ?? 0) - (b.tab ?? 0))
    .slice(0, 3);
}

/**
 * What search and the Start page offer: the sidebar's pages, then every page
 * their access leaves something in, unless it is some roles' alone (the
 * planners' Control room, Offers and Access; Priorities for a dev or a
 * planner); one entry per address.
 */
export function searchFor(roles: ReadonlySet<NavRole>, access: Access | null | undefined): NavPage[] {
  const offered = navFor(roles, access).flatMap((z) => z.pages);
  return [...offered, ...NAV.filter((p) => pageShows(p, access))].filter(
    (p, i, all) => all.findIndex((q) => q.path === p.path) === i && (!p.only || p.only(roles)),
  );
}

/** The entry of the current path, for the page's title and the sidebar's mark. */
export function navAt(path: string, offered: NavPage[]): NavPage | undefined {
  return offered.find((p) => p.path === path) ?? NAV.find((p) => p.path === path);
}

/** Each role's home; the planners' is the Control room. */
export const HOMES: Record<NavRole, string> = {
  dev: '/today',
  // A maintainer's moves are in Today, as a dev's work is.
  maintainer: '/today',
  qa: '/qa',
  // What is coming, in their words (#146).
  community: '/showcase',
  contributor: '/contribute',
  planner: '/plan',
};
export const HAT_NAME: Record<NavRole, string> = {
  dev: 'Dev',
  maintainer: 'Maintainer',
  qa: 'QA',
  community: 'Community',
  contributor: 'Contributor',
  planner: 'Planner',
};

/** Whether the reader's access leaves the page at `path` something: a home must, or it is an error page. */
const shows = (path: string, access: Access | null | undefined) =>
  NAV.filter((p) => p.path === path).some((p) => pageShows(p, access));

/**
 * Where `/` leads someone: a planner's home first; a contributor alone,
 * Contribute; a QA alone, the QA page; a community manager alone, theirs;
 * anyone else, Today. A home their
 * access empties (a QA whose rule shows no QA work) gives way to Pulse. A
 * Start page chosen in Settings comes before it (web/src/main.tsx).
 */
export function homeOf(roles: ReadonlySet<NavRole>, access?: Access | null): string {
  const home = roles.has('planner')
    ? HOMES.planner
    : roles.size === 1 && roles.has('contributor')
      ? HOMES.contributor
      : roles.size === 1 && roles.has('qa')
        ? HOMES.qa
        : roles.size === 1 && roles.has('community')
          ? HOMES.community
          : HOMES.dev;
  return shows(home, access) ? home : '/pulse';
}

/** Which of their roles the views show: one, or every one (the default). */
export type RoleView = NavRole | 'all';

/**
 * The role selector's roles: those whose home their access leaves something
 * in, their home's first, then dev, QA, community, contributor and planner; a planner's
 * contributor role is left out (Contribute is their Offers page). None with
 * fewer than two: one role has nothing to choose.
 */
export function hatsOf(roles: ReadonlySet<NavRole>, access?: Access | null): NavRole[] {
  const order: NavRole[] = ['dev', 'maintainer', 'qa', 'community', 'contributor', 'planner'];
  const home = homeOf(roles, access);
  const out = order.filter(
    (r) => roles.has(r) && !(r === 'contributor' && roles.has('planner')) && shows(HOMES[r], access),
  );
  out.sort((a, b) => Number(HOMES[b] === home) - Number(HOMES[a] === home));
  return out.length > 1 ? out : [];
}

/** The role picked, while it is still one the selector offers; else all of them. */
export function roleViewOf(picked: string | null | undefined, hats: readonly NavRole[]): RoleView {
  return hats.find((h) => h === picked) ?? 'all';
}

/**
 * The roles the sidebar, the tab bar, the homes and Pulse follow: the one
 * picked alone, as for someone holding only that role, or all of theirs.
 * What the server sends doesn't change: their access still decides it.
 */
export function viewRoles(roles: ReadonlySet<NavRole>, view: RoleView): ReadonlySet<NavRole> {
  // A maintainer is a dev who merges: their view keeps the dev's pages.
  return view === 'all' ? roles : view === 'maintainer' ? new Set(['dev', 'maintainer']) : new Set([view]);
}

/** Every role: a page none of them is offered in the sidebar is reached by a link or search only. */
const EVERY_ROLE: ReadonlySet<NavRole> = new Set(['dev', 'maintainer', 'qa', 'community', 'contributor', 'planner']);

/**
 * Where picking a role leads from `path`: a page of another role's (the
 * Control room and View as, QA, Offers, Access…) gives way to the role's
 * home; one the role has (the Board, Pull requests), or one that is
 * nobody's role in particular (a PR's, a person's, an epic's, Activity),
 * stays.
 */
export function viewPath(path: string, roles: ReadonlySet<NavRole>, access: Access | null | undefined): string {
  // View as belongs to the Control room; the Team page's tabs to the Team page.
  const at = path.startsWith('/plan/as/') ? '/plan' : path.startsWith('/plan/team/') ? '/plan/team' : path;
  const entries = NAV.filter((p) => p.path === at);
  if (!entries.length) return path;
  const offered = navFor(roles, access).flatMap((z) => z.pages);
  const keeps = (p: NavPage) =>
    offered.includes(p) ||
    // Out of every sidebar (Activity, the Team page): its `only` says whose it is.
    (!p.shows(EVERY_ROLE) && (!p.only || p.only(roles)) && pageShows(p, access));
  return entries.some(keeps) ? path : homeOf(roles, access);
}
