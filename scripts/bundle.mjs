// Bundles the server into dist/index.js and dist/backfill-cli.js, so the
// image needs no node_modules. Both sit one level under the root, as
// src/paths.ts expects. The Dockerfile copies the folders read at run time
// next to them: drizzle/ and src/github/queries/ (dist/web is built in
// place). Runs after the web build, which empties dist/web.
//
// The bundles carry other people's code, so:
// - dist/web/THIRD-PARTY-LICENSES.txt, which the Hub serves, gives every
//   package of the server and the web app with its licence texts (names
//   only: no versions, so a public Hub does not list what it runs);
// - dist/sbom/<name>@<version>/package.json records each one with its
//   version, where the image's SBOM scanner finds them (the bundle itself
//   has no node_modules for it to read).
// A package without a licence file takes the standard text of its SPDX
// licence from scripts/licenses/; one with neither stops the build.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// Vite adds its modulepreload polyfill to the web app.
const dirs = new Set([
  ...[...Object.keys(server.metafile.inputs), ...Object.keys(web.metafile.inputs)].map(packageDir).filter(Boolean),
  'node_modules/vite',
]);

const LICENCE_FILE = /^(un)?(licen[cs]e|copying|notice)([.-]|$)/i;
const authorOf = (a) => (typeof a === 'string' ? a : a?.name) ?? null;

/** The package's own licence files, or the standard text of its SPDX licence. */
function licenceTexts(dir, pkg, license) {
  const files = readdirSync(dir)
    .filter((f) => LICENCE_FILE.test(f))
    .sort();
  if (files.length) return files.map((f) => readFileSync(join(dir, f), 'utf8').trim());
  const standard = join('scripts', 'licenses', `${license}.txt`);
  if (!existsSync(standard)) {
    throw new Error(`${pkg.name}@${pkg.version}: no licence file and no scripts/licenses/${license}.txt`);
  }
  const author = authorOf(pkg.author);
  if (license === 'MIT' && !author) throw new Error(`${pkg.name}@${pkg.version}: MIT without a licence file or author`);
  const text = readFileSync(standard, 'utf8')
    .trim()
    .replace('{copyright}', author ?? '');
  return [author && license !== 'MIT' ? `Copyright ${author}\n\n${text}` : text];
}

const entries = [];
for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const license = typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? 'unknown');
  entries.push({ name: pkg.name, version: pkg.version, license, texts: licenceTexts(dir, pkg, license) });
}
// The fonts the web app ships (web/src/fonts), with their licence beside them.
for (const [name, file] of [
  ['Inter', 'OFL-Inter.txt'],
  ['JetBrains Mono', 'OFL-JetBrainsMono.txt'],
])
  entries.push({
    name,
    version: 'font',
    license: 'OFL-1.1',
    texts: [readFileSync(join('web', 'src', 'fonts', file), 'utf8')],
  });
entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

// Two versions of a package with the same texts are listed once.
const served = new Map();
for (const e of entries) served.set(`${e.name}\n${e.texts.join('\n')}`, e);
const rule = '-'.repeat(78);
writeFileSync(
  'dist/web/THIRD-PARTY-LICENSES.txt',
  `Aurora Hub bundles the following packages (server and web app).\n\n${[...served.values()]
    .map((e) => `${rule}\n${e.name} (${e.license})\n${rule}\n\n${e.texts.join(`\n\n`)}\n`)
    .join('\n')}`,
);

rmSync('dist/sbom', { recursive: true, force: true });
// The SBOM lists npm packages for the image's scanner: the fonts are in the licences only.
for (const e of entries.filter((x) => x.version !== 'font')) {
  const dir = join('dist', 'sbom', `${e.name.replace('/', '__')}@${e.version}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    `${JSON.stringify({ name: e.name, version: e.version, license: e.license })}\n`,
  );
}
console.log(`dist/web/THIRD-PARTY-LICENSES.txt and dist/sbom: ${entries.length} packages`);
