import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AREAS, checkPr, cliArgs, MANAGED_LABELS, TYPES } from '../../scripts/pr-conventions.mjs';

const BODY = `Closes #12

## What it is for

The merge queue card shows how long each PR has waited.

## What changes

- **Web:** a timer.

## Tests

- [x] lint
`;

describe('the PR conventions', () => {
  it('give the type and area labels of a good title', () => {
    expect(checkPr({ title: 'feat(web): a timer in the merge queue card', body: BODY, author: 'someone' })).toEqual({
      errors: [],
      labels: ['feature', 'web'],
    });
    expect(
      checkPr({ title: 'fix(sync, db)!: store the board Priority', body: BODY, author: 'someone' }).labels,
    ).toEqual(['breaking', 'db', 'fix', 'sync']);
    expect(checkPr({ title: 'refactor(widgets): one rank function', body: BODY, author: 'x' }).labels).toEqual([
      'maintenance',
      'widgets',
    ]);
  });

  it('explain a title that does not follow them', () => {
    const errorsOf = (title: string) => checkPr({ title, body: BODY, author: 'someone' }).errors;
    expect(errorsOf('Add a timer')[0]).toMatch(/type\(area\): summary/);
    expect(errorsOf('feature(web): a timer')[0]).toMatch(/`feature` is not a type/);
    expect(errorsOf('feat(frontend): a timer')[0]).toMatch(/`frontend` is not an area/);
    expect(errorsOf('feat(web):a timer')).not.toEqual([]);
    expect(errorsOf(`feat(web): ${'x'.repeat(100)}`).at(-1)).toMatch(/at most 100/);
  });

  it('ask for the issue line and the sections, not from Dependabot', () => {
    const template = `Closes #<issue> (or "No issue")

## What it is for

<!-- 2–3 sentences, from the user's point of view. -->

## What changes

## Tests
`;
    expect(checkPr({ title: 'docs(deploy): x', body: template, author: 'someone' }).errors).toEqual([
      'The description starts with `Closes #n`, `Refs #n` or `No issue`.',
      '`## What it is for` says, in 2 or 3 sentences, what the change does for the user.',
    ]);
    expect(checkPr({ title: 'docs(deploy): x', body: '', author: 'someone' }).errors).toHaveLength(4);
    expect(
      checkPr({ title: 'docs(deploy): x', body: BODY.replace('Closes #12', 'No issue'), author: 'x' }).errors,
    ).toEqual([]);
    expect(
      checkPr({
        title: 'chore(deps-dev): bump vitest from 5.1.0 to 5.1.1',
        body: 'Bumps vitest.',
        author: 'dependabot[bot]',
      }),
    ).toEqual({ errors: [], labels: ['dependencies', 'maintenance'] });
  });

  it('accept GitHub reverts, Windows line endings and a missing body, and keep labels on a bad title', () => {
    const revert = checkPr({
      title: 'Revert "feat(web): a timer in the merge queue card"',
      body: 'Reverts Marakiinfinity/aurora-hub#7',
      author: 'someone',
    });
    expect(revert).toEqual({ errors: [], labels: ['maintenance', 'web'] });
    expect(checkPr({ title: 'fix(web): x', body: BODY.replaceAll('\n', '\r\n'), author: 'someone' }).errors).toEqual(
      [],
    );
    expect(checkPr({ title: 'fix(web): x', body: null, author: 'someone' }).errors).toHaveLength(4);
    // A bad title gives no labels: the workflow leaves the PR's as they are.
    expect(checkPr({ title: 'Add a timer', body: BODY, author: 'someone' }).labels).toBeNull();
    expect(checkPr({ title: 'feat(nope): x', body: BODY, author: 'someone' }).labels).toBeNull();
    // A good title that is only too long still gives its labels.
    expect(checkPr({ title: `feat(web): ${'x'.repeat(100)}`, body: BODY, author: 'someone' }).labels).toEqual([
      'feature',
      'web',
    ]);
    // Bots' long titles pass.
    expect(
      checkPr({ title: `chore(deps-dev): bump @scope/${'x'.repeat(100)}`, body: null, author: 'dependabot[bot]' })
        .errors,
    ).toEqual([]);
  });

  it('manage only their own labels', () => {
    for (const k of [...Object.values(TYPES), ...Object.values(AREAS)]) expect(MANAGED_LABELS).toContain(k.label);
    expect(MANAGED_LABELS).toContain('breaking');
    expect(MANAGED_LABELS).not.toContain('bug');
  });
});

describe('the draft check', () => {
  const script = join(import.meta.dirname, '../../scripts/pr-conventions.mjs');
  function check(title: string, body: string) {
    const file = join(mkdtempSync(join(tmpdir(), 'check-pr-')), 'pr.md');
    writeFileSync(file, body);
    const r = spawnSync(process.execPath, [script, '--title', title, '--body-file', file], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  }

  it('reads its arguments, and refuses unknown or missing ones', () => {
    expect(cliArgs(['--title', 't', '--body-file', 'f'])).toEqual({ title: 't', bodyFile: 'f', author: null });
    expect(cliArgs(['--title', 't'])).toBeNull();
    expect(cliArgs(['--title', 't', '--body-file', 'f', '--labels', 'x'])).toBeNull();
    expect(cliArgs(['--title'])).toBeNull();
  });

  it('passes a good draft and names its labels', () => {
    const r = check('feat(web): a live timer in the merge queue card', BODY);
    expect(r.code).toBe(0);
    expect(r.out).toContain('feature, web');
  });

  it('lists what a draft misses, with exit code 1', () => {
    const r = check('a timer', 'Some text.');
    expect(r.code).toBe(1);
    expect(r.out).toContain('`type(area): summary`');
    expect(r.out).toContain('`Closes #n`');
  });

  it('shows its usage on bad arguments', () => {
    const r = spawnSync(process.execPath, [script, '--title', 'x'], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage');
  });

  it('says a body file is missing, with exit code 2', () => {
    const r = spawnSync(process.execPath, [script, '--title', 'x', '--body-file', '/nowhere/pr.md'], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('No file /nowhere/pr.md: give one inside the repository');
  });
});
