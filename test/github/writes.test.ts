// The writer (src/github/writes.ts) against the requests it sends: the
// board's item read and its Status set by GraphQL, with GitHub's errors in
// a 200 answer failing it, and the comments.

import { describe, expect, it } from 'vitest';
import { refusedAsFinal } from '../../src/github/client.js';
import { createWriter, missingWritePermissions } from '../../src/github/writes.js';

/** Answers each request with the next of `answers`, keeping what was sent. */
function requester(...answers: unknown[]) {
  const sent: { route: string; options: Record<string, unknown> }[] = [];
  const request = async (route: string, options: Record<string, unknown>) => {
    sent.push({ route, options });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { data: next };
  };
  return { sent, request };
}

const item = (project: string, status: string | null) => ({
  id: `PVTI_${project}`,
  project: {
    id: `P_${project}`,
    title: project,
    field: {
      id: `F_${project}`,
      options: [
        { id: 'O_todo', name: 'Todo' },
        { id: 'O_prog', name: 'In progress' },
      ],
    },
  },
  status: status ? { name: status } : null,
});
const items = (...nodes: unknown[]) => ({ data: { repository: { issue: { projectItems: { nodes } } } } });

describe('the writer', () => {
  it("reads the issue's item on the configured board, by its title", async () => {
    const { request, sent } = requester(items(item('Other', 'Done'), item('Aurora Team Planning', 'Todo')));
    const w = createWriter(request, 'o', 'r');
    expect(await w.boardItem(10, 'aurora team planning')).toEqual({
      projectId: 'P_Aurora Team Planning',
      itemId: 'PVTI_Aurora Team Planning',
      fieldId: 'F_Aurora Team Planning',
      status: 'Todo',
      options: { Todo: 'O_todo', 'In progress': 'O_prog' },
      qa: null,
    });
    expect(sent[0]).toMatchObject({
      route: 'POST /graphql',
      options: { variables: { owner: 'o', repo: 'r', number: 10 } },
    });
    // Not on it, or no such issue.
    expect(
      await createWriter(requester(items(item('Other', 'Todo'))).request, 'o', 'r').boardItem(
        10,
        'Aurora Team Planning',
      ),
    ).toBeNull();
    expect(
      await createWriter(requester({ data: { repository: { issue: null } } }).request, 'o', 'r').boardItem(10, 'X'),
    ).toBeNull();
  });

  it('sets the Status by its option, and fails on an option the board lacks', async () => {
    const { request, sent } = requester({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'x' } } } });
    const w = createWriter(request, 'o', 'r');
    const board = { projectId: 'P', itemId: 'I', fieldId: 'F', status: 'Todo', options: { 'In progress': 'O_prog' } };
    await w.setStatus(board, 'In progress');
    expect(sent[0]?.options.variables).toEqual({ project: 'P', item: 'I', field: 'F', option: 'O_prog' });
    expect(sent[0]?.options.query).toMatch(/^mutation .*\n\s+updateProjectV2ItemFieldValue\(/);
    await expect(w.setStatus(board, 'Blocked')).rejects.toMatchObject({ status: 422 });
  });

  it("reads the board's QA field with the item: its value and an option per QA", async () => {
    const withQa = {
      ...item('Aurora Team Planning', 'Waiting Review'),
      qa: { name: 'Quinn' },
    };
    withQa.project = {
      ...withQa.project,
      qaField: {
        id: 'F_qa',
        options: [
          { id: 'O_quinn', name: 'Quinn' },
          { id: 'O_tess', name: 'tess' },
        ],
      },
    } as typeof withQa.project;
    const w = createWriter(requester(items(withQa)).request, 'o', 'r');
    expect((await w.boardItem(10, 'Aurora Team Planning'))?.qa).toEqual({
      fieldId: 'F_qa',
      value: 'Quinn',
      options: { Quinn: 'O_quinn', tess: 'O_tess' },
    });
  });

  it("sets the QA field to a login's option, whatever its case, or clears it", async () => {
    const ok = { data: { x: { projectV2Item: { id: 'x' } } } };
    const { request, sent } = requester(ok, ok);
    const w = createWriter(request, 'o', 'r');
    const board = {
      projectId: 'P',
      itemId: 'I',
      fieldId: 'F',
      status: 'Todo',
      options: {},
      qa: { fieldId: 'F_qa', value: null, options: { Quinn: 'O_quinn' } },
    };
    await w.setQa(board, 'quinn');
    expect(sent[0]?.options.variables).toEqual({ project: 'P', item: 'I', field: 'F_qa', option: 'O_quinn' });
    expect(sent[0]?.options.query).toMatch(/updateProjectV2ItemFieldValue\(/);
    await w.setQa(board, null);
    expect(sent[1]?.options.variables).toEqual({ project: 'P', item: 'I', field: 'F_qa' });
    expect(sent[1]?.options.query).toMatch(/clearProjectV2ItemFieldValue\(/);
    // No option for them, or no QA field: refused for good, nothing sent.
    await expect(w.setQa(board, 'nobody')).rejects.toMatchObject({ status: 422 });
    await expect(w.setQa({ ...board, qa: null }, 'quinn')).rejects.toMatchObject({ status: 422 });
    expect(sent).toHaveLength(2);
  });

  it('puts a label on and takes it off, a label not on it being no error', async () => {
    const notOn = Object.assign(new Error('Label does not exist'), { status: 404 });
    const { request, sent } = requester([{ name: 'bug' }, { name: 'qa-assigned' }], [{ name: 'bug' }], notOn);
    const w = createWriter(request, 'o', 'r');
    expect(await w.addLabel(10, 'qa-assigned')).toEqual(['bug', 'qa-assigned']);
    expect(sent[0]).toEqual({
      route: 'POST /repos/{owner}/{repo}/issues/{issue_number}/labels',
      options: { owner: 'o', repo: 'r', issue_number: 10, labels: ['qa-assigned'] },
    });
    expect(await w.removeLabel(10, 'qa-assigned')).toEqual(['bug']);
    expect(sent[1]).toEqual({
      route: 'DELETE /repos/{owner}/{repo}/issues/{issue_number}/labels/{name}',
      options: { owner: 'o', repo: 'r', issue_number: 10, name: 'qa-assigned' },
    });
    expect(await w.removeLabel(10, 'qa-assigned')).toBeNull();
  });

  it("fails on GitHub's GraphQL errors, a refusal with the status the queue reads as final", async () => {
    const forbidden = { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] };
    const other = { errors: [{ type: 'SOMETHING', message: 'Something went wrong' }] };
    const board = { projectId: 'P', itemId: 'I', fieldId: 'F', status: 'Todo', options: { Todo: 'O' } };
    await expect(createWriter(requester(forbidden).request, 'o', 'r').setStatus(board, 'Todo')).rejects.toMatchObject({
      status: 403,
      message: 'Resource not accessible by integration',
    });
    const err = await createWriter(requester(other).request, 'o', 'r')
      .boardItem(1, 'X')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { status?: number }).status).toBeUndefined();
  });

  it("reads the configured board's item when another board errs on its own", async () => {
    const partial = {
      ...items(null, item('Aurora Team Planning', 'Todo')),
      errors: [
        {
          type: 'FORBIDDEN',
          message: 'no access to that project',
          path: ['repository', 'issue', 'projectItems', 'nodes', 0],
        },
      ],
    };
    expect(
      (await createWriter(requester(partial).request, 'o', 'r').boardItem(10, 'Aurora Team Planning'))?.status,
    ).toBe('Todo');
    // Not there and an error: the error.
    const none = { ...items(null), errors: partial.errors };
    await expect(
      createWriter(requester(none).request, 'o', 'r').boardItem(10, 'Aurora Team Planning'),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('posts a comment, and finds one by its marker', async () => {
    const { request, sent } = requester(
      { html_url: 'https://github.com/o/r/issues/10#issuecomment-1' },
      [
        { body: 'Something else', html_url: 'u0' },
        { body: 'Released…\n\n<!-- aurora-hub write 7 -->', html_url: 'u1' },
      ],
      [],
    );
    const w = createWriter(request, 'o', 'r');
    expect(await w.comment(10, 'Hello')).toBe('https://github.com/o/r/issues/10#issuecomment-1');
    expect(sent[0]).toEqual({
      route: 'POST /repos/{owner}/{repo}/issues/{issue_number}/comments',
      options: { owner: 'o', repo: 'r', issue_number: 10, body: 'Hello' },
    });
    expect(await w.findComment(10, '<!-- aurora-hub write 7 -->', '2026-12-01T00:00:00.000Z')).toBe('u1');
    expect(sent[1]?.options).toMatchObject({ since: '2026-12-01T00:00:00.000Z' });
    expect(await w.findComment(10, '<!-- aurora-hub write 8 -->', '2026-12-01T00:00:00.000Z')).toBeNull();
  });

  it('posts a comment as a person with their own requests, and refuses one with no leave of theirs', async () => {
    const app = requester();
    const cleo = requester({ html_url: 'https://github.com/o/r/issues/10#issuecomment-2' });
    const asked: string[] = [];
    const w = createWriter(app.request, 'o', 'r', async (login) => {
      asked.push(login);
      return login === 'Cleo' ? cleo.request : null;
    });
    expect(await w.comment(10, "I'm taking this one.", 'Cleo')).toBe('https://github.com/o/r/issues/10#issuecomment-2');
    expect(cleo.sent).toEqual([
      {
        route: 'POST /repos/{owner}/{repo}/issues/{issue_number}/comments',
        options: { owner: 'o', repo: 'r', issue_number: 10, body: "I'm taking this one." },
      },
    ]);
    // Never the App's own token for it.
    expect(app.sent).toEqual([]);
    await expect(w.comment(10, "I'm taking this one.", 'Dana')).rejects.toMatchObject({
      status: 403,
      message: "Dana doesn't let the Hub comment as them (Settings)",
    });
    expect(asked).toEqual(['Cleo', 'Dana']);
    expect(app.sent).toEqual([]);
  });

  it("fails for good, and forgets the token, when GitHub refuses a person's token", async () => {
    const forgotten: string[] = [];
    const revokedOnGitHub = async () => {
      throw Object.assign(new Error('Bad credentials'), { status: 401 });
    };
    const send = refusedAsFinal(revokedOnGitHub, 'Cleo', async (l) => {
      forgotten.push(l);
      return true;
    });
    await expect(send('POST /x', {})).rejects.toMatchObject({
      status: 403,
      message: "GitHub refused Cleo's authorization: they allow it again in Settings",
    });
    expect(forgotten).toEqual(['Cleo']);
    // Anything else goes through as it came: the queue retries what GitHub didn't answer.
    const down = refusedAsFinal(
      async () => {
        throw Object.assign(new Error('Bad gateway'), { status: 502 });
      },
      'Cleo',
      async (l) => {
        forgotten.push(l);
        return true;
      },
    );
    await expect(down('POST /x', {})).rejects.toMatchObject({ status: 502 });
    expect(forgotten).toEqual(['Cleo']);
    // A token the Hub keeps (just renewed): the 401 as it came, tried again by the queue.
    const kept = refusedAsFinal(revokedOnGitHub, 'Cleo', async () => false);
    await expect(kept('POST /x', {})).rejects.toMatchObject({ status: 401 });
  });

  it('closes an issue by its id, a duplicate linked to the issue it repeats, and reopens one', async () => {
    const id = (n: number) => ({ data: { repository: { issue: { id: `I_${n}` } } } });
    const ok = { data: { closeIssue: { issue: { id: 'I_10' } } } };
    const { request, sent } = requester(id(10), ok, id(10), id(4), ok, id(10), { data: { reopenIssue: {} } });
    const w = createWriter(request, 'o', 'r');
    await w.closeIssue(10, 'not_planned', null);
    expect(sent[1]?.options.variables).toEqual({ issue: 'I_10', reason: 'NOT_PLANNED', duplicateOf: null });
    expect(String(sent[1]?.options.query)).toMatch(
      /closeIssue\(input: \{ issueId: \$issue, stateReason: \$reason, duplicateIssueId/,
    );
    await w.closeIssue(10, 'duplicate', 4);
    expect(sent[4]?.options.variables).toEqual({ issue: 'I_10', reason: 'DUPLICATE', duplicateOf: 'I_4' });
    await w.reopenIssue(10);
    expect(String(sent[6]?.options.query)).toMatch(/reopenIssue\(input: \{ issueId: \$issue \}\)/);
    // An issue the repository doesn't have: refused for good.
    const none = requester({ data: { repository: { issue: null } } });
    await expect(createWriter(none.request, 'o', 'r').reopenIssue(99)).rejects.toMatchObject({ status: 404 });
  });
});

describe('the permissions the installation lacks', () => {
  it('names each switch on whose permission was not accepted at write', () => {
    const accepted = { issues: 'read', organization_projects: 'write', metadata: 'read' };
    expect(missingWritePermissions(accepted, { claims: true, status: true })).toEqual([
      { switch: 'writes.claims', permission: 'Issues: Read and write' },
      // A planner's QA puts its label on with the board's QA field.
      { switch: 'writes.status', permission: 'Issues: Read and write' },
    ]);
    expect(missingWritePermissions({}, { status: true, ideas: false })).toEqual([
      { switch: 'writes.status', permission: "the organisation's Projects: Read and write" },
      { switch: 'writes.status', permission: 'Issues: Read and write' },
    ]);
  });

  it('says nothing once accepted, or for switches off', () => {
    expect(
      missingWritePermissions(
        { issues: 'write', organization_projects: 'write' },
        { claims: true, status: true, issues: true },
      ),
    ).toEqual([]);
    expect(missingWritePermissions({}, {})).toEqual([]);
  });
});
