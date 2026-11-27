// Crash report issue bodies for the reading half of the crash triage
// (src/domain/crash-report.ts): as the viewer writes them (after
// scripts/test-crash-triage.ps1 in Aurora-Viewer/Aurora-Viewer), with the
// triage's section, and the shapes a body written by anyone can take. The
// parity test runs every one through the real crash-triage.ps1 too.

import type { CrashReport } from '../../../src/domain/crash-report.js';

const MARKER = '<!-- aurora-crash v1 -->';
const START = '<!-- crash-triage:start -->';
const END = '<!-- crash-triage:end -->';
const SIG = '0123456789abcdef';

/** A report as the crash window publishes it. */
export function report(
  o: { crash?: string; version?: string; system?: string; gpu?: string; extra?: string; marker?: string } = {},
): string {
  return [
    o.marker ?? MARKER,
    'Sent from the crash window of Aurora Viewer.',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Version | ${o.version ?? '0.8.0'} |`,
    '| Commit | abcdef0123 |',
    `| Crash | ${o.crash ?? 'Native exception 0xC0000005'} |`,
    `| System | ${o.system ?? 'Windows 11 Pro (26200, x86_64)'} |`,
    `| GPU | ${o.gpu ?? 'NVIDIA GeForce RTX 4070 (Vulkan, driver NVIDIA 581.57)'} |`,
    o.extra ?? '',
    '### Stack',
    '',
    '```text',
    '00 aurora_viewer+0x1015',
    '01 kernelbase+0x2dda7',
    '```',
  ].join('\n');
}

/** The section the triage adds below the report, its signature line last. */
export function triaged(body: string, signatureLine = `<!-- crash-signature: ${SIG} -->`): string {
  return [
    body.trimEnd(),
    '',
    START,
    '### Symbolized stack',
    '',
    '```text',
    '00 aurora_render::draw  crates/aurora-render/src/draw.rs:30',
    '```',
    '',
    `Signature \`${SIG}\`: aurora_render::draw`,
    signatureLine,
    END,
    '',
  ].join('\n');
}

const ROWS: CrashReport = {
  version: '0.8.0',
  kind: 'Native exception 0xC0000005',
  system: 'Windows 11 Pro (26200, x86_64)',
  gpu: 'NVIDIA GeForce RTX 4070 (Vulkan, driver NVIDIA 581.57)',
};

export interface CrashCase {
  name: string;
  body: string | null;
  report: CrashReport | null;
  os?: string;
  signature: string | null;
}

export const cases: CrashCase[] = [
  { name: 'a report as the viewer writes it', body: report(), report: ROWS, os: 'Windows', signature: null },
  { name: 'a triaged report', body: triaged(report()), report: ROWS, os: 'Windows', signature: SIG },
  { name: 'no marker', body: report({ marker: 'Crash report' }), report: null, signature: null },
  { name: 'no body', body: null, report: null, signature: null },
  {
    name: 'a hostile System row after the real one',
    body: report({ extra: '| System | <img src=x> |' }),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a later valid row replaces the earlier one',
    body: report({ extra: '| Version | 0.9.1-beta.2 |' }),
    report: { ...ROWS, version: '0.9.1-beta.2' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'row names and a kind in another case',
    body: report({ crash: 'rust PANIC' }).replace('| Version |', '| version |').replace('| Crash |', '| CRASH |'),
    report: { ...ROWS, kind: 'Rust panic' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'out of memory',
    body: report({ crash: 'Out of memory (1048576 bytes)' }),
    report: { ...ROWS, kind: 'Out of memory' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a native exception in lower case keeps its spelling',
    body: report({ crash: 'Native exception 0xc00000fd' }),
    report: { ...ROWS, kind: 'Native exception 0xc00000fd' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'every named kind',
    body: report({ crash: 'GPU device lost at startup' }),
    report: { ...ROWS, kind: 'GPU device lost at startup' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a development build',
    body: report({ version: '0.7.3+13.gabcdef' }),
    report: { ...ROWS, version: '0.7.3+13.gabcdef' },
    os: 'Windows',
    signature: null,
  },
  { name: 'an invalid version', body: report({ version: '0.8' }), report: null, signature: null },
  {
    name: 'a kind the triage does not know',
    body: report({ crash: 'Startup or event loop failure' }),
    report: null,
    signature: null,
  },
  {
    name: 'rows only in the triage section do not count',
    body: triaged(report({ version: 'x' })).replace(START, `${START}\n| Version | 1.0.0 |`),
    report: null,
    signature: SIG,
  },
  {
    name: 'trailing spaces, a no-break space and a next-line after a row',
    body: report()
      .replace('| Version | 0.8.0 |', '| Version | 0.8.0 |   ')
      .replace('NVIDIA 581.57) |', 'NVIDIA 581.57) | \u0085'),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a byte order mark after a row is no whitespace',
    body: report().replace('| Version | 0.8.0 |', '| Version | 0.8.0 |﻿'),
    report: null,
    signature: null,
  },
  {
    name: 'a value holding a separator',
    body: report({ system: 'Windows 11 | Pro' }),
    report: { ...ROWS, system: null },
    os: 'unknown system',
    signature: null,
  },
  {
    name: 'digits of another script in the version',
    body: report({ version: '٠.٨.٠' }),
    report: { ...ROWS, version: '٠.٨.٠' },
    os: 'Windows',
    signature: null,
  },
  {
    name: 'macOS, with the GPU row left out',
    body: report({ system: 'macOS 15.1 (arm64)', gpu: '<b>' }),
    report: { ...ROWS, system: 'macOS 15.1 (arm64)', gpu: null },
    os: 'macOS',
    signature: null,
  },
  {
    name: 'Linux in lower case',
    body: report({ system: 'arch linux (x86_64)' }),
    report: { ...ROWS, system: 'arch linux (x86_64)' },
    os: 'Linux',
    signature: null,
  },
  {
    name: 'Windows run together is another system',
    body: report({ system: 'Windows11' }),
    report: { ...ROWS, system: 'Windows11' },
    os: 'other system',
    signature: null,
  },
  {
    name: 'a signature in upper case',
    body: triaged(report(), '<!-- crash-signature: 0123456789ABCDEF -->'),
    report: ROWS,
    os: 'Windows',
    signature: '0123456789ABCDEF',
  },
  {
    name: 'a blank line between the signature and the end',
    body: triaged(report()).replace(`${SIG} -->\n${END}`, `${SIG} -->\n\n${END}`),
    report: ROWS,
    os: 'Windows',
    signature: SIG,
  },
  {
    name: 'two blank lines between the signature and the end',
    body: triaged(report()).replace(`${SIG} -->\n${END}`, `${SIG} -->\n\n\n${END}`),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'Windows line endings',
    body: triaged(report()).replace(/\n/g, '\r\n'),
    report: ROWS,
    os: 'Windows',
    signature: SIG,
  },
  {
    name: 'a signature followed by more text',
    body: triaged(report()).replace(`${SIG} -->\n`, `${SIG} -->\nmore\n`),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a signature marker in the report, outside the section',
    body: `${report()}\n<!-- crash-signature: ${SIG} -->\n`,
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a section with no end',
    body: triaged(report()).replace(END, ''),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a second section after the first',
    body: `${triaged(report())}\n${START}\n<!-- crash-signature: fedcba9876543210 -->\n${END}\n`,
    report: ROWS,
    os: 'Windows',
    signature: SIG,
  },
  {
    name: 'a signature too short',
    body: triaged(report(), '<!-- crash-signature: 0123456789abcde -->'),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
  {
    name: 'a signature on a line of its own after text on the same line',
    body: triaged(report(), `text <!-- crash-signature: ${SIG} -->`),
    report: ROWS,
    os: 'Windows',
    signature: null,
  },
];
