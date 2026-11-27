import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkedGraphql, createTokenClient } from '../../src/github/client.js';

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
