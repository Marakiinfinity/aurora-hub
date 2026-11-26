// Notices when the Hub was updated while this page stayed open: the old code
// would keep running (and, for instance, make tokens the new Hub reads
// differently) until a reload. The page knows its build from <meta
// name="hub-build">; /api/version gives the Hub's.

import { useEffect, useState } from 'react';

const mine = document.querySelector<HTMLMetaElement>('meta[name="hub-build"]')?.content ?? null;
/** At most one check this often, besides the reconnects. */
const EVERY_MS = 10 * 60_000;

/** True once the Hub runs another build than this page's. */
export function useHubUpdated(live: string): boolean {
  const [updated, setUpdated] = useState(false);

  useEffect(() => {
    if (!mine) return; // web:dev: no build id
    let last = 0;
    const check = async (force = false) => {
      if (!force && Date.now() - last < 30_000) return;
      last = Date.now();
      try {
        const r = await fetch('/api/version', { cache: 'no-store' });
        if (!r.ok) return;
        const { build } = (await r.json()) as { build?: string };
        if (build && build !== mine) setUpdated(true);
      } catch {
        // offline: the next reconnect checks again
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const onFocus = () => void check();
    const timer = setInterval(() => void check(true), EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('focus', onFocus);
    };
  }, []);

  // An update restarts the Hub: the websocket drops and comes back.
  useEffect(() => {
    if (!mine || live !== 'live') return;
    void fetch('/api/version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((v: { build?: string } | null) => {
        if (v?.build && v.build !== mine) setUpdated(true);
      })
      .catch(() => undefined);
  }, [live]);

  return updated;
}
