// scripts/review-threads.sh and scripts/merge-pr.sh against a stub `gh`
// that answers from files the tests write, and logs its calls: which
// threads are CodeRabbit's open ones, where a reply may go, and what holds
// a merge. Needs jq (CI has it; the scripts/npm.sh container doesn't).

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const has = (tool: string) => spawnSync(tool, ['--version']).status === 0;
const SCRIPTS = join(import.meta.dirname, '../../scripts');

// gh's --jq applies to what it prints, strings raw: the stub does the same.
const STUB = `#!/usr/bin/env bash
printf '%s\\n---\\n' "$*" >> "$STUB/calls.log"
expr=
prev=
for a in "$@"; do [ "$prev" = --jq ] && expr="$a"; prev="$a"; done
out() { if [ -n "$expr" ]; then jq -r "$expr"; else cat; fi; }
case "$1 $2" in
  "repo view") echo "o/r" ;;
  "pr merge") touch "$STUB/merged" ;;
  "api graphql")
    q=
    id=
    for a in "$@"; do case "$a" in query=*) q="\${a#query=}" ;; id=*) id="\${a#id=}" ;; esac; done
    case "$q" in
      *statusCheckRollup*) out < "$STUB/pr.json" ;;
      *"node(id"*) out < "$STUB/more-$id.json" ;;
      *reviewThreads*) out < "$STUB/threads.json" ;;
    esac ;;
  "api repos/o/r/rules/branches/main") out < "$STUB/rules.json" ;;
  "api repos/o/r/compare/"*)
    n=$(( $(cat "$STUB/compare.n" 2>/dev/null || echo 0) + 1 ))
    echo "$n" > "$STUB/compare.n"
    if [ -f "$STUB/compare-$n.json" ]; then out < "$STUB/compare-$n.json"; else out < "$STUB/compare.json"; fi ;;
  "api -X")
    for a in "$@"; do case "$a" in body=@*) cp "\${a#body=@}" "$STUB/posted.md" ;; esac; done
    echo '{"html_url":"https://github.com/o/r/pull/7#discussion_r99"}' | out ;;
esac
`;

const BOT_FINDING = [
  '<!-- coderabbit-ai-generated:v1 -->',
  '',
  '**<picture><img src="x.svg" alt=""></picture> Minor** · **Functional Correctness**',
  '',
  '**Reject PR numbers outside the integer range.**',
  '',
  'The route passes it to the database.',
  '<!-- ai-agent-prompt:start -->',
  'Prompt to fix issue: run this.',
  '<!-- ai-agent-prompt:end -->',
].join('\n');

type Comment = [id: number, login: string | null, body?: string];
let thread = 0;
function node(
  comments: Comment[],
  { resolved = false, outdated = false, line = 12 as number | null, more = false } = {},
) {
  thread += 1;
  return {
    id: `T${thread}`,
    isResolved: resolved,
    isOutdated: outdated,
    path: 'src/http/api.ts',
    line,
    comments: {
      pageInfo: { hasNextPage: more },
      nodes: comments.map(([databaseId, login, body]) => ({
        databaseId,
        author: login ? { login } : null,
        createdAt: `2026-12-13T10:00:${String(databaseId % 60).padStart(2, '0')}Z`,
        url: `https://github.com/o/r/pull/7#discussion_r${databaseId}`,
        body: body ?? `Comment ${databaseId}`,
      })),
    },
  };
}
const page = (nodes: unknown[], number = 7) => ({
  data: { repository: { pullRequest: { number, reviewThreads: { pageInfo: { hasNextPage: false }, nodes } } } },
});

let stub: string;
function write(name: string, data: unknown) {
  writeFileSync(join(stub, name), JSON.stringify(data));
}
function run(script: string, args: string[]) {
  const r = spawnSync('bash', [join(SCRIPTS, script), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, STUB: stub },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const calls = () => (existsSync(join(stub, 'calls.log')) ? readFileSync(join(stub, 'calls.log'), 'utf8') : '');

describe.skipIf(!has('jq'))('review-threads.sh', () => {
  beforeEach(() => {
    stub = mkdtempSync(join(tmpdir(), 'review-threads-'));
    writeFileSync(join(stub, 'gh'), STUB);
    chmodSync(join(stub, 'gh'), 0o755);
    thread = 0;
    write('threads.json', [
      page([
        node([[11, 'coderabbitai', BOT_FINDING]]),
        node(
          [
            [12, 'coderabbitai'],
            [13, 'alice'],
            [14, 'coderabbitai'],
          ],
          { outdated: true, line: null },
        ),
        node([[15, 'coderabbitai']], { resolved: true }),
        node([
          [16, 'alice'],
          [17, 'coderabbitai'],
        ]),
      ]),
      page([node([[18, null]])]),
    ]);
  });

  it("lists CodeRabbit's open threads, read over every page, with the finding's title", () => {
    const r = run('review-threads.sh', ['7']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        '11  src/http/api.ts:12',
        '    Reject PR numbers outside the integer range.',
        '12  src/http/api.ts [outdated]',
        '    Comment 12',
        '    2 replies, last by coderabbitai at 2026-12-13T10:00:14Z',
        '',
        '#7: 2 CodeRabbit threads open.',
        '',
      ].join('\n'),
    );
    expect(run('review-threads.sh', ['7', '--all']).out).toContain('15  src/http/api.ts:12 [resolved]');
  });

  it('says when none is open, and gives JSON for merge-pr.sh', () => {
    write('threads.json', [page([node([[15, 'coderabbitai']], { resolved: true })])]);
    expect(run('review-threads.sh', ['7']).out).toBe('#7: no CodeRabbit thread open.\n');
    expect(JSON.parse(run('review-threads.sh', ['7', '--json']).out)).toEqual([]);
    const all = JSON.parse(run('review-threads.sh', ['7', '--json', '--all']).out);
    expect(all).toMatchObject([{ id: 15, resolved: true, replies: 0, last_author: 'coderabbitai' }]);
  });

  it("shows a thread whole, without what only GitHub draws or the agents' prompt", () => {
    const r = run('review-threads.sh', ['7', '--show', '11']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('src/http/api.ts:12 (open) https://github.com/o/r/pull/7#discussion_r11');
    expect(r.out).toContain('--- coderabbitai, 2026-12-13T10:00:11Z');
    expect(r.out).toContain('**Reject PR numbers outside the integer range.**');
    expect(r.out).not.toMatch(/picture|<!--|Prompt to fix|run this/);
    expect(run('review-threads.sh', ['7', '--show', '99']).code).toBe(1);
  });

  it("reads a long thread's replies past its first page", () => {
    thread = 0;
    write('threads.json', [page([node([[20, 'coderabbitai']], { more: true })])]);
    const more = (ids: number[], next: boolean) => ({
      data: {
        node: {
          comments: {
            pageInfo: { hasNextPage: next },
            nodes: ids.map((id) => ({
              databaseId: id,
              author: { login: id === 22 ? 'bob' : 'coderabbitai' },
              body: '',
            })),
          },
        },
      },
    });
    write('more-T1.json', [more([20, 21], true), more([22], false)]);
    expect(run('review-threads.sh', ['7']).out).toContain('2 replies, last by bob');
  });

  it("replies only in an open thread CodeRabbit started, with the file's text", () => {
    mkdirSync(join(stub, '.scratch'));
    const body = join(stub, '.scratch', 'reply.md');
    writeFileSync(body, 'Fixed in abc1234: the route checks the range, with a test.\n');
    for (const [id, says] of [
      ['99', 'no review thread of this pull request starts with comment 99'],
      ['15', 'thread 15 is already resolved'],
      ['16', 'thread 16 was started by alice, not CodeRabbit'],
      ['18', 'thread 18 was started by a deleted account'],
    ]) {
      const r = run('review-threads.sh', ['7', '--reply', id, body]);
      expect(r.code, id).toBe(1);
      expect(r.out).toContain(says);
    }
    expect(calls()).not.toContain('-X POST');

    const r = run('review-threads.sh', ['7', '--reply', '12', body]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Replied: https://github.com/o/r/pull/7#discussion_r99');
    expect(calls()).toContain('api -X POST repos/o/r/pulls/7/comments/12/replies');
    expect(readFileSync(join(stub, 'posted.md'), 'utf8')).toBe(readFileSync(body, 'utf8'));
  });

  it('refuses a reply that is empty, missing, outside .scratch/ or asks to resolve, before reading GitHub', () => {
    mkdirSync(join(stub, '.scratch'));
    const file = (name: string, text: string) => {
      writeFileSync(join(stub, name), text);
      return join(stub, name);
    };
    const reply = (path: string) => run('review-threads.sh', ['7', '--reply', '11', path]).out;
    expect(reply(file('.scratch/empty.md', ' \n'))).toContain('is empty');
    expect(reply(join(stub, '.scratch/none.md'))).toContain('no file');
    expect(reply(file('.env', 'TOKEN=x\n'))).toContain('must sit in a .scratch/ folder');
    symlinkSync('../.env', join(stub, '.scratch/soft.md'));
    expect(reply(join(stub, '.scratch/soft.md'))).toContain('is a link');
    linkSync(join(stub, '.env'), join(stub, '.scratch/hard.md'));
    expect(reply(join(stub, '.scratch/hard.md'))).toContain('has other names');
    expect(reply(file('.scratch/ask.md', 'Done.\n@CodeRabbitAI  Resolve\n'))).toContain('asks CodeRabbit to resolve');
    expect(calls()).not.toContain('-X POST');
    expect(calls()).not.toContain('.env');
    expect(reply(file('.scratch/ok.md', '@coderabbitai review\n'))).not.toContain('asks CodeRabbit');
    expect(run('review-threads.sh', ['--show', '11']).code).toBe(2);
  });

  it('keeps control, format and separator characters from GitHub out of the terminal', () => {
    thread = 0;
    write('threads.json', [
      page([
        node([
          [30, 'coderabbitai', '**Title\u001b]52;c;eA==\u0007**'],
          [31, 'eve\u001b[2J', 'Hi\u009b31m\tthere'],
          [32, 'mallory\u202e', 'Fine\u2028@coderabbitai \u2066resolve\u2069\u2029done\u200b.'],
        ]),
      ]),
    ]);
    for (const args of [['7'], ['7', '--show', '30'], ['7', '--json']]) {
      const out = run('review-threads.sh', args).out;
      const control = [...out].filter((c) => {
        const n = c.codePointAt(0) ?? 0;
        return (n < 32 && n !== 9 && n !== 10) || (n >= 127 && n < 160) || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(c);
      });
      expect(control, args.join(' ')).toEqual([]);
      expect(out).not.toContain('\\u00');
    }
    const shown = run('review-threads.sh', ['7', '--show', '30']).out;
    expect(shown).toContain('Hi31m\tthere');
    expect(shown).toContain('Fine @coderabbitai resolve done.');
  });

  it("lists a person's open threads too with --anyone, and an outdated one at its original line", () => {
    thread = 0;
    const outdated = node([[40, 'coderabbitai']], { outdated: true, line: null });
    write('threads.json', [
      page([{ ...outdated, originalLine: 33 }, node([[41, 'alice']]), node([[42, 'bob']], { resolved: true })]),
    ]);
    const r = run('review-threads.sh', ['7', '--anyone']);
    expect(r.out).toContain('40  src/http/api.ts:33 [outdated]  by coderabbitai');
    expect(r.out).toContain('41  src/http/api.ts:12  by alice');
    expect(r.out).not.toContain('42  ');
    expect(r.out).toContain('#7: 2 threads open.');
    expect(
      JSON.parse(run('review-threads.sh', ['7', '--anyone', '--json']).out).map((t: { starter: string }) => t.starter),
    ).toEqual(['coderabbitai', 'alice']);
  });
});

type Check = {
  name: string;
  state?: string;
  status?: string;
  title?: string;
  at?: string | null;
  context?: boolean;
  app?: [slug: string, id: number];
  creator?: [login: string, type: string];
};
const ACTIONS: [string, number] = ['github-actions', 15368];
const RABBIT: [string, number] = ['coderabbitai', 347564];
function pr(checks: Check[], fields: Record<string, unknown> = {}) {
  const nodes = checks.map((c) =>
    c.context
      ? {
          __typename: 'StatusContext',
          context: c.name,
          state: c.state,
          description: c.title,
          createdAt: c.at ?? 'T1',
          creator: (([login, __typename]) => ({ login, __typename }))(
            c.creator ?? (c.name === 'CodeRabbit' ? ['coderabbitai', 'Bot'] : ['github-actions', 'Bot']),
          ),
        }
      : {
          __typename: 'CheckRun',
          name: c.name,
          status: c.status ?? 'COMPLETED',
          conclusion: c.status && c.status !== 'COMPLETED' ? null : c.state,
          title: c.title ?? '',
          startedAt: c.at === undefined ? 'T1' : c.at,
          checkSuite: (([slug, databaseId]) => ({ app: { slug, databaseId } }))(
            c.app ?? (c.name === 'CodeRabbit' ? RABBIT : ACTIONS),
          ),
        },
  );
  return {
    data: {
      repository: {
        pullRequest: {
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          headRefOid: 'abcdef1234567890',
          baseRefName: 'main',
          commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] },
          ...fields,
        },
      },
    },
  };
}
const CI: Check[] = [
  { name: 'check', state: 'SUCCESS' },
  { name: 'e2e', state: 'SUCCESS' },
];
const REVIEWED: Check = { name: 'CodeRabbit', state: 'SUCCESS', title: 'Review completed' };
// CodeRabbit may report as a commit status instead of a check run, and a
// rate-limited rerun replaces its review's check run with one (PR #219).
const LIMITED_STATUS: Check = {
  name: 'CodeRabbit',
  context: true,
  state: 'SUCCESS',
  title: 'Review rate limited',
  at: 'T2',
};

describe.skipIf(!has('jq'))('merge-pr.sh', () => {
  beforeEach(() => {
    stub = mkdtempSync(join(tmpdir(), 'merge-pr-'));
    writeFileSync(join(stub, 'gh'), STUB);
    chmodSync(join(stub, 'gh'), 0o755);
    thread = 0;
    write('threads.json', [page([node([[15, 'coderabbitai']], { resolved: true })])]);
    write('rules.json', [
      { type: 'pull_request', parameters: {} },
      {
        type: 'required_status_checks',
        parameters: { required_status_checks: [{ context: 'check', integration_id: 15368 }, { context: 'e2e' }] },
      },
    ]);
    write('compare.json', { behind_by: 0 });
    write('pr.json', pr([...CI, REVIEWED]));
  });
  const merged = () => existsSync(join(stub, 'merged'));

  it('merges at the head it checked once nothing holds it', () => {
    const r = run('merge-pr.sh', ['7']);
    expect(r.out).toBe('PR #7 merged at abcdef123.\n');
    expect(r.code).toBe(0);
    expect(calls()).toContain('pr merge 7 --squash --match-head-commit abcdef1234567890\n');
    expect(run('merge-pr.sh', ['7', '--admin']).code).toBe(0);
    expect(calls()).toContain('pr merge 7 --squash --match-head-commit abcdef1234567890 --admin\n');
  });

  it('compares with main again right before the merge', () => {
    write('compare-2.json', { behind_by: 1 });
    const r = run('merge-pr.sh', ['7', '--admin']);
    expect(r.out).toBe(
      'PR #7 not merged: main moved while it was checked: its branch is now 1 commit behind. Merge origin/main into it, push, and wait for CI and CodeRabbit again.\n',
    );
    expect(r.code).toBe(1);
    expect(merged()).toBe(false);
  });

  it('only says so with --dry-run', () => {
    const r = run('merge-pr.sh', ['7', '--dry-run']);
    expect(r).toEqual({ code: 0, out: 'PR #7 can merge at abcdef123: nothing holds it.\n' });
    expect(merged()).toBe(false);
  });

  it.each<[string, Check[], string]>([
    ['no CodeRabbit check yet', CI, 'CodeRabbit has not reported on abcdef123 yet'],
    ['its review running', [...CI, { name: 'CodeRabbit', status: 'IN_PROGRESS' }], 'CodeRabbit is still reviewing'],
    [
      'a rate-limited review',
      [...CI, { name: 'CodeRabbit', state: 'NEUTRAL', title: 'Review rate limited' }],
      'did not review abcdef123 (NEUTRAL: Review rate limited)',
    ],
    [
      'a skipped review',
      [...CI, { name: 'CodeRabbit', state: 'SKIPPED', title: 'Review skipped' }],
      'did not review abcdef123 (SKIPPED: Review skipped)',
    ],
    [
      'an older review passed, the latest rate-limited',
      [...CI, { ...REVIEWED, at: 'T1' }, { name: 'CodeRabbit', state: 'NEUTRAL', title: 'limited', at: 'T2' }],
      'NEUTRAL: limited',
    ],
    ['a required check missing', [{ name: 'check', state: 'SUCCESS' }, REVIEWED], 'the required check e2e has not run'],
    [
      'a required check running',
      [CI[0], { name: 'e2e', status: 'QUEUED' }, REVIEWED],
      'the required check e2e is still running',
    ],
    ['a required check failed', [CI[0], { name: 'e2e', state: 'FAILURE' }, REVIEWED], 'e2e ended FAILURE'],
    [
      'a workflow job named CodeRabbit, not the app',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', app: ACTIONS }],
      'CodeRabbit has not reported on abcdef123 yet',
    ],
    [
      "CodeRabbit's status saying its rerun was rate-limited, after its review",
      [...CI, { ...REVIEWED, at: 'T1' }, LIMITED_STATUS],
      'did not review abcdef123 (NEUTRAL: Review rate limited)',
    ],
    [
      "CodeRabbit's status saying it skipped the review",
      [...CI, { ...LIMITED_STATUS, title: 'Review skipped' }],
      'did not review abcdef123 (NEUTRAL: Review skipped)',
    ],
    [
      'a status named CodeRabbit posted by someone else',
      [
        ...CI,
        {
          name: 'CodeRabbit',
          context: true,
          state: 'SUCCESS',
          title: 'Review completed',
          creator: ['mallory', 'User'],
        },
      ],
      'CodeRabbit has not reported on abcdef123 yet',
    ],
    [
      "CodeRabbit's rate-limited status behind a later one someone else posted",
      [
        ...CI,
        { ...REVIEWED, at: 'T1' },
        LIMITED_STATUS,
        { ...LIMITED_STATUS, title: 'Review completed', at: 'T3', creator: ['mallory', 'User'] },
      ],
      'did not review abcdef123 (NEUTRAL: Review rate limited)',
    ],
    [
      "CodeRabbit's review running after its rate-limited status",
      [...CI, LIMITED_STATUS, { name: 'CodeRabbit', status: 'IN_PROGRESS', at: 'T3' }],
      'CodeRabbit is still reviewing',
    ],
    [
      'a pass from CodeRabbit in words it uses for no finished review',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Review paused by the user' }],
      'CodeRabbit passed abcdef123 saying "Review paused by the user", not words merge-pr.sh knows',
    ],
    [
      'a status from CodeRabbit that passed in words never seen before',
      [...CI, { ...LIMITED_STATUS, title: 'Incremental review not available' }],
      'saying "Incremental review not available"',
    ],
    [
      'a pass from CodeRabbit saying "Completed", near the known words but not them',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Completed' }],
      'saying "Completed"',
    ],
    [
      'a pass from CodeRabbit saying "Review finished", near the known words but not them',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Review finished' }],
      'saying "Review finished"',
    ],
    [
      'a pass from CodeRabbit saying "finished", near the known words but not them',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'finished' }],
      'saying "finished"',
    ],
    [
      'a pass from CodeRabbit saying "Review completed.", near the known words but not them',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Review completed.' }],
      'saying "Review completed."',
    ],
    [
      'a pass from CodeRabbit with no words at all',
      [...CI, { name: 'CodeRabbit', state: 'SUCCESS' }],
      'CodeRabbit passed abcdef123 saying ""',
    ],
    [
      'a required check passed only from another app',
      [{ name: 'check', state: 'SUCCESS', app: ['other', 1] }, CI[1], REVIEWED],
      'the required check check has not run',
    ],
    [
      'a re-run not started yet after an older pass',
      [{ name: 'check', state: 'SUCCESS', at: 'T1' }, { name: 'check', status: 'QUEUED', at: null }, CI[1], REVIEWED],
      'the required check check is still running',
    ],
  ])('holds the merge on %s', (_, checks, says) => {
    write('pr.json', pr(checks));
    const r = run('merge-pr.sh', ['7']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('PR #7 not merged: ');
    expect(r.out).toContain(says);
    expect(merged()).toBe(false);
  });

  it("reads each check from its latest run: a cancelled one a newer run replaced doesn't count", () => {
    write(
      'pr.json',
      pr([
        { name: 'check', state: 'CANCELLED', at: 'T1' },
        { name: 'check', state: 'SUCCESS', at: 'T2' },
        { name: 'e2e', state: 'SUCCESS', context: true },
        REVIEWED,
      ]),
    );
    expect(run('merge-pr.sh', ['7']).code).toBe(0);
  });

  it("takes CodeRabbit's latest report, a check run or its status: a review it completed merges", () => {
    write('pr.json', pr([...CI, LIMITED_STATUS, { ...REVIEWED, at: 'T3' }]));
    expect(run('merge-pr.sh', ['7']).code).toBe(0);
    // Its check run's own words for a review it finished (PRs #225, #229).
    write('pr.json', pr([...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Finished' }]));
    expect(run('merge-pr.sh', ['7']).code).toBe(0);
    write('pr.json', pr([...CI, { ...LIMITED_STATUS, title: 'Review completed' }]));
    expect(run('merge-pr.sh', ['7']).code).toBe(0);
  });

  it("holds it while a review thread is open, CodeRabbit's or a person's, --without-review or not", () => {
    write('threads.json', [page([node([[11, 'coderabbitai', BOT_FINDING]]), node([[16, 'alice']])])]);
    for (const args of [['7'], ['7', '--without-review'], ['7', '--admin']]) {
      const r = run('merge-pr.sh', args);
      expect(r.code).toBe(1);
      expect(r.out).toContain('1 CodeRabbit thread still open: answer them (scripts/review-threads.sh 7)');
    }
    thread = 0;
    write('threads.json', [page([node([[16, 'alice']]), node([[17, null]])])]);
    expect(run('merge-pr.sh', ['7', '--admin']).out).toContain('2 review threads of a person still open');
    expect(merged()).toBe(false);
  });

  it('--without-review gets past a review CodeRabbit ended without giving, never one running or not started', () => {
    write('pr.json', pr([...CI, { name: 'CodeRabbit', state: 'NEUTRAL', title: 'Review rate limited' }]));
    expect(run('merge-pr.sh', ['7', '--without-review']).code).toBe(0);
    write('pr.json', pr([...CI, { name: 'CodeRabbit', state: 'SKIPPED', title: 'Review skipped' }]));
    expect(run('merge-pr.sh', ['7', '--without-review']).code).toBe(0);
    write('pr.json', pr([...CI, { ...REVIEWED, at: 'T1' }, LIMITED_STATUS]));
    expect(run('merge-pr.sh', ['7', '--without-review']).code).toBe(0);
    write('pr.json', pr([...CI, { name: 'CodeRabbit', state: 'SUCCESS', title: 'Something new' }]));
    expect(run('merge-pr.sh', ['7', '--without-review']).code).toBe(0);
    write('pr.json', pr(CI));
    expect(run('merge-pr.sh', ['7', '--without-review']).out).toContain('CodeRabbit has not reported');
    write('pr.json', pr([...CI, { name: 'CodeRabbit', status: 'IN_PROGRESS' }]));
    expect(run('merge-pr.sh', ['7', '--without-review']).out).toContain('CodeRabbit is still reviewing');
  });

  it.each<[string, Record<string, unknown>, number, string]>([
    ['closed', { state: 'CLOSED' }, 0, 'it is closed.'],
    ['a draft', { isDraft: true }, 0, 'it is a draft.'],
    ['in conflict', { mergeable: 'CONFLICTING' }, 0, 'it conflicts with main'],
    ['behind main', {}, 2, 'its branch is 2 commits behind main'],
  ])('holds a PR %s', (_, fields, behind, says) => {
    write('pr.json', pr([...CI, REVIEWED], fields));
    write('compare.json', { behind_by: behind });
    const r = run('merge-pr.sh', ['7', '--dry-run']);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`PR #7 would not merge: ${says}`);
  });
});
