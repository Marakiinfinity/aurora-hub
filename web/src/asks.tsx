// Answering Claude from the Hub (C2, src/work/asks.ts): what your own
// sessions wait on, a tool to allow or Claude's question, when a PC has
// "Answer from the Hub" turned on in the desktop app. Yours alone, never
// under View as. Read every few seconds while you have sessions; an Allow
// asks again, the command or file in view; never a standing rule.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './Priorities';

interface Choice {
  label: string;
  description?: string;
}
interface Question {
  question: string;
  header?: string;
  options: Choice[];
}
type Detail =
  | { kind: 'command'; command: string; description?: string; extra?: string; cut?: boolean }
  | { kind: 'file'; path: string; change?: string; cut?: boolean }
  | { kind: 'url'; url: string; cut?: boolean }
  | { kind: 'input'; text: string; cut?: boolean }
  | { kind: 'questions'; questions: Question[] };

export interface Ask {
  id: string;
  machine: string;
  session: string;
  place: string;
  tool: string;
  detail: Detail;
  at: string;
  answered: 'allow' | 'deny' | null;
}

export interface Asks {
  /** What a session of yours waits on, by its PC and short id. */
  of: (machine: string, session?: string) => Ask[];
}

/** Your asks; off (`on` false): none, nothing read. */
export function useAsks(on: boolean): Asks {
  const { data } = useQuery<Ask[]>({
    queryKey: ['asks'],
    enabled: on,
    refetchInterval: 3000,
    retry: (n, e) => n < 2 && !/^4\d\d$/.test((e as Error).message),
    queryFn: async ({ signal }) => {
      const r = await fetch('/api/work/asks', { signal });
      if (!r.ok) throw new Error(`${r.status}`);
      return ((await r.json()) as { asks: Ask[] }).asks;
    },
  });
  return {
    of: (machine, session) =>
      on && session ? (data ?? []).filter((a) => a.machine === machine && a.session === session) : [],
  };
}

const FILE_TOOLS: Record<string, string> = {
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'write',
  Read: 'read',
  NotebookEdit: 'edit',
};

/** What Claude asks, in a few words. */
function askTitle(a: Ask): string {
  const d = a.detail;
  if (d.kind === 'questions') return 'Claude asks you';
  if (d.kind === 'command') return 'Claude asks to run a command';
  if (d.kind === 'file') return `Claude asks to ${FILE_TOOLS[a.tool] ?? `use ${a.tool} on`} a file`;
  if (d.kind === 'url') return 'Claude asks to fetch an address';
  return `Claude asks to use ${a.tool}`;
}

const CUT = <p className="ask-note">Cut short: too long to show whole here, so it can only be denied here.</p>;

/** All an Allow would run: the command and any other field of its call, a file and what it would get. */
function AskDetail({ d }: { d: Detail }) {
  if (d.kind === 'questions') return null;
  return (
    <>
      {d.kind === 'command' && d.description ? <p className="ask-note">{d.description}</p> : null}
      <pre className="ask-code">
        {d.kind === 'command' ? d.command : d.kind === 'file' ? d.path : d.kind === 'url' ? d.url : d.text}
      </pre>
      {d.kind === 'command' && d.extra ? (
        <>
          <p className="ask-note">With:</p>
          <pre className="ask-code">{d.extra}</pre>
        </>
      ) : null}
      {d.kind === 'file' && d.change !== undefined ? (
        <>
          <p className="ask-note">{d.change === '' ? 'Left empty.' : 'Gets:'}</p>
          {d.change ? <pre className="ask-code">{d.change}</pre> : null}
        </>
      ) : null}
      {d.cut ? CUT : null}
    </>
  );
}

type Step = 'idle' | 'confirm' | 'deny';

/**
 * One ask, under its session's row: what Claude waits on and the ways to answer it. The PC takes
 * the answer at its next pass, within seconds; the terminal's dialog stays until then.
 */
export function AskPanel({ ask: a }: { ask: Ask }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>('idle');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const send = useMutation({
    mutationFn: (body: object) =>
      api<null>(`/api/work/asks/${a.id}/answer`, { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['asks'] }),
  });
  const d = a.detail;
  const questions = d.kind === 'questions' ? d.questions : null;
  const whole = d.kind === 'questions' || !d.cut;
  const where = a.place ? `${a.place} · ${a.machine}` : `main checkout · ${a.machine}`;
  const busy = send.isPending || send.isSuccess;
  if (a.answered)
    return (
      <section className="ask" aria-label={`${askTitle(a)}: ${where}`}>
        <p className="ask-title">{askTitle(a)}</p>
        <p className="ask-note">
          {a.answered === 'allow' ? (questions ? 'Answer sent' : 'Allowed once') : 'Denied'}: on its way to the PC,
          unless the session was answered there first.
        </p>
      </section>
    );
  const denyStep = (
    <div className="ask-actions">
      <label className="ask-deny-note">
        <span>Why, for Claude (optional)</span>
        <input type="text" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button
        type="button"
        className="button"
        data-writes=""
        disabled={busy}
        onClick={() => send.mutate({ behavior: 'deny', ...(note.trim() ? { message: note.trim() } : {}) })}
      >
        {questions ? 'Decline' : 'Deny'}
      </button>
      <button type="button" className="button" disabled={busy} onClick={() => setStep('idle')}>
        Cancel
      </button>
    </div>
  );
  return (
    <section className="ask" aria-label={`${askTitle(a)}: ${where}`}>
      <p className="ask-title">{askTitle(a)}</p>
      {questions ? (
        questions.map((q) => (
          <fieldset key={q.question} className="ask-question">
            <legend className="ask-legend">
              {q.header ? <span className="tag tone-muted">{q.header}</span> : null} {q.question}
            </legend>
            {q.options.map((o) => (
              <label key={o.label} className="ask-option">
                <input
                  type="radio"
                  name={`${a.id}:${q.question}`}
                  checked={picked[q.question] === o.label}
                  disabled={busy}
                  onChange={() => setPicked((p) => ({ ...p, [q.question]: o.label }))}
                />
                <span>
                  {o.label}
                  {o.description ? <span className="ask-note"> · {o.description}</span> : null}
                </span>
              </label>
            ))}
          </fieldset>
        ))
      ) : (
        <AskDetail d={d} />
      )}
      {send.error ? <p className="ask-error">{send.error.message}</p> : null}
      {step === 'deny' ? (
        denyStep
      ) : step === 'confirm' ? (
        <div className="ask-actions">
          <span>
            Allow it once on <b>{a.machine}</b>, as shown above?
          </span>
          <button
            type="button"
            className="button primary"
            data-writes=""
            disabled={busy}
            onClick={() => send.mutate({ behavior: 'allow' })}
          >
            Allow once
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => setStep('idle')}>
            Cancel
          </button>
        </div>
      ) : questions ? (
        <div className="ask-actions">
          <button
            type="button"
            className="button primary"
            data-writes=""
            disabled={busy || questions.some((q) => !picked[q.question])}
            onClick={() => send.mutate({ behavior: 'allow', answers: picked })}
          >
            Send answer
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => setStep('deny')}>
            Decline…
          </button>
        </div>
      ) : (
        <div className="ask-actions">
          <button
            type="button"
            className="button primary"
            disabled={busy || !whole}
            title={whole ? 'Asks again before it is sent' : 'Too long to show whole here: answer it on the PC'}
            onClick={() => setStep('confirm')}
          >
            Allow…
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => setStep('deny')}>
            Deny…
          </button>
        </div>
      )}
    </section>
  );
}

/** Every ask of a session, under its row. */
export function AskList({ asks }: { asks: Ask[] }) {
  return asks.map((a) => <AskPanel key={a.id} ask={a} />);
}
