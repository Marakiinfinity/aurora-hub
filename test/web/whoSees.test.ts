import { describe, expect, it } from 'vitest';
import type { HighlightPeopleAnswer } from '../../src/http/priorities.js';
import { ordinal, queueWords, whoSees } from '../../web/src/whoSees.js';

type Person = HighlightPeopleAnswer['people'][number];
const person = (login: string, o: Partial<Person> = {}): Person => ({
  login,
  roles: ['dev'],
  sees: true,
  queue: null,
  area: null,
  ...o,
});
const at = (place: number, top: boolean, highlighted = false) => ({
  stage: top ? ('next' as const) : ('flight' as const),
  place,
  of: 16,
  top,
  highlighted,
  reason: 'todo' as const,
});

describe('whoSees', () => {
  it('splits the people in a queue by the card, each line by place', () => {
    const lines = whoSees(
      {
        people: [
          person('gaalrauch', { queue: at(14, false) }),
          person('circuskid', { queue: at(2, true, true) }),
          person('memekiller', { queue: at(11, false, true) }),
          person('rohacan', { queue: at(1, true) }),
        ],
        author: null,
        priority: null,
      },
      null,
    );
    expect(lines.top).toEqual([
      { login: 'rohacan', place: 1, highlighted: false, reason: 'todo' },
      { login: 'circuskid', place: 2, highlighted: true, reason: 'todo' },
    ]);
    expect(lines.further.map((p) => p.login)).toEqual(['memekiller', 'gaalrauch']);
  });

  it('gives the author a line of their own, and no other', () => {
    const lines = whoSees(
      {
        people: [person('DJQuadRocks', { queue: at(3, true) }), person('circuskid', { queue: at(2, true) })],
        author: { login: 'djquadrocks', reason: 'in-review' },
        priority: null,
      },
      null,
    );
    expect(lines.author).toEqual({ login: 'djquadrocks', reason: 'in-review' });
    expect(lines.top.map((p) => p.login)).toEqual(['circuskid']);
  });

  it('lists who could come across it through their Areas, not those with it in their queue', () => {
    const lines = whoSees(
      {
        people: [
          person('Odessa', { area: 'world' }),
          person('anna', { area: 'world' }),
          person('nobody'),
          person('circuskid', { queue: at(2, true), area: null }),
        ],
        author: null,
        priority: 'High',
      },
      null,
    );
    expect(lines.canSee).toEqual([
      { login: 'anna', area: 'world' },
      { login: 'Odessa', area: 'world' },
    ]);
  });

  it('leaves out the planner reading it, whatever the case, but not from the Author line', () => {
    const answer = {
      people: [
        person('PM', { queue: at(1, true) }),
        person('circuskid', { queue: at(2, true) }),
        person('pm2', { area: 'world' }),
      ],
      author: { login: 'pm', reason: 'in-review' as const },
      priority: null,
    };
    const lines = whoSees(answer, 'pm');
    expect(lines.top.map((p) => p.login)).toEqual(['circuskid']);
    expect(lines.author?.login).toBe('pm');
    expect(whoSees({ ...answer, author: null, people: [person('pm', { area: 'world' })] }, 'Pm').canSee).toEqual([]);
  });
});

describe('ordinal', () => {
  it('reads as English places', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });
});

describe('queueWords', () => {
  it('says where it stands, or that they only see it', () => {
    expect(queueWords({ ...at(14, false), stage: 'next' })).toBe('In their queue · Up next, 14th of 16');
    expect(queueWords(null)).toBe('Can see it · not in their queue');
  });
});
