// The built web app (Vite output in dist/web). Its assets are public (no
// data in them); the page itself is only sent to a signed-in member, by the
// `/` route of src/auth/routes.ts.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';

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
    // Vite fingerprints asset names: they never change once built.
    setHeaders: (res, path) => {
      if (path.includes(`${join(root, 'assets')}`)) res.header('cache-control', 'public, max-age=31536000, immutable');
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
