// Asking first, in place: a line where the button was, with what will
// happen and two buttons, instead of the browser's own dialog. For a change
// that can't be undone (words lost, a write to GitHub); one that can says
// Undo afterwards instead (web/src/UndoLine.tsx).

import { useEffect, useRef } from 'react';
import { useFormFocus } from './useFormFocus';

export function ConfirmLine({
  text,
  yes,
  busy = false,
  onYes,
  onNo,
  returnTo,
}: {
  /** What will happen, in a sentence. */
  text: string;
  /** The button that does it: "Withdraw", "Approve". */
  yes: string;
  busy?: boolean;
  onYes: () => void;
  onNo: () => void;
  /** The id of what asked, when the line took its place: focus goes back there once it is drawn again. */
  returnTo?: string;
}) {
  const self = useRef<HTMLParagraphElement>(null);
  // Focus back to what asked, once answered.
  useFormFocus(self, returnTo);
  // Focus on Cancel, not on the change: a held or repeated Enter on what asked must not answer yes.
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <p
      ref={self}
      className="confirm-line"
      role="alert"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onNo();
        }
      }}
    >
      <span>{text}</span>
      <button type="button" className="button primary" disabled={busy} onClick={onYes}>
        {yes}
      </button>
      <button ref={cancel} type="button" className="button" onClick={onNo}>
        Cancel
      </button>
    </p>
  );
}
