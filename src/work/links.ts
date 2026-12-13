// "Open this session" (C1): a Claude session connected to Remote Control
// opens at claude.ai/code/<its id>, for its owner's claude.ai account alone.
// The reporter's hook (the desktop app's, or hub-reporter.ps1's from version
// 10) keeps the id while the session is connected, the
// report sends it, and only GET /api/work/links gives it back: to the
// session's owner, never in the snapshot (src/widgets/snapshot.ts).

import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { type AgentSession, agentReporters, agentTasks } from '../db/schema.js';
import { REMOTE_ID } from './report.js';

export interface SessionLink {
  machine: string;
  /** The session's short id, as the widgets give it (AgentSession.id). */
  session: string;
  url: string;
}

/** Where its owner opens a session connected to Remote Control. */
export const remoteUrl = (id: string) => `https://claude.ai/code/${id}`;

const linksOf = (machine: string, sessions: AgentSession[]): SessionLink[] =>
  sessions.flatMap((s) =>
    s.remote && REMOTE_ID.test(s.remote) ? [{ machine, session: s.id, url: remoteUrl(s.remote) }] : [],
  );

/** The person's own sessions with a link, on each of their PCs. */
export async function loadLinks(db: Db, userId: number): Promise<SessionLink[]> {
  const [main, tasks] = await Promise.all([
    db
      .select({ machine: agentReporters.machine, sessions: agentReporters.sessions })
      .from(agentReporters)
      .where(eq(agentReporters.userId, userId)),
    db
      .select({ machine: agentTasks.machine, sessions: agentTasks.sessions })
      .from(agentTasks)
      .where(eq(agentTasks.userId, userId)),
  ]);
  return [...main, ...tasks].flatMap((r) => linksOf(r.machine, r.sessions));
}
