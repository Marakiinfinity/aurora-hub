// An inline form's focus: into its first field when it opens, back to what
// opened it when it closes. Without this, a form that replaces its opener
// leaves the keyboard on the page's body, at its very top.

import { type RefObject, useEffect, useState } from 'react';

/**
 * `form` is the form's element; `returnTo`, the id of the element to focus
 * when the opener itself is gone by then (an Add button the form replaced,
 * drawn again once it closes).
 */
export function useFormFocus(form: RefObject<HTMLElement | null>, returnTo?: string) {
  // Read while rendering, before the form takes focus: what had it opened the form.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    const el = form.current;
    if (el && !el.contains(document.activeElement)) {
      el.querySelector<HTMLElement>('input:not([type="checkbox"]):not([type="hidden"]), textarea, select')?.focus();
    }
    return () => {
      // A frame later: the opener drawn again, and focus only where nothing else took it.
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body) return;
        const back = opener?.isConnected ? opener : returnTo ? document.getElementById(returnTo) : null;
        back?.focus();
      });
    };
  }, [form, opener, returnTo]);
}
