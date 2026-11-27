// Port of the reading half of the crash triage: scripts/tools/crash-triage.ps1
// in Aurora-Viewer/Aurora-Viewer (Read-CrashReport's rows, Get-OsFamily,
// Find-TriageSection and Get-TriageSignature). The Crash triage workflow
// there symbolizes each crash report issue, writes its signature into the
// body, labels it `crash-triaged`, and closes a report whose signature an
// open issue already has as its duplicate. The Hub reads what it wrote, and
// groups the reports by signature; it never computes a signature itself.
// A change of rule follows crash-triage.ps1 and keeps the parity test
// (test/parity/crash-report.test.ts) green.
//
// An issue body is written by anyone: every value is validated against a
// fixed shape, as the triage does, and a signature counts only on an issue
// that carries the label (which only a maintainer or the workflow can set).
// The patterns keep .NET's meaning (./dotnet-regex.ts).

import { net, trimEnd } from './dotnet-regex.js';

export const CRASH_MARKER = '<!-- aurora-crash v1 -->';
export const TRIAGE_START = '<!-- crash-triage:start -->';
export const TRIAGE_END = '<!-- crash-triage:end -->';
/** Set by the triage on each issue it signed. */
export const TRIAGED_LABEL = 'crash-triaged';

/** What the Hub keeps of a crash report: its validated rows. */
export interface CrashReport {
  version: string;
  /** Rust panic, Freeze, GPU not responding, Native exception 0x…, Out of memory… */
  kind: string;
  system: string | null;
  gpu: string | null;
}

const ROW = net(
  String.raw`^\| (Version|Crash|System|GPU|GPU work at the loss|End of session|Exit code|Window|Risk factors) \| (.+) \|$`,
);
const VERSION = net(String.raw`^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]*)?$`);
const OUT_OF_MEMORY = net(String.raw`^Out of memory \(\d{1,20} bytes\)$`);
const NATIVE = net('^Native exception (0x[0-9A-F]{8})$');
const SYSTEM = net(String.raw`^[A-Za-z0-9 ._()\-,+/]{1,120}$`);
const GPU = net(String.raw`^[A-Za-z0-9 ._()\-,+/]{1,160}$`);
/** The kinds the Crash row names as they are; -eq ignores case, the kind keeps this spelling. */
const KINDS = [
  'Rust panic',
  'Freeze',
  'GPU not responding',
  'GPU device lost',
  'GPU device lost at startup',
  'Unexpected shutdown',
];

/**
 * The rows of a crash report (Read-CrashReport), or null for a body that
 * is no crash report: no marker, or no valid version or kind. Only the
 * report counts, not the triage section added below it. A later valid row
 * replaces an earlier one; an invalid one is skipped.
 */
export function readCrashReport(body: string | null | undefined): CrashReport | null {
  if (!body?.includes(CRASH_MARKER)) return null;
  const start = body.indexOf(TRIAGE_START);
  const report = start >= 0 ? body.slice(0, start) : body;
  let version: string | null = null;
  let kind: string | null = null;
  let system: string | null = null;
  let gpu: string | null = null;
  for (const raw of report.split(/\r?\n/)) {
    const m = ROW.exec(trimEnd(raw));
    if (!m) continue;
    const value = m[2] ?? '';
    // PowerShell's switch ignores case, as the pattern did.
    switch ((m[1] ?? '').toLowerCase()) {
      case 'version':
        if (VERSION.test(value)) version = value;
        break;
      case 'crash': {
        const named = KINDS.find((k) => k.toLowerCase() === value.toLowerCase());
        const native = NATIVE.exec(value);
        if (named) kind = named;
        else if (OUT_OF_MEMORY.test(value)) kind = 'Out of memory';
        else if (native) kind = `Native exception ${native[1]}`;
        break;
      }
      case 'system':
        if (SYSTEM.test(value)) system = value;
        break;
      case 'gpu':
        if (GPU.test(value)) gpu = value;
        break;
    }
  }
  if (!version || !kind) return null;
  return { version, kind, system, gpu };
}

const WINDOWS = net(String.raw`^Windows\b`);
const MACOS = net(String.raw`\bmacOS\b`);
const LINUX = net(String.raw`\bLinux\b`);

/** The family of a report's system (Get-OsFamily). */
export function osFamily(system: string | null | undefined): string {
  if (!system) return 'unknown system';
  if (WINDOWS.test(system)) return 'Windows';
  if (MACOS.test(system)) return 'macOS';
  if (LINUX.test(system)) return 'Linux';
  return 'other system';
}

const SIGNATURE = net(String.raw`(?:^|\n)<!-- crash-signature: ([0-9a-f]{16}) -->\r?\n$`);

/**
 * The signature the triage wrote in a body (Get-TriageSignature): the
 * marker on the line just before the end of its section, from the first
 * start marker to the next end marker. A marker anywhere else is not read.
 * Null when there is none, as for a crash in a module without an id, which
 * the triage leaves to a human.
 */
export function triageSignature(body: string | null | undefined): string | null {
  if (!body) return null;
  const start = body.indexOf(TRIAGE_START);
  if (start < 0) return null;
  const end = body.indexOf(TRIAGE_END, start);
  if (end < 0) return null;
  return SIGNATURE.exec(body.slice(start, end))?.[1] ?? null;
}
