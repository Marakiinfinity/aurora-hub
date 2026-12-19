// Pulse's due dates, which reporter a PC runs and what it tells of its setup (web/src/format.ts).

import { describe, expect, it } from 'vitest';
import { isOverdue } from '../../src/widgets/phase2.js';
import { dueText, linkHint, reporterKind, sendsLinks, setupNotes, silentMs } from '../../web/src/format.js';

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

describe("what a PC's reporter tells of its setup", () => {
  it("says what to do in the desktop app's words", () => {
    expect(setupNotes({ hook: 'off' }, 'app-0.4.0')).toEqual([
      "Claude's hook is off: its sessions don't show here. Turn it on in the desktop app's settings.",
    ]);
    expect(setupNotes({ hook: 'partial' }, 'app-0.4.0')).toEqual([
      "Claude's hook is only partly set (an older version's): restart the desktop app to set it again.",
    ]);
  });

  it("says what to do in the script's words", () => {
    expect(setupNotes({ hook: 'off' }, '10')).toEqual([
      "Claude's hook is off: its sessions don't show here. Run hub-reporter.ps1 -InstallHook on this PC.",
    ]);
    expect(setupNotes({ hook: 'partial' }, '10')).toEqual([
      "Claude's hook is only partly set (an older version's): restart the reporter, or run hub-reporter.ps1 -InstallHook, to set it again.",
    ]);
  });

  it("tells the main checkout's rules behind main, and nothing when all is well", () => {
    expect(setupNotes({ hook: 'on', rulesBehind: ['CLAUDE.md'] }, '10')).toEqual([
      "The main checkout's agent rules are behind main (CLAUDE.md): agents started there follow the old ones until it is up to date with main.",
    ]);
    expect(setupNotes({ hook: 'on', rulesBehind: [] }, 'app-0.4.0')).toEqual([]);
    expect(setupNotes({ hook: null }, '9')).toEqual([]);
  });
});

describe('Remote Control links', () => {
  it('come from the desktop app from 0.3.0, and the script from version 10', () => {
    expect(sendsLinks('app-0.3.0')).toBe(true);
    expect(sendsLinks('app-0.2.9')).toBe(false);
    expect(sendsLinks('10')).toBe(true);
    expect(sendsLinks('9')).toBe(false);
    expect(sendsLinks(null)).toBe(false);
  });

  it("are explained in the words of each PC's reporter", () => {
    expect(linkHint(['app-0.4.0'])).toEqual({ update: null, tray: true });
    expect(linkHint(['10'])).toEqual({ update: null, tray: false });
    expect(linkHint(['app-0.2.0', '9'])).toEqual({
      update:
        'Update the desktop app to 0.3.0 or later, and hub-reporter.ps1 to version 10 or later (download it again and run -Setup)',
      tray: true,
    });
    expect(linkHint(['9', '10'])).toEqual({
      update: 'Update hub-reporter.ps1 to version 10 or later (download it again and run -Setup)',
      tray: false,
    });
  });
});

describe("a PC's silence by the Hub's clock", () => {
  const reported = '2026-12-18T11:45:00Z';
  const computed = '2026-12-18T12:00:00Z';
  const received = Date.parse('2026-12-18T12:00:01Z');

  it('is what the Hub counted, and the time since the page received it', () => {
    expect(silentMs(reported, computed, received, received)).toBe(15 * 60_000);
    expect(silentMs(reported, computed, received, received + 6 * 60_000)).toBe(21 * 60_000);
  });

  it("is the same on a browser whose clock is an hour ahead: Forget this PC isn't offered early", () => {
    const ahead = 3_600_000;
    expect(silentMs(reported, computed, received + ahead, received + ahead + 60_000)).toBe(16 * 60_000);
  });

  it('never shrinks when the browser clock is set back', () => {
    expect(silentMs(reported, computed, received, received - 600_000)).toBe(15 * 60_000);
  });
});
