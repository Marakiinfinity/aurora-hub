// When to notify the team's chat. Each rule watches a state per key
// ("pr:42:verdict", "main-ci", "release:123") and asks for a message only
// when that state changes in a way the rule cares about: one message per
// change, however many times the widgets recompute. Pure: the snapshot and
// the last states in, the new states and the messages out.

import type { NotificationRule } from '../config/config.js';
import { humanDecisions, verdictNote } from '../widgets/findings.js';
import type { Snapshot } from '../widgets/model.js';
import { isOutside } from '../widgets/model.js';

export interface Message {
  rule: NotificationRule;
  title: string;
  /** The GitHub page. */
  url: string | null;
  description: string;
  colour: 'danger' | 'warn' | 'success' | 'violet' | 'amber';
}

export interface RuleResult {
  /** Every state seen now, to store. */
  states: Map<string, string>;
  messages: Message[];
}

/** At most n UTF-16 units (Discord's count), never ending on half of an emoji. */
const clip = (s: string, n: number) => {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
};

export function evaluate(
  snap: Snapshot,
  before: Map<string, string>,
  enabled: NotificationRule[],
  now: Date,
): RuleResult {
  const states = new Map<string, string>();
  const messages: Message[] = [];
  const on = (r: NotificationRule) => enabled.includes(r);
  const changed = (key: string, state: string) => {
    states.set(key, state);
    return before.get(key) !== state;
  };

  for (const p of snap.prs) {
    if (p.isBot) continue;
    const s = p.state;
    const head = `#${p.number} ${p.title}`;

    const verdict = s.review.state;
    if (changed(`pr:${p.number}:verdict`, verdict) && (verdict === 'Warn' || verdict === 'Fail') && !s.hidden) {
      const lines = [verdictNote(p.review?.body), ...humanDecisions(p.review?.body).map((d) => `• ${d}`)].filter(
        (l): l is string => !!l,
      );
      if (on('verdict-warn-fail')) {
        messages.push({
          rule: 'verdict-warn-fail',
          title: clip(`${verdict === 'Warn' ? '⚠️ Needs a decision' : '❌ Review failed'}: ${head}`, 250),
          url: p.review ? `${p.url}#issuecomment-${p.review.id}` : p.url,
          description: clip(
            lines.join('\n') || `Review verdict ${verdict === 'Warn' ? '⚠️' : '❌'} on ${p.author ?? '?'}'s PR.`,
            1500,
          ),
          colour: verdict === 'Warn' ? 'warn' : 'danger',
        });
      }
    }

    const queue = s.queue.state || 'none';
    if (changed(`pr:${p.number}:queue`, queue) && queue === 'Blocked' && on('queue-unmergeable')) {
      messages.push({
        rule: 'queue-unmergeable',
        title: clip(`⛔ Merge queue blocked: ${head}`, 250),
        url: p.url,
        description: `The merge queue found #${p.number} unmergeable.`,
        colour: 'danger',
      });
    }

    const runs = p.awaitingApproval.map((r) => String(r.id ?? r.name)).sort();
    const key = `pr:${p.number}:approval`;
    const was = new Set((before.get(key) ?? '').split(',').filter(Boolean));
    states.set(key, runs.join(','));
    if (runs.some((r) => !was.has(r)) && !s.hidden && on('fork-run-awaiting-approval')) {
      const names = [...new Set(p.awaitingApproval.map((r) => r.name ?? 'workflow'))].join(', ');
      messages.push({
        rule: 'fork-run-awaiting-approval',
        title: clip(`🔒 Runs await approval: ${head}`, 250),
        url: p.url,
        description: `${names} on ${p.author ?? '?'}'s ${isOutside(p) ? 'outside ' : ''}PR wait for a maintainer's "Approve and run".`,
        colour: 'amber',
      });
    }
  }

  // main's CI: red from any rollup (one failed check is enough); green only
  // from GitHub's own rollup, since the one webhooks build can't know about
  // checks that haven't started yet.
  const repo = snap.repo;
  const rollup = repo?.headRollup;
  if (repo?.head && rollup?.state) {
    const st = ['FAILURE', 'ERROR'].includes(rollup.state)
      ? 'Fail'
      : rollup.state === 'SUCCESS' && rollup.source === 'graphql'
        ? 'Ok'
        : null;
    const prev = before.get('main-ci');
    if (st) states.set('main-ci', st);
    else if (prev) states.set('main-ci', prev);
    const commit = `https://github.com/${repo.owner}/${repo.name}/commit/${repo.head.sha}`;
    const what = `\`${repo.head.sha.slice(0, 9)}\` ${repo.head.message ?? ''}`;
    if (st === 'Fail' && prev !== 'Fail' && on('main-ci-red')) {
      const failed = rollup.contexts
        .filter((c) =>
          c.kind === 'CheckRun'
            ? ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE'].includes(c.conclusion ?? '')
            : ['FAILURE', 'ERROR'].includes(c.state ?? ''),
        )
        .map((c) => (c.kind === 'CheckRun' ? c.name : c.context));
      messages.push({
        rule: 'main-ci-red',
        title: clip(`🔴 ${repo.defaultBranch} CI is red`, 250),
        url: commit,
        description: clip(`${what}\nFailed: ${failed.join(', ') || 'a check'}`, 1500),
        colour: 'danger',
      });
    }
    if (st === 'Ok' && prev === 'Fail' && on('main-ci-recovered')) {
      messages.push({
        rule: 'main-ci-recovered',
        title: clip(`🟢 ${repo.defaultBranch} CI is green again`, 250),
        url: commit,
        description: clip(what, 1500),
        colour: 'success',
      });
    }
  }

  for (const r of snap.releases) {
    if (!r.publishedAt) continue;
    const key = `release:${r.id}`;
    const fresh = !before.has(key) && now.getTime() - Date.parse(r.publishedAt) < 24 * 3600_000;
    states.set(key, 'published');
    if (fresh && on('release-published')) {
      messages.push({
        rule: 'release-published',
        // Discord refuses a title over 256 characters, and with it the message.
        title: clip(r.prerelease ? `🌙 Nightly ${r.tag}` : `🚀 Released: ${r.name || r.tag}`, 250),
        url: r.url,
        description: `${r.tag}${r.assets.length ? ` · ${r.assets.length} downloads` : ''}`,
        colour: r.prerelease ? 'violet' : 'success',
      });
    }
  }

  // Keep what was seen before for keys this snapshot doesn't cover (older releases).
  for (const [k, v] of before) if (k.startsWith('release:') && !states.has(k)) states.set(k, v);
  return { states, messages };
}
