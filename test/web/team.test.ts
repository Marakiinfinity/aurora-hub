// The Team page's pure parts: the roster's groups, search and wolf
// (web/src/roster.ts), and the Highlighted list's tabs and days
// (web/src/highlighted.ts).

import { describe, expect, it } from 'vitest';
import { byDay, dayGroup, forWhom, inTab } from '../../web/src/highlighted.js';
import { byRank, grouped, groupOf, matches, wolf } from '../../web/src/roster.js';

describe('the roster', () => {
  it('puts someone in the group of their highest role', () => {
    expect(groupOf(['dev', 'planner'])).toBe('planner');
    expect(groupOf(['qa', 'maintainer'])).toBe('maintainer');
    expect(groupOf(['contributor', 'qa'])).toBe('qa');
    expect(groupOf(['contributor'])).toBe('contributor');
    expect(groupOf([])).toBe('none');
  });

  it('reads the roles highest first, unknown ones last', () => {
    expect(byRank(['dev', 'planner', 'reviewer', 'qa'])).toEqual(['planner', 'dev', 'qa', 'reviewer']);
  });

  it('gives the wolf to devs, maintainers and planners only', () => {
    expect(wolf(['dev'])).toBe(true);
    expect(wolf(['maintainer'])).toBe(true);
    expect(wolf(['planner'])).toBe(true);
    expect(wolf(['qa', 'contributor'])).toBe(false);
    expect(wolf([])).toBe(false);
  });

  it('groups in role order, keeping the order given and leaving empty groups out', () => {
    const people = [
      { login: 'ann', roles: ['qa'] },
      { login: 'bob', roles: ['dev'] },
      { login: 'cat', roles: ['planner', 'dev'] },
      { login: 'dan', roles: ['dev'] },
    ];
    expect(grouped(people).map((g) => [g.name, g.people.map((p) => p.login)])).toEqual([
      ['Planners', ['cat']],
      ['Devs', ['bob', 'dan']],
      ['QA', ['ann']],
    ]);
  });

  it('finds any part of a login, case and a leading @ ignored', () => {
    expect(matches('MemeKitten', 'kit')).toBe(true);
    expect(matches('memekitten', '@MEME')).toBe(true);
    expect(matches('memekitten', '  ')).toBe(true);
    expect(matches('memekitten', 'panda')).toBe(false);
    // Their Hub nickname too.
    expect(matches('memekitten', 'kitty', 'Meme Kitty')).toBe(true);
    expect(matches('memekitten', 'panda', 'Meme Kitty')).toBe(false);
  });
});

describe('the Highlighted list', () => {
  const h = (setAt: string, ...people: string[]) => ({ for: people, setAt });

  it('says whom each is for from the reader’s side', () => {
    expect(forWhom(h('2026-12-08T10:00:00Z'), 'ann')).toBe('everyone');
    expect(forWhom(h('2026-12-08T10:00:00Z', 'bob', 'Ann'), 'ann')).toBe('you');
    expect(forWhom(h('2026-12-08T10:00:00Z', 'bob'), 'ann')).toBe('others');
  });

  it('filters by tab, All keeping every one', () => {
    const list = [h('2026-12-08T10:00:00Z'), h('2026-12-08T09:00:00Z', 'ann'), h('2026-12-08T08:00:00Z', 'bob')];
    expect(inTab(list, 'all', 'ann')).toHaveLength(3);
    expect(inTab(list, 'you', 'ann')).toEqual([list[1]]);
    expect(inTab(list, 'everyone', 'ann')).toEqual([list[0]]);
    expect(inTab(list, 'others', 'ann')).toEqual([list[2]]);
  });

  it('groups by local day, newest first, empty groups left out', () => {
    const now = new Date(2026, 11, 8, 15, 0);
    const at = (d: number, hour: number) => new Date(2026, 11, d, hour).toISOString();
    expect(dayGroup(at(8, 1), now)).toBe('Today');
    expect(dayGroup(at(7, 23), now)).toBe('Yesterday');
    expect(dayGroup(at(2, 12), now)).toBe('Earlier This Week');
    expect(dayGroup(at(1, 12), now)).toBe('Older');
    const days = byDay([h(at(8, 1)), h(at(7, 9)), h(at(8, 9)), h(at(3, 9))], now);
    expect(days.map((g) => [g.name, g.items.map((i) => new Date(i.setAt).getHours())])).toEqual([
      ['Today', [9, 1]],
      ['Yesterday', [9]],
      ['Earlier This Week', [9]],
    ]);
  });
});
