// Pulse's due dates, and which reporter a PC runs (web/src/format.ts).

import { describe, expect, it } from 'vitest';
import { isOverdue } from '../../src/widgets/phase2.js';
import { dueText, reporterKind } from '../../web/src/format.js';

describe('a milestone due date in days', () => {
  const due = '2026-11-29T08:00:00Z';
  const at = (iso: string) => Date.parse(iso);

  it('counts the days left, then today, then the days overdue', () => {
    expect(dueText(due, at('2026-11-24T09:00:00Z'))).toBe('due in 5 d');
    expect(dueText(due, at('2026-11-29T07:00:00Z'))).toBe('due in 1 d');
    expect(dueText(due, at('2026-11-29T22:00:00Z'))).toBe('due today');
    expect(dueText(due, at('2026-12-01T09:00:00Z'))).toBe('2 d overdue');
  });

  it('says overdue exactly when the server does', () => {
    for (const now of ['2026-11-29T08:00:00Z', '2026-11-30T07:59:00Z', '2026-11-30T08:00:00Z', '2026-12-04T00:00:00Z'])
      expect(dueText(due, at(now)).endsWith('overdue'), now).toBe(
        isOverdue({ state: 'open', dueOn: due }, new Date(now)),
      );
  });
});

describe('which reporter a PC runs', () => {
  it('reads the desktop app from its app- version, the script otherwise', () => {
    expect(reporterKind('app-0.4.0')).toBe('Desktop app 0.4.0');
    expect(reporterKind('8')).toBe('hub-reporter.ps1 v8');
    expect(reporterKind(null)).toBe('Reporter');
  });
});
