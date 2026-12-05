// The Hub as an MCP server (`POST /mcp`), for people's agents: a few
// read-only tools that answer exactly what the same token reads over HTTP,
// as each tool asks the read API itself with the caller's own credentials.
//
// Streamable HTTP, JSON answers only, no session, both eras of the spec:
//   - 2026-07-28 (modern): no handshake; every request names its version in
//     `MCP-Protocol-Version` and its method in `Mcp-Method` (and a tool's
//     name in `Mcp-Name`), checked against the body; `server/discover` says
//     what the server is.
//   - 2025-11-25 and before (legacy): `initialize` picks the version, then
//     `MCP-Protocol-Version` on what follows (2025-03-26 when absent).
// GET and DELETE are 405: there is no stream to open, nor a session to end.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HATS } from '../access/access.js';
import { AGENT_STAGES, type AgentToday, agentTodayMarkdown, UNTRUSTED_NOTE } from '../widgets/agent-today.js';
import { agentTodaySchema } from './openapi.js';

export const MODERN_VERSIONS = ['2026-07-28'] as const;
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
const SUPPORTED: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
/** What a legacy request without the header is taken for (2025-11-25 transports). */
const HEADERLESS = '2025-03-26';

const SERVER_INFO = { name: 'aurora-hub', title: 'Aurora Hub', version: '1' };
const INSTRUCTIONS =
  "The Aurora Hub of the reader's team: their Today (what to do now and next), issues, pull requests, search and " +
  `the issues offered to them to take. Read-only. ${UNTRUSTED_NOTE}`;

/** JSON-RPC and MCP error codes. */
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

interface Rpc {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: { name?: unknown; arguments?: unknown; protocolVersion?: unknown; _meta?: Record<string, unknown> };
}

type Era = 'modern' | 'legacy';

/** A tool: its description for `tools/list`, and how it asks the read API. */
interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  outputSchema?: object;
  /** The read API's address for these arguments, or an error to give back. */
  url: (args: Record<string, unknown>) => string | { error: string };
  /** The text an agent reads; the JSON is the structured content. */
  text?: (data: unknown) => string;
}

const positive = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null);

export const TOOLS: Tool[] = [
  {
    name: 'today',
    title: 'Today',
    description:
      "The reader's Today: what to do now, what is next, and what waits on others, each item with its next step. " +
      'Narrow it to one of their roles or to some stages.',
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', enum: [...HATS, 'all'], description: 'One of their roles; all by default.' },
        stages: {
          type: 'array',
          items: { type: 'string', enum: [...AGENT_STAGES] },
          description: 'The stages to list; all four by default. The counts stay whole.',
        },
      },
      additionalProperties: false,
    },
    outputSchema: agentTodaySchema(),
    url: (a) => {
      const q = new URLSearchParams({ format: 'json' });
      if (a.role !== undefined) q.set('role', String(a.role));
      if (a.stages !== undefined) {
        if (!Array.isArray(a.stages)) return { error: 'stages is a list' };
        q.set('stage', a.stages.join(','));
      }
      return `/api/v1/today?${q}`;
    },
    text: (data) => agentTodayMarkdown(data as AgentToday),
  },
  {
    name: 'issue',
    title: 'An issue',
    description:
      'One issue: its board column, Priority, people, epic, and the pull requests on it. Not its text: GitHub has it.',
    inputSchema: {
      type: 'object',
      properties: { number: { type: 'integer', minimum: 1 } },
      required: ['number'],
      additionalProperties: false,
    },
    url: (a) => (positive(a.number) ? `/api/issues/${a.number}` : { error: 'number is an issue number' }),
  },
  {
    name: 'pull_request',
    title: 'A pull request',
    description:
      'One pull request: its branch, checks, last review and what its description misses; merged and closed ones too.',
    inputSchema: {
      type: 'object',
      properties: { number: { type: 'integer', minimum: 1 } },
      required: ['number'],
      additionalProperties: false,
    },
    url: (a) => (positive(a.number) ? `/api/prs/${a.number}` : { error: 'number is a pull request number' }),
  },
  {
    name: 'search',
    title: 'Search',
    description:
      'Pull requests, issues, milestones and TASKS.md lines holding the words, with filters such as ' +
      '`author:`, `label:`, `is:open`, `pr:` or `issue:`.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1 } },
      required: ['query'],
      additionalProperties: false,
    },
    url: (a) =>
      typeof a.query === 'string' && a.query.trim()
        ? `/api/search?${new URLSearchParams({ q: a.query })}`
        : { error: 'query is some words' },
  },
  {
    name: 'contribute',
    title: 'Issues to take',
    description:
      'The issues offered to the reader to take, the ones they claimed, and where their own pull requests stand; ' +
      "a planner gets everyone's.",
    inputSchema: { type: 'object', additionalProperties: false },
    url: () => '/api/contribute',
  },
];

const toolList = () =>
  TOOLS.map(({ name, title, description, inputSchema, outputSchema }) => ({
    name,
    title,
    description,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }));

export interface McpOptions {
  /** The Hub's address: a browser page from anywhere else is refused (DNS rebinding). */
  publicUrl: string;
}

export async function registerMcp(app: FastifyInstance, o: McpOptions) {
  const origin = new URL(o.publicUrl).origin;
  const fromElsewhere = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin && req.headers.origin !== origin)
      return reply.code(403).send({ jsonrpc: '2.0', error: { code: INVALID_REQUEST, message: 'origin refused' } });
  };

  for (const method of ['GET', 'DELETE'] as const)
    app.route({
      method,
      url: '/mcp',
      handler: async (_req, reply) =>
        reply.code(405).header('allow', 'POST').send({ error: 'POST JSON-RPC to /mcp; there is no stream or session' }),
    });

  app.post('/mcp', { preHandler: [fromElsewhere, app.requireUser] }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const fail = (status: number, id: Rpc['id'], code: number, message: string, data?: unknown) =>
      reply.code(status).send({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

    const body = req.body as Rpc | Rpc[] | undefined;
    if (Array.isArray(body)) return fail(400, null, INVALID_REQUEST, 'one message per request: no batches');
    if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string')
      return fail(400, null, INVALID_REQUEST, 'not a JSON-RPC 2.0 message');
    const { id, method } = body;
    // A notification (no id) is taken and needs no answer.
    if (id === undefined) return reply.code(202).send();

    // Legacy's handshake: the version the client asks for when it's ours, else our latest legacy one.
    if (method === 'initialize') {
      const asked = body.params?.protocolVersion;
      const protocolVersion = (LEGACY_VERSIONS as readonly unknown[]).includes(asked)
        ? (asked as string)
        : LEGACY_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        },
      };
    }

    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : undefined;
    };
    const version = header('mcp-protocol-version') ?? HEADERLESS;
    if (!SUPPORTED.includes(version))
      return fail(400, id, UNSUPPORTED_VERSION, 'Unsupported protocol version', {
        supported: SUPPORTED,
        requested: version,
      });
    const era: Era = (MODERN_VERSIONS as readonly string[]).includes(version) ? 'modern' : 'legacy';
    if (era === 'modern') {
      const meta = body.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
      if (meta !== undefined && meta !== version)
        return fail(
          400,
          id,
          HEADER_MISMATCH,
          `Header mismatch: MCP-Protocol-Version is ${version}, _meta says ${meta}`,
        );
      if (header('mcp-method') !== method)
        return fail(400, id, HEADER_MISMATCH, `Header mismatch: Mcp-Method must be ${method}`);
      if (method === 'tools/call' && header('mcp-name') !== body.params?.name)
        return fail(400, id, HEADER_MISMATCH, 'Header mismatch: Mcp-Name must be the tool name');
    }
    const done = (result: Record<string, unknown>, cache = false) => ({
      jsonrpc: '2.0',
      id,
      result:
        era === 'modern'
          ? { resultType: 'complete', ...result, ...(cache ? { ttlMs: 3_600_000, cacheScope: 'public' } : {}) }
          : result,
    });

    switch (method) {
      case 'server/discover':
        return done(
          {
            supportedVersions: SUPPORTED,
            capabilities: { tools: {} },
            instructions: INSTRUCTIONS,
            _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
          },
          true,
        );
      case 'ping':
        return done({});
      case 'tools/list':
        return done({ tools: toolList() }, true);
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === body.params?.name);
        if (!tool) return fail(200, id, INVALID_PARAMS, `Unknown tool: ${String(body.params?.name)}`);
        const args = body.params?.arguments ?? {};
        if (typeof args !== 'object' || Array.isArray(args))
          return fail(200, id, INVALID_PARAMS, 'arguments is an object');
        return done(await call(app, req, tool, args as Record<string, unknown>));
      }
      default:
        return fail(era === 'modern' ? 404 : 200, id, METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  });
}

/** A tool's answer: the read API's, asked with the caller's own credentials, so it holds what they may see. */
async function call(app: FastifyInstance, req: FastifyRequest, tool: Tool, args: Record<string, unknown>) {
  const url = tool.url(args);
  const failed = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
  if (typeof url !== 'string') return failed(url.error);
  const headers: Record<string, string> = {};
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  const res = await app.inject({ method: 'GET', url, headers });
  if (res.statusCode !== 200) {
    let message = `${res.statusCode}`;
    try {
      message = (res.json() as { error?: string }).error ?? message;
    } catch {}
    return failed(message);
  }
  const data: unknown = res.json();
  const json = JSON.stringify(data);
  return {
    content: tool.text
      ? [{ type: 'text', text: tool.text(data) }]
      : [
          { type: 'text', text: UNTRUSTED_NOTE },
          { type: 'text', text: json },
        ],
    structuredContent: data,
  };
}
