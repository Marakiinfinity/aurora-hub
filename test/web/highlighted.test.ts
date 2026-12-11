import { describe, expect, it } from 'vitest';
import { startingAudience, suggested, viewedFirst, withoutPerson } from '../../web/src/highlighted.js';

describe('startingAudience', () => {
  it('starts a new highlight on everyone from the planner’s own pages', () => {
    expect(startingAudience(undefined, null)).toEqual([]);
  });

  it('starts a new highlight on the person viewed as, in lower case', () => {
    expect(startingAudience(undefined, 'Memekiller')).toEqual(['memekiller']);
  });

  it('keeps an existing highlight’s people, under View as or not', () => {
    expect(startingAudience({ for: [] }, 'memekiller')).toEqual([]);
    expect(startingAudience({ for: ['alice', 'bob'] }, 'memekiller')).toEqual(['alice', 'bob']);
    expect(startingAudience({ for: ['alice'] }, null)).toEqual(['alice']);
  });
});

describe('viewedFirst', () => {
  const people = [{ login: 'alice' }, { login: 'Bob' }, { login: 'carol' }];
  const logins = (list: { login: string }[]) => list.map((p) => p.login);

  it('leaves the order alone on the planner’s own pages', () => {
    expect(logins(viewedFirst(people, null))).toEqual(['alice', 'Bob', 'carol']);
  });

  it('puts the person viewed as first, whatever the case, the others in their order', () => {
    expect(logins(viewedFirst(people, 'bob'))).toEqual(['Bob', 'alice', 'carol']);
    expect(logins(viewedFirst(people, 'carol'))).toEqual(['carol', 'alice', 'Bob']);
  });

  it('changes nothing when they are first already or not in the list', () => {
    expect(logins(viewedFirst(people, 'alice'))).toEqual(['alice', 'Bob', 'carol']);
    expect(logins(viewedFirst(people, 'dave'))).toEqual(['alice', 'Bob', 'carol']);
  });
});

describe('withoutPerson', () => {
  it('keeps the others, whatever the case', () => {
    expect(withoutPerson(['alice', 'bob'], 'Bob')).toEqual(['alice']);
  });

  it('never turns the last person into everyone: the editor opens instead', () => {
    expect(withoutPerson(['alice'], 'alice')).toBe('edit');
  });
});

describe('suggested', () => {
  const people = [
    { login: 'alice', sees: true },
    { login: 'Bob', sees: true },
    { login: 'carol', sees: false },
    { login: 'dave', sees: true },
  ];
  const names: Record<string, string> = { dave: 'Gaalrauch' };
  const nameOf = (l: string) => names[l] ?? l;
  const logins = (list: { login: string }[]) => list.map((p) => p.login);

  it('offers only who can see it and isn’t picked yet', () => {
    expect(logins(suggested(people, ['alice'], '', nameOf, null))).toEqual(['Bob', 'dave']);
  });

  it('finds a person by login or by Hub name', () => {
    expect(logins(suggested(people, [], 'bo', nameOf, null))).toEqual(['Bob']);
    expect(logins(suggested(people, [], 'gaal', nameOf, null))).toEqual(['dave']);
  });

  it('never offers someone who can’t see it, even typed in full', () => {
    expect(suggested(people, [], 'carol', nameOf, null)).toEqual([]);
  });

  it('puts the person viewed as first', () => {
    expect(logins(suggested(people, [], '', nameOf, 'dave'))).toEqual(['dave', 'alice', 'Bob']);
  });
});
