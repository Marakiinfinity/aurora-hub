import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerWeb } from '../../src/http/web.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function serve(index: string) {
  const root = mkdtempSync(join(tmpdir(), 'hub-web-'));
  dirs.push(root);
  writeFileSync(join(root, 'index.html'), index);
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'assets', 'index-AAA.js'), 'console.log(1)');
  const app = Fastify();
  const serveApp = await registerWeb(app, root);
  app.get('/', async (_req, reply) => serveApp?.(reply));
  return app;
}

describe('the page', () => {
  it('is served at / only, not as /index.html without the sign-in and the CSP', async () => {
    const app = await serve('<html><head></head></html>');
    expect((await app.inject({ url: '/' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/index.html' })).statusCode).toBe(404);
    // The other built files still are, as before.
    const asset = await app.inject({ url: '/assets/index-AAA.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    await app.close();
  });
});

describe('the build id', () => {
  it('is in the page and at /api/version, and changes with the build', async () => {
    const a = await serve('<html><head><script src="/assets/index-AAA.js"></script></head></html>');
    const page = (await a.inject({ url: '/' })).body;
    const version = await a.inject({ url: '/api/version' });
    expect(version.headers['cache-control']).toBe('no-store');
    const { build } = version.json();
    expect(build).toMatch(/^[0-9a-f]{12}$/);
    expect(page).toContain(`<meta name="hub-build" content="${build}" /></head>`);

    const b = await serve('<html><head><script src="/assets/index-BBB.js"></script></head></html>');
    expect((await b.inject({ url: '/api/version' })).json().build).not.toBe(build);
    await a.close();
    await b.close();
  });
});
