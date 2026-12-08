// Which rows move on a page (web/src/moving.ts `movingOf`): the highlights
// and Urgent issues of the highest Priority among them, so with an Urgent
// issue on the page only the Urgent rows move.

import { describe, expect, it } from 'vitest';
import { isUrgent, movingOf } from '../../web/src/moving.js';

type Row = Parameters<typeof isUrgent>[0];
const row = (kind: string, priority: string | null, highlight = false): Row => ({
  kind,
  rank: { priority, highlight: highlight ? { note: null, personal: false } : undefined },
});

describe('the rows that move', () => {
  it('calls an issue Urgent by its Priority, never a PR nor an issue to test', () => {
    expect(isUrgent(row('issue', 'Urgent'))).toBe(true);
    expect(isUrgent(row('issue', 'High'))).toBe(false);
    expect(isUrgent(row('pr', 'Urgent'))).toBe(false);
    expect(isUrgent(row('test', 'Urgent'))).toBe(false);
    expect(isUrgent({ kind: 'issue', rank: null })).toBe(false);
  });

  it('moves nothing with no highlight and no Urgent issue', () => {
    const rows = [row('issue', 'High'), row('pr', 'Medium')];
    const moving = movingOf(rows);
    expect(rows.map(moving)).toEqual([false, false]);
  });

  it('moves the highlights of the highest Priority among them, as before', () => {
    const rows = [
      row('issue', 'High', true),
      row('pr', 'High', true),
      row('issue', 'Medium', true),
      row('issue', 'High'),
    ];
    expect(rows.map(movingOf(rows))).toEqual([true, true, false, false]);
  });

  it('moves every Urgent issue, highlighted or not, and no highlight below them', () => {
    const rows = [
      row('issue', 'Urgent'),
      row('issue', 'Urgent', true),
      row('pr', 'High', true),
      row('issue', 'Medium', true),
      row('issue', 'High'),
    ];
    expect(rows.map(movingOf(rows))).toEqual([true, true, false, false, false]);
  });

  it('moves a highlighted PR of Urgent Priority alongside the Urgent issues', () => {
    const rows = [row('issue', 'Urgent'), row('pr', 'Urgent', true), row('pr', 'Urgent')];
    expect(rows.map(movingOf(rows))).toEqual([true, true, false]);
  });
});
