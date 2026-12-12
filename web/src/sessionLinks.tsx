// "Open this session" (C1, src/work/links.ts): your own Claude sessions
// connected to Remote Control open at claude.ai, where only your account
// may open them. Read from GET /api/work/links, yours alone: never under
// View as, and read again when your sessions change (a session connects
// at its next event) or every minute.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

interface SessionLink {
  machine: string;
  session: string;
  url: string;
}

/** Only claude.ai's own addresses: the link opens nothing else. */
const SAFE = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]{1,100}$/;

/**
 * Your sessions' links, by PC and session id; `changes`, what your sessions
 * are now (their ids, joined): a change reads them again. Off: none.
 */
export function useSessionLinks(changes: string, on = true): (machine: string, session?: string) => string | null {
  const qc = useQueryClient();
  const { data } = useQuery<SessionLink[]>({
    queryKey: ['session-links'],
    enabled: on,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const r = await fetch('/api/work/links', { signal });
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { links: SessionLink[] }).links;
    },
  });
  // Read again when the sessions change: not at the first render, which reads them anyway.
  const last = useRef(changes);
  useEffect(() => {
    if (last.current === changes) return;
    last.current = changes;
    if (on) void qc.invalidateQueries({ queryKey: ['session-links'] });
  }, [changes, on, qc]);
  return (machine, session) => {
    if (!on || !session) return null;
    const url = data?.find((l) => l.machine === machine && l.session === session)?.url;
    return url && SAFE.test(url) ? url : null;
  };
}

/** The link itself: a new tab, where claude.ai opens the session (or the Claude app takes it). */
export function OpenSession({ url, primary = false }: { url: string; primary?: boolean }) {
  return (
    <a
      className={`button${primary ? ' primary' : ''}`}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title="Opens this Claude session at claude.ai, through Remote Control: only your account can open it"
    >
      Open session
    </a>
  );
}
