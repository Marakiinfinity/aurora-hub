// How "Your epics" sorts its rows into sections (web/src/epicGroups.ts): one
// per prefix two or more epics share, most to take first, then the other
// epics; a family never shows twice, and a card without one has no heading.

import { describe, expect, it } from 'vitest';
import { sectionsOf, splitTitle } from '../../web/src/epicGroups.js';

type E = { title: string; toTake: number };
const shape = (epics: [string, number][]) =>
  sectionsOf(epics.map(([title, toTake]): E => ({ title, toTake }))).map((s) => [
    s.group,
    s.toTake,
    s.items.map((i) => i.name),
  ]);

describe('the sections of Your epics', () => {
  it('splits a title at its first ": " only', () => {
    expect(splitTitle('1.0 Crashes: Startup: GPUs')).toEqual({ group: '1.0 Crashes', name: 'Startup: GPUs' });
    expect(splitTitle('1.0 Inventory')).toEqual({ group: null, name: '1.0 Inventory' });
    expect(splitTitle(': no prefix')).toEqual({ group: null, name: ': no prefix' });
  });

  it('gives a family one section, even with another epic between its members', () => {
    // As the server sends them, most to take first.
    expect(
      shape([
        ['1.0 Crashes: Viewer bugs with a known stack', 56],
        ['1.0 Navigation & Camera', 20],
        ['1.0 Crashes: Startup and integrated GPUs', 19],
        ['1.0 Crashes: Viewer bugs with a known stack 2', 19],
        ['1.0 Inventory', 11],
      ]),
    ).toEqual([
      [
        '1.0 Crashes',
        94,
        ['Viewer bugs with a known stack', 'Startup and integrated GPUs', 'Viewer bugs with a known stack 2'],
      ],
      [null, 31, ['1.0 Navigation & Camera', '1.0 Inventory']],
    ]);
  });

  it('puts the other epics last, even with more to take than a family', () => {
    expect(
      shape([
        ['Weather', 40],
        ['Avatar: Attachments', 5],
        ['Avatar: Body physics', 4],
        ['Login', 3],
      ]),
    ).toEqual([
      ['Avatar', 9, ['Attachments', 'Body physics']],
      [null, 43, ['Weather', 'Login']],
    ]);
  });

  it('orders families by what they have left together, keeping the order they came in when equal', () => {
    expect(
      shape([
        ['A: one', 6],
        ['D: one', 7],
        ['B: one', 5],
        ['C: one', 5],
        ['B: two', 4],
        ['A: two', 3],
        ['C: two', 4],
        ['D: two', 6],
      ]),
    ).toEqual([
      ['D', 13, ['one', 'two']],
      ['A', 9, ['one', 'two']],
      ['B', 9, ['one', 'two']],
      ['C', 9, ['one', 'two']],
    ]);
  });

  it('shows a prefix only one epic has in its full title, among the other epics', () => {
    expect(
      shape([
        ['A: one', 9],
        ['C: alone', 6],
        ['A: two', 1],
      ]),
    ).toEqual([
      ['A', 10, ['one', 'two']],
      [null, 6, ['C: alone']],
    ]);
  });

  it('makes one section with no family when no prefix is shared', () => {
    expect(
      shape([
        ['Weather', 2],
        ['Login', 1],
      ]),
    ).toEqual([[null, 3, ['Weather', 'Login']]]);
    expect(sectionsOf([])).toEqual([]);
  });
});
