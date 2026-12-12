// "Open this session" (C1, src/work/links.ts): your own Claude sessions
// connected to Remote Control open at claude.ai, where only your account
// may open them. Read from GET /api/work/links, yours alone: never under
// View as. Read every minute (a session connected mid-way shows within it),
// and again when your sessions change.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

interface SessionLink {
  machine: string;
  session: string;
  url: string;
}

/**
 * Only claude.ai's own session addresses: the link opens nothing else. The
 * same id as src/work/report.ts `REMOTE_ID` and the desktop app's
 * `remote_id`, behind src/work/links.ts `remoteUrl`.
 */
const SAFE = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]{1,100}$/;

export interface SessionLinks {
  /** A session's link, by its PC and short id; null without one. */
  link: (machine: string, session?: string) => string | null;
  /** The links were read: none means none, not "not known yet". */
  ready: boolean;
}

/**
 * Your sessions' links; `changes`, what your sessions are now (their ids,
 * joined): a change reads them again. Off (`on` false): none.
 */
export function useSessionLinks(changes: string, on = true): SessionLinks {
  const qc = useQueryClient();
  const { data, isSuccess } = useQuery<SessionLink[]>({
    queryKey: ['session-links'],
    enabled: on,
    refetchInterval: 60_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch('/api/work/links', { signal });
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { links: SessionLink[] }).links;
    },
  });
  // Read again when the sessions change; not when they first come, which reads them anyway.
  const last = useRef(changes);
  useEffect(() => {
    const before = last.current;
    last.current = changes;
    if (before === changes || before === '' || !on) return;
    void qc.invalidateQueries({ queryKey: ['session-links'] });
  }, [changes, on, qc]);
  return {
    ready: on && isSuccess,
    link: (machine, session) => {
      if (!on || !session) return null;
      const url = data?.find((l) => l.machine === machine && l.session === session)?.url;
      return url && SAFE.test(url) ? url : null;
    },
  };
}

/**
 * The link itself: a new tab, where claude.ai opens the session (or the Claude
 * app takes it). `what`: the session's place, for a screen reader among several.
 */
export function OpenSession({ url, what, primary = false }: { url: string; what: string; primary?: boolean }) {
  return (
    <a
      className={`button${primary ? ' primary' : ''}`}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open session: ${what}`}
      title="Opens this Claude session at claude.ai, through Remote Control: only your account can open it"
    >
      Open session
    </a>
  );
}
