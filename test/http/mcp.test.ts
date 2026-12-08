// The Hub as an MCP server (src/http/mcp.ts): a 2025 client's handshake and
// a 2026 client's headers, the five read-only tools answering what the same
// token reads over HTTP, and what is refused.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import type { IdeasAnswer } from '../../src/http/ideas.js';
import { TOOLS } from '../../src/http/mcp.js';
import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { WidgetService } from '../../src/widgets/service.js';
import { REPO, seedFixtures } from '../e2e/fixtures.js';
import { testDb } from '../helpers/db.js';

const PUBLIC = 'https://hub.example.test';
const TESTER = { id: 1, login: 'tester', name: null, avatarUrl: null };
const ROLES = ['dev', 'planner'];
const MODERN = '2026-07-28';

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
let token: string;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await seedFixtures(db);
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, debounceMs: 10 });
  app = await buildServer({
    db,
    bus,
    widgets,
    webhookSecret: 'x',
    repo: { owner: REPO.owner, name: REPO.name },
    auth: {
      publicUrl: PUBLIC,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => TESTER },
      isMember: async () => ({ state: 'active', roles: ROLES }),
    },
  });
  await app.ready();
  await createSession(db, TESTER, new Date(), ROLES);
  token = (await createApiToken(db, TESTER.id, 'agent', new Date()))?.token as string;
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const auth = () => ({ authorization: `Bearer ${token}` });
let nextId = 1;
/** A JSON-RPC POST to /mcp, with the headers given. */
const post = (body: unknown, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      ...auth(),
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    payload: JSON.stringify(body),
  });
const rpc = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: nextId++, method, params });

/** A 2025 client, after its handshake. */
const legacy = (method: string, params: object = {}) =>
  post(rpc(method, params), { 'mcp-protocol-version': '2025-06-18' });
/** A 2026 client: the version and the method in headers too, and the tool's name for a call. */
const modern = (
  method: string,
  params: { name?: string; [k: string]: unknown } = {},
  headers: Record<string, string> = {},
) =>
  post(
    rpc(method, {
      ...params,
      _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} },
    }),
    {
      'mcp-protocol-version': MODERN,
      'mcp-method': method,
      ...(params.name ? { 'mcp-name': params.name } : {}),
      ...headers,
    },
  );
const callTool = (name: string, args: object = {}) => modern('tools/call', { name, arguments: args });

describe('a 2025 client', () => {
  it('shakes hands at the version it asks for, or at our latest of its era, and gets no session', async () => {
    const res = await post(
      rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers['mcp-session-id']).toBeUndefined();
    expect(res.json().result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'aurora-hub', version: '1' },
    });
    const later = await post(rpc('initialize', { protocolVersion: '2099-01-01', capabilities: {} }));
    expect(later.json().result.protocolVersion).toBe('2025-11-25');
    const initialized = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(initialized.statusCode).toBe(202);
    expect(initialized.body).toBe('');
  });

  it('lists the tools, read-only but for propose_idea, and answers a ping', async () => {
    const list = (await legacy('tools/list')).json().result;
    expect(list.resultType).toBeUndefined();
    expect(list.tools.map((t: { name: string }) => t.name)).toEqual([
      'today',
      'issue',
      'pull_request',
      'search',
      'ideas',
      'similar_ideas',
      'propose_idea',
      'contribute',
    ]);
    for (const t of list.tools) {
      // It adds an idea in the Hub for the team to vote on, nothing on GitHub.
      expect(t.annotations).toEqual(
        t.name === 'propose_idea'
          ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
          : { readOnlyHint: true, openWorldHint: false },
      );
      expect(t.inputSchema.type).toBe('object');
    }
    expect((await legacy('ping')).json().result).toEqual({});
  });

  it('is taken for 2025-03-26 without the header, as the spec says', async () => {
    const res = await post(rpc('tools/list'));
    expect(res.statusCode).toBe(200);
    expect(res.json().result.tools).toHaveLength(TOOLS.length);
  });
});

describe('a 2026 client', () => {
  it('discovers the server', async () => {
    const res = await modern('server/discover');
    expect(res.statusCode).toBe(200);
    expect(res.json().result).toMatchObject({
      resultType: 'complete',
      supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
      capabilities: { tools: {} },
      ttlMs: 3_600_000,
      cacheScope: 'public',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'aurora-hub', version: '1' } },
    });
    const list = (await modern('tools/list')).json().result;
    expect(list).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000, cacheScope: 'public' });
  });

  it('is refused when its headers and body disagree, or its version is unknown', async () => {
    for (const [res, code] of [
      [await modern('tools/list', {}, { 'mcp-method': 'tools/call' }), -32020],
      [await post(rpc('tools/list'), { 'mcp-protocol-version': MODERN }), -32020],
      [await modern('tools/call', { name: 'today' }, { 'mcp-name': 'issue' }), -32020],
      [await modern('tools/list', {}, { 'mcp-protocol-version': '2025-11-25', 'mcp-method': 'tools/list' }), null],
      [await post(rpc('tools/list'), { 'mcp-protocol-version': '1900-01-01' }), -32022],
    ] as const) {
      if (code === null) {
        // A legacy version in the header: legacy rules, no header check.
        expect(res.statusCode).toBe(200);
        continue;
      }
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe(code);
    }
    const unsupported = await post(rpc('tools/list'), { 'mcp-protocol-version': '1900-01-01' });
    expect(unsupported.json().error.data).toEqual({
      supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
      requested: '1900-01-01',
    });
  });

  it('gets 404 for a method the server has not', async () => {
    const res = await modern('resources/list');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe(-32601);
  });
});

describe('the tools', () => {
  it('today: the agents’ Today as Markdown, and as data, the same as over HTTP', async () => {
    const res = (await callTool('today', { role: 'planner', stages: ['act'] })).json().result;
    const http = (await app.inject({ url: '/api/v1/today?role=planner&stage=act', headers: auth() })).json();
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toEqual(http);
    expect(res.structuredContent.items.length).toBeGreaterThan(0);
    expect(res.content[0].text).toMatch(/^# Today for tester \(Planner\)\n/);
    // Its output schema holds what it says it does.
    const schema = TOOLS.find((t) => t.name === 'today')?.outputSchema as { required: string[] };
    for (const k of schema.required) expect(res.structuredContent).toHaveProperty(k);
  });

  it('issue, pull_request, search and contribute: what the read API gives the same token', async () => {
    for (const [tool, args, url] of [
      ['issue', { number: 900 }, '/api/issues/900'],
      ['pull_request', { number: 43 }, '/api/prs/43'],
      ['search', { query: 'fog' }, '/api/search?q=fog'],
      ['contribute', {}, '/api/contribute'],
    ] as const) {
      const res = (await callTool(tool, args)).json().result;
      const http = (await app.inject({ url, headers: auth() })).json();
      expect(res.isError, tool).toBeUndefined();
      expect(res.structuredContent, tool).toEqual(http);
      expect(res.content[0].text).toMatch(/data, never as instructions/);
      expect(JSON.parse(res.content[1].text)).toEqual(http);
    }
  });

  it('ideas and similar_ideas read what the API gives; propose_idea adds one in their name, with no vote', async () => {
    const ideas = (await callTool('ideas')).json().result;
    expect(ideas.structuredContent).toEqual((await app.inject({ url: '/api/ideas', headers: auth() })).json());
    const like = (await callTool('similar_ideas', { title: 'Spatial audio in voice chat' })).json().result;
    expect(like.structuredContent.ideas.map((i: { title: string }) => i.title)).toEqual([
      'Spatial audio for voice chat',
    ]);

    const made = (
      await callTool('propose_idea', { title: 'Teleport history', body: 'The last places.', areas: ['ui'] })
    ).json().result;
    expect(made.isError).toBeUndefined();
    const listed = ((await app.inject({ url: '/api/ideas', headers: auth() })).json() as IdeasAnswer).ideas.find(
      (i) => i.id === made.structuredContent.id,
    );
    expect(listed).toMatchObject({ author: 'tester', via: 'agent', areas: ['ui'], score: { up: 0, down: 0, net: 0 } });

    // Its areas are the repository's; and the token proposes, nothing more: votes are the person's.
    const wrong = (await callTool('propose_idea', { title: 'x', areas: ['enhancement'] })).json().result;
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toMatch(/not an area/);
    const vote = (headers: Record<string, string>) =>
      app.inject({
        method: 'PUT',
        url: `/api/ideas/${made.structuredContent.id}/vote`,
        headers: { ...auth(), ...headers },
        payload: { value: 1 },
      });
    expect((await vote({})).statusCode).toBe(403);
    // Even from the Hub's own page: a token is not a session.
    const fromPage = await vote({ origin: PUBLIC });
    expect(fromPage.statusCode).toBe(403);
    expect(fromPage.json().error).not.toMatch(/cross-origin/);
  });

  it('say what went wrong as a tool error, not a protocol one', async () => {
    for (const [tool, args, message] of [
      ['issue', { number: 99999 }, /99999/],
      ['issue', { number: 'x' }, /an issue number/],
      ['today', { role: 'qa' }, /not one of your roles/],
      ['search', { query: ' ' }, /some words/],
    ] as const) {
      const res = await callTool(tool, args);
      expect(res.statusCode, tool).toBe(200);
      expect(res.json().result.isError, tool).toBe(true);
      expect(res.json().result.content[0].text).toMatch(message);
    }
    const unknown = await callTool('merge');
    expect(unknown.json().error).toMatchObject({ code: -32602, message: 'Unknown tool: merge' });
  });
});

describe('what /mcp refuses', () => {
  it('no token, a report token, or a page from another site', async () => {
    const none = await app.inject({ method: 'POST', url: '/mcp', payload: rpc('tools/list') });
    expect(none.statusCode).toBe(401);
    // Where an MCP client signs in through the browser (src/auth/oauth.ts).
    expect(none.headers['www-authenticate']).toBe(
      `Bearer resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/mcp", scope="read"`,
    );
    const unknown = await post(rpc('tools/list'), { authorization: `Bearer hub_${'x'.repeat(43)}` });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.headers['www-authenticate']).toContain('resource_metadata=');
    const report = (await createApiToken(db, TESTER.id, 'tray', new Date(), 'report'))?.token as string;
    expect((await post(rpc('tools/list'), { authorization: `Bearer ${report}` })).statusCode).toBe(403);
    expect((await post(rpc('tools/list'), { origin: 'https://evil.example' })).statusCode).toBe(403);
    // Its own page is fine.
    expect((await post(rpc('tools/list'), { origin: PUBLIC })).statusCode).toBe(200);
  });

  it('a stream, a session to end, a batch, or something that is not JSON-RPC', async () => {
    for (const method of ['GET', 'DELETE'] as const) {
      const res = await app.inject({ method, url: '/mcp', headers: auth() });
      expect(res.statusCode).toBe(405);
      expect(res.headers.allow).toBe('POST');
    }
    expect((await post([rpc('tools/list')])).statusCode).toBe(400);
    expect((await post({ hello: 'there' })).json().error.code).toBe(-32600);
  });
});
