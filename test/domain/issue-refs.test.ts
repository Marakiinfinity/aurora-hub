// The issues a PR's description refers to (`Refs #<n>`), which GitHub
// doesn't link, and the issues a PR is for.

import { describe, expect, it } from 'vitest';
import { linkedIssues, refsIssues } from '../../src/domain/issue-refs.js';

const URL = 'https://github.com/Aurora-Viewer/Aurora-Viewer/pull/5175';

describe('refsIssues', () => {
  it("reads the template's Refs line, as the Viewer's PRs write it", () => {
    expect(refsIssues('Refs #1859\n\n## What it is for\n\nSome textures never load.', URL)).toEqual([1859]);
    expect(refsIssues('Refs #5120 (the grid check with a Legacy Viewer user is still to do)', URL)).toEqual([5120]);
  });

  it('takes one line per issue, a list on one line, any case, Ref and a colon, in order and once', () => {
    const body = 'Closes #1\nRefs #475\nrefs #741, #742 and #743 & #744\nRef: #475\n  REFS #9\nRefs #10, #11, and #12';
    expect(refsIssues(body, URL)).toEqual([475, 741, 742, 743, 744, 9, 10, 11, 12]);
  });

  it('only takes what follows the keyword, not what the rest of the line or the description mentions', () => {
    expect(refsIssues('Refs #5 (follows #4)\nBuilds on #5152\nNo issue (follow-up to #5043)', URL)).toEqual([5]);
    expect(refsIssues('This refs #3 in passing.\nPrefs #8\nRefs #12a', URL)).toEqual([]);
    // Too long for an issue number (a Postgres integer).
    expect(refsIssues('Refs #99999999999\nRefs #123456789', URL)).toEqual([123456789]);
  });

  it("reads an issue's URL and owner/name#n of this repository, none of another, and no PR's URL", () => {
    const body = [
      'Refs https://github.com/aurora-viewer/aurora-viewer/issues/21',
      'Refs Aurora-Viewer/Aurora-Viewer#22',
      'Refs other/repo#23',
      'Refs https://github.com/other/repo/issues/24',
      'Refs https://github.com/Aurora-Viewer/Aurora-Viewer/pull/25',
    ].join('\r\n');
    expect(refsIssues(body, URL)).toEqual([21, 22]);
    // Without the PR's URL, its repository is unknown: only #n.
    expect(refsIssues(`${body}\nRefs #26`, null)).toEqual([26]);
  });

  it("leaves out the template's guidance and the empty line", () => {
    const body = '<!-- One line per issue:\nRefs #12 if a part stays pending -->\nRefs #\nRefs #30';
    expect(refsIssues(body, URL)).toEqual([30]);
    expect(refsIssues(null, URL)).toEqual([]);
    expect(refsIssues('', URL)).toEqual([]);
  });
});

describe('linkedIssues', () => {
  it('is the issues a PR closes, then those it refers to, once each', () => {
    expect(linkedIssues({ closesIssues: [3, 1], refsIssues: [1, 7] })).toEqual([3, 1, 7]);
    expect(linkedIssues({ closesIssues: [3] })).toEqual([3]);
    expect(linkedIssues({})).toEqual([]);
  });
});
