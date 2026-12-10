// The rules of the team's feature ideas (src/domain/ideas.ts).

import { describe, expect, it } from 'vitest';
import { canVote, draftOf, isSimilar, issueOf, likeness, scoreOf, stageOf, voteOf } from '../../src/domain/ideas.js';

describe('who votes', () => {
  it('is the team: a planner, maintainer, dev, QA or community manager; not a contributor alone', () => {
    expect(canVote(['planner'])).toBe(true);
    expect(canVote(['maintainer'])).toBe(true);
    expect(canVote(['dev'])).toBe(true);
    expect(canVote(['qa'])).toBe(true);
    expect(canVote(['community'])).toBe(true);
    expect(canVote(['contributor', 'qa'])).toBe(true);
    expect(canVote(['contributor'])).toBe(false);
    // No role: the work engine takes them for a dev, but the votes open issues.
    expect(canVote([])).toBe(false);
    expect(canVote(undefined)).toBe(false);
  });
});

describe('the score', () => {
  it('is up minus down', () => {
    expect(scoreOf([1, 1, -1, 1])).toEqual({ up: 3, down: 1, net: 2 });
    expect(scoreOf([])).toEqual({ up: 0, down: 0, net: 0 });
  });

  it('takes votes of 1, -1 and 0 only', () => {
    expect([1, -1, 0, 2, '1', null].map(voteOf)).toEqual([1, -1, 0, null, null, null]);
  });
});

describe('a proposal', () => {
  const AREAS = ['ui', 'render', 'audio-voice'];
  it('needs a title, trimmed, and keeps the description as written', () => {
    expect(draftOf({ title: '  Dark   mode ', body: ' A *dark* theme.\n', areas: ['ui'] }, AREAS)).toEqual({
      title: 'Dark mode',
      body: 'A *dark* theme.',
      areas: ['ui'],
    });
    expect(draftOf({ title: 'Only a title', areas: ['ui'] }, AREAS)).toEqual({
      title: 'Only a title',
      body: '',
      areas: ['ui'],
    });
    expect(draftOf({ title: ' ', areas: ['ui'] }, AREAS)).toBe('an idea needs a title');
    expect(draftOf({ title: 'x'.repeat(121), areas: ['ui'] }, AREAS)).toMatch(/longer than 120/);
    expect(draftOf({ title: 'x', body: 'y'.repeat(4001), areas: ['ui'] }, AREAS)).toMatch(/longer than 4000/);
  });

  it("picks one area or more among the repository's, as it spells them", () => {
    expect(draftOf({ title: 't', areas: ['UI', 'Audio-Voice', 'ui'] }, AREAS)).toMatchObject({
      areas: ['ui', 'audio-voice'],
    });
    expect(draftOf({ title: 't' }, AREAS)).toBe('pick at least one area: ui, render, audio-voice');
    expect(draftOf({ title: 't', areas: [] }, AREAS)).toMatch(/^pick at least one area/);
    expect(draftOf({ title: 't', areas: ['enhancement'] }, AREAS)).toBe(
      'enhancement is not an area: pick from ui, render, audio-voice',
    );
  });
});

describe('a duplicate', () => {
  it("shares most of the shorter title's telling words", () => {
    expect(likeness('Dark mode', 'A dark mode for the viewer')).toBe(1);
    expect(likeness('Bookmarks for favourite regions', 'Region bookmarks')).toBe(1);
    expect(likeness('Spatial audio for voice chat', 'Voice chat volume per person')).toBe(0.5);
    expect(likeness('Dark mode', 'Weather presets')).toBe(0);
    // Common words tell nothing.
    expect(likeness('Add a new option', 'Allow a better option')).toBe(0);
    expect(isSimilar('Add a new option', 'Allow a better option')).toBe(false);
    // Two telling words shared: a possible duplicate; one is not enough.
    expect(isSimilar('Region bookmarks', 'Bookmarks for favourite regions')).toBe(true);
    expect(isSimilar('Region bookmarks', 'Fog in busy regions')).toBe(false);
    expect(isSimilar('Spatial audio for voice chat', 'Voice chat volume per person')).toBe(true);
    expect(isSimilar('Bookmarks', 'Region bookmarks')).toBe(true);
  });
});

describe('the issue of an approved idea', () => {
  it('credits its author, the planner who approved it and the votes, with the way back to it', () => {
    const issue = issueOf(
      { id: 4, title: 'Dark mode', body: 'A dark theme.', author: 'carla', areas: ['ui'], approvedBy: 'pm' },
      { up: 4, down: 1, net: 3 },
      'https://hub.example.org/ideas#idea-4',
    );
    expect(issue.title).toBe('Dark mode');
    expect(issue.labels).toEqual(['ui']);
    expect(issue.body).toBe(
      [
        'A dark theme.',
        '',
        '---',
        'Feature idea proposed by @carla and approved by @pm on the Aurora Hub. Votes: 4 up, 1 down (net 3).',
        'Idea: https://hub.example.org/ideas#idea-4',
      ].join('\n'),
    );
    const old = issueOf(
      { id: 1, title: 't', body: '', author: 'a', areas: ['ui'], approvedBy: null },
      scoreOf([1]),
      null,
    );
    expect(old.body).toMatch(/^_No description was given._\n/);
    // Approved by the votes, before the planners approved by hand: no planner to name.
    expect(old.body).toContain("Feature idea proposed by @a and approved by the team's votes on the Aurora Hub.");
  });
});

describe('where an idea stands', () => {
  const open = { state: 'open' as const, stateReason: null };
  it('follows its issue and PRs once issued', () => {
    expect(stageOf('voting', null, [])).toBe('voting');
    expect(stageOf('declined', null, [])).toBe('declined');
    expect(stageOf('approved', null, [])).toBe('approved');
    expect(stageOf('issued', open, [])).toBe('issue-open');
    expect(stageOf('issued', open, [{ state: 'closed' }, { state: 'open' }])).toBe('in-pr');
    expect(stageOf('issued', open, [{ state: 'merged' }])).toBe('merged');
    expect(stageOf('issued', { state: 'closed', stateReason: 'completed' }, [])).toBe('done');
    expect(stageOf('issued', { state: 'closed', stateReason: 'not_planned' }, [])).toBe('closed');
  });
});
