// One author's open pull requests and what the review slot plan does with
// them (src/domain/pr-slots.ts): those of scripts/test-pr-slots.ps1 in
// Aurora-Viewer/Aurora-Viewer, and a few more. The parity test runs every
// one through the real pr-slots.ps1 too.

import type { SlotItem, SlotPlan } from '../../../src/domain/pr-slots.js';

/** PR `n`, opened on day `n` (older = smaller number). */
export function pr(n: number, o: Partial<SlotItem> = {}): SlotItem {
  return {
    number: n,
    draft: false,
    waiting: false,
    onHold: false,
    protected: false,
    reviewed: false,
    created: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`,
    ...o,
  };
}
const range = (a: number, b: number, o: Partial<SlotItem> = {}) =>
  Array.from({ length: b - a + 1 }, (_, i) => pr(a + i, o));

export interface SlotCase {
  name: string;
  items: SlotItem[];
  limit: number;
  preferred: number | null;
  plan: SlotPlan;
}

const none = { wait: [], back: [], unlabel: [] };

export const cases: SlotCase[] = [
  { name: 'at the limit, nothing moves', items: range(1, 3), limit: 3, preferred: null, plan: none },
  {
    name: 'over the limit, the newest wait',
    items: range(1, 5),
    limit: 3,
    preferred: null,
    plan: { ...none, wait: [4, 5] },
  },
  {
    name: 'a PR a maintainer started reviewing keeps its slot, even if it is newer',
    items: [...range(1, 4), pr(5, { reviewed: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, wait: [3, 4] },
  },
  {
    name: 'a PR in the merge queue keeps its slot',
    items: [...range(1, 3, { reviewed: true }), pr(4, { protected: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, wait: [3] },
  },
  {
    name: 'protected PRs never wait, even past the limit',
    items: range(1, 4, { protected: true }),
    limit: 3,
    preferred: null,
    plan: none,
  },
  {
    name: 'the PR a maintainer just gave a slot stays in review',
    items: range(1, 4),
    limit: 3,
    preferred: 4,
    plan: { ...none, wait: [3] },
  },
  {
    name: 'a free slot: the oldest waiting comes back',
    items: [pr(1), pr(2), pr(5, { waiting: true }), pr(4, { waiting: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, back: [4] },
  },
  {
    name: 'two free slots: the two oldest waiting, in order',
    items: [pr(9), pr(6, { waiting: true }), pr(3, { waiting: true }), pr(7, { waiting: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, back: [3, 6] },
  },
  {
    name: 'no swap at the limit',
    items: [pr(2), pr(3), pr(9), pr(1, { waiting: true })],
    limit: 3,
    preferred: null,
    plan: none,
  },
  {
    name: 'drafts and PRs on hold take no slot and are left alone',
    items: [pr(1), pr(2), pr(3, { draft: true }), pr(4, { onHold: true }), pr(5, { waiting: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, back: [5] },
  },
  {
    name: 'a waiting draft or PR on hold only loses the label',
    items: [pr(1), pr(2, { waiting: true, draft: true }), pr(3, { waiting: true, onHold: true })],
    limit: 3,
    preferred: null,
    plan: { ...none, unlabel: [2, 3] },
  },
  {
    name: 'opened at the same time: by number',
    items: [
      pr(12, { created: 'same' }),
      pr(11, { created: 'same' }),
      pr(13, { created: 'same' }),
      pr(10, { created: 'same' }),
    ],
    limit: 2,
    preferred: null,
    plan: { ...none, wait: [12, 13] },
  },
  {
    name: 'protected first, then preferred, then reviewed, then oldest',
    items: [
      pr(1),
      pr(2, { reviewed: true }),
      pr(3, { protected: true }),
      pr(4),
      pr(5, { reviewed: true }),
      pr(6, { protected: true }),
    ],
    limit: 4,
    preferred: 4,
    plan: { ...none, wait: [5, 1] },
  },
  {
    name: 'the limit of 10, eleven in review',
    items: range(1, 11),
    limit: 10,
    preferred: null,
    plan: { ...none, wait: [11] },
  },
  { name: 'no PR', items: [], limit: 10, preferred: null, plan: none },
  // The workflow sorts `createdAt` as `MM/dd/yyyy HH:mm:ss` (createdKey): by
  // month and day before the year.
  {
    name: 'across a new year, January comes back before December',
    items: [
      pr(1),
      pr(2),
      pr(3, { waiting: true, created: '2026-12-20T00:00:00Z' }),
      pr(4, { waiting: true, created: '2027-01-10T00:00:00Z' }),
    ],
    limit: 3,
    preferred: null,
    plan: { ...none, back: [4] },
  },
  {
    name: 'across a new year, December waits before November',
    items: [
      pr(1, { created: '2025-12-20T00:00:00Z' }),
      pr(2, { created: '2026-01-10T00:00:00Z' }),
      pr(3, { created: '2026-11-10T00:00:00Z' }),
    ],
    limit: 2,
    preferred: null,
    plan: { ...none, wait: [1] },
  },
  {
    name: 'the same day: by the time, fractions of a second left out',
    items: [
      pr(5, { created: '2026-11-10T09:00:00.900Z' }),
      pr(4, { created: '2026-11-10T09:00:00.100Z' }),
      pr(6, { created: '2026-11-10T08:59:59Z' }),
    ],
    limit: 1,
    preferred: null,
    plan: { ...none, wait: [4, 5] },
  },
];
