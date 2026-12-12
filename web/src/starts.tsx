// Start work from the Hub (C3, src/work/starts.ts): on an issue you may take,
// one of your PCs whose desktop app asks for requests ("Let me start tasks
// from the Hub" ticked) is asked to start a task; it asks you there first,
// makes the worktree and starts Claude (where that PC shows it: a terminal,
// Claude Desktop or the background), and the Hub claims
// the issue once it started. Yours alone: never under View as.
//
// Review on my PC, the same way for a PR you may review: the PC makes (or
// finds again) the review's worktree, Claude reviews it and waits for your
// word before posting, and the Hub claims the review once it started.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from './Priorities';
import { useViewAs } from './viewAs';

interface Start {
  id: string;
  number: number;
  machine: string;
  name: string;
  state: 'asked' | 'opened' | 'started' | 'refused' | 'failed';
  /** A PR's review; none: work on an issue. */
  what?: 'review';
  error?: string;
  agent?: string;
  /** Where it shows on the PC; absent from an older app (the background). */
  opened?: 'terminal' | 'background' | 'desktop';
  claim?: string;
}

interface Starts {
  pcs: string[];
  /** Your PCs whose app takes reviews too. */
  reviewPcs: string[];
  starts: Start[];
}

/** Your PCs asking for requests, and your requests; read often while one waits for its PC. */
export function useStarts(on = true) {
  const viewAs = !!useViewAs();
  return useQuery<Starts>({
    queryKey: ['starts'],
    enabled: on && !viewAs,
    refetchInterval: (q) =>
      q.state.data?.starts.some((s) => s.state === 'asked' || s.state === 'opened') ? 3000 : 30_000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch('/api/work/starts', { signal });
      if (!r.ok) throw new Error(`${r.status}`);
      return (await r.json()) as Starts;
    },
  });
}

/** Where a started session shows on its PC. */
function whereText(s: Start): string {
  const attach = `claude attach ${s.agent ?? s.name}`;
  if (s.opened === 'desktop') return 'open in Claude Desktop there';
  if (s.opened === 'terminal') return `open in a terminal window there (${attach} if it was closed)`;
  return `${attach} opens it there`;
}

/** Where a request stands, in a few words. */
function stateText(s: Start): { text: string; tone: string; title?: string } {
  if (s.state === 'asked') return { text: `Asked ${s.machine}: confirm there`, tone: 'muted' };
  if (s.state === 'opened')
    return {
      text: `Open in Claude Desktop on ${s.machine}: send its prompt there`,
      tone: 'muted',
      title: `In the worktree ${s.name}. Claimed once its prompt is sent; not sent within 30 minutes, it ends.`,
    };
  if (s.state === 'started' && s.what === 'review')
    return {
      text: `Claude reviews it on ${s.machine}`,
      tone: 'success',
      title: `In the worktree ${s.name}: ${whereText(s)}. It drafts the review and waits for your word before posting${s.claim ? `. Not claimed: ${s.claim}` : ''}`,
    };
  if (s.state === 'started')
    return {
      text: `Started on ${s.machine}`,
      tone: 'success',
      title: `Claude works on it in the task ${s.name}: ${whereText(s)}${s.claim ? `. Not claimed: ${s.claim}` : ''}`,
    };
  if (s.state === 'refused') return { text: `Not now on ${s.machine}`, tone: 'muted' };
  return { text: `Couldn't start on ${s.machine}`, tone: 'danger', title: s.error };
}

/**
 * Start on my PC, for issue `n`: one button per PC asking for requests, or where the latest request
 * for it stands. Nothing while none of your PCs asks.
 */
export function StartOnPc({ n }: { n: number }) {
  const qc = useQueryClient();
  const { data } = useStarts();
  const ask = useMutation({
    mutationFn: (machine: string) =>
      api<Start>('/api/work/starts', { method: 'POST', body: JSON.stringify({ number: n, machine }) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['starts'] }),
  });
  if (!data) return null;
  const latest = data.starts.find((s) => s.number === n && !s.what);
  // Asked or started: where it stands; refused or failed: asked again from here.
  if (latest && (latest.state === 'asked' || latest.state === 'opened' || latest.state === 'started')) {
    const st = stateText(latest);
    return (
      <span className={`start-state tone-${st.tone}`} title={st.title}>
        {st.text}
        {latest.state === 'started' && latest.claim ? ' (not claimed)' : ''}
      </span>
    );
  }
  if (!data.pcs.length) return null;
  const before = latest ? stateText(latest) : null;
  return (
    <span className="start-on-pc">
      {before ? (
        <span className={`start-state tone-${before.tone}`} title={before.title}>
          {before.text}
        </span>
      ) : null}
      {ask.error ? <span className="tone-danger">{ask.error.message}</span> : null}
      {data.pcs.map((pc) => (
        <button
          key={pc}
          type="button"
          className="button"
          data-writes=""
          disabled={ask.isPending}
          title={`Asks ${pc} to make the task and start Claude on #${n}; you confirm there. Claims it once started.`}
          aria-label={`Start #${n} on ${pc}`}
          onClick={() => ask.mutate(pc)}
        >
          {data.pcs.length === 1 ? 'Start on my PC' : `Start on ${pc}`}
        </button>
      ))}
    </span>
  );
}

/**
 * Review on my PC, for PR `n`: one button per PC whose app takes reviews, or where the latest
 * request for it stands. Nothing while none of your PCs takes reviews; the Hub refuses what Claim
 * refuses (another's claim, a held re-review, your own PR).
 */
export function ReviewOnPc({ n }: { n: number }) {
  const qc = useQueryClient();
  const { data } = useStarts();
  const ask = useMutation({
    mutationFn: (machine: string) =>
      api<Start>(`/api/prs/${n}/review/start`, { method: 'POST', body: JSON.stringify({ machine }) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['starts'] }),
  });
  const latest = data?.starts.find((s) => s.number === n && s.what === 'review');
  // Started: the Hub claimed its review meanwhile, so the PR's panel reads it again.
  const started = latest?.state === 'started' ? latest.id : null;
  useEffect(() => {
    if (started) void qc.invalidateQueries({ queryKey: ['pr', n] });
  }, [started, n, qc]);
  if (!data) return null;
  if (latest && (latest.state === 'asked' || latest.state === 'opened' || latest.state === 'started')) {
    const st = stateText(latest);
    return (
      <span className={`start-state tone-${st.tone}`} title={st.title}>
        {st.text}
        {latest.state === 'started' && latest.claim ? ' (not claimed)' : ''}
      </span>
    );
  }
  const pcs = data.reviewPcs ?? [];
  if (!pcs.length) return null;
  const before = latest ? stateText(latest) : null;
  return (
    <span className="start-on-pc">
      {before ? (
        <span className={`start-state tone-${before.tone}`} title={before.title}>
          {before.text}
        </span>
      ) : null}
      {ask.error ? <span className="tone-danger">{ask.error.message}</span> : null}
      {pcs.map((pc) => (
        <button
          key={pc}
          type="button"
          className="button"
          data-writes=""
          disabled={ask.isPending}
          title={`Asks ${pc} to start Claude on the review of #${n}; you confirm there. Claims the review once started; Claude waits for your word before posting.`}
          aria-label={`Review #${n} on ${pc}`}
          onClick={() => ask.mutate(pc)}
        >
          {pcs.length === 1 ? 'Review on my PC' : `Review on ${pc}`}
        </button>
      ))}
    </span>
  );
}
