// The built web app (Vite output in dist/web). Its assets are public (no
// data in them: the build files, the icons, the manifest, the service worker
// and the offline page); the page itself is only sent to a signed-in member,
// by the `/` route of src/auth/routes.ts.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

/** Files from web/public whose name never changes. */
const NO_CACHE = new Set([
  'sw.js',
  'theme.js',
  'manifest.webmanifest',
  'offline.html',
  'reporter/hub-reporter.ps1',
  'THIRD-PARTY-LICENSES.txt',
]);

export async function registerWeb(app: FastifyInstance, root: string) {
  const indexFile = join(root, 'index.html');
  if (!existsSync(indexFile)) {
    app.log.warn({ root }, 'no built web app: `/` shows a bare page');
    return null;
  }
  const built = readFileSync(indexFile, 'utf8');
  // Which build this is: the page carries it, and /api/version tells an open
  // page when the Hub was updated underneath it (its old code would keep
  // running until reloaded). index.html names the fingerprinted bundles, so
  // its hash changes with any change to the app.
  const build = createHash('sha256').update(built).digest('hex').slice(0, 12);
  const index = built.replace('</head>', `<meta name="hub-build" content="${build}" /></head>`);
  app.get('/api/version', async (_req, reply) => reply.header('cache-control', 'no-store').send({ build }));
  // One route per built file (no catch-all), so /api and /auth stay ours.
  await app.register(fastifyStatic, {
    root,
    wildcard: false,
    index: false,
    // index.html only as `/` serves it: behind sign-in, with the page's CSP.
    globIgnore: ['index.html'],
    setHeaders: (res, path) => {
      // Vite fingerprints asset names: they never change once built.
      const file = relative(root, path).split(sep).join('/');
      if (file.startsWith('assets/')) res.header('cache-control', 'public, max-age=31536000, immutable');
      // Fixed names: asked again on every load, so an update reaches everyone.
      else if (NO_CACHE.has(file)) res.header('cache-control', 'no-cache');
      if (path.endsWith('.webmanifest')) res.header('content-type', 'application/manifest+json');
    },
  });
  return (reply: FastifyReply) =>
    reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-store')
      .header(
        'content-security-policy',
        "default-src 'self'; img-src 'self' https://avatars.githubusercontent.com; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      )
      .send(index);
}
