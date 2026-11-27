import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { issues } from '../../src/db/schema.js';
import { type GqlIssue, storeIssueNode } from '../../src/sync/repo-store.js';
import { testDb } from '../helpers/db.js';

const REPO = 1000001;
let db: Db;
let close: () => Promise<void>;

const node = (n: number, parent: GqlIssue['parent']): GqlIssue => ({
  id: `I_${n}`,
  number: n,
  title: `Issue ${n}`,
  url: `https://github.com/x/issues/${n}`,
  state: 'OPEN',
  updatedAt: '2026-11-20T00:00:00Z',
  assignees: { nodes: [] },
  labels: { nodes: [] },
  parent,
});
const parentOf = async (n: number) =>
  (
    await db
      .select({ p: issues.parentNumber })
      .from(issues)
      .where(and(eq(issues.repoId, REPO), eq(issues.number, n)))
  )[0]?.p;

beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

describe("an issue's epic", () => {
  it('is kept when it is in this repository, not when it is in another one', async () => {
    await storeIssueNode(db, REPO, node(1, { number: 903, repository: { databaseId: REPO } }), 'Board');
    await storeIssueNode(db, REPO, node(2, { number: 903, repository: { databaseId: 42 } }), 'Board');
    await storeIssueNode(db, REPO, node(3, null), 'Board');
    expect([await parentOf(1), await parentOf(2), await parentOf(3)]).toEqual([903, null, null]);
  });
});
