// scripts/graphql-doc.sh: the scripts that send the Hub's queries with
// `gh api graphql` (review-pr.sh, record-github.sh) send what the Hub sends,
// every fragment included. ClaimFields, added to OpenPrs by #141, was missing
// from both until it broke `review-pr.sh --list`.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as queries from '../../src/github/queries.js';

const ROOT = join(import.meta.dirname, '../..');
const SCRIPT = join(ROOT, 'scripts/graphql-doc.sh');
const FOLDER = join(ROOT, 'src/github/queries');

function doc(args: string[], input?: string) {
  const r = spawnSync(SCRIPT, args, { encoding: 'utf8', input });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const code = (text: string) => text.replace(/#.*/g, '');
const defined = (text: string) => [...code(text).matchAll(/^fragment +(\w+)/gm)].map((m) => m[1]).sort();
const spread = (text: string) =>
  [...new Set([...code(text).matchAll(/\.\.\.(\w+)/g)].map((m) => m[1]).filter((n) => n !== 'on'))].sort();

// The query files, each with the operation it names.
const files = readdirSync(FOLDER)
  .filter((f) => f.endsWith('.graphql'))
  .map((f) => ({ name: f.replace(/\.graphql$/, ''), text: readFileSync(join(FOLDER, f), 'utf8') }))
  .filter((f) => queries.operationName(f.text) !== 'anonymous');

const hubDocs = new Map(
  Object.values(queries)
    .filter((v): v is string => typeof v === 'string')
    .map((v) => [queries.operationName(v), v] as const)
    .filter(([op]) => op !== 'anonymous'),
);

describe('graphql-doc.sh', () => {
  it.each(files)('gives $name every fragment it spreads, as the Hub does', ({ name, text }) => {
    const { status, out } = doc([name]);
    expect(status).toBe(0);
    expect(out.startsWith(text.trimEnd())).toBe(true);
    expect(spread(out).filter((f) => !defined(out).includes(f))).toEqual([]);
    expect(new Set(defined(out)).size).toBe(defined(out).length);
    const hub = hubDocs.get(queries.operationName(text));
    if (hub) expect(defined(out)).toEqual(defined(hub));
  });

  it('reads a document on stdin, a spread in a comment left out', () => {
    const { status, out } = doc(['-'], 'query X {\n  # ...NotOne\n  a { ...PrFields ...ClaimFields }\n}\n');
    expect(status).toBe(0);
    expect(defined(out)).toEqual(['ClaimFields', 'PrFields']);
  });

  it('refuses a fragment no query file defines', () => {
    const { status, err } = doc(['-'], 'query X { a { ...Nowhere } }\n');
    expect(status).toBe(1);
    expect(err).toContain('no fragment Nowhere');
  });

  it('is how the scripts read the query files', () => {
    for (const script of ['review-pr.sh', 'record-github.sh']) {
      const text = readFileSync(join(ROOT, 'scripts', script), 'utf8');
      expect(text).toContain('scripts/graphql-doc.sh');
      expect(text).not.toMatch(/queries\/[\w-]*\.graphql|\$q\//);
    }
  });
});
