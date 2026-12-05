// The write path's guard (AGENTS.md rule 3, docs/writes.md): nothing in src/
// calls GitHub with a method other than GET, or sends a GraphQL mutation,
// but src/github/writes.ts; and it offers only the kinds docs/writes.md
// lists. A new kind is a design discussion first: it changes this test too.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WRITE_KINDS } from '../../src/github/writes.js';

const ROOT = join(import.meta.dirname, '..', '..');
const SRC = join(ROOT, 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|graphql)$/.test(name) ? [path] : [];
  });
}

/** A route of GitHub's REST API with a method that changes something, in a string. */
const WRITE_ROUTE = /['"`](POST|PUT|PATCH|DELETE) \/(repos|orgs|projects|user|users|teams|app|installation)\b/;
/** The one non-GET the Hub may send outside the write path: asking the App to resend a webhook delivery. */
const ALLOWED = new Set(['src/github/client.ts: POST /app/hook/deliveries/{delivery_id}/attempts']);

describe('the write path', () => {
  it('is the only place in src/ that changes GitHub', () => {
    const found: string[] = [];
    for (const path of files(SRC)) {
      const file = relative(ROOT, path);
      if (file === 'src/github/writes.ts') continue;
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        const route = WRITE_ROUTE.exec(line);
        if (route) {
          const call = `${file}: ${line.slice(route.index + 1).split(/['"`]/)[0]}`;
          if (!ALLOWED.has(call)) found.push(call);
        }
        if (/\bmutation\b\s*[A-Za-z({]/.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*'))
          found.push(`${file}: a GraphQL mutation: ${line.trim()}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('writes the kinds docs/writes.md lists, and no other', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'writes.md'), 'utf8');
    const listed = [...doc.matchAll(/^\| `([a-z-]+)` +\|/gm)].map((m) => m[1]);
    expect(listed).toEqual([...WRITE_KINDS]);
  });
});
