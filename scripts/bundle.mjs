// Bundles the server into dist/index.js and dist/backfill-cli.js, so the
// image needs no node_modules. Both sit one level under the root, as
// src/paths.ts expects. The folders read at run time (drizzle/,
// src/github/queries/, dist/web/) are copied next to the bundle by the
// Dockerfile.
//
// The bundles carry other people's code, so dist/web/THIRD-PARTY-LICENSES.txt
// lists every package that went into them, and into the web app, with its
// licence text: the image ships it, and the Hub serves it. Runs after the
// web build, which empties dist/web.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const server = await build({
  entryPoints: { index: 'src/index.ts', 'backfill-cli': 'src/jobs/backfill-cli.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  // Stack traces point at the sources (node --enable-source-maps), without
  // carrying the sources themselves.
  sourcemap: 'linked',
  sourcesContent: false,
  legalComments: 'none',
  metafile: true,
  logLevel: 'info',
  // ws tries these optional native helpers and works without them.
  external: ['bufferutil', 'utf-8-validate'],
  // CommonJS packages inside an ES module bundle still call require().
  banner: {
    js: "import { createRequire as __hubRequire } from 'node:module';\nconst require = __hubRequire(import.meta.url);",
  },
});

// Only to learn which packages Vite puts in the web app: nothing is written.
const web = await build({
  entryPoints: ['web/src/main.tsx'],
  bundle: true,
  write: false,
  metafile: true,
  jsx: 'automatic',
  loader: { '.svg': 'empty', '.png': 'empty', '.css': 'empty', '.woff2': 'empty' },
  logLevel: 'error',
});

/** node_modules/<name> or node_modules/@scope/<name> of an input path, the innermost one. */
function packageDir(input) {
  const parts = input.split('/');
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return null;
  const n = parts[i + 1]?.startsWith('@') ? 3 : 2;
  return parts.slice(0, i + n).join('/');
}

const dirs = new Set(
  [...Object.keys(server.metafile.inputs), ...Object.keys(web.metafile.inputs)].map(packageDir).filter(Boolean),
);
const entries = [];
for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f));
  entries.push({
    id: `${pkg.name}@${pkg.version}`,
    license: typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? 'unknown'),
    text: file ? readFileSync(join(dir, file), 'utf8').trim() : null,
  });
}
entries.sort((a, b) => a.id.localeCompare(b.id));
const missing = entries.filter((e) => !e.text).map((e) => e.id);
if (missing.length) console.warn(`no licence file in: ${missing.join(', ')}`);
const rule = '-'.repeat(78);
writeFileSync(
  'dist/web/THIRD-PARTY-LICENSES.txt',
  `Aurora Hub bundles the following packages (server and web app).\n\n${entries
    .map((e) => `${rule}\n${e.id} (${e.license})\n${rule}\n\n${e.text ?? `Licence: ${e.license}`}\n`)
    .join('\n')}`,
);
console.log(`dist/web/THIRD-PARTY-LICENSES.txt: ${entries.length} packages`);
