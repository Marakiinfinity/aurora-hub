import { describe, expect, it } from 'vitest';
import { osFamily, readCrashReport, triageSignature } from '../../src/domain/crash-report.js';
import { cases } from '../fixtures/crash-reports/cases.js';

describe('crash report reading', () => {
  it('names every case once', () => {
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(c.name, () => {
      const r = readCrashReport(c.body);
      expect(r).toEqual(c.report);
      if (r) expect(osFamily(r.system)).toBe(c.os);
      expect(triageSignature(c.body)).toBe(c.signature);
    });
  }
});
