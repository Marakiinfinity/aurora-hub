import { describe, expect, it } from 'vitest';
import { parseSearch } from '../../src/domain/search-query.js';

const f = (q: string) => parseSearch(q, 'Alice');

describe('the search query', () => {
  it('keeps free words, lower case', () => {
    expect(f('Rain #4732')).toEqual({
      words: ['rain', '#4732'],
      filters: [],
      kinds: ['pr', 'issue', 'milestone', 'task'],
    });
  });

  it('reads qualifiers, quoted values and exclusions', () => {
    expect(f('label:Render milestone:"1.0 Release" -is:draft branch:feat/x').filters).toEqual([
      { key: 'label', value: 'render', not: false, raw: 'label:Render', at: 0 },
      { key: 'milestone', value: '1.0 release', not: false, raw: 'milestone:"1.0 Release"', at: 13 },
      { key: 'is', value: 'draft', not: true, raw: '-is:draft', at: 37 },
      { key: 'branch', value: 'feat/x', not: false, raw: 'branch:feat/x', at: 47 },
    ]);
  });

  it('reads me (or @me) as the signed-in person', () => {
    expect(f('author:me assignee:@ME author:@bob').filters.map((x) => x.value)).toEqual(['alice', 'alice', 'bob']);
    expect(parseSearch('author:me', null).filters[0]?.value).toBe('me');
  });

  it('picks kinds with pr:, issue: and is:, a word after pr: still searched', () => {
    expect(f('pr:fog')).toMatchObject({ words: ['fog'], kinds: ['pr'] });
    expect(f('is:issue is:milestone').kinds).toEqual(['issue', 'milestone']);
    expect(f('-is:task -pr:').kinds).toEqual(['issue', 'milestone']);
    expect(f('pr: issue:').kinds).toEqual(['pr', 'issue']);
  });

  it('takes an unknown or empty qualifier as text', () => {
    expect(f('fix(ui): foo:bar label:')).toMatchObject({ words: ['fix(ui):', 'foo:bar', 'label:'], filters: [] });
    expect(f('is:wat').words).toEqual(['is:wat']);
  });

  it('only leaves a kind out with -pr:, without needing its word elsewhere', () => {
    expect(f('-pr:fog')).toMatchObject({ words: [], kinds: ['issue', 'milestone', 'task'] });
  });

  it('drops a lone # or -, and stops after 12 tokens', () => {
    expect(f('# - a pr:#').words).toEqual(['a']);
    expect(f(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')).words).toHaveLength(12);
    expect(f(undefined as unknown as string).words).toEqual([]);
  });
});
