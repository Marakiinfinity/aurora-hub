import { useEffect, useState } from 'react';

/** "4 min", "3 h", "2 d": how long ago, kept current. */
export function Ago({ at }: { at: string | null | undefined }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!at) return null;
  const s = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
  const text =
    s < 60
      ? 'now'
      : s < 3600
        ? `${Math.floor(s / 60)} min`
        : s < 86400
          ? `${Math.floor(s / 3600)} h`
          : `${Math.floor(s / 86400)} d`;
  return (
    <time dateTime={at} title={new Date(at).toLocaleString()}>
      {text}
    </time>
  );
}

/** "just now", "4 min ago", "3 d ago": for sentences. */
export function Since({ at }: { at: string | null | undefined }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!at) return null;
  return Date.now() - Date.parse(at) < 60_000 ? (
    <time dateTime={at}>just now</time>
  ) : (
    <>
      <Ago at={at} /> ago
    </>
  );
}
