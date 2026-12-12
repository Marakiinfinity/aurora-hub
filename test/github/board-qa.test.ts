// The board's QA field's options (src/github/board-qa.ts): read by the
// board's title from its owner, an organisation's or a user's, and kept a
// few minutes; a failed read answers the last options known.

import { describe, expect, it } from 'vitest';
import { cachedQaOptions, readQaOptions } from '../../src/github/board-qa.js';
import type { GitHubApi } from '../../src/github/client.js';

const api = (answer: unknown): GitHubApi & { asked: Record<string, unknown>[] } => {
  const asked: Record<string, unknown>[] = [];
  return {
    asked,
    graphql: async <T>(_q: string, v: Record<string, unknown>) => {
      asked.push(v);
      return answer as T;
    },
    get: async () => {
      throw new Error('not in these tests');
    },
    getFile: async () => {
      throw new Error('not in these tests');
    },
  };
};

describe("the board's QA options", () => {
  it('reads the options of the board named by title, whatever its case, sorted', async () => {
    const gh = api({
      repositoryOwner: {
        projectsV2: {
          nodes: [
            { title: 'Aurora Team Planning (old)', field: { options: [{ name: 'gone' }] } },
            null,
            { title: 'Aurora Team Planning', field: { options: [{ name: 'tess' }, { name: 'Quinn' }] } },
          ],
        },
      },
    });
    expect(await readQaOptions(gh, 'Aurora-Viewer', 'aurora team planning')).toEqual(['Quinn', 'tess']);
    expect(gh.asked).toEqual([{ owner: 'Aurora-Viewer', title: 'aurora team planning' }]);
  });

  it('is empty without the board, its QA field, or a single-select one', async () => {
    expect(await readQaOptions(api({ repositoryOwner: null }), 'o', 'B')).toEqual([]);
    expect(await readQaOptions(api({ repositoryOwner: { projectsV2: { nodes: [] } } }), 'o', 'B')).toEqual([]);
    expect(
      await readQaOptions(api({ repositoryOwner: { projectsV2: { nodes: [{ title: 'B', field: {} }] } } }), 'o', 'B'),
    ).toEqual([]);
  });

  it('is kept a while, read once at a time, and a failure answers the last known', async () => {
    const answers: (string[] | Error)[] = [['a'], new Error('GitHub is down'), ['b']];
    let reads = 0;
    const errors: unknown[] = [];
    const options = cachedQaOptions(
      async () => {
        reads++;
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? [];
      },
      0,
      (e) => errors.push(e),
    );
    // Two asks at once: one read.
    expect(await Promise.all([options(), options()])).toEqual([['a'], ['a']]);
    expect(reads).toBe(1);
    expect(await options()).toEqual(['a']);
    expect(errors).toHaveLength(1);
    expect(await options()).toEqual(['b']);

    const kept = cachedQaOptions(async () => {
      reads++;
      return ['x'];
    });
    await kept();
    await kept();
    expect(reads).toBe(4);
  });
});
