import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { githubAccess } from '../../src/config/config.js';
import { createTokenClient, writeScopes } from '../../src/github/client.js';

describe('token scopes', () => {
  it('accepts no scope and read-only scopes', () => {
    expect(writeScopes('')).toEqual([]);
    expect(writeScopes('read:org, read:project')).toEqual([]);
    expect(writeScopes('read:org,user:email')).toEqual([]);
  });

  it('names the scopes that allow writing', () => {
    expect(writeScopes('read:org, repo, workflow')).toEqual(['repo', 'workflow']);
    expect(writeScopes('public_repo')).toEqual(['public_repo']);
    expect(writeScopes('project, admin:org')).toEqual(['project', 'admin:org']);
  });
});

describe('GitHub access', () => {
  const github = (o: { appId?: string; privateKey?: string; token?: string }) => ({
    github: {
      appId: o.appId ?? null,
      privateKey: o.privateKey ?? null,
      token: o.token ?? null,
      webhookSecret: 'x',
      clientId: null,
      clientSecret: null,
    },
  });

  it('prefers the App, then a token', () => {
    expect(githubAccess(github({ appId: '1', privateKey: 'k', token: 't' }))).toBe('app');
    expect(githubAccess(github({ token: 't' }))).toBe('token');
    expect(githubAccess(github({ appId: '1', token: 't' }))).toBe('token');
    expect(githubAccess(github({}))).toBe('none');
  });
});

describe('token client', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  /** A fake api.github.com answering GET /user with these scopes (none for fine-grained). */
  async function fakeGitHub(scopes: string | null) {
    const seen: { method?: string; url?: string; auth?: string }[] = [];
    server = createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (scopes !== null) headers['x-oauth-scopes'] = scopes;
      res.writeHead(200, headers).end(JSON.stringify({ login: 'hub-reader' }));
    });
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}`, seen };
  }

  it('accepts a read-only classic token and says whose it is', async () => {
    const { baseUrl, seen } = await fakeGitHub('read:org, read:project');
    const c = await createTokenClient('ghp_test', { baseUrl });
    expect(c.login).toBe('hub-reader');
    expect(c.scopes).toEqual(['read:org', 'read:project']);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/user', auth: 'token ghp_test' });
  });

  it('accepts a fine-grained token, whose scopes it cannot read', async () => {
    const { baseUrl } = await fakeGitHub(null);
    expect((await createTokenClient('github_pat_test', { baseUrl })).scopes).toBeNull();
  });

  it('refuses a token that could write', async () => {
    const { baseUrl } = await fakeGitHub('read:org, repo');
    await expect(createTokenClient('ghp_test', { baseUrl })).rejects.toThrow(/write scopes \(repo\)/);
  });
});
