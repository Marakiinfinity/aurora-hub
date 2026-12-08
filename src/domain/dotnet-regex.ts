// .NET's regular expressions and string helpers, for the ports of the Aurora
// Viewer's PowerShell rules (./pr-description.ts, ./crash-report.ts). They
// are not JavaScript's: \w, \d, \s and \b are Unicode with other sets, only
// \n ends a line for ^, $ and ., $ also matches before a final \n, and
// Trim() has its own whitespace. PowerShell's -match, -eq and -like ignore
// case, and so do the patterns made here.
//
// Where .NET itself answers differently with and without ICU, the ports can
// differ: case folding of a few letters (the long s, the dotted I), and
// culture-aware comparisons (-eq, -like, String.IndexOf) that ICU makes
// ignore characters such as U+FEFF and zero-width ones.

/** .NET's \w, inside a class. */
export const WC = String.raw`\p{L}\p{Mn}\p{Nd}\p{Pc}`;
/** The characters \b counts as word ones: \w and the zero-width (non-)joiner. */
const BC = `${WC}\\u200C\\u200D`;
/** Char.IsWhiteSpace, inside a class: .NET's \s, and what Trim() removes. */
const SC = String.raw`\f\n\r\t\v\x85\p{Z}`;

/**
 * A pattern written with .NET's meaning, as JavaScript: \w \d \s \b . ^ $
 * spelled out (with `multiline`, ^ and $ at every \n, and only there).
 * Case-insensitive, as PowerShell's -match; `flags` adds others (g).
 */
export function net(source: string, opts: { multiline?: boolean; flags?: string } = {}): RegExp {
  const m = !!opts.multiline;
  let out = '';
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') {
      const next = source[i + 1];
      i++;
      if (next === 's') out += inClass ? SC : `[${SC}]`;
      else if (next === 'w') out += inClass ? WC : `[${WC}]`;
      else if (next === 'd') out += String.raw`\p{Nd}`;
      else if (next === 'b' && !inClass) out += `(?:(?<=[${BC}])(?![${BC}])|(?<![${BC}])(?=[${BC}]))`;
      else out += `\\${next}`;
    } else if (inClass) {
      if (c === ']') inClass = false;
      out += c;
    } else if (c === '[') {
      inClass = true;
      out += c;
      // A ] right after [ or [^ is a character, not the end.
      if (source[i + 1] === '^') out += source[++i];
      if (source[i + 1] === ']') out += `\\${source[++i]}`;
    } else if (c === '.') {
      out += '[^\\n]';
    } else if (c === '^') {
      out += m ? '(?<=^|\\n)' : '^';
    } else if (c === '$') {
      out += m ? '(?=\\n|$)' : '(?=\\n?$)';
    } else {
      out += c;
    }
  }
  return new RegExp(out, `iu${opts.flags ?? ''}`);
}

const LEADING = new RegExp(`^[${SC}]+`, 'u');
const TRAILING = new RegExp(`[${SC}]+$`, 'u');
/** String.Trim(): .NET's whitespace, not JavaScript's (U+0085 in, U+FEFF out). */
export const trim = (s: string) => s.replace(LEADING, '').replace(TRAILING, '');
/** String.TrimEnd(). */
export const trimEnd = (s: string) => s.replace(TRAILING, '');
/** String.TrimStart(). */
export const trimStart = (s: string) => s.replace(LEADING, '');

/**
 * A case-insensitive key, as an [ordered] hashtable or -eq compares two
 * strings: one character at a time, so that ß stays ß rather than SS.
 */
export const foldCase = (s: string) =>
  [...s]
    .map((c) => {
      const u = c.toUpperCase();
      return u.length === c.length ? u : c;
    })
    .join('');
