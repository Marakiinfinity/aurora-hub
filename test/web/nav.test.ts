// The pages each role is offered (web/src/nav.ts), as the plan's table has
// them, and the server serving every one of them.

import { describe, expect, it } from 'vitest';
import { EVERYTHING } from '../../src/access/access.js';
import { APP_PAGES } from '../../src/auth/routes.js';
import { homeOf, NAV, navFor, navRoles, searchFor, switcherOf, tabsFor } from '../../web/src/nav.js';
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
      Me: ['Today', 'My machines'],
      Team: ['Pulse', 'Pull requests', 'People', 'Builds', 'Releases'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a QA alone: their QA page as home, no Today nor PRs (nor Releases), Pulse and the project', () => {
    expect(sidebar(['qa'], qaRule)).toEqual({
      Me: ['Test bench'],
      Team: ['Pulse', 'Builds'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a QA who is also a dev: Today and the QA page both', () => {
    expect(sidebar(['dev', 'qa'], all).Me).toEqual(['Today', 'Test bench', 'My machines']);
  });

  it('a contributor alone: Contribute, Pulse, Builds, Releases and the project', () => {
    expect(sidebar(['contributor'], all)).toEqual({
      Me: ['Contribute', 'My machines'],
      Team: ['Pulse', 'Builds', 'Releases'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a planner: the Control room and Today, and QA and Offers under Team', () => {
    expect(sidebar([], planner)).toEqual({
      Me: ['Control room', 'Today'],
      Team: ['Pulse', 'Pull requests', 'People', 'QA', 'Offers', 'Builds', 'Releases'],
      Project: ['Board', 'Epics and milestones', 'Crashes', 'Tasks'],
    });
  });

  it('a planner on the QA team keeps QA under Me, not twice', () => {
    const s = sidebar(['qa'], planner);
    expect(s.Me).toEqual(['Control room', 'Today', 'Test bench']);
    expect(s.Team).not.toContain('QA');
  });

  it("any other role is a dev's, as the work engine has it: a QA maintainer gets a dev's pages too", () => {
    const s = sidebar(['qa', 'maintainer'], all);
    expect(s.Me).toEqual(['Today', 'Test bench', 'My machines']);
    expect(s.Project).toEqual(['Board', 'Epics and milestones', 'Crashes', 'Tasks']);
    // A contributor on a team of their own: a dev with Contribute besides.
    expect(sidebar(['contributor', 'frontend'], all).Me).toEqual(['Today', 'Contribute', 'My machines']);
  });

  it("anyone with no known role is offered a dev's pages, as before roles", () => {
    expect(sidebar(['release-manager'], all)).toEqual(sidebar(['dev'], all));
  });

  it('a page their access empties is left out', () => {
    // No PR and no issue: Pull requests, People, Releases, the board and crashes go.
    expect(sidebar(['dev'], none)).toEqual({
      Me: ['Today', 'My machines'],
      Team: ['Pulse', 'Builds'],
      Project: ['Epics and milestones', 'Tasks'],
    });
  });

  it('the phone tab bar: their home first, then two pages', () => {
    const tabs = (roles: string[], access: Access) => tabsFor(navRoles(roles, access), access).map((p) => p.label);
    expect(tabs(['dev'], all)).toEqual(['Today', 'Board', 'Pull requests']);
    expect(tabs(['qa'], qaRule)).toEqual(['Test bench', 'Board', 'Pulse']);
    expect(tabs(['contributor'], all)).toEqual(['Contribute', 'Board', 'Pulse']);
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

describe('the role switcher', () => {
  const switcher = (roles: string[], access: Access = all) => switcherOf(navRoles(roles, access), access);

  it('a home per role held, shown only with two or more', () => {
    expect(switcher(['dev'])).toEqual([]);
    expect(switcher(['dev', 'qa'])).toEqual([
      { label: 'Dev', path: '/today' },
      { label: 'QA', path: '/qa' },
    ]);
    expect(switcher(['qa', 'contributor'])).toEqual([
      { label: 'QA', path: '/qa' },
      { label: 'Contributor', path: '/contribute' },
    ]);
  });

  it('a dev planner switches between the Control room and Today, their home first', () => {
    expect(switcher(['dev'], planner)).toEqual([
      { label: 'Planner', path: '/plan' },
      { label: 'Dev', path: '/today' },
    ]);
    expect(switcher(['qa'], planner)).toEqual([
      { label: 'Planner', path: '/plan' },
      { label: 'QA', path: '/qa' },
    ]);
  });

  it('a QA maintainer, a dev too, switches between Today and the bench', () => {
    expect(switcher(['qa', 'maintainer'])).toEqual([
      { label: 'Dev', path: '/today' },
      { label: 'QA', path: '/qa' },
    ]);
  });

  it("leaves out a home their access empties, and a planner's contributor home (their Offers page)", () => {
    const noQa: Access = { ...all, qa: 'none' };
    expect(switcher(['dev', 'qa'], noQa)).toEqual([]);
    expect(switcher(['contributor'], planner)).toEqual([]);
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

  it("offer the planners' Control room, Offers and Access to the planners alone", () => {
    const pm = paths([], planner);
    expect(pm).toEqual(expect.arrayContaining(['/plan', '/plan/offers', '/plan/access', '/plan/priorities']));
    // Their Contribute is their Offers: once.
    expect(pm).not.toContain('/contribute');
    for (const roles of [['dev'], ['contributor'], ['qa']]) {
      const p = paths(roles);
      expect(p).not.toContain('/plan');
      expect(p).not.toContain('/plan/offers');
      expect(p).not.toContain('/plan/access');
    }
  });

  it('offer Priorities to the planners alone', () => {
    expect(paths([], planner)).toContain('/plan/priorities');
    expect(paths(['dev'])).not.toContain('/plan/priorities');
    expect(paths(['contributor'])).not.toContain('/plan/priorities');
    expect(paths(['qa'], qaRule)).not.toContain('/plan/priorities');
  });
});
