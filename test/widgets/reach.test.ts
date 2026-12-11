import { describe, expect, it } from 'vitest';
import { NO_PRIORITIES, type TeamPriorities } from '../../src/domain/priorities.js';
import type { Snapshot, SnapshotIssue } from '../../src/widgets/model.js';
import type { MyWork, Stage, WorkItem } from '../../src/widgets/my-work.js';
import { areaMatch, itemInput, picksUp, queuePlace } from '../../src/widgets/reach.js';

describe('picksUp', () => {
  it('is a dev, a maintainer, or someone with no role (a dev)', () => {
    expect(picksUp(['dev'])).toBe(true);
    expect(picksUp(['maintainer'])).toBe(true);
    expect(picksUp(['planner', 'dev'])).toBe(true);
    expect(picksUp([])).toBe(true);
  });

  it('is not a QA, a contributor, or a planner who is not a dev', () => {
    expect(picksUp(['qa'])).toBe(false);
    expect(picksUp(['contributor'])).toBe(false);
    expect(picksUp(['planner'])).toBe(false);
  });
});

const item = (key: string, stage: Stage, o: Partial<WorkItem> = {}): WorkItem =>
  ({
    key,
    kind: 'issue',
    stage,
    reason: 'todo',
    rank: null,
    pr: null,
    issue: null,
    ...o,
  }) as WorkItem;
const issueItem = (n: number, stage: Stage, o: Partial<WorkItem> = {}) =>
  item(`issue-${n}`, stage, { issue: { number: n, title: '', url: '', status: null, prs: [] }, ...o });
const work = (items: WorkItem[]) => ({ items }) as MyWork;

describe('queuePlace', () => {
  it('is null when the item is not in their queue', () => {
    expect(queuePlace(work([issueItem(1, 'next')]), 2)).toBeNull();
  });

  it('counts its place over every stage, and puts the first five of Act now and Up next on the card', () => {
    const items = [
      issueItem(1, 'act'),
      issueItem(2, 'next'),
      issueItem(3, 'next'),
      issueItem(4, 'next'),
      issueItem(5, 'next'),
      issueItem(6, 'next'),
      issueItem(7, 'flight'),
    ];
    expect(queuePlace(work(items), 2)).toEqual({
      stage: 'next',
      place: 2,
      of: 7,
      top: true,
      highlighted: false,
      reason: 'todo',
    });
    expect(queuePlace(work(items), 5)).toMatchObject({ place: 5, top: true });
    expect(queuePlace(work(items), 6)).toMatchObject({ place: 6, top: false });
    expect(queuePlace(work(items), 7)).toMatchObject({ stage: 'flight', place: 7, top: false });
  });

  it('keeps an In flight item off the card even when the queue is short', () => {
    expect(queuePlace(work([issueItem(1, 'next'), issueItem(2, 'flight')]), 2)).toMatchObject({
      place: 2,
      top: false,
    });
  });

  it('finds a maintainer’s move and a planner’s item as any other', () => {
    const items = [
      item('pr-9', 'act', {
        kind: 'pr',
        relation: 'maintainer',
        reason: 'to-merge',
        pr: { number: 9 } as WorkItem['pr'],
      }),
      issueItem(4, 'act', { key: 'claim-4', relation: 'planner', reason: 'claim-quiet' }),
    ];
    expect(queuePlace(work(items), 9)).toMatchObject({ place: 1, top: true, reason: 'to-merge' });
    expect(queuePlace(work(items), 4)).toMatchObject({ place: 2, top: true, reason: 'claim-quiet' });
  });

  it('finds a PR, an issue to test, and says when it is highlighted for them', () => {
    const items = [
      item('session-a', 'act', { kind: 'session' }),
      item('pr-9', 'act', { kind: 'pr', pr: { number: 9 } as WorkItem['pr'] }),
      issueItem(4, 'next', {
        key: 'test-4',
        kind: 'test',
        rank: { priority: null, label: null, review: false, highlight: { note: null, personal: true } },
      }),
    ];
    expect(queuePlace(work(items), 9)).toMatchObject({ place: 2, highlighted: false });
    expect(queuePlace(work(items), 4)).toMatchObject({ place: 3, highlighted: true });
  });

  it('never takes a session about the PR for the PR itself', () => {
    const session = item('session-a', 'act', {
      kind: 'session',
      session: { machine: 'pc', task: null, waitingFor: null, startedAt: null, pr: { number: 9, title: '' } },
    });
    expect(queuePlace(work([session]), 9)).toBeNull();
  });
});

const issue = (n: number, o: Partial<SnapshotIssue> = {}): SnapshotIssue =>
  ({
    number: n,
    title: `Issue ${n}`,
    url: `u${n}`,
    assignees: [],
    labels: [],
    updatedAt: '2026-11-10T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z',
    priority: null,
    priorityRank: null,
    ...o,
  }) as SnapshotIssue;
const snap = (issues: SnapshotIssue[], priorities: Partial<TeamPriorities> = {}) =>
  ({
    computedAt: '2026-11-28T10:00:00.000Z',
    issues,
    prs: [],
    board: [{ number: 50, title: 'Weather epic' }],
    milestones: [],
    priorities: { ...NO_PRIORITIES, ...priorities },
  }) as unknown as Snapshot;

describe('areaMatch', () => {
  it('names the label of their Areas the item carries', () => {
    const s = snap([issue(1, { labels: ['World'] })], { areas: { odessa: ['world'] } });
    const input = itemInput(s, 1);
    expect(input).not.toBeNull();
    expect(areaMatch('Odessa', s, input as NonNullable<typeof input>)).toBe('world');
  });

  it('names an epic of their Areas by its title', () => {
    const s = snap([issue(1, { epic: 50 })], { areaEpics: { odessa: [50] } });
    expect(areaMatch('odessa', s, itemInput(s, 1) as NonNullable<ReturnType<typeof itemInput>>)).toBe('Weather epic');
  });

  it('names the Team Focus item it matches, for everyone', () => {
    const s = snap([issue(1, { labels: ['render'] })], {
      focus: {
        items: [{ label: 'render' }],
        follow: false,
        only: false,
        endsAt: null,
        untilMilestone: null,
        setBy: 'p',
        setAt: '2026-11-01T00:00:00Z',
      },
    });
    expect(areaMatch('anyone', s, itemInput(s, 1) as NonNullable<ReturnType<typeof itemInput>>)).toBe('render');
  });

  it('is null outside their Areas and the Team Focus, and never counts the review entry', () => {
    const s = snap([issue(1, { labels: ['audio'] })], { areas: { odessa: ['world'] }, reviewsFirst: true });
    expect(areaMatch('odessa', s, itemInput(s, 1) as NonNullable<ReturnType<typeof itemInput>>)).toBeNull();
  });
});

describe('itemInput', () => {
  it('is null for an item the snapshot does not hold', () => {
    expect(itemInput(snap([]), 3)).toBeNull();
  });

  it('carries an issue’s Priority', () => {
    expect(itemInput(snap([issue(1, { priority: 'High', priorityRank: 1 })]), 1)).toMatchObject({
      priority: 'High',
      priorityRank: 1,
    });
  });
});
