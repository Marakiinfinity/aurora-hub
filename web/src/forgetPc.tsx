// Forget this PC (POST /api/work/machines/forget, src/work/report.ts): an
// offline PC leaves the Hub at once with its tasks and its Agents lane,
// instead of after two weeks of silence. On My machines and the Agents page
// for one's own PCs, and on the Agents page for anyone's to a maintainer or a
// planner. Asked first, in place: nothing brings it back but its reporter
// running again.

import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { announce } from './announce';
import { ConfirmLine } from './ConfirmLine';
import { api } from './Priorities';

/** The button, and the line that asks first (or says what failed): each where its page puts it. */
export function useForgetPc({
  machine,
  login,
  label = 'Forget this PC',
  offline,
}: {
  machine: string;
  /** It may be forgotten now: a PC that reports again drops a question left open. */
  offline: boolean;
  /** Whose PC, when it isn't the reader's. */
  login?: string;
  label?: string;
}): { button: ReactNode; line: ReactNode } {
  const queries = useQueryClient();
  const id = useId();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Forgotten from here: until the page reads its PCs again it still draws this one, with nothing
  // left to press (a second Forget would find no PC and say it failed).
  const [gone, setGone] = useState(false);
  // How many times it came back: an answer that comes late, once the PC has reported again, marks
  // nothing as forgotten, were it offline anew by then.
  const returns = useRef(0);
  // Back online, the question goes: once offline again, it is asked afresh, never shown again by itself.
  useEffect(() => {
    if (offline) return;
    returns.current += 1;
    setAsking(false);
    setFailed(null);
    setGone(false);
  }, [offline]);
  const whose = login ? `${login}'s ${machine}` : machine;
  const button = (
    <button
      id={id}
      type="button"
      className="link-button forget-pc"
      aria-label={`${label}: ${whose}`}
      onClick={() => {
        setFailed(null);
        setAsking(true);
      }}
    >
      {label}
    </button>
  );
  // "Forgotten." is said aloud already (announce, below): no live region on its line.
  const line = !offline ? null : gone ? (
    <p className="hint">Forgotten.</p>
  ) : asking ? (
    <ConfirmLine
      text={`Forget ${whose}? It leaves the Hub now, with its tasks and its Agents lane. If its reporter runs again, it comes back.`}
      yes="Forget"
      busy={busy}
      returnTo={id}
      onNo={() => setAsking(false)}
      onYes={() => {
        setBusy(true);
        const asked = returns.current;
        api<null>('/api/work/machines/forget', { method: 'POST', body: JSON.stringify({ machine, login }) })
          .then(() => {
            // Its row goes, and the focus with it: said aloud instead.
            announce(`${whose} forgotten`);
            if (returns.current === asked) setGone(true);
            // My machines and Today follow the widgets the server pushes; the lanes and versions are read again.
            void queries.invalidateQueries({ queryKey: ['lanes'] });
            void queries.invalidateQueries({ queryKey: ['status'] });
          })
          .catch((e: unknown) => setFailed(e instanceof Error ? e.message : String(e)))
          .finally(() => {
            setBusy(false);
            setAsking(false);
          });
      }}
    />
  ) : failed ? (
    <p className="hint tone-danger failed-line" role="alert">
      That didn't go through: {failed}
    </p>
  ) : null;
  return { button: offline && !gone ? button : null, line };
}
