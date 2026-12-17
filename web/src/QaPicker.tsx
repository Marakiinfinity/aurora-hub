// A planner's QA picker (docs/writes.md, "A planner's QA"): the board's QA
// field's options, or none; the pick goes to GitHub through the write path
// (POST /api/issues/:n/qa), the board's QA field and the qa-assigned label.
// In the issue panel's QA line and on the QA page's rows with no QA named.

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { signIn } from './route';

const NONE = '';

export function QaPicker({
  number,
  current,
  options,
  pending,
  label = 'QA',
}: {
  number: number;
  /** The QA the board names now; null for none. */
  current: string | null;
  options: string[];
  /** A pick waiting for GitHub: the QA it names (null: none); undefined when none waits. */
  pending?: string | null;
  label?: string;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Sent from here, until the page reads it back as waiting or done. */
  const [sent, setSent] = useState<{ to: string | null } | null>(null);
  const waiting = pending !== undefined ? { to: pending } : sent;
  const shown = waiting ? waiting.to : current;
  // The board's option, as it spells the login; a QA named that the options lack (removed since) stays shown.
  const listed = options.find((o) => o.toLowerCase() === (shown ?? '').toLowerCase());
  const pick = async (value: string) => {
    const to = value === NONE ? null : value;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/issues/${number}/qa`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ qa: to }),
      });
      if (r.status === 401) signIn();
      if (!r.ok) {
        const e = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(e?.error ?? `${r.status}`);
      }
      setSent({ to });
      const refresh = () => {
        void qc.invalidateQueries({ queryKey: ['issue', number] });
        void qc.invalidateQueries({ queryKey: ['page'] });
      };
      refresh();
      // The Hub keeps what GitHub answers at once: read again once it has.
      setTimeout(() => {
        setSent(null);
        refresh();
      }, 5_000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="qa-picker">
      <select
        aria-label={label}
        value={listed ?? shown ?? NONE}
        disabled={busy || !!waiting}
        onChange={(e) => void pick(e.target.value)}
      >
        <option value={NONE}>{current === null && !waiting ? 'Name a QA…' : 'No QA'}</option>
        {shown && !listed ? <option value={shown}>{shown}</option> : null}
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
      {waiting ? (
        <span className="muted" role="status">
          {waiting.to ? `Naming ${waiting.to} on GitHub…` : 'Taking the QA off on GitHub…'}
        </span>
      ) : null}
      {error ? (
        <span className="tone-danger" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
