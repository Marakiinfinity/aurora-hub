// The design tokens of web/src/style.css: each text colour reads at 4.5:1 or
// more where text sits (WCAG AA), in both themes, and every size and gap of a
// rule comes from the tokens.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../web/src/style.css', import.meta.url), 'utf8');

/** The custom properties a block sets, by name. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]));
}

const dark = block(':root');
const light = { ...dark, ...block(':root[data-theme="light"]') };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r as number) + 0.7152 * f(g as number) + 0.0722 * f(b as number);
}
/** `a` over `b` at `share` of `a`, as color-mix(in srgb) draws it. */
function mix(a: string, b: string, share: number): string {
  const ch = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(ch(a, i) * share + ch(b, i) * (1 - share))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** Every text colour; the ones read on every surface level. */
const TEXT = [
  'ink',
  'muted',
  'muted-dim',
  'violet-light',
  'teal',
  'success',
  'warn',
  'danger',
  'amber',
  'blue',
  'pink',
  'gold',
  'periwinkle',
  // Something working: a session's words, "reporting" (web/src/work.tsx).
  'sky',
];
const EVERYWHERE = ['ink', 'muted', 'violet-light'];

describe('the design tokens', () => {
  for (const [name, theme] of [
    ['dark', dark],
    ['light', light],
  ] as const)
    it(`read at 4.5:1 or more in the ${name} theme`, () => {
      const low: string[] = [];
      for (const text of TEXT)
        for (const surface of [
          'surface-0',
          'surface-1',
          ...(EVERYWHERE.includes(text) ? ['surface-2', 'surface-3'] : []),
        ]) {
          const r = ratio(theme[text] as string, theme[surface] as string);
          if (r < 4.5) low.push(`${text} on ${surface}: ${r.toFixed(2)}`);
        }
      // White on the accents: the active choice, the primary button, Today's count.
      for (const fill of ['violet', 'indigo']) {
        const r = ratio(theme['on-accent'] as string, theme[fill] as string);
        if (r < 4.5) low.push(`on-accent on ${fill}: ${r.toFixed(2)}`);
      }
      expect(low).toEqual([]);
    });

  it("keep an Urgent row's red words at 4.5:1 on its red tint, in both themes", () => {
    // style.css .row.urgent: a 14% red tint on the row's level (the page or a card); on it the light
    // theme's red goes 20% towards black.
    expect(css).toContain('color-mix(in srgb, var(--danger) 14%, transparent)');
    expect(css).toContain('color: color-mix(in srgb, var(--danger) 80%, #000)');
    const low: string[] = [];
    for (const [name, theme, red] of [
      ['dark', dark, dark.danger as string],
      ['light', light, mix(light.danger as string, '#000000', 0.8)],
    ] as const)
      for (const surface of ['surface-0', 'surface-1']) {
        const r = ratio(red, mix(theme.danger as string, theme[surface] as string, 0.14));
        if (r < 4.5) low.push(`${name} on ${surface}: ${r.toFixed(2)}`);
      }
    expect(low).toEqual([]);
  });

  it('give every rule its type sizes and spacing', () => {
    const rules = css.slice(css.indexOf('* {'));
    // A size where a token belongs, in any unit, the font shorthand included.
    expect(rules.match(/font-size:\s*[\d.]+(px|em|rem)/g) ?? []).toEqual([]);
    expect(rules.match(/\bfont:\s*[\d.]+(px|em|rem)/g) ?? []).toEqual([]);
    expect(rules.match(/\n\s*(padding|margin|gap|row-gap|column-gap)(-[a-z-]+)?:[^;]*\d(px|em|rem)/g) ?? []).toEqual(
      [],
    );
    // Every token a rule names is defined.
    const named = new Set([...rules.matchAll(/var\(--((?:fs|sp|surface)-[a-z0-9-]+)\)/g)].map((m) => m[1]));
    expect([...named].filter((n) => !(n in dark))).toEqual([]);
    // The scale is the one the tokens name.
    expect(['12', '13', '14', '16', '20', '28'].map((n) => dark[`fs-${n}`])).toEqual([
      '12px',
      '13px',
      '14px',
      '16px',
      '20px',
      '28px',
    ]);
    expect([1, 2, 3, 4, 5, 6].map((n) => dark[`sp-${n}`])).toEqual(['4px', '8px', '12px', '16px', '24px', '32px']);
  });
});
