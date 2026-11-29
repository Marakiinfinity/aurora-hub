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

function hook(tool: string, input: Record<string, string>) {
  const json = JSON.stringify({
    session_id: 'test',
    transcript_path: '/home/someone/.claude/projects/hub/test.jsonl',
    cwd: '/home/someone/aurora-hub-work/some-task',
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: { ...input, description: 'What the command does' },
    tool_use_id: 'toolu_test',
  });
  const r = spawnSync('bash', ['-c', commandLine], {
    input: json,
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
  'gh pr merge 12 --squash',
  'git commit -m "Run npm in a container"',
  'cat docs/deploy.md',
  "cat > docs/x.md <<'EOF'\nPut the token in ./secrets/github_token.\nnpm test\nEOF\necho done",
  'python3 - <<EOF\nprint("secrets/")\nEOF',
  'echo secrets',
];

describe('the agents hook', () => {
  it('is set up for the tools it reads', () => {
    expect(entry.matcher).toBe('Bash|Read|Grep|Edit|Write');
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
    expect(hook('Glob', { pattern: 'secrets/*' }).code).toBe(0);
  });

  it('reads a command whatever piece of the input its escapes fall on', () => {
    // The hook decodes 4096 characters at a time: an escape cut in two
    // must still decode, and a rule after it still apply.
    for (let pad = 4000; pad < 4110; pad++) {
      const command = `echo "${'x'.repeat(pad)}\\"\\\\\\n" ; git push --force`;
      expect(bash(command).code, `padding ${pad}`).toBe(2);
    }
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
