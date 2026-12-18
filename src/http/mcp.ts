// The Hub as an MCP server (`POST /mcp`), for people's agents: tools that
// answer exactly what the same token reads over HTTP, as each tool asks the
// API itself with the caller's own credentials. A few write, in the Hub
// only: `propose_idea` (a feature idea the team then votes on) and the
// drafts. `set_status` is answered here: the reporter's Claude hook (the
// desktop app's or hub-reporter.ps1's) records it on the caller's PC and its
// report brings it.
//
// Streamable HTTP, JSON answers only, no session, both eras of the spec:
//   - 2026-07-28 (modern): no handshake; every request names its version in
//     `MCP-Protocol-Version` and its method in `Mcp-Method` (and a tool's
//     name in `Mcp-Name`), checked against the body; `server/discover` says
//     what the server is.
//   - 2025-11-25 and before (legacy): `initialize` picks the version, then
//     `MCP-Protocol-Version` on what follows (2025-03-26 when absent).
// GET and DELETE are 405: there is no stream to open, nor a session to end.
//
// Tools answer Markdown (./mcp-text.ts) with the JSON as structured
// content; prompts (./mcp-prompts.ts) carry the data they are about.
//
// The credential is a read token, pasted or got by signing in: a 401 names
// the protected resource's metadata, where an MCP client finds how to sign
// in through the browser (src/auth/oauth.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HATS } from '../access/access.js';
import { resourceMetadataUrl } from '../auth/oauth.js';
import type { Similar } from '../ideas/store.js';
import { AGENT_STAGES, type AgentToday, agentTodayMarkdown, UNTRUSTED_NOTE } from '../widgets/agent-today.js';
import type { ContributeModel } from '../widgets/contribute.js';
import type { IssueDetail } from '../widgets/pages.js';
import { BOARD_STATUSES } from '../widgets/phase2.js';
import type { ReleasesModel } from '../widgets/releases.js';
import { STATUS_MAX, statusText } from '../work/status.js';
import type { BoardAnswer } from './browse.js';
import type { IdeasAnswer } from './ideas.js';
import { PROMPTS, promptList, type Read } from './mcp-prompts.js';
import {
  boardMarkdown,
  contributeMarkdown,
  draftedMarkdown,
  ideasMarkdown,
  issueMarkdown,
  prMarkdown,
  proposedMarkdown,
  qaMarkdown,
  releasesMarkdown,
  searchMarkdown,
  similarMarkdown,
} from './mcp-text.js';
import { agentTodaySchema } from './openapi.js';
import type { PrDetail } from './pr-detail.js';
import type { SearchAnswer } from './search.js';

export const MODERN_VERSIONS = ['2026-07-28'] as const;
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
const SUPPORTED: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
/** What a legacy request without the header is taken for (2025-11-25 transports). */
const HEADERLESS = '2025-03-26';

const SERVER_INFO = { name: 'aurora-hub', title: 'Aurora Hub', version: '1' };
const INSTRUCTIONS =
  "The Aurora Hub of the reader's team: their Today (what to do now and next), issues, pull requests, search and " +
  'the issues offered to them to take, and the feature ideas the team votes on. Read-only, but for ' +
  `propose_idea, which adds an idea for the team to vote on (never anything on GitHub), the drafts, and set_status, ` +
  `the session's status line on the Hub; a QA's Test bench, the ` +
  `releases with their PRs, and the board's lists. Prompts: start (a work ` +
  `session), next (what to take), pr (where a PR stands), idea (draft a feature idea). ${UNTRUSTED_NOTE}`;

/** JSON-RPC and MCP error codes. */
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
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
  url?: (args: Record<string, unknown>) => string | { error: string };
  /**
   * A tool answered here, without the API: `set_status`, which the desktop
   * app's hook records on the caller's PC, as the Hub can't tell which of
   * their sessions called it.
   */
  local?: (args: Record<string, unknown>) => { data: unknown } | { error: string };
  /** A tool that writes: POSTs `body(args)` to its address. Read-only otherwise (GET). */
  body?: (args: Record<string, unknown>) => object;
  /** A write that takes something away (a draft discarded). */
  destructive?: boolean;
  /** The text an agent reads; the JSON is the structured content. */
  text?: (data: unknown, args: Record<string, unknown>) => string;
}

/**
 * A board list as the API names it, whatever the case an agent wrote: the
 * board's columns and `epics`/`all`. Another column (the board may have more)
 * goes as written; the answer then names the lists there are.
 */
const boardList = (v: unknown) => {
  const asked = typeof v === 'string' ? v.trim() : '';
  if (!asked) return 'all';
  const known = [...BOARD_STATUSES, 'epics', 'all'].find((k) => k.toLowerCase() === asked.toLowerCase());
  return known ?? (/^all open$/i.test(asked) ? 'all' : asked);
};

const positive = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : null);

export const TOOLS: Tool[] = [
  {
    name: 'today',
    title: 'Today',
    description:
      "The reader's Today: what to do now, what is next, and what waits on others, each item with its next step. " +
      'Narrow it to one of their roles or to some stages: `act` and `next` are Act now and Up next.',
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
    text: (data) => issueMarkdown(data as IssueDetail),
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
    text: (data, a) => prMarkdown(data as PrDetail, a.number as number),
  },
  {
    name: 'search',
    title: 'Search',
    description:
      "Pull requests, issues, milestones and the Viewer's tasks (It's a Plan) holding the words, with filters such as " +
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
    text: (data) => searchMarkdown(data as SearchAnswer),
  },
  {
    name: 'ideas',
    title: 'Feature ideas',
    description:
      'The feature ideas the team votes on: each with its score (up minus down votes), its area labels, the ' +
      'planner who approved it, and once approved its GitHub issue and the pull requests that close or refer ' +
      'to it. Votes never approve an idea: a planner does. `areas` lists the area labels an idea picks from.',
    inputSchema: { type: 'object', additionalProperties: false },
    url: () => '/api/ideas',
    text: (data) => ideasMarkdown(data as IdeasAnswer),
  },
  {
    name: 'similar_ideas',
    title: 'Ideas and issues like a title',
    description:
      'The open issues and the ideas whose titles look like this one: check them before proposing an idea, ' +
      'so the team gets no duplicate.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string', minLength: 1 } },
      required: ['title'],
      additionalProperties: false,
    },
    url: (a) =>
      typeof a.title === 'string' && a.title.trim()
        ? `/api/ideas/similar?${new URLSearchParams({ q: a.title })}`
        : { error: 'title is some words' },
    text: (data, a) => similarMarkdown(data as Similar, a.title as string),
  },
  {
    name: 'propose_idea',
    title: 'Propose a feature idea',
    description:
      "Adds a feature idea, in the reader's name, for the team to vote on; it starts with no vote, the reader " +
      'votes on the Ideas page. Once a planner approves it, the Hub opens its feature request issue on ' +
      'GitHub with its title, description and areas as written, so write it as the repository wants an issue: ' +
      'in English; a title saying what the feature is; a description saying why it helps and how it could work ' +
      '(Markdown); name other viewers by their names (Firestorm, the Second Life viewer); name no AI assistant ' +
      "and don't say it was written by one; mention no one with @. Check similar_ideas first. `areas`: one or " +
      'more of the area labels the ideas tool lists. The answer gives its id and what already looks like it.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 120 },
        body: { type: 'string', maxLength: 4000 },
        areas: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['title', 'areas'],
      additionalProperties: false,
    },
    url: () => '/api/ideas',
    body: (a) => ({ title: a.title, body: a.body ?? '', areas: a.areas }),
    text: (data) => proposedMarkdown(data as { id: number; similar: Similar }),
  },
  {
    name: 'contribute',
    title: 'Issues to take',
    description:
      'The issues offered to the reader to take, the ones they claimed, and where their own pull requests stand; ' +
      "a planner gets everyone's.",
    inputSchema: { type: 'object', additionalProperties: false },
    url: () => '/api/contribute',
    text: (data) => contributeMarkdown(data as ContributeModel),
  },
  {
    name: 'draft',
    title: 'Draft a comment, a close, a reopen or a QA report',
    description:
      'Drafts, on an issue, what the reader would post on GitHub: it is kept on the Hub for them to read, edit and ' +
      'post themselves, or discard; nothing reaches GitHub until they do. One draft per issue: a new one replaces ' +
      'theirs. `kind`: `comment`; `close` (the summary posted first, then the issue closed: `reason` completed, ' +
      'not_planned or duplicate with `duplicate_of`; for planners and maintainers, on an issue no open PR names and not an epic); ' +
      '`reopen` (why, then reopened; planners and maintainers); `report` (a QA report, `verdict` pass or fail, for ' +
      "the issue's QA with a test under way on it; Pass only with every step passed or skipped, and it closes " +
      "nothing: the issue waits for a planner in the closing queue; the Hub starts it with its verdict line). Write as the repository's procedure asks: in English, facts " +
      "only; name no AI assistant and don't say it was written by one; mention no one with @. A close says what " +
      'fixed it (the PRs) and the version that has it; a report says what was tested, on which build, and what ' +
      'failed. The answer says where the draft waits.',
    inputSchema: {
      type: 'object',
      properties: {
        issue: { type: 'integer', minimum: 1 },
        kind: { type: 'string', enum: ['comment', 'close', 'reopen', 'report'] },
        text: { type: 'string', minLength: 1 },
        reason: { type: 'string', enum: ['completed', 'not_planned', 'duplicate'] },
        duplicate_of: { type: 'integer', minimum: 1 },
        verdict: { type: 'string', enum: ['pass', 'fail'] },
      },
      required: ['issue', 'kind', 'text'],
      additionalProperties: false,
    },
    url: (a) => {
      const n = positive(a.issue);
      if (!n) return { error: 'issue is an issue number' };
      return a.kind === 'report' ? `/api/qa/test/${n}/run/draft` : `/api/issues/${n}/draft`;
    },
    body: (a) => ({
      kind: a.kind,
      text: a.text,
      ...(a.reason !== undefined ? { reason: a.reason } : {}),
      ...(a.duplicate_of !== undefined ? { duplicateOf: a.duplicate_of } : {}),
      ...(a.verdict !== undefined ? { verdict: a.verdict } : {}),
    }),
    text: (data) => draftedMarkdown(data as { issue: number; draft: { kind: string } }),
  },
  {
    name: 'discard_draft',
    title: 'Discard a draft',
    description: "Drops the reader's draft waiting on an issue, whatever its kind.",
    inputSchema: {
      type: 'object',
      properties: { issue: { type: 'integer', minimum: 1 } },
      required: ['issue'],
      additionalProperties: false,
    },
    url: (a) => {
      const n = positive(a.issue);
      return n ? `/api/issues/${n}/draft/discard` : { error: 'issue is an issue number' };
    },
    body: () => ({}),
    destructive: true,
    text: (_data, a) => `The draft on #${a.issue} is discarded.\n`,
  },
  {
    name: 'test_bench',
    title: 'Test bench',
    description:
      "A QA's Test bench: the issues given to the reader to test, whether each fix is in a published build (the " +
      "nightly or a stable one), its PR's How to test steps and the reader's test under way, the latest builds, and " +
      'crashes since the latest nightly; with the QA counts. ' +
      'For someone whose access shows QA work.',
    inputSchema: { type: 'object', additionalProperties: false },
    url: () => '/api/qa',
    text: (data) => qaMarkdown(data as Parameters<typeof qaMarkdown>[0]),
  },
  {
    name: 'releases',
    title: 'Releases',
    description:
      'The stable releases, newest first, each with the pull requests merged in it, and what merged since the ' +
      'latest one (what the next release will carry).',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'integer', minimum: 1, maximum: 50, description: 'How many releases; 3 by default.' },
      },
      additionalProperties: false,
    },
    url: (a) => {
      if (a.count === undefined) return '/api/releases?count=3';
      const n = positive(a.count);
      return n && n <= 50 ? `/api/releases?count=${n}` : { error: 'count is 1 to 50' };
    },
    text: (data) => releasesMarkdown(data as ReleasesModel),
  },
  {
    name: 'board',
    title: 'The board',
    description:
      "The repository's open issues, one list at a time: a board column (its Status, such as `Todo` or " +
      '`In progress`), `epics`, or `all` (the default, every open issue); by Priority, Triage oldest first. ' +
      'Narrowed by up to 8 words (number, title, labels, assignees, type, Priority, Status) and to the ' +
      "reader's own (assigned or claimed) with `mine`. Every list comes with its count and the name to ask for it.",
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', minLength: 1, description: 'A board Status, `epics` or `all`.' },
        words: { type: 'string', description: 'Words every issue must match.' },
        mine: { type: 'boolean', description: 'Only the issues assigned to the reader or claimed by them.' },
      },
      additionalProperties: false,
    },
    url: (a) => {
      for (const k of ['list', 'words'] as const)
        if (a[k] !== undefined && typeof a[k] !== 'string') return { error: `${k} is some words` };
      if (a.mine !== undefined && typeof a.mine !== 'boolean') return { error: 'mine is true or false' };
      const q = new URLSearchParams({ list: boardList(a.list) });
      if (typeof a.words === 'string' && a.words.trim()) q.set('q', a.words);
      if (a.mine) q.set('mine', '1');
      return `/api/board?${q}`;
    },
    text: (data, a) => boardMarkdown(data as BoardAnswer, boardList(a.list)),
  },
  {
    name: 'set_status',
    title: 'Set your status',
    description:
      `What this session is doing, in a few words: one line, at most ${STATUS_MAX} characters, such as ` +
      '"writing the HUD scaling tests" or "waiting for CI on PR #43". The Hub shows it beside the session on its ' +
      "task, its PR and its issue, to anyone who may see them: write what you do, never a secret, a person's data " +
      'or a path outside the repository. Set it when the work changes course; an empty text clears it. The reporter ' +
      "on the reader's PC records it (the desktop app's Claude hook, or hub-reporter.ps1's from version 10): " +
      'without one, the Hub shows nothing.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 1000 } },
      required: ['text'],
      additionalProperties: false,
    },
    local: (a) => {
      if (typeof a.text !== 'string') return { error: 'text is some words' };
      return { data: { status: statusText(a.text) || null } };
    },
    text: (data) => {
      const { status } = data as { status: string | null };
      return status
        ? `Your status is "${status}". The Hub shows it once your PC's reporter (the desktop app or hub-reporter.ps1) reports it, within a minute.\n`
        : "Your status is cleared on the Hub once your PC's reporter (the desktop app or hub-reporter.ps1) reports it.\n";
    },
  },
];

const toolList = () =>
  TOOLS.map(({ name, title, description, inputSchema, outputSchema, body, local, destructive }) => ({
    name,
    title,
    description,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    annotations: body
      ? { readOnlyHint: false, destructiveHint: !!destructive, idempotentHint: false, openWorldHint: false }
      : local
        ? { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
        : { readOnlyHint: true, openWorldHint: false },
  }));

export interface McpOptions {
  /** The Hub's address: a browser page from anywhere else is refused (DNS rebinding). */
  publicUrl: string;
  /** Whether agents can sign in (src/auth/oauth.ts): its 401 then says where. */
  signIn?: boolean;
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

  // A 401 names where to sign in (RFC 9728): an MCP client then signs in through the browser (src/auth/oauth.ts).
  const challenge = `Bearer resource_metadata="${resourceMetadataUrl(o.publicUrl)}", scope="read"`;
  const signInHint = async (_req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode === 401 && o.signIn) {
      const was = String(reply.getHeader('www-authenticate') ?? '');
      reply.header(
        'www-authenticate',
        was.includes('invalid_token') ? `${challenge}, error="invalid_token"` : challenge,
      );
    }
    return payload;
  };

  app.post('/mcp', { preHandler: [fromElsewhere, app.requireUser], onSend: signInHint }, async (req, reply) => {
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
          capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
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
      // Checked when sent, not required as for tools/call: this server asks for the header only where it
      // routes on it (a tool's call), so a client that names a prompt in the body alone still gets it.
      if (method === 'prompts/get' && header('mcp-name') !== undefined && header('mcp-name') !== body.params?.name)
        return fail(400, id, HEADER_MISMATCH, 'Header mismatch: Mcp-Name must be the prompt name');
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
            capabilities: { tools: {}, prompts: {} },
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
      case 'prompts/list':
        return done({ prompts: promptList() }, true);
      case 'prompts/get': {
        const prompt = PROMPTS.find((p) => p.name === body.params?.name);
        if (!prompt) return fail(200, id, INVALID_PARAMS, `Unknown prompt: ${String(body.params?.name)}`);
        const raw = body.params?.arguments ?? {};
        if (typeof raw !== 'object' || Array.isArray(raw))
          return fail(200, id, INVALID_PARAMS, 'arguments is an object');
        // Prompt arguments are strings (the protocol's); anything else is left out.
        const args = Object.fromEntries(
          Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'),
        );
        const missing = prompt.arguments.find((a) => a.required && !args[a.name]?.trim());
        if (missing) return fail(200, id, INVALID_PARAMS, `${missing.name} is needed: ${missing.description}`);
        const text = await prompt.text(args, reader(app, req));
        // A wrong argument, or a PR the reader may not see, is theirs to change; the Hub failing is not.
        if (typeof text !== 'string')
          return fail(
            200,
            id,
            text.status && (text.status >= 500 || text.status === 401) ? INTERNAL_ERROR : INVALID_PARAMS,
            text.error,
          );
        return done({ description: prompt.description, messages: [{ role: 'user', content: { type: 'text', text } }] });
      }
      default:
        return fail(era === 'modern' ? 404 : 200, id, METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  });
}

/** Reads the API as the caller (their token or session), so it answers only what they may see. */
function reader(app: FastifyInstance, req: FastifyRequest, body?: object): Read {
  const headers: Record<string, string> = {};
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  return async (url) => {
    const res = body
      ? await app.inject({ method: 'POST', url, headers, payload: body })
      : await app.inject({ method: 'GET', url, headers });
    if (res.statusCode !== 200 && res.statusCode !== 201) {
      let error = `${res.statusCode}`;
      try {
        error = (res.json() as { error?: string }).error ?? error;
      } catch {}
      return { error, status: res.statusCode };
    }
    return { data: res.json() as unknown };
  };
}

/** A tool's answer: the read API's, as Markdown to read and JSON as structured content. */
async function call(app: FastifyInstance, req: FastifyRequest, tool: Tool, args: Record<string, unknown>) {
  const failed = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
  let got: { data: unknown } | { error: string };
  if (tool.local) got = tool.local(args);
  else {
    const url = tool.url?.(args) ?? { error: 'no address' };
    if (typeof url !== 'string') return failed(url.error);
    got = await reader(app, req, tool.body?.(args))(url);
  }
  if ('error' in got) return failed(got.error);
  const data = withoutStatus(got.data);
  const text = tool.text ? tool.text(data, args) : `${UNTRUSTED_NOTE}\n\n${JSON.stringify(data)}`;
  return { content: [{ type: 'text', text }], structuredContent: data };
}

/**
 * The answer without the live agents' status lines (`agents[].status`): one
 * agent's free text never reaches another's context, in the text or in the
 * structured content. The web app reads them from the same API.
 */
export function withoutStatus(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(withoutStatus);
  if (!data || typeof data !== 'object') return data;
  return Object.fromEntries(
    Object.entries(data).map(([k, v]) => [
      k,
      k === 'agents' && Array.isArray(v)
        ? v.map((a) => {
            if (!a || typeof a !== 'object') return a;
            const { status: _status, ...rest } = a as Record<string, unknown>;
            return rest;
          })
        : withoutStatus(v),
    ]),
  );
}
