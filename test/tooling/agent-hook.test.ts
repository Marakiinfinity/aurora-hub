// The agents' hook (.claude/hooks/agent-rules.sh), run through the command
// line of .claude/settings.json itself with the JSON Claude Code sends: each
// call of the tables must be refused (exit code 2, one line on stderr) or let
// through (0). Only the hook runs, never the commands.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');
const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
const entry = settings.hooks.PreToolUse[0];
const commandLine: string = entry.hooks[0].command;

function input(tool: string, fields: Record<string, string>) {
  return JSON.stringify({
    session_id: 'test',
    transcript_path: '/home/someone/.claude/projects/hub/test.jsonl',
    cwd: '/home/someone/aurora-hub-work/some-task',
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: { ...fields, description: 'What the command does' },
    tool_use_id: 'toolu_test',
  });
}
function hook(tool: string, fields: Record<string, string>) {
  const r = spawnSync('bash', ['-c', commandLine], {
    input: input(tool, fields),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
  });
  return { code: r.status, err: r.stderr };
}
const bash = (command: string) => hook('Bash', { command });

const REFUSED: [string, string][] = [
  ['git push --force', 'forced push'],
  ['git push -f origin HEAD', 'forced push'],
  ['git push -uf origin HEAD', 'forced push'],
  ['git push --force-with-lease', 'forced push'],
  ['git push origin +HEAD:feat/x', 'forced push'],
  ['git -C ../task push --force', 'forced push'],
  ['cd ../task && git push --force-with-lease=feat/x', 'forced push'],
  ['git push origin main', 'never push to main'],
  ['git push origin HEAD:main', 'never push to main'],
  ['git push origin HEAD:refs/heads/main', 'never push to main'],
  ['git push --all', 'never push to main'],
  ['git push origin --delete main', 'never push to main'],
  ['git push origin pr-screenshots', 'pushed only by scripts/pr-screenshots.sh'],
  ['git checkout pr-screenshots', 'never check out'],
  ['git switch pr-screenshots', 'never check out'],
  ['git merge origin/pr-screenshots', 'never check out'],
  ['git worktree add ../shots pr-screenshots', 'never check out'],
  ['cat secrets/github_token', 'secrets'],
  ['cat ./secrets/session_secret', 'secrets'],
  ['ls -la /srv/hub/secrets/', 'secrets'],
  ['cd secrets', 'secrets'],
  ['ls secrets', 'secrets'],
  ['echo x > secrets/github_token', 'secrets'],
  ['scripts/init-secrets.sh', 'secrets'],
  ['npm test', 'scripts/npm.sh'],
  ['npx tsc --noEmit', 'scripts/npm.sh'],
  ['node scripts/archive-tasks.mjs', 'scripts/npm.sh'],
  ['cd ../task && npm ci', 'scripts/npm.sh'],
  ['FOO=1 npm run lint', 'scripts/npm.sh'],
  ['env CI=1 node x.js', 'scripts/npm.sh'],
  ['/usr/bin/node --version', 'scripts/npm.sh'],
  ['yarn install', 'scripts/npm.sh'],
  ['pnpm test', 'scripts/npm.sh'],
  ['echo a\nnpm test', 'scripts/npm.sh'],
  ['if true; then npm test; fi', 'scripts/npm.sh'],
  ['for f in a b; do node $f; done', 'scripts/npm.sh'],
  ['! npm test', 'scripts/npm.sh'],
  ['\\npm test', 'scripts/npm.sh'],
  ['env -i node x.js', 'scripts/npm.sh'],
  ['corepack enable', 'scripts/npm.sh'],
  ['grep -q x <<< foo; npm test', 'scripts/npm.sh'],
  ['echo $((1<<b)); npm test', 'scripts/npm.sh'],
  ['cat <<EOF; npm test\nbody\nEOF', 'scripts/npm.sh'],
  ["cat <<'END-X'\nbody\nEND-X\nnpm test", 'scripts/npm.sh'],
  ['git commit -m "a ; b" && npm test', 'scripts/npm.sh'],
  ['git push origin "main"', 'never push to main'],
  ["git push origin 'main'", 'never push to main'],
  ['(git push -f)', 'forced push'],
  ['ls /srv/hub/secrets', 'secrets'],
  ['grep -r token secrets', 'secrets'],
  ['rg -n token ./secrets/', 'secrets'],
  ['cat "secrets/github_token"', 'secrets'],
  ['docker compose exec hub cat < secrets/x', 'secrets'],
  ['gh auth token', "gh's token"],
  ['gh auth status --show-token', "gh's token"],
  ['gh pr merge 12 --squash', 'scripts/merge-pr.sh'],
  ['gh pr merge 12 --squash --admin', 'scripts/merge-pr.sh'],
  ['gh -R o/r pr merge 12', 'scripts/merge-pr.sh'],
  ['gh --repo=o/r pr merge 12 --auto', 'scripts/merge-pr.sh'],
  ['cd ../task && gh pr merge', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 --squash --subject "fix --disable-auto"', 'scripts/merge-pr.sh'],
  ["gh pr merge 7 --body 'a --disable-auto b'", 'scripts/merge-pr.sh'],
  ['gh pr merge 7 --subject --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 -t --disable-auto --squash', 'scripts/merge-pr.sh'],
  ["gh pr merge 7 --subject ''--disable-auto", 'scripts/merge-pr.sh'],
  ['gh pr merge 7 --subject fix\\ --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 --subject "a\\"b --disable-auto"', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 x"--disable-auto"', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 -dt --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 -sb --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 --subject -x --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 $X --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 "$X" --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 ${X} --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 ?t --disable-auto', 'scripts/merge-pr.sh'],
  ['gh pr merge 7 {-t,--disable-auto}', 'scripts/merge-pr.sh'],
  ['gh pr comment 4 --body "@coderabbitai resolve"', 'resolves its own threads'],
  ['gh pr comment 4 --body "@coderabbitai approve"', 'resolves its own threads'],
  [
    'gh api graphql -f query=\'mutation { resolveReviewThread(input: {threadId: "x"}) { thread { id } } }\'',
    'resolves its own threads',
  ],
  ['gh pr -R o/r merge 12', 'scripts/merge-pr.sh'],
  ['gh api -X PUT repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api --method PUT "repos/{owner}/{repo}/pulls/12/merge"', 'scripts/merge-pr.sh'],
  ['gh api -XPUT repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api --method=put repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api repos/o/r/pulls/12/merge -f merge_method=squash', 'scripts/merge-pr.sh'],
  ['gh api -X GET -X PUT repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api -iX PUT repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api -X "$m" repos/o/r/pulls/12/merge', 'scripts/merge-pr.sh'],
  ['gh api -X PUT "repos/o/r/pulls/12/merge?x=1"', 'scripts/merge-pr.sh'],
  [
    'gh api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'',
    'scripts/merge-pr.sh',
  ],
  [
    'gh api graphql -f query=\'mutation{enablePullRequestAutoMerge(input:{pullRequestId:"x"}){clientMutationId}}\'',
    'scripts/merge-pr.sh',
  ],
  ['gh -R o/r issue comment 4 --body "@coderabbitai approve"', 'resolves its own threads'],
  [
    'gh -R o/r api graphql -f query=\'mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }\'',
    'scripts/merge-pr.sh',
  ],
  ['gh pr comment 4 --body "@CodeRabbitAI Resolve"', 'resolves its own threads'],
];

const ALLOWED = [
  'git push',
  'git push -u origin HEAD',
  'git push origin feat/main-menu',
  'git push --follow-tags origin v0.2.0',
  'git push origin main:feat/x-copy-of-main',
  'git fetch origin pr-screenshots',
  'git show origin/pr-screenshots:README.md',
  'git log origin/pr-screenshots',
  'scripts/pr-screenshots.sh .scratch/a.png',
  'scripts/npm.sh test',
  'scripts/npm.sh run lint',
  'NODE_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble scripts/npm.sh run test:e2e',
  'ls node_modules/.bin',
  'docker run --rm node:26-bookworm-slim node --version',
  'scripts/merge-pr.sh 12 --admin',
  'scripts/review-threads.sh 12 --reply 345 .scratch/reply.md',
  'git merge origin/main',
  'gh pr view 12 --json mergeable,mergeStateStatus',
  'gh pr comment 4 --body "@coderabbitai review"',
  'gh pr merge 12 --disable-auto',
  'gh pr merge 12 --subject "x" --disable-auto',
  'gh -R o/r pr merge 12 --disable-auto --repo o/r',
  'gh pr merge 12 "--disable-auto"',
  "gh pr merge 12 '--disable-auto'",
  'gh pr merge 12 --subject "fix it" "--disable-auto"',
  'gh pr merge 12 -ds --disable-auto',
  'gh pr merge 12 --subject=x --disable-auto',
  'gh api repos/o/r/pulls/12/merges',
  'gh api repos/o/r/pulls/12/merge',
  'gh api --method GET repos/o/r/pulls/12/merge',
  'gh api -X get repos/o/r/pulls/12/merge -f x=1',
  'gh api -X GET repos/o/r/pulls/12/merge -X get',
  'gh search code resolveReviewThread --repo o/r',
  'gh search code mergePullRequest --repo o/r',
  'gh pr comment 4 --body "mergePullRequest is the GraphQL merge"',
  'gh search prs "@coderabbitai resolve"',
  'gh api graphql -f query=\'mutation { disablePullRequestAutoMerge(input: {pullRequestId: "x"}) { clientMutationId } }\'',
  'gh api repos/o/r/pulls/12 --jq .mergeable',
  'gh pr comment 4 --body "unresolveReviewThread reopens a thread"',
  'git commit -m "docs: merge through scripts/merge-pr.sh; gh pr merge is refused"',
  'git commit -m "Run npm in a container"',
  'cat docs/deploy.md',
  "cat > docs/x.md <<'EOF'\nPut the token in ./secrets/github_token.\nnpm test\nEOF\necho done",
  'python3 - <<EOF\nprint("secrets/")\nEOF',
  'echo secrets',
  'gh api graphql -f query=\'{ node(id: "PVT_x") { id } }\'',
  'git commit -m "fix(deps): pin types (node 26)"',
  'git commit -m "chore: bump deps; npm audit is clean"',
  'gh pr comment 4 --body "Works | node 26"',
  'gh pr create --title "x" --body "Line one\nnode 26 runs it\nnpm test passes"',
  'grep secrets/ docs/deploy.md',
  'rg -n "secrets/" docs',
  'git log -- secrets/',
  'git commit -m "docs(deploy): say ./secrets/ holds the token"',
  'echo "see ./secrets/github_token"',
  'gh auth status',
  'git commit -m "it\\"s; npm"',
];

describe('the agents hook', () => {
  it('is set up for the tools it reads', () => {
    expect(entry.matcher).toBe('Bash|Read|Grep|Glob|Edit|Write');
  });

  it.each(REFUSED)('refuses %j', (command, says) => {
    const r = bash(command);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Refused by a rule of this repository');
    expect(r.err).toContain(says);
    expect(r.err.trim().split('\n')).toHaveLength(1);
  });

  it.each(ALLOWED)('lets %j through', (command) => {
    expect(bash(command)).toEqual({ code: 0, err: '' });
  });

  it('refuses the files of secrets/ to the file tools, and only those', () => {
    expect(hook('Read', { file_path: '/home/someone/aurora-hub/secrets/github_token' }).code).toBe(2);
    expect(hook('Write', { file_path: '/home/someone/aurora-hub/secrets/x', content: 'y' }).code).toBe(2);
    expect(hook('Edit', { file_path: 'secrets/x', old_string: 'a', new_string: 'b' }).code).toBe(2);
    expect(hook('Grep', { pattern: 'token', path: '/home/someone/aurora-hub/secrets' }).code).toBe(2);
    expect(hook('Read', { file_path: '/home/someone/aurora-hub/docs/deploy.md' }).code).toBe(0);
    expect(hook('Read', { file_path: '/home/someone/aurora-hub/scripts/init-secrets.sh' }).code).toBe(0);
    expect(hook('Grep', { pattern: 'secrets/', path: '/home/someone/aurora-hub/docs' }).code).toBe(0);
    expect(hook('Glob', { pattern: 'secrets/*' }).code).toBe(2);
    expect(hook('Glob', { pattern: '**/*.ts' }).code).toBe(0);
  });

  it('reads a command whatever piece of the input its escapes fall on', () => {
    // The hook decodes 4096 characters at a time: an escape cut in two
    // must still decode, and a rule after it still apply. The escapes are
    // placed on each side of the first cut.
    const escapes = '\\"\\\\\\n';
    const command = (pad: number) => `echo "${'x'.repeat(pad)}${escapes}" ; git push --force`;
    const json = input('Bash', { command: command(0) });
    const at = json.indexOf('"command":"') + '"command":"'.length + 'echo "'.length;
    const first = 4096 - at - JSON.stringify(escapes).length;
    expect(first).toBeGreaterThan(0);
    for (let pad = first - 2; pad < first + JSON.stringify(escapes).length + 2; pad++) {
      expect(bash(command(pad)).code, `padding ${pad}`).toBe(2);
    }
  });

  it('stays quick on a long here-document', () => {
    const body = Array.from({ length: 4000 }, (_, i) => `line ${i}: "quoted" 'and' ./secrets/x; npm`).join('\n');
    const started = Date.now();
    expect(bash(`cat > docs/x.md <<'EOF'\n${body}\nEOF\ngit push --force`).code).toBe(2);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('stays quick on many quotes', () => {
    // Each quote costs a pass over the rest of the text: 1000 quotes in
    // 15 KB, a long command, take a fraction of a second. Past the
    // settings' 5 s timeout, Claude Code lets the call through.
    const args = Array.from({ length: 500 }, (_, i) => `"a${i}; b"`).join(' ');
    const started = Date.now();
    expect(bash(`echo ${args}; npm test`).code).toBe(2);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('lets everything through when it is broken, never refuses everything', () => {
    const r = spawnSync('bash', ['-c', commandLine], {
      input: '{}',
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: '/nowhere' },
    });
    expect(r.status).toBe(0);
  });
});
