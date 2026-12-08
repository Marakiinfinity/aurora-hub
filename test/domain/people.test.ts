// Someone's nickname and custom role, as kept and refused (src/domain/people.ts).

import { describe, expect, it } from 'vitest';
import { BADGE_ICONS, cleanCustomRole, cleanNickname, iconMatches, nameTakenBy } from '../../src/domain/people.js';

describe('a nickname', () => {
  it('is kept with its spaces folded; empty clears it', () => {
    expect(cleanNickname('  Starling  ')).toBe('Starling');
    expect(cleanNickname('Big   Wolf')).toBe('Big Wolf');
    expect(cleanNickname('   ')).toBeNull();
    expect(cleanNickname(null)).toBeNull();
  });

  it('holds 32 characters at most, counted as people read them', () => {
    expect(cleanNickname('a'.repeat(32))).toBe('a'.repeat(32));
    expect(cleanNickname('a'.repeat(33))).toEqual({ error: 'nickname: 32 characters at most' });
    expect(cleanNickname('🐺'.repeat(32))).toBe('🐺'.repeat(32));
  });

  it('refuses what isn’t text, and hidden or control characters', () => {
    expect(cleanNickname(7)).toHaveProperty('error');
    expect(cleanNickname('Az​tral')).toHaveProperty('error');
    expect(cleanNickname('Az‮tral')).toHaveProperty('error');
    expect(cleanNickname('Az\ntral')).toHaveProperty('error');
  });

  it('may not pass for someone else: their login or nickname, case and spaces ignored', () => {
    const profiles = [{ login: 'carla', nickname: 'Big Boss', customRole: null }];
    expect(nameTakenBy('BOB', 'ann', ['ann', 'bob'], profiles)).toBe('bob');
    expect(nameTakenBy('bigboss', 'ann', ['ann'], profiles)).toBe('carla');
    expect(nameTakenBy('Starling', 'ann', ['ann', 'bob'], profiles)).toBeNull();
    // A leading "@" doesn't make it another name: the page writes logins "@login".
    expect(nameTakenBy('@Bob', 'ann', ['ann', 'bob'], profiles)).toBe('bob');
    expect(nameTakenBy('@ big boss', 'ann', ['ann'], profiles)).toBe('carla');
    // Their own login or nickname is theirs to take.
    expect(nameTakenBy('ANN', 'Ann', ['ann'], profiles)).toBeNull();
    expect(nameTakenBy('Big Boss', 'carla', ['carla'], profiles)).toBeNull();
  });
});

describe('a custom role', () => {
  it('is its words, folded, and one of the picker’s icons', () => {
    expect(cleanCustomRole({ text: ' Project  Manager ', icon: 'briefcase' })).toEqual({
      text: 'Project Manager',
      icon: 'briefcase',
    });
    expect(cleanCustomRole({ text: 'Founder', icon: 'not-an-icon' })).toHaveProperty('error');
    expect(cleanCustomRole({ text: 'x'.repeat(25), icon: 'crown' })).toEqual({
      error: 'customRole: 24 characters at most',
    });
    expect(cleanCustomRole({ text: 'Fo​under', icon: 'crown' })).toHaveProperty('error');
    expect(cleanCustomRole({ text: '  ', icon: 'crown' })).toBeNull();
    expect(cleanCustomRole(null)).toBeNull();
    expect(cleanCustomRole('Founder')).toHaveProperty('error');
  });

  it('picks among 210 icons, each once', () => {
    expect(BADGE_ICONS).toHaveLength(210);
    expect(new Set(BADGE_ICONS.map((i) => i.id)).size).toBe(210);
    expect(BADGE_ICONS.every((i) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(i.id))).toBe(true);
  });

  it('finds its icons by their name or their words, every word', () => {
    const found = (q: string) => BADGE_ICONS.filter((i) => iconMatches(i, q)).map((i) => i.id);
    expect(found('')).toHaveLength(210);
    expect(found('Release')).toContain('rocket');
    expect(found('crown')).toEqual(['crown']);
    expect(found('founder')).toContain('crown');
    expect(found('rocket nope')).toEqual([]);
  });
});
