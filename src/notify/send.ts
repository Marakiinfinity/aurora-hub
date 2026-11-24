// Posting to the team's chat webhooks: Discord's own JSON for a Discord URL,
// Slack-compatible `{ text }` for any other (Slack, Mattermost, Discord's
// /slack endpoint). Mentions are never parsed: a PR title can't ping anyone.

import type { Message } from './rules.js';

const COLOURS: Record<Message['colour'], number> = {
  danger: 0xf87171,
  warn: 0xfb923c,
  success: 0x4ade80,
  violet: 0x8b5cf6,
  amber: 0xfcd34d,
};

export const isDiscord = (url: string) =>
  /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\//.test(url) && !url.endsWith('/slack');

export function payload(url: string, m: Message, hubUrl: string): unknown {
  if (isDiscord(url)) {
    return {
      username: 'Aurora Hub',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: m.title,
          url: m.url ?? hubUrl,
          description: `${m.description}\n\n[GitHub](${m.url ?? hubUrl}) · [Aurora Hub](${hubUrl})`,
          color: COLOURS[m.colour],
        },
      ],
    };
  }
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    text: `*${esc(m.title)}*\n${esc(m.description)}\n<${m.url ?? hubUrl}|GitHub> · <${hubUrl}|Aurora Hub>`,
  };
}

export interface SendOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string, extra?: unknown) => void;
}

/** Posts one message to one URL; a rate limit (429) is waited out, up to 3 tries. */
export async function send(url: string, m: Message, hubUrl: string, o: SendOptions = {}): Promise<boolean> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res: Response;
    try {
      res = await f(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload(url, m, hubUrl)),
      });
    } catch (err) {
      o.log?.('notification failed', String((err as Error).message ?? err));
      return false;
    }
    if (res.ok) return true;
    if (res.status === 429 && attempt < 3) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
      const seconds = body.retry_after ?? Number(res.headers.get('retry-after') ?? 2);
      await sleep(Math.min(60, Math.max(0.5, seconds)) * 1000);
      continue;
    }
    // The URL is a secret: never logged.
    o.log?.('notification refused', { status: res.status, rule: m.rule });
    return false;
  }
  return false;
}
