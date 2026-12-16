// An agent's status line (`set_status` on the MCP server, docs/reporter.md
// "Status"): cleaned the same way by the tool, the reporter (the desktop
// app's desktop/src/sessions.rs `status_text`, hub-reporter.ps1's
// Get-StatusText) and the report.

/** One line, this long at most: the desktop app's STATUS_MAX. */
export const STATUS_MAX = 80;

/**
 * Characters that show nothing or change how the line reads: bidirectional
 * marks and controls, zero-width spaces, the soft hyphen, interlinear
 * annotations and tag characters (text hidden in plain sight). The zero-width
 * joiners stay: emoji and some scripts need them.
 */
const HIDDEN =
  /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/**
 * A status line as the Hub keeps and shows it: control characters as
 * spaces, hidden ones out, spaces collapsed, cut to STATUS_MAX characters.
 * Empty when nothing is left.
 */
export function statusText(s: string): string {
  let printable = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    printable += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? ' ' : ch;
  }
  const plain = printable.replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  const chars = [...plain];
  return chars.length > STATUS_MAX
    ? `${chars
        .slice(0, STATUS_MAX - 1)
        .join('')
        .trimEnd()}…`
    : plain;
}
