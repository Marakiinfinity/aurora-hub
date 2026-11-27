import { describe, expect, it } from 'vitest';
import { buildQa, type QaIssueRow } from '../../src/widgets/qa.js';

const NOW = new Date('2026-11-27T12:00:00Z');

const row = (number: number, o: Partial<QaIssueRow> = {}): QaIssueRow => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/x/issues/${number}`,
  state: 'open',
  stateReason: null,
  boardStatus: 'Todo',
  qa: null,
  assignees: [],
  labels: ['qa-assigned'],
  updatedAt: '2026-11-20T00:00:00Z',
  closedAt: null,
  ...o,
});
const done = (number: number, qa: string | null, closedAt: string, o: Partial<QaIssueRow> = {}) =>
  row(number, { qa, state: 'closed', stateReason: 'completed', boardStatus: 'Done', closedAt, ...o });

describe('the QA page', () => {
  it('counts what each QA has done, in the last 30 days and ever', () => {
    const m = buildQa(
      [
        done(1, 'bob', '2026-11-25T00:00:00Z'),
        done(2, 'Bob', '2026-11-01T00:00:00Z'),
        // Before the window: counted ever, not lately.
        done(3, 'bob', '2026-10-01T00:00:00Z'),
        done(4, 'carol', '2026-09-01T00:00:00Z'),
        // Closed but not Done (not planned), and Done but still open: not done.
        row(5, { qa: 'carol', state: 'closed', boardStatus: 'Todo', closedAt: '2026-11-26T00:00:00Z' }),
        row(6, { qa: 'carol', boardStatus: 'Done' }),
        // Done with no QA named: in the totals, nobody's.
        done(7, null, '2026-11-26T00:00:00Z'),
        // A duplicate the board's automation moved to Done, and one without the label: not done.
        done(8, 'bob', '2026-11-26T00:00:00Z', { stateReason: 'duplicate' }),
        done(9, 'bob', '2026-11-26T00:00:00Z', { labels: [] }),
      ],
      NOW,
    );
    expect(m.people).toEqual([
      { login: 'bob', open: 0, doneRecent: 2, doneAll: 3, lastDoneAt: '2026-11-25T00:00:00Z' },
      { login: 'carol', open: 1, doneRecent: 0, doneAll: 1, lastDoneAt: '2026-09-01T00:00:00Z' },
    ]);
    expect(m.totals).toEqual({ open: 1, unnamed: 0, doneRecent: 3, doneAll: 5 });
    expect(m.done.map((i) => i.number)).toEqual([7, 1, 2]);
  });

  it('groups the open issues by QA, those with none named first, the furthest along first', () => {
    const m = buildQa(
      [
        row(1, { qa: 'carol', boardStatus: 'Todo' }),
        row(2, { qa: 'carol', boardStatus: 'Waiting Review' }),
        // Off the board: last.
        row(6, { qa: 'carol', boardStatus: null }),
        row(3),
        row(4, { qa: 'Alice', labels: [] }),
        // Neither the label nor a QA: no QA issue.
        row(5, { labels: ['bug'] }),
      ],
      NOW,
    );
    expect(m.open.map((g) => [g.qa, g.items.map((i) => i.number)])).toEqual([
      [null, [3]],
      ['Alice', [4]],
      ['carol', [2, 1, 6]],
    ]);
    // A QA named on the board, the label forgotten: shown, said so, counted nowhere.
    expect(m.open[1]?.items[0]?.unlabelled).toBe(true);
    expect(m.people.find((p) => p.login === 'Alice')?.open).toBe(0);
    expect(m.totals).toMatchObject({ open: 4, unnamed: 1 });
  });
});
