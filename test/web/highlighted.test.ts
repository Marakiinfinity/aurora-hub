import { describe, expect, it } from 'vitest';
import { startingAudience, viewedFirst } from '../../web/src/highlighted.js';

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
