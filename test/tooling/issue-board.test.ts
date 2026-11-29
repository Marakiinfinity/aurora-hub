// scripts/issue-board.sh against a stub `gh` that answers each GraphQL query
// from files the tests write, and logs its calls: what the script reads,
// how it sorts, and that a move changes the Status field and nothing else.
// Needs jq (CI has it; the scripts/npm.sh container doesn't).

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const has = (tool: string) => spawnSync(tool, ['--version']).status === 0;
const SCRIPT = join(import.meta.dirname, '../../scripts/issue-board.sh');

const STUB = `#!/usr/bin/env bash
printf '%s\\n---\\n' "$*" >> "$STUB/calls.log"
if [ -f "$STUB/fail" ] && [ "$1" = api ]; then cat "$STUB/fail" >&2; exit 1; fi
if [ -f "$STUB/moved" ] && [ -f "$STUB/fail-after" ]; then cat "$STUB/fail-after" >&2; exit 1; fi
case "$1 $2" in
  "repo view") echo "o/r" ;;
  "api graphql")
    q=
    for a in "$@"; do case "$a" in query=*) q="\${a#query=}" ;; esac; done
    case "$q" in
      *addProjectV2ItemById*) echo '{"data":{"addProjectV2ItemById":{"item":{"id":"NEW"}}}}' ;;
      *updateProjectV2ItemFieldValue*) echo '{"data":{}}'; touch "$STUB/moved" ;;
      *projectsV2*) cat "$STUB/board.json" ;;
      *projectItems*) if [ -f "$STUB/moved" ]; then cat "$STUB/issue-after.json"; else cat "$STUB/issue.json"; fi ;;
      *"items(first"*) cat "$STUB/items.json" ;;
    esac ;;
esac
`;

const select = (id: string, name: string, options: string[]) => ({
  id,
  name,
  options: options.map((o) => ({ id: `${id}-${o}`, name: o })),
});
const board = (number: number, closed = false) => ({
  id: `B${number}`,
  number,
  title: `Board ${number}`,
  closed,
  fields: {
    nodes: [
      {},
      select('STATUS', 'Status', ['Todo', 'In progress', 'Done']),
      select('PRIO', 'Priority', ['P0', 'P1', 'P2']),
      select('SIZE', 'Size', ['S', 'M']),
    ],
  },
});
/** An item's fields as fieldValueByName gives them: null when unset. */
const values = (f: Record<string, string>) => ({
  status: f.Status ? { name: f.Status } : null,
  priority: f.Priority ? { name: f.Priority } : null,
  size: f.Size ? { name: f.Size } : null,
});
const item = (number: number, f: Record<string, string>, state = 'OPEN', repo = 'o/r') => ({
  content: { number, title: `Issue ${number}`, state, repository: { nameWithOwner: repo } },
  ...values(f),
});
const issue = (onBoard: Record<string, string> | null, project = 'B2') => ({
  data: {
    repository: {
      issue: {
        id: 'I_47',
        number: 47,
        title: 'QA page',
        state: 'OPEN',
        milestone: { title: '1.0' },
        projectItems: {
          nodes: onBoard ? [{ id: 'ITEM', project: { id: project }, ...values(onBoard) }] : [],
        },
      },
    },
  },
});

let stub: string;
function write(name: string, data: unknown) {
  writeFileSync(join(stub, name), JSON.stringify(data));
}
function boards(...list: ReturnType<typeof board>[]) {
  write('board.json', { data: { repository: { projectsV2: { nodes: list } } } });
}
function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, STUB: stub, HUB_BOARD: '', ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const calls = () => (existsSync(join(stub, 'calls.log')) ? readFileSync(join(stub, 'calls.log'), 'utf8') : '');

describe.skipIf(!has('jq'))('issue-board.sh', () => {
  beforeEach(() => {
    stub = mkdtempSync(join(tmpdir(), 'issue-board-'));
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, 'gh'), STUB);
    chmodSync(join(stub, 'gh'), 0o755);
    boards(board(2), board(1, true));
  });

  it("lists the open Todo issues of this repository, by the Priority's order, then number", () => {
    write('items.json', {
      data: {
        node: {
          items: {
            nodes: [
              item(5, { Status: 'Todo' }),
              item(9, { Status: 'Todo', Priority: 'P2', Size: 'S' }),
              item(3, { Status: 'Todo', Priority: 'P0' }),
              item(4, { Status: 'Todo', Priority: 'P2' }),
              item(6, { Status: 'Done', Priority: 'P0' }),
              item(7, { Status: 'Todo', Priority: 'P0' }, 'CLOSED'),
              item(8, { Status: 'Todo', Priority: 'P0' }, 'OPEN', 'o/other'),
              { content: {}, ...values({ Status: 'Todo' }) },
            ],
          },
        },
      },
    });
    const r = run(['--todo']);
    expect(r.code).toBe(0);
    expect(r.out.trim().split('\n')).toEqual([
      '#3\tP0\t-\tIssue 3',
      '#4\tP2\t-\tIssue 4',
      '#9\tP2\tS\tIssue 9',
      '#5\t-\t-\tIssue 5',
    ]);
    expect(run(['--list', 'In progress']).out).toContain('No open issue with the Status In progress.');
  });

  it("shows an issue's place on the board, or that it isn't on it", () => {
    write('issue.json', issue({ Status: 'In progress', Priority: 'P1' }));
    expect(run(['47']).out).toBe('#47 QA page (open)\nStatus: In progress · Priority: P1 · Size: - · Milestone: 1.0\n');
    write('issue.json', issue({ Status: 'Todo' }, 'B9'));
    expect(run(['47']).out).toContain('Not on the board Board 2.');
  });

  it('moves the Status field and nothing else', () => {
    write('issue.json', issue({ Status: 'Todo', Priority: 'P1' }));
    write('issue-after.json', issue({ Status: 'In progress', Priority: 'P1' }));
    const r = run(['47', '--status', 'In progress']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Status: In progress · Priority: P1');
    // One call per entry: a query spans several lines.
    const update = calls()
      .split('\n---\n')
      .find((l) => l.includes('updateProjectV2ItemFieldValue'));
    expect(update).toContain('item=ITEM');
    expect(update).toContain('field=STATUS ');
    expect(update).toContain('option=STATUS-In progress');
    expect(calls()).not.toContain('PRIO');
    expect(calls()).not.toContain('addProjectV2ItemById');
  });

  it('adds an issue to the board before it moves it', () => {
    write('issue.json', issue(null));
    write('issue-after.json', issue({ Status: 'Todo' }));
    const r = run(['47', '--status', 'Todo']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Added #47 to the board Board 2.');
    expect(calls()).toMatch(/addProjectV2ItemById[\s\S]*board=B2[\s\S]*content=I_47/);
    expect(calls()).toContain('item=NEW');
  });

  it('refuses a Status the board lacks, before any change', () => {
    write('issue.json', issue({ Status: 'Todo' }));
    const r = run(['47', '--status', 'Waiting Review']);
    expect(r.code).toBe(1);
    expect(r.out).toContain("no Status 'Waiting Review' on Board 2: Todo, In progress, Done.");
    expect(calls()).not.toContain('mutation');
  });

  it('asks which board when several are open, and takes HUB_BOARD', () => {
    boards(board(2), board(3));
    expect(run(['--todo']).out).toContain('2 (Board 2), 3 (Board 3). Set HUB_BOARD');
    write('issue.json', issue({ Status: 'Done' }, 'B3'));
    expect(run(['47'], { HUB_BOARD: '3' }).out).toContain('Status: Done');
  });

  it('asks for the project scope through the human, and says when gh itself failed', () => {
    writeFileSync(join(stub, 'fail'), "Your token has not been granted the required scopes: ['read:project']");
    expect(run(['--todo']).out).toContain('Ask your human to run, in their own terminal: gh auth refresh -s project');
    writeFileSync(join(stub, 'fail'), 'error connecting to api.github.com');
    expect(run(['--todo']).out).toContain('gh failed (signed in? online?): error connecting to api.github.com');
  });

  it('fails when it cannot read the issue back after a move', () => {
    write('issue.json', issue({ Status: 'Todo' }));
    writeFileSync(join(stub, 'fail-after'), '{"errors":[{"message":"Something went wrong"}]}');
    const r = run(['47', '--status', 'Done']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('GitHub refused: Something went wrong');
  });

  it('shows its usage on bad arguments', () => {
    for (const args of [
      [],
      ['--status', 'Todo'],
      ['47', '--todo'],
      ['4x'],
      ['--list'],
      ['--todo', '--status', 'Done'],
      ['--list', 'Done', '--todo'],
      ['47', '48'],
    ]) {
      expect(run(args).code).toBe(2);
    }
  });
});
