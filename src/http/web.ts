// The built web app (Vite output in dist/web). Its assets are public (no
// data in them: the build files, the icons, the manifest, the service worker
// and the offline page); the page itself is only sent to a signed-in member,
// by the `/` route of src/auth/routes.ts.

import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

/** Files from web/public whose name never changes. */
const NO_CACHE = new Set(['sw.js', 'theme.js', 'manifest.webmanifest', 'offline.html', 'reporter/hub-reporter.ps1']);

export async function registerWeb(app: FastifyInstance, root: string) {
  const indexFile = join(root, 'index.html');
  if (!existsSync(indexFile)) {
    app.log.warn({ root }, 'no built web app: `/` shows a bare page');
    return null;
  }
  const index = readFileSync(indexFile, 'utf8');
  // One route per built file (no catch-all), so /api and /auth stay ours.
  await app.register(fastifyStatic, {
    root,
    wildcard: false,
    index: false,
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
