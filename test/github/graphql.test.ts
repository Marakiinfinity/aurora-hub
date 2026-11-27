import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkedGraphql, createTokenClient, GitHubRateLimitError, rateLimitGate } from '../../src/github/client.js';

type Answer = { status?: number; data: unknown; throws?: { status?: number; message: string } };

/** A requester answering from a script, counting the calls and the waits. */
function scripted(answers: Answer[]) {
  const calls: unknown[] = [];
  const waits: number[] = [];
  const request = async (_route: string, options: Record<string, unknown>) => {
    calls.push(options);
    const a = answers[Math.min(calls.length - 1, answers.length - 1)] as Answer;
    if (a.throws) throw Object.assign(new Error(a.throws.message), { status: a.throws.status });
    return { status: a.status ?? 200, headers: { 'content-type': 'application/json' }, data: a.data };
  };
  const gql = checkedGraphql(request, async (ms) => {
    waits.push(ms);
  });
  return { gql, calls, waits };
}

describe('GraphQL requests', () => {
  it('return the data and send the variables', async () => {
    const { gql, calls } = scripted([{ data: { data: { repository: { id: 1 } } } }]);
    expect(await gql('query Q { x }', { owner: 'o', endCursor: null })).toEqual({ repository: { id: 1 } });
    expect(calls).toEqual([{ query: 'query Q { x }', variables: { owner: 'o', endCursor: null } }]);
  });

  it('retry an answer cut off or not JSON, then succeed', async () => {
    const { gql, waits } = scripted([{ data: '{"data":{"repos' }, { data: '' }, { data: { data: { ok: true } } }]);
    expect(await gql('q', {})).toEqual({ ok: true });
    expect(waits).toEqual([2000, 8000]);
  });

  it('give up after three retries and say what came back', async () => {
    const { gql, calls } = scripted([{ data: '<html>Unicorn! Something went wrong</html>' }]);
    await expect(gql('q', {})).rejects.toThrow(/HTTP 200 .*isn't JSON: "<html>Unicorn/);
    expect(calls).toHaveLength(4);
  });

  it('retry a 5xx and a dropped connection, not a 4xx', async () => {
    const flaky = scripted([{ data: null, throws: { status: 502, message: 'bad gateway' } }, { data: { data: 1 } }]);
    expect(await flaky.gql('q', {})).toBe(1);
    const dropped = scripted([{ data: null, throws: { message: 'socket hang up' } }, { data: { data: 2 } }]);
    expect(await dropped.gql('q', {})).toBe(2);
    const limited = scripted([{ data: null, throws: { status: 403, message: 'rate limit' } }]);
    await expect(limited.gql('q', {})).rejects.toThrow('rate limit');
    expect(limited.calls).toHaveLength(1);
  });

  it('keep the data when only some fields were forbidden to the token', async () => {
    const { gql } = scripted([
      {
        data: { data: { issue: { number: 1, priority: null } }, errors: [{ type: 'FORBIDDEN', message: 'no access' }] },
      },
    ]);
    expect(await gql('q', {})).toEqual({ issue: { number: 1, priority: null } });
  });

  it('keep the data when an item asked for by key is gone, only when the caller takes that', async () => {
    const notFound = (
      path: (string | number)[],
      message = 'Could not resolve to a PullRequest with the number of 2.',
    ) => ({
      type: 'NOT_FOUND',
      path,
      message,
    });
    const answer = (data: unknown, ...errors: unknown[]) => scripted([{ data: { data, errors } }]);
    const partial = { repository: { p1: { number: 1 }, p2: null } };

    const missing: unknown[] = [];
    const gone = answer(partial, notFound(['repository', 'p2']));
    expect(await gone.gql('q', {}, { onMissing: (p) => missing.push(p) })).toEqual(partial);
    expect(missing).toEqual([['repository', 'p2']]);

    // Not asked for: the request fails as before.
    await expect(answer(partial, notFound(['repository', 'p2'])).gql('q', {})).rejects.toThrow(
      'Could not resolve to a PullRequest',
    );
    // Not one level under the root: a null that may have emptied a list or an object.
    const ok = { onMissing: () => {} };
    const deep = answer({ repository: { issues: null } }, notFound(['repository', 'issues', 'nodes', 4, 'parent']));
    await expect(deep.gql('q', {}, ok)).rejects.toThrow('GitHub GraphQL errors');
    const noRepo = answer({ repository: null }, notFound(['repository'], "Could not resolve to a Repository 'x'."));
    await expect(noRepo.gql('q', {}, ok)).rejects.toThrow('Could not resolve to a Repository');
    await expect(answer(partial, { type: 'NOT_FOUND', message: 'gone' }).gql('q', {}, ok)).rejects.toThrow('gone');
    // Along with another error: that error stands.
    const mixed = answer(partial, notFound(['repository', 'p2']), { type: 'INTERNAL', message: 'broken' });
    const seen: unknown[] = [];
    await expect(mixed.gql('q', {}, { onMissing: (p) => seen.push(p) })).rejects.toThrow('broken');
    expect(seen).toEqual([]);
    // With a forbidden field: both are taken.
    const both = answer(partial, notFound(['repository', 'p2']), {
      type: 'FORBIDDEN',
      path: ['repository', 'p1', 'x'],
      message: 'no access',
    });
    expect(await both.gql('q', {}, { onMissing: (p) => seen.push(p) })).toEqual(partial);
    expect(seen).toEqual([['repository', 'p2']]);
    // The caller's own error is not retried as if it were GitHub's.
    const own = answer(partial, notFound(['repository', 'p2']));
    await expect(
      own.gql(
        'q',
        {},
        {
          onMissing: () => {
            throw new Error('caller bug');
          },
        },
      ),
    ).rejects.toThrow('caller bug');
    expect(own.calls).toHaveLength(1);
  });

  it('report GraphQL errors, retrying only a timeout', async () => {
    const denied = scripted([{ data: { data: null, errors: [{ message: 'Resource not accessible' }] } }]);
    await expect(denied.gql('q', {})).rejects.toThrow('GitHub GraphQL errors: Resource not accessible');
    expect(denied.calls).toHaveLength(1);
    const slow = scripted([
      {
        data: {
          errors: [{ message: 'Something went wrong while executing your query. This may be the result of a timeout' }],
        },
      },
      { data: { data: 'ok' } },
    ]);
    expect(await slow.gql('q', {})).toBe('ok');
  });
});

describe('the token client against a cut answer', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it('retries instead of handing back nothing', async () => {
    let graphqlCalls = 0;
    server = createServer((req, res) => {
      const headers = { 'content-type': 'application/json; charset=utf-8', 'x-oauth-scopes': 'read:org' };
      if (req.url === '/user') return res.writeHead(200, headers).end('{"login":"hub-reader"}');
      graphqlCalls++;
      // The first answer stops mid-way, as a timed-out response does.
      res.writeHead(200, headers).end(graphqlCalls === 1 ? '{"data":{"repository":{"pullRe' : '{"data":{"ok":1}}');
    });
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const gh = await createTokenClient('t', { baseUrl: `http://127.0.0.1:${port}` });
    expect(await gh.graphql('query Q { ok }', {})).toEqual({ ok: 1 });
    expect(graphqlCalls).toBe(2);
  }, 10_000);
});

describe('rate limits', () => {
  type Reply = { status?: number; headers?: Record<string, string>; data?: unknown; message?: string };
  /** A requester answering from a script (an error for a 4xx), on a clock the test moves. */
  function limited(replies: Reply[]) {
    let t = Date.parse('2026-11-26T10:00:00Z');
    let calls = 0;
    const request = async () => {
      const r = replies[Math.min(calls++, replies.length - 1)] as Reply;
      const status = r.status ?? 200;
      if (status >= 400)
        throw Object.assign(new Error(r.message ?? `HTTP ${status}`), {
          status,
          response: { headers: r.headers ?? {} },
        });
      return { status, headers: r.headers ?? {}, data: r.data ?? { data: { ok: true } } };
    };
    const gate = rateLimitGate(request, () => t);
    return {
      gate,
      calls: () => calls,
      at: () => t,
      wait: (ms: number) => {
        t += ms;
      },
    };
  }
  const until = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GitHubRateLimitError);
    return (err as GitHubRateLimitError).until.getTime();
  };

  it('stop asking GitHub until retry-after has passed', async () => {
    const g = limited([{ status: 403, headers: { 'retry-after': '120' }, message: 'secondary rate limit' }, {}]);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 120_000);
    g.wait(119_000);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 1000);
    expect(g.calls()).toBe(1); // the second was refused here
    g.wait(1000);
    expect((await g.gate('GET /x', {})).status).toBe(200);
  });

  it('wait for the reset once the hour is used up, refused or not', async () => {
    const reset = Date.parse('2026-11-26T10:30:00Z') / 1000;
    const quota = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) };
    const refused = limited([{ status: 403, headers: quota, message: 'API rate limit exceeded' }]);
    expect(await until(refused.gate('GET /x', {}))).toBe(reset * 1000);

    const last = limited([{ headers: quota }, {}]);
    expect((await last.gate('GET /x', {})).status).toBe(200); // the last one of the hour is answered
    expect(await until(last.gate('GET /x', {}))).toBe(reset * 1000);
    expect(last.calls()).toBe(1);
  });

  it('back off a secondary limit that names no time, doubling, and start over after an answer', async () => {
    const g = limited([{ status: 429 }, { status: 429 }, {}, { status: 429 }]);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 60_000);
    g.wait(60_000);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 120_000);
    g.wait(120_000);
    expect((await g.gate('GET /x', {})).status).toBe(200);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 60_000);
  });

  it("pause on GraphQL's RATE_LIMITED, and don't retry it", async () => {
    const reset = Date.parse('2026-11-26T11:00:00Z') / 1000;
    const g = limited([
      {
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
        data: { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] },
      },
    ]);
    const waits: number[] = [];
    const gql = checkedGraphql(g.gate, async (ms) => {
      waits.push(ms);
    });
    expect(await until(gql('q', {}))).toBe(reset * 1000);
    expect(waits).toEqual([]);
    expect(g.calls()).toBe(1);
  });

  it('pause only the quota used up: REST goes on when GraphQL is spent', async () => {
    const reset = Date.parse('2026-11-26T10:40:00Z') / 1000;
    const g = limited([
      {
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(reset),
          'x-ratelimit-resource': 'graphql',
        },
      },
      {},
    ]);
    expect((await g.gate('POST /graphql', {})).status).toBe(200);
    expect(await until(g.gate('POST /graphql', {}))).toBe(reset * 1000);
    expect((await g.gate('GET /orgs/{org}/teams/{team_slug}/memberships/{username}', {})).status).toBe(200);
  });

  it('pause everything on a secondary limit, also one GraphQL reports with quota left', async () => {
    const plain = limited([{ status: 403, message: 'You have exceeded a secondary rate limit' }]);
    const err = await plain.gate('POST /graphql', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubRateLimitError);
    expect((err as Error).cause).toMatchObject({ status: 403 }); // GitHub's own answer is kept
    expect(await until(plain.gate('GET /x', {}))).toBe(plain.at() + 60_000);

    const inBody = limited([
      {
        headers: { 'x-ratelimit-remaining': '4200' },
        data: { errors: [{ type: 'RATE_LIMITED', message: 'slow down' }] },
      },
    ]);
    expect(await until(inBody.gate('POST /graphql', {}))).toBe(inBody.at() + 60_000);
  });

  it('wait at least a minute when the reset GitHub names has passed by our clock', async () => {
    const past = Date.parse('2026-11-26T09:59:00Z') / 1000;
    const g = limited([{ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(past) } }]);
    expect(await until(g.gate('GET /x', {}))).toBe(g.at() + 60_000);
  });

  it('leave a 403 that is no limit as it is', async () => {
    const g = limited([{ status: 403, message: 'Resource not accessible by integration' }, {}]);
    await expect(g.gate('GET /x', {})).rejects.toThrow('Resource not accessible by integration');
    await expect(g.gate('GET /x', {})).resolves.toMatchObject({ status: 200 });
  });
});
