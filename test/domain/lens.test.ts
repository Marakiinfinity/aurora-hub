import { describe, expect, it } from 'vitest';
import { lensActive, lensMatches, lensUses, parseLens } from '../../src/domain/lens.js';

const pr = (o: Partial<Parameters<typeof lensMatches>[0]> = {}) => ({
  number: 4732,
  title: 'feat(render): coloured rain and snow',
  author: 'Memekiller',
  labels: ['render', 'Weather'],
  draft: false,
  ...o,
});
const match = (text: string, p = pr()) => lensMatches(p, parseLens(text, 'memekiller'));

describe('the shared filter', () => {
  it('keeps a PR that passes every word and filter, in any case', () => {
    expect(match('')).toBe(true);
    expect(match('author:memekiller label:weather rain')).toBe(true);
    expect(match('author:me')).toBe(true);
    expect(match('#4732')).toBe(true);
    expect(match('4732')).toBe(true);
    // A number is that PR's, not every number holding it.
    expect(match('#473')).toBe(false);
    expect(match('author:bob')).toBe(false);
    expect(match('label:ui')).toBe(false);
    expect(match('rain fog')).toBe(false);
  });

  it('reads -, is:draft and is:open', () => {
    expect(match('-label:render')).toBe(false);
    expect(match('-is:draft')).toBe(true);
    expect(match('is:draft')).toBe(false);
    expect(match('is:draft', pr({ draft: true }))).toBe(true);
    expect(match('is:open')).toBe(true);
  });

  it('ignores what is about issues, and says when it narrows nothing', () => {
    const q = parseLens('status:todo milestone:"1.0"', null);
    expect(q.filters.map(lensUses)).toEqual([false, false]);
    expect(lensActive(q)).toBe(false);
    expect(lensMatches(pr(), q)).toBe(true);
    expect(lensActive(parseLens('label:render', null))).toBe(true);
  });
});
