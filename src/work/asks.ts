// Answering a waiting Claude session from the Hub (C2). The desktop app's hook
// writes what a session waits on (a tool to allow, Claude's question), the
// tray passes the PC's whole list here every few seconds while one waits
// (PUT /api/work/asks), the session's owner sees it on Today and My machines
// (GET /api/work/asks) and answers it (POST /api/work/asks/:id/answer); the
// tray's next pass takes the answer back to the hook.
//
// Held in this process's memory only, never in the database nor the snapshot:
// what Claude asks (a command, a file, a question) is seen by its owner alone
// and gone once answered, taken back or an hour old. A restart forgets them;
// the tray passes them again within seconds, an answer given just before it is
// lost and given again. One Hub process (docker-compose.yml): with several,
// a PC's pass and its owner's answer could reach different ones.

import { z } from 'zod';
import { machineName } from './report.js';

/** How long an ask may be answered from the Hub (the owner's choice); the desktop app's hook gives up then too. */
export const ASK_WINDOW_MS = 60 * 60_000;
/** A PC whose tray hasn't passed its asks for this long has none here (asleep, quit, the Hub unreachable). */
export const ASK_FRESH_MS = 30_000;

/** Unicode's format characters: invisible, they could make what is shown differ from what runs. */
const INVISIBLE = /\p{Cf}/u;
/**
 * Refused, not cleaned: a label given back must be Claude's own, a command shown must be the one
 * run. `lines`: a command or a question may hold line breaks and tabs. The desktop app leaves
 * such a request to the terminal before it comes here (desktop/src/asks.rs `shown_as_is`).
 */
const hasControl = (s: string, lines: boolean) =>
  INVISIBLE.test(s) ||
  [...s].some((ch) => {
    const c = ch.charCodeAt(0);
    return c === 0x7f || (c < 0x20 && !(lines && (c === 0x09 || c === 0x0a || c === 0x0d)));
  });
/** A note for Claude: its control and invisible characters made spaces. */
const cleanNote = (s: string) =>
  [...s]
    .map((ch) => (INVISIBLE.test(ch) || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f ? ' ' : ch))
    .join('')
    .trim();
const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !hasControl(s, false), 'control characters');
const lines = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !hasControl(s, true), 'control characters');

const question = z.object({
  question: lines(2000),
  header: line(100).optional(),
  options: z
    .array(z.object({ label: line(200), description: lines(500).optional() }))
    .min(1)
    .max(10)
    .refine((o) => new Set(o.map((x) => x.label)).size === o.length, 'labels repeat'),
});

const detail = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: lines(8000),
    description: lines(300).optional(),
    /** Any other field of the call, as JSON (`dangerouslyDisableSandbox`…): an Allow runs it too. */
    extra: lines(2000).optional(),
    cut: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('file'),
    path: line(2000),
    /** What the file would get (a Write's content, an Edit's text and its replacement). */
    change: z
      .string()
      .max(8000)
      .refine((s) => !hasControl(s, true), 'control characters')
      .optional(),
    cut: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('url'), url: line(2000), cut: z.boolean().optional() }),
  z.object({ kind: z.literal('input'), text: lines(2000), cut: z.boolean().optional() }),
  z.object({
    kind: z.literal('questions'),
    questions: z
      .array(question)
      .min(1)
      .max(10)
      .refine((q) => new Set(q.map((x) => x.question)).size === q.length, 'questions repeat'),
  }),
]);

const askSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  /** The session's short id (AgentSession.id), which its rows carry. */
  session: z.string().regex(/^[0-9a-f]{8}$/),
  /** Its task's folder, "" for the main checkout. */
  place: z
    .string()
    .max(200)
    .refine((s) => !hasControl(s, false), 'control characters'),
  tool: line(200),
  detail,
  at: z.string().datetime(),
});

/** The most asks a PC passes at once, and PCs a person may have asks on. */
const PASS_MAX = 20;
const PCS_MAX = 10;

/** Each ask is read on its own: one the Hub can't show leaves the others (`refused` counts it). */
export const asksBody = z.object({ machine: machineName, asks: z.array(z.unknown()).max(50) });
export const readAsks = (list: unknown[]) => {
  const asks = list.flatMap((a) => {
    const r = askSchema.safeParse(a);
    return r.success ? [r.data] : [];
  });
  return { asks: asks.slice(0, PASS_MAX), refused: list.length - Math.min(asks.length, PASS_MAX) };
};

export type Ask = z.infer<typeof askSchema>;
export type AskDetail = Ask['detail'];

export const answerBody = z.object({
  behavior: z.enum(['allow', 'deny']),
  /** Why it was denied, for Claude. */
  message: z.string().max(500).transform(cleanNote).optional(),
  /** Each question's text and the label picked. */
  answers: z.record(z.string(), z.string()).optional(),
});
export type AskAnswer = z.infer<typeof answerBody>;

/** What the tray takes back to the hook. */
export interface AnswerOut extends AskAnswer {
  id: string;
}

/** An ask as its owner's page reads it. */
export interface AskView extends Ask {
  machine: string;
  /** Answered from the Hub, the PC not told yet: what was answered. */
  answered: 'allow' | 'deny' | null;
}

interface Held {
  ask: Ask;
  since: number;
  answer?: AskAnswer;
}

interface Pc {
  userId: number;
  machine: string;
  passedAt: number;
  asks: Map<string, Held>;
}

export type AnswerResult = { ok: true } | { ok: false; code: 404 | 409 | 400; error: string };

/** Why an answer doesn't fit its ask; null when it does. */
export function misfit(ask: Ask, a: AskAnswer): string | null {
  const d = ask.detail;
  if (a.behavior === 'deny') return a.answers ? 'a denial carries no answers' : null;
  if (a.message) return 'only a denial carries a note';
  if (d.kind === 'questions') {
    const given = a.answers ?? {};
    if (Object.keys(given).length !== d.questions.length) return 'answer each question once';
    for (const q of d.questions) {
      const label = Object.hasOwn(given, q.question) ? given[q.question] : undefined;
      if (!label || !q.options.some((o) => o.label === label)) return `pick one of the options of “${q.question}”`;
    }
    return null;
  }
  if (a.answers) return 'answers are for questions';
  // The person would allow what they can't see whole.
  if (d.cut) return 'too long to show whole: answer it on the PC';
  return null;
}

export class AskStore {
  private pcs = new Map<string, Pc>();

  private key(userId: number, machine: string) {
    return `${userId}\n${machine}`;
  }

  /**
   * A PC's tray passes every ask it holds: those it no longer holds are gone (answered in the
   * terminal, taken back). Answers given to any of them go back.
   */
  pass(userId: number, machine: string, asks: Ask[], now: number): AnswerOut[] | null {
    const key = this.key(userId, machine);
    const pcs = this.live(now).filter((pc) => pc.userId === userId && pc.machine !== machine).length;
    // A token's holder can't fill the Hub's memory with made-up PCs.
    if (asks.length && pcs >= PCS_MAX) return null;
    const old = this.pcs.get(key)?.asks ?? new Map<string, Held>();
    const held = new Map<string, Held>();
    for (const ask of asks) {
      const before = old.get(ask.id);
      // What the owner saw is what they answer: a later pass can't change an ask.
      const h = before ?? { ask, since: now };
      if (now - h.since < ASK_WINDOW_MS) held.set(ask.id, h);
    }
    if (held.size) this.pcs.set(key, { userId, machine, passedAt: now, asks: held });
    else this.pcs.delete(key);
    return [...held.values()].flatMap((h) => (h.answer ? [{ id: h.ask.id, ...h.answer }] : []));
  }

  private live(now: number): Pc[] {
    for (const [key, pc] of this.pcs) {
      if (now - pc.passedAt > ASK_FRESH_MS) this.pcs.delete(key);
    }
    return [...this.pcs.values()];
  }

  /** A person's own asks, on every PC of theirs, the oldest first. */
  of(userId: number, now: number): AskView[] {
    return this.live(now)
      .filter((pc) => pc.userId === userId)
      .flatMap((pc) =>
        [...pc.asks.values()]
          .filter((h) => now - h.since < ASK_WINDOW_MS)
          .map((h) => ({ ...h.ask, machine: pc.machine, answered: h.answer?.behavior ?? null, since: h.since })),
      )
      .sort((a, b) => a.since - b.since)
      .map(({ since: _, ...v }) => v);
  }

  /** Its owner's answer, once; the PC gets it at its next pass. */
  answer(userId: number, id: string, a: AskAnswer, now: number): AnswerResult {
    const h = this.live(now)
      .filter((pc) => pc.userId === userId)
      .map((pc) => pc.asks.get(id))
      .find((x) => x && now - x.since < ASK_WINDOW_MS);
    if (!h) return { ok: false, code: 404, error: 'no such ask waiting: answered on the PC, or gone' };
    if (h.answer) return { ok: false, code: 409, error: 'already answered' };
    const wrong = misfit(h.ask, a);
    if (wrong) return { ok: false, code: 400, error: wrong };
    const message = a.message?.trim();
    h.answer = { behavior: a.behavior, ...(message ? { message } : {}), ...(a.answers ? { answers: a.answers } : {}) };
    return { ok: true };
  }
}
