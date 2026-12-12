// The write path's guard (AGENTS.md rule 3, docs/writes.md): nothing in src/
// changes GitHub but src/github/writes.ts, which calls only the routes its
// kinds need; only the queue calls the writer, so every write is queued and
// recorded; and the kinds are the ones docs/writes.md lists. A new kind is a
// design discussion first: it changes this test too.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WRITE_KINDS } from '../../src/github/writes.js';

const ROOT = join(import.meta.dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|graphql)$/.test(name) ? [path] : [];
  });
}
const SOURCES = files(join(ROOT, 'src')).map((path) => ({
  file: relative(ROOT, path),
  text: readFileSync(path, 'utf8'),
}));
const code = (line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line);

/** A route of GitHub's REST API, in a string. */
const ROUTE = /['"`](GET|POST|PUT|PATCH|DELETE) (\/[^'"`]*)/g;
/**
 * The routes writes.ts may call: its kinds', the check before an assign,
 * the comments read before one is posted again, and GraphQL for the board.
 */
const WRITE_ROUTES = [
  'GET /repos/{owner}/{repo}/issues/{issue_number}/assignees/{assignee}',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/assignees',
  'DELETE /repos/{owner}/{repo}/issues/{issue_number}/assignees',
  'POST /repos/{owner}/{repo}/issues',
  'GET /repos/{owner}/{repo}/labels/{name}',
  'GET /repos/{owner}/{repo}/issues/{issue_number}/comments',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/comments',
  'POST /repos/{owner}/{repo}/issues/{issue_number}/labels',
  'DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}',
  'POST /graphql',
];
/**
 * The GraphQL mutations writes.ts may send: a board single-select field, the
 * Status or the QA field, and the QA field emptied; closing an issue (with
 * its duplicate link, which REST can't say) and reopening one.
 */
const WRITE_MUTATIONS = ['updateProjectV2ItemFieldValue', 'clearProjectV2ItemFieldValue', 'closeIssue', 'reopenIssue'];
/**
 * The non-GETs the Hub may send outside the write path: GraphQL reads (a
 * mutation is caught apart), the App's webhook redelivery, the sign-in's
 * token exchange and refresh, and revoking the user authorization someone
 * let the Hub keep (nothing in a repository).
 */
const ALLOWED = new Set([
  'src/github/client.ts: POST /graphql',
  'src/github/client.ts: POST /app/hook/deliveries/{delivery_id}/attempts',
  'src/auth/github-oauth.ts: method POST',
  'src/auth/github-oauth.ts: method DELETE',
]);

describe('the write path', () => {
  it('is the only place in src/ that changes GitHub', () => {
    const found: string[] = [];
    for (const { file, text } of SOURCES) {
      if (file === 'src/github/writes.ts') continue;
      const github = /octokit|github\.com|\/graphql/i.test(text);
      for (const line of text.split('\n').filter(code)) {
        for (const [, method, route] of line.matchAll(ROUTE))
          if (method !== 'GET' && !ALLOWED.has(`${file}: ${method} ${route}`))
            found.push(`${file}: ${method} ${route}`);
        if (/octokit\.rest\b/.test(line)) found.push(`${file}: octokit.rest: ${line.trim()}`);
        const m = /method:\s*['"`](POST|PUT|PATCH|DELETE)/.exec(line);
        if (m && github && !ALLOWED.has(`${file}: method ${m[1]}`))
          found.push(`${file}: method ${m[1]}: ${line.trim()}`);
        if (
          /(^|[\s`'"{(])mutation\b\s*[A-Za-z({]?/.test(line) &&
          (file.endsWith('.graphql') || /[`'"]\s*mutation\b/.test(line))
        )
          found.push(`${file}: a GraphQL mutation: ${line.trim()}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('calls only the routes its kinds need', () => {
    const text = SOURCES.find((s) => s.file === 'src/github/writes.ts')?.text ?? '';
    const routes = [...text.matchAll(ROUTE)].map(([, method, route]) => `${method} ${route}`);
    expect(routes.sort()).toEqual([...WRITE_ROUTES].sort());
    expect(text).not.toMatch(/octokit|fetch\(|\.graphql\b/i);
    // Each mutation's first field: what it changes.
    const mutations = [...text.matchAll(/\bmutation\b[^{]*\{\s*(\w+)/g)].map((m) => m[1]);
    expect(mutations).toEqual(WRITE_MUTATIONS);
    // The Status and the QA field (a planner's QA) are the fields it sets, by name: never another of the board's (Priority…).
    expect([...text.matchAll(/field\(name: "([^"]+)"\)/g)].map((m) => m[1])).toEqual(['Status', 'QA']);
  });

  it('is reached through the queue alone: only it calls the writer, and only start-up hands it over', () => {
    const calls = SOURCES.filter(({ text }) =>
      /(?<!Object)\.(assign|unassign|canAssign|setStatus|boardItem|findComment|comment|openIssue|labelExists|closeIssue|reopenIssue)\(/.test(
        text,
      ),
    ).map((s) => s.file);
    expect(calls).toEqual(['src/github/write-queue.ts']);
    // Its own field aside (`this.writer`): who takes the App client's writer.
    const holders = SOURCES.filter(({ text }) => /(?<!this)\.writer\b/.test(text)).map((s) => s.file);
    expect(holders.sort()).toEqual(['src/index.ts']);
  });

  it("posts no comment but the fixed wordings: a quiet claim's release, and a claimer's \"I'm taking this one.\"", () => {
    // A comment row is queued only by the claims' store, with the note it is given or the claim's
    // fixed line; only the release gives a note, and only the fixed wording.
    const queuing = SOURCES.filter(({ text }) => /kind: 'comment'/.test(text)).map((s) => s.file);
    expect(queuing).toEqual(['src/contribute/store.ts']);
    const store = SOURCES.find((s) => s.file === 'src/contribute/store.ts')?.text ?? '';
    const values = [...store.matchAll(/kind: 'comment',[^}]*?\bvalue: ([\w.]+)/gs)].map((m) => m[1]);
    expect(new Set(values)).toEqual(new Set(['writes.note', 'CLAIM_NOTE']));
    // Written as a person: only the claim's line, as the claimer themselves.
    const asWhom = [...store.matchAll(/kind: 'comment',[^}]*?\basLogin: ([\w.]+)[^}]*?\bvalue: ([\w.]+)/gs)].map(
      (m) => [m[1], m[2]],
    );
    expect(asWhom.length).toBeGreaterThan(0);
    for (const [who, value] of asWhom) {
      expect(value).toBe('CLAIM_NOTE');
      expect(['login', 'c.login']).toContain(who);
    }
    // The schema's column aside: who sets it.
    const settingAs = SOURCES.filter(({ text }) => /\basLogin: (?!text\()/.test(text)).map((s) => s.file);
    expect(settingAs).toEqual([
      'src/contribute/store.ts',
      'src/issues/store.ts',
      'src/qa/closing.ts',
      'src/qa/runs.ts',
    ]);
    const noting = SOURCES.filter(({ file, text }) => file !== 'src/contribute/store.ts' && /releaseClaim\(/.test(text))
      .filter(({ text }) => /\bnote: /.test(text))
      .map((s) => s.file);
    expect(noting).toEqual(['src/contribute/release.ts']);
    const release = SOURCES.find((s) => s.file === 'src/contribute/release.ts')?.text ?? '';
    expect([...release.matchAll(/\bnote: ([^,\n]+)/g)].map((m) => m[1])).toEqual(['QUIET_RELEASE_NOTE']);
  });

  it("writes a QA's report only as the tester, at their own asking; the board and the reopen as the App", () => {
    // Their report (#101, PR 9a): one reply, written as the tester who posts it, about them.
    const store = SOURCES.find((s) => s.file === 'src/qa/runs.ts')?.text ?? '';
    const replies = [...store.matchAll(/\{\s*kind: 'reply',([^}]*)\}/g)].map((m) => m[1] as string);
    expect(replies.length).toBe(1);
    for (const r of replies) {
      expect(r).toMatch(/\blogin: r\.login,/);
      expect(r).toMatch(/\baskedBy: r\.login,/);
      expect(r).toMatch(/\basLogin: r\.login,/);
    }
    // What follows a Fail is the App's: never as a person. A Pass closes nothing (#183).
    const appWrites = [...store.matchAll(/\.values\(\{\s*\.\.\.by,\s*kind: '(close|reopen|status)',([\s\S]*?)\}\);/g)];
    expect(appWrites.map((m) => m[1]).sort()).toEqual(['reopen', 'status']);
    for (const m of appWrites) expect(m[2]).not.toMatch(/asLogin/);
    expect(store).toMatch(/const by = \{ number: r\.issue, login: r\.login, askedBy: r\.login \};/);
  });

  it("writes a person's own words only as themselves, at their own asking, from the issue panel's store", () => {
    // Their own text (#101, PR 6): only `reply` rows carry it, only src/issues/store.ts queues them
    // (and a QA's report, src/qa/runs.ts, above), and every one is written as the person who asked, about them.
    const queuing = SOURCES.filter(({ text }) => /kind: 'reply'/.test(text)).map((s) => s.file);
    expect(queuing).toEqual(['src/issues/store.ts', 'src/qa/closing.ts', 'src/qa/runs.ts']);
    const store = SOURCES.find((s) => s.file === 'src/issues/store.ts')?.text ?? '';
    const replies = [...store.matchAll(/\{ kind: 'reply',([^}]*)\}/g)].map((m) => m[1] as string);
    expect(replies.length).toBe(3);
    for (const r of replies) {
      expect(r).toMatch(/\blogin,/);
      expect(r).toMatch(/\baskedBy: login\b/);
      expect(r).toMatch(/\basLogin: login\b/);
    }
    // A close or a reopen is the App's, never as a person.
    // Up to the end of the insert: its value holds braces of its own.
    const appWrites = [...store.matchAll(/\.values\(\{ kind: '(close|reopen)',([\s\S]*?)\}\);/g)];
    expect(appWrites.map((m) => m[1])).toEqual(['close', 'reopen']);
    for (const m of appWrites) expect(m[2]).not.toMatch(/asLogin/);
  });

  it("writes a planner's words in the closing queue only as them, at their own asking; the close and the board as the App", () => {
    // The closing queue (#183): a note before an Accept, or why before a send-back, as the planner who answers.
    const store = SOURCES.find((s) => s.file === 'src/qa/closing.ts')?.text ?? '';
    expect([...store.matchAll(/const by = \{ number: r\.issue, login: r\.by, askedBy: r\.by \};/g)].length).toBe(2);
    const writes = [...store.matchAll(/\.values\(\{\s*\.\.\.by,\s*kind: '([a-z-]+)',([\s\S]*?)\}\)/g)];
    expect(writes.map((m) => m[1]).sort()).toEqual(['close', 'reopen', 'reply', 'reply', 'status', 'status']);
    for (const [, kind, rest] of writes)
      if (kind === 'reply') expect(rest).toMatch(/^\s*asLogin: r\.by,/);
      else expect(rest).not.toMatch(/asLogin/);
    // No other insert there: every write it queues is one of these.
    expect([...store.matchAll(/insert\(githubWrites\)/g)].length).toBe(writes.length);
  });

  it('writes the kinds docs/writes.md lists, and no other', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'writes.md'), 'utf8');
    const listed = [...doc.matchAll(/^\| `([a-z-]+)` +\|/gm)].map((m) => m[1]);
    expect(listed).toEqual([...WRITE_KINDS]);
  });
});
