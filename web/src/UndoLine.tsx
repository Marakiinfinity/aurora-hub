// What was just changed, with Undo for a few seconds instead of a confirm
// beforehand (the Highlight bar's way): an Access level, a highlight taken
// off the Team page's list.

import { useEffect, useState } from 'react';
import { UNDO_SECONDS } from './highlighted';

/**
 * The seconds an Undo stays offered, counting down from UNDO_SECONDS; calls
 * onGone once they are up. Shared by every undo line, whatever its look.
 */
export function useUndoCountdown(onGone: () => void): number {
  const [left, setLeft] = useState(UNDO_SECONDS);
  useEffect(() => {
    const t = setInterval(() => setLeft((x) => x - 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) onGone();
  }, [left, onGone]);
  return Math.max(0, left);
}

export function UndoLine({
  text,
  busy,
  onUndo,
  onGone,
}: {
  text: string;
  busy: boolean;
  onUndo: () => void;
  /** Called once the seconds are up: the line goes. */
  onGone: () => void;
}) {
  const left = useUndoCountdown(onGone);
  return (
    <p className="undo-line" role="status">
      <span>{text}</span>
      <button type="button" className="link-button" disabled={busy} onClick={onUndo}>
        Undo
      </button>
      {/* The seconds for the eye: a live line read again every second would say nothing else. */}
      <span className="muted" aria-hidden>
        {left} s
      </span>
    </p>
  );
}
