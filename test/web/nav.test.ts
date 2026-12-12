// The pages each role is offered (web/src/nav.ts), as the plan's table has
// them, and the server serving every one of them.

import { describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { APP_PAGES } from '../../src/auth/routes.js';
import {
  hatsOf,
  homeOf,
  NAV,
  navFor,
  navRoles,
  roleViewOf,
  searchFor,
  tabsFor,
  viewPath,
  viewRoles,
} from '../../web/src/nav.js';
import { startOf } from '../../web/src/startPage.js';
import type { Access } from '../../web/src/types.js';

const all: Access = { ...EVERYTHING, login: 'someone', from: 'roles' };
const planner: Access = { ...all, from: 'planner' };
/** A QA's usual rule: their QA work and crash reports, no PRs. */
const qaRule: Access = {
  login: 'qa-ann',
  from: 'roles',
  prs: { level: 'none', labels: [] },
  issues: { level: 'none', labels: ['crash-triaged'] },
  qa: 'mine',
};
const none: Access = {
  login: 'visitor',
  from: 'roles',
  prs: { level: 'none', labels: [] },
  issues: { level: 'none', labels: [] },
  qa: 'none',
};

/** Each zone and its labels. */
const sidebar = (roles: string[], access: Access) =>
  Object.fromEntries(navFor(navRoles(roles, access), access).map((z) => [z.label, z.pages.map((p) => p.label)]));

describe('the pages each role is offered', () => {
  it('a dev: Today, the team pages and the project', () => {
    expect(sidebar(['dev'], all)).toEqual({
      Me: ['Today', 'Reviews', 'My PRs', 'My machines'],
      Team: ['Pulse', 'Pull requests', 'People', 'Agents', 'Builds', 'Releases', 'Showcase', 'Ideas'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a QA alone: their QA page as home, no Today nor PRs, Pulse, Releases and the project', () => {
    expect(sidebar(['qa'], qaRule)).toEqual({
      Me: ['Test bench'],
      Team: ['Pulse', 'Builds', 'Releases', 'Showcase', 'Ideas'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a QA who is also a dev: Today and the QA page both', () => {
    expect(sidebar(['dev', 'qa'], all).Me).toEqual(['Today', 'Reviews', 'My PRs', 'Test bench', 'My machines']);
  });

  it('a contributor alone: Contribute, Pulse, Builds, Releases and the project (Ideas only from a link)', () => {
    expect(sidebar(['contributor'], all)).toEqual({
      Me: ['Contribute', 'My machines', 'My agents'],
      Team: ['Pulse', 'Builds', 'Releases', 'Showcase'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a community manager alone: the Showcase, Ideas and the project, no Today nor Reviews', () => {
    expect(sidebar(['community'], all)).toEqual({
      Team: ['Pulse', 'Builds', 'Releases', 'Showcase', 'Ideas'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a planner: the Control room and Today, and QA, To close and Offers under Team', () => {
    expect(sidebar([], planner)).toEqual({
      Me: ['Control room', 'Today'],
      Team: [
        'Pulse',
        'Pull requests',
        'People',
        'Agents',
        'QA',
        'To close',
        'Offers',
        'Builds',
        'Releases',
        'Showcase',
        'Ideas',
      ],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a planner on the QA team keeps QA under Me, not twice', () => {
    const s = sidebar(['qa'], planner);
    expect(s.Me).toEqual(['Control room', 'Today', 'Test bench']);
    expect(s.Team).not.toContain('QA');
  });

  it("a maintainer is a dev, as the work engine has it: a QA maintainer gets a dev's pages too", () => {
    const s = sidebar(['qa', 'maintainer'], all);
    expect(s.Me).toEqual(['Today', 'Reviews', 'My PRs', 'Test bench', 'My machines']);
    expect(s.Project).toEqual(['Board', 'Epics and milestones', 'Crashes', 'Tasks']);
    // A contributor who is a dev too: Contribute besides.
    expect(sidebar(['contributor', 'dev'], all).Me).toEqual([
      'Today',
      'Reviews',
      'My PRs',
      'Contribute',
      'My machines',
    ]);
  });

  it("anyone with no known role is offered a dev's pages, as before roles", () => {
    expect(sidebar(['release-manager'], all)).toEqual(sidebar(['dev'], all));
  });

  it('a page their access empties is left out', () => {
    // No PR and no issue: Pull requests, People, the board and crashes go; Ideas and Releases are everyone's.
    expect(sidebar(['dev'], none)).toEqual({
      Me: ['Today', 'My machines'],
      Team: ['Pulse', 'Agents', 'Builds', 'Releases', 'Showcase', 'Ideas'],
      Project: ['Epics and milestones', 'Tasks'],
    });
  });

  it('the phone tab bar: their home first, then two pages', () => {
    const tabs = (roles: string[], access: Access) => tabsFor(navRoles(roles, access), access).map((p) => p.label);
    expect(tabs(['dev'], all)).toEqual(['Today', 'Board', 'Pull requests']);
    expect(tabs(['qa'], qaRule)).toEqual(['Test bench', 'Board', 'Pulse']);
    expect(tabs(['contributor'], all)).toEqual(['Contribute', 'Board', 'Pulse']);
    expect(tabs(['community'], all)).toEqual(['Board', 'Pulse', 'Showcase']);
  });
});

describe('every page has an address', () => {
  it('each entry has a unique id', () => {
    expect(new Set(NAV.map((p) => p.id)).size).toBe(NAV.length);
  });

  it('the server serves each page at its path', () => {
    for (const p of NAV) expect(APP_PAGES, p.path).toContain(p.path);
  });
});

describe('each role has a home', () => {
  const home = (roles: string[], access: Access = all) => homeOf(navRoles(roles, access), access);

  it('a contributor alone: Contribute; a QA alone: the QA page; a dev: Today', () => {
    expect(home(['contributor'])).toBe('/contribute');
    expect(home(['qa'], qaRule)).toBe('/qa');
    expect(home(['dev'])).toBe('/today');
  });

  it('a community manager alone: the Showcase (#146)', () => {
    expect(home(['community'])).toBe('/showcase');
    expect(home(['dev', 'community'])).toBe('/today');
  });

  it('a planner: the Control room, whatever else they are', () => {
    expect(home([], planner)).toBe('/plan');
    expect(home(['qa'], planner)).toBe('/plan');
    expect(home(['contributor'], planner)).toBe('/plan');
  });

  it('several roles but no planner: Today', () => {
    expect(home(['qa', 'contributor'])).toBe('/today');
    expect(home(['dev', 'qa'])).toBe('/today');
  });
});

describe('the role selector', () => {
  const hats = (roles: string[], access: Access = all) => hatsOf(navRoles(roles, access), access);

  it('a role per role held, offered only with two or more', () => {
    expect(hats(['dev'])).toEqual([]);
    expect(hats(['dev', 'qa'])).toEqual(['dev', 'qa']);
    expect(hats(['qa', 'contributor'])).toEqual(['qa', 'contributor']);
    expect(hats(['dev', 'community'])).toEqual(['dev', 'community']);
  });

  it('a planner who is a dev or a QA too: Planner first, their home', () => {
    expect(hats(['dev'], planner)).toEqual(['planner', 'dev']);
    expect(hats(['qa'], planner)).toEqual(['planner', 'qa']);
    expect(hats(['dev', 'qa'], planner)).toEqual(['planner', 'dev', 'qa']);
  });

  it('a QA maintainer, a dev too, picks between Dev, Maintainer and QA', () => {
    expect(hats(['qa', 'maintainer'])).toEqual(['dev', 'maintainer', 'qa']);
  });

  it('a maintainer picks between Dev and Maintainer, whose view keeps the dev pages', () => {
    expect(hats(['dev', 'maintainer'])).toEqual(['dev', 'maintainer']);
    expect(hats(['dev'])).toEqual([]);
    expect([...viewRoles(new Set(['dev', 'maintainer', 'qa']), 'maintainer')]).toEqual(['dev', 'maintainer']);
  });

  it("leaves out a role whose home their access empties, and a planner's contributor role (their Offers page)", () => {
    const noQa: Access = { ...all, qa: 'none' };
    expect(hats(['dev', 'qa'], noQa)).toEqual([]);
    expect(hats(['contributor'], planner)).toEqual([]);
  });

  it('keeps the role picked while it is still offered, else shows them all', () => {
    expect(roleViewOf('dev', ['planner', 'dev'])).toBe('dev');
    expect(roleViewOf(null, ['planner', 'dev'])).toBe('all');
    // Taken off the QA team since: everything again, not an empty sidebar.
    expect(roleViewOf('qa', ['planner', 'dev'])).toBe('all');
    expect(roleViewOf('planner', [])).toBe('all');
  });

  /** The sidebar with one role picked. */
  const picked = (roles: string[], access: Access, view: Parameters<typeof viewRoles>[1]) =>
    Object.fromEntries(
      navFor(viewRoles(navRoles(roles, access), view), access).map((z) => [z.label, z.pages.map((p) => p.label)]),
    );

  it("a dev planner's Planner view: the planner's pages, no My machines", () => {
    expect(picked(['dev'], planner, 'planner')).toEqual({
      Me: ['Control room', 'Today'],
      Team: [
        'Pulse',
        'Pull requests',
        'People',
        'Agents',
        'QA',
        'To close',
        'Offers',
        'Builds',
        'Releases',
        'Showcase',
        'Ideas',
      ],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it("a dev planner's Dev view: a dev's pages, no Control room, QA, To close nor Offers", () => {
    expect(picked(['dev'], planner, 'dev')).toEqual({
      Me: ['Today', 'Reviews', 'My PRs', 'My machines'],
      Team: ['Pulse', 'Pull requests', 'People', 'Agents', 'Builds', 'Releases', 'Showcase', 'Ideas'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it("a planner QA's QA view: the bench, no Today", () => {
    expect(picked(['qa'], planner, 'qa').Me).toEqual(['Test bench']);
  });

  it('All: every role’s pages together, as before', () => {
    expect(picked(['dev', 'qa'], planner, 'all')).toEqual(sidebar(['dev', 'qa'], planner));
  });

  it("picking a role keeps a page that role has or that is nobody's role in particular, else leads to its home", () => {
    const roles = navRoles(['dev'], planner);
    const dev = viewRoles(roles, 'dev');
    expect(viewPath('/board', dev, planner)).toBe('/board');
    expect(viewPath('/today', dev, planner)).toBe('/today');
    expect(viewPath('/plan', dev, planner)).toBe('/today');
    expect(viewPath('/plan/offers', dev, planner)).toBe('/today');
    expect(viewPath('/machines', viewRoles(roles, 'planner'), planner)).toBe('/plan');
    // The planners' pages out of the sidebar, and View as, which belongs to the Control room.
    expect(viewPath('/plan/team', dev, planner)).toBe('/today');
    expect(viewPath('/plan/team/access', dev, planner)).toBe('/today');
    expect(viewPath('/plan/as/someone', dev, planner)).toBe('/today');
    expect(viewPath('/plan/team/access', viewRoles(roles, 'planner'), planner)).toBe('/plan/team/access');
    // Nobody's role in particular: a PR's, an issue's, a person's, an epic's page, Activity. They stay.
    for (const path of ['/pr/12', '/issue/7', '/person/someone', '/epic/3', '/milestone/2', '/activity'])
      expect(viewPath(path, viewRoles(roles, 'planner'), planner)).toBe(path);
  });
});

describe('a home their access empties', () => {
  it('gives way to Pulse: a QA alone whose rule shows no QA work', () => {
    const noQa: Access = { ...qaRule, qa: 'none' };
    expect(homeOf(navRoles(['qa'], noQa), noQa)).toBe('/pulse');
    expect(homeOf(navRoles(['qa'], qaRule), qaRule)).toBe('/qa');
  });
});

describe('the Start page', () => {
  const pages = [{ path: '/today' }, { path: '/pulls' }];
  it('leads `/` to the page chosen while it is offered, else to the home', () => {
    expect(startOf('/pulls', pages, '/today')).toBe('/pulls');
    expect(startOf(null, pages, '/qa')).toBe('/qa');
    // No longer theirs to see, or `/` itself: the home.
    expect(startOf('/board', pages, '/today')).toBe('/today');
    expect(startOf('/', [...pages, { path: '/' }], '/today')).toBe('/today');
  });
});

describe('search and the Start page', () => {
  const paths = (roles: string[], access: Access = all) =>
    searchFor(navRoles(roles, access), access).map((p) => p.path);

  it("offer the planners' Control room, Offers and the Team page to the planners alone", () => {
    const pm = paths([], planner);
    expect(pm).toEqual(expect.arrayContaining(['/plan', '/plan/offers', '/plan/team']));
    // Their Contribute is their Offers: once.
    expect(pm).not.toContain('/contribute');
    for (const roles of [['dev'], ['contributor'], ['qa']]) {
      const p = paths(roles);
      expect(p).not.toContain('/plan');
      expect(p).not.toContain('/plan/offers');
      expect(p).not.toContain('/plan/team');
    }
    expect(paths(['qa'], qaRule)).not.toContain('/plan/team');
  });
});

describe('the Team page', () => {
  it('is served at each tab, and at the old Access and Priorities addresses the web app sends on to it', () => {
    for (const path of ['/plan/team', '/plan/team/access', '/plan/team/sources', '/plan/team/history'])
      expect(APP_PAGES).toContain(path);
    expect(APP_PAGES).toEqual(expect.arrayContaining(['/plan/access', '/plan/priorities']));
  });
});
