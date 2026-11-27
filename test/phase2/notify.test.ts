import { describe, expect, it } from 'vitest';
import type { NotificationRule } from '../../src/config/config.js';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify } from '../../src/domain/pr-state.js';
import { evaluate } from '../../src/notify/rules.js';
import { isDiscord, payload, send } from '../../src/notify/send.js';
import type { Snapshot, SnapshotPr } from '../../src/widgets/model.js';
import { EMPTY_PHASE2 } from '../../src/widgets/phase2.js';
import { pr } from '../fixtures/prs/cases.js';

const ALL: NotificationRule[] = [
  'verdict-warn-fail',
  'main-ci-red',
  'main-ci-recovered',
  'queue-unmergeable',
  'release-published',
  'fork-run-awaiting-approval',
];
const NOW = new Date('2026-11-23T12:00:00Z');
const WARN = '## Review\n**Verdict: ⚠️ needs a decision**: pick one.\n### Findings\n- For the human to decide: A or B';

function snapPr(n: number, o: Parameters<typeof pr>[1] = {}, extra: Partial<SnapshotPr> = {}): SnapshotPr {
  const node = pr(n, o);
  const last = node.comments?.nodes.at(-1);
  return {
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/x/pull/${n}`,
    author: 'alice',
    authorAssociation: 'CONTRIBUTOR',
    isBot: false,
    isDraft: false,
    additions: 1,
    deletions: 1,
    labels: [],
    headSha: null,
    headRef: null,
    headRepoFullName: null,
    updatedAt: node.updatedAt,
    state: classify(fromGraphQl(node)),
    awaitingApproval: [],
    closesIssues: [],
    review: last ? { id: last.databaseId ?? 0, body: last.body } : null,
    ...extra,
  };
}

const snap = (prs: SnapshotPr[], over: Partial<Snapshot> = {}): Snapshot => ({
  ...EMPTY_PHASE2,
  agents: [],
  staleDays: 7,
  prs,
  issues: [],
  computedAt: NOW.toISOString(),
  ...over,
});

const main = (state: string, source: string) => ({
  repo: {
    owner: 'o',
    name: 'r',
    defaultBranch: 'main',
    head: { sha: 'abcdef123456', committedAt: null, message: 'feat: x' },
    headRollup: {
      state,
      source,
      contexts: [
        {
          kind: 'CheckRun' as const,
          name: 'clippy',
          status: 'COMPLETED',
          conclusion: state === 'FAILURE' ? 'FAILURE' : 'SUCCESS',
          startedAt: null,
        },
      ],
    },
  },
});

/** Runs the rules over successive snapshots, carrying the states along. */
function run(...snaps: Snapshot[]) {
  let states = new Map<string, string>();
  const out: string[][] = [];
  for (const s of snaps) {
    const r = evaluate(s, states, ALL, NOW);
    states = r.states;
    out.push(r.messages.map((m) => m.rule));
  }
  return { out, states };
}

describe('notification rules', () => {
  it('a verdict turning ⚠️ sends once, with the reason and the lines to decide', () => {
    const before = snapPr(1, { rollup: 'SUCCESS' });
    const after = snapPr(1, { rollup: 'SUCCESS', comments: [['2026-11-23T11:00:00Z', WARN]] });
    const { out } = run(snap([before]), snap([after]), snap([after]));
    expect(out).toEqual([[], ['verdict-warn-fail'], []]);
    const m = evaluate(snap([after]), new Map([['pr:1:verdict', 'Pending']]), ALL, NOW).messages[0];
    expect(m.title).toBe('⚠️ Needs a decision: #1 PR 1');
    expect(m.description).toContain('pick one.');
    expect(m.description).toContain('• For the human to decide: A or B');
    expect(m.url).toBe('https://github.com/x/pull/1#issuecomment-100');
  });

  it('main CI: red at once from webhooks, green again only from GitHub’s rollup', () => {
    const { out } = run(
      snap([], main('SUCCESS', 'graphql')),
      snap([], main('FAILURE', 'webhook')),
      snap([], main('FAILURE', 'graphql')),
      snap([], main('SUCCESS', 'webhook')),
      snap([], main('PENDING', 'graphql')),
      snap([], main('SUCCESS', 'graphql')),
    );
    expect(out).toEqual([[], ['main-ci-red'], [], [], [], ['main-ci-recovered']]);
  });

  it('a queue entry turning unmergeable', () => {
    const queued = snapPr(2, { rollup: 'SUCCESS', queue: { position: 1, state: 'AWAITING_CHECKS' } });
    const blocked = snapPr(2, { rollup: 'SUCCESS', queue: { position: 1, state: 'UNMERGEABLE' } });
    expect(run(snap([queued]), snap([blocked]), snap([blocked])).out).toEqual([[], ['queue-unmergeable'], []]);
  });

  it('new runs awaiting approval, not the same ones again, not on hidden PRs', () => {
    const run1 = [{ id: 1, name: 'CI', url: 'u', createdAt: null }];
    const run2 = [...run1, { id: 2, name: 'macOS', url: 'u', createdAt: null }];
    const a = snapPr(3, {}, { awaitingApproval: run1 });
    const b = snapPr(3, {}, { awaitingApproval: run2 });
    const hidden = snapPr(4, { labels: ['waiting-for-slot'] }, { awaitingApproval: run1 });
    expect(run(snap([]), snap([a, hidden]), snap([a]), snap([b])).out).toEqual([
      [],
      ['fork-run-awaiting-approval'],
      [],
      ['fork-run-awaiting-approval'],
    ]);
  });

  it('a release published in the last day, once; an old one never', () => {
    const r = (id: number, at: string) => ({
      id,
      tag: `v${id}`,
      name: null,
      prerelease: id > 10,
      url: 'u',
      publishedAt: at,
      updatedAt: at,
      assets: [],
    });
    const fresh = snap([], { releases: [r(11, '2026-11-23T11:00:00Z'), r(1, '2026-10-01T00:00:00Z')] });
    expect(run(snap([]), fresh, fresh).out).toEqual([[], ['release-published'], []]);
  });

  it('a release with a long name keeps its title under what Discord accepts', () => {
    const release = {
      id: 2,
      tag: 'v2',
      name: 'x'.repeat(400),
      prerelease: false,
      url: 'u',
      publishedAt: '2026-11-23T11:00:00Z',
      updatedAt: '2026-11-23T11:00:00Z',
      assets: [],
    };
    const r = evaluate(snap([], { releases: [release] }), new Map(), ['release-published'], NOW);
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]?.title.length).toBeLessThanOrEqual(250);
  });

  it('never ends a clipped title on half of an emoji', () => {
    const release = (name: string) => ({
      id: 3,
      tag: 'v3',
      name,
      prerelease: false,
      url: 'u',
      publishedAt: '2026-11-23T11:00:00Z',
      updatedAt: '2026-11-23T11:00:00Z',
      assets: [],
    });
    // '🚀 Released: ' is 13 units; the emoji then straddles the cut at 249.
    const title = evaluate(
      snap([], { releases: [release(`${'x'.repeat(235)}😀${'y'.repeat(20)}`)] }),
      new Map(),
      ['release-published'],
      NOW,
    ).messages[0]?.title as string;
    expect(title.endsWith('…')).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(title)).toBe(false);
  });

  it('a rule left out of the config sends nothing', () => {
    const r = evaluate(snap([], main('FAILURE', 'webhook')), new Map([['main-ci', 'Ok']]), ['verdict-warn-fail'], NOW);
    expect(r.messages).toEqual([]);
    expect(r.states.get('main-ci')).toBe('Fail');
  });
});

describe('chat payloads', () => {
  const m = {
    rule: 'main-ci-red' as const,
    title: '🔴 main CI is red',
    url: 'https://gh/c',
    description: 'x <@everyone>',
    colour: 'danger' as const,
  };

  it('Discord: an embed with both links, mentions never parsed', () => {
    const url = 'https://discord.com/api/webhooks/1/abc';
    expect(isDiscord(url)).toBe(true);
    expect(payload(url, m, 'https://hub')).toMatchObject({
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: m.title,
          url: m.url,
          description: expect.stringContaining('[Aurora Hub](https://hub)'),
          color: 0xf87171,
        },
      ],
    });
  });

  it('Slack-compatible elsewhere (and on Discord’s /slack endpoint)', () => {
    expect(isDiscord('https://discord.com/api/webhooks/1/abc/slack')).toBe(false);
    const p = payload('https://hooks.slack.com/services/x', m, 'https://hub') as { text: string };
    expect(p.text).toContain('<https://gh/c|GitHub> · <https://hub|Aurora Hub>');
    expect(p.text).toContain('&lt;@everyone&gt;');
  });

  it('waits out a rate limit, then sends', async () => {
    const answers = [
      new Response(JSON.stringify({ retry_after: 1.5 }), { status: 429 }),
      new Response(null, { status: 204 }),
    ];
    const slept: number[] = [];
    const ok = await send('https://discord.com/api/webhooks/1/abc', m, 'https://hub', {
      fetch: (async () => answers.shift() as Response) as typeof fetch,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(ok).toBe(true);
    expect(slept).toEqual([1500]);
  });
});
