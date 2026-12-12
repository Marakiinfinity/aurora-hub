// Service worker: makes the Hub installable and gives it an offline page.
// The dashboard itself and the API are never cached: they need a session
// and show live data. Only the fingerprinted build files (immutable), the
// icons and the offline page with its theme script are kept.
// v2: v1 kept every build's files for good.
const CACHE = 'hub-static-v2';
const PRECACHE = ['/offline.html', '/theme.js', '/icons/favicon.svg', '/icons/icon-192.png'];
/** The offline page's theme script, also loaded by every page: from the network when there is one. */
const THEME = '/theme.js';
/** Build files kept: a few builds' worth, the oldest dropped first. */
const MAX_ASSETS = 40;

/**
 * Puts a copy of a good answer in the cache. Returns the write, for
 * waitUntil: the worker may stop once the event is done, and a failed write
 * (storage full) is no reason for an error.
 */
const keep = (req, res) => {
  if (!res.ok) return Promise.resolve();
  const copy = res.clone();
  return caches
    .open(CACHE)
    .then((c) => c.put(req, copy))
    .catch(() => {});
};

/** Drops the oldest build files past MAX_ASSETS (a cache lists its entries in the order they were put). */
async function trimAssets() {
  const c = await caches.open(CACHE);
  const assets = (await c.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
  await Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_ASSETS)).map((r) => c.delete(r)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // Network only; the offline page when there is no network at all. With
    // a network, the offline page is fetched again behind it: a deploy may
    // change it without changing this worker.
    event.respondWith(
      fetch(req)
        .then((res) => {
          event.waitUntil(
            fetch('/offline.html').then(
              (page) => keep('/offline.html', page),
              () => {},
            ),
          );
          return res;
        })
        .catch(() => caches.match('/offline.html')),
    );
    return;
  }
  if (url.pathname === THEME) {
    // The offline page asks for its theme script with no network either.
    event.respondWith(
      fetch(req)
        .then((res) => {
          event.waitUntil(keep(req, res));
          return res;
        })
        .catch(() => caches.match(THEME)),
    );
    return;
  }
  if (url.pathname.startsWith('/icons/')) {
    // Not fingerprinted: the cached one at once, refreshed behind it, so a new icon arrives.
    const fresh = fetch(req).then((res) => {
      event.waitUntil(keep(req, res));
      return res;
    });
    event.respondWith(caches.match(req).then((hit) => hit || fresh));
    event.waitUntil(fresh.catch(() => {}));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    // Fingerprinted: a name never changes content, so the cache is enough.
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            event.waitUntil(keep(req, res).then(trimAssets));
            return res;
          }),
      ),
    );
  }
  // Everything else (the API, the sign-in pages) goes to the network untouched.
});

// Notifications: a push carries nothing (no data of ours goes through the
// push service). The worker asks the Hub, with the person's session, what
// entered their Act now for the reasons they picked (their Claude sessions
// waiting, red CI, changes asked…), and shows that.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = null;
      try {
        const r = await fetch('/api/push/waiting', { credentials: 'same-origin', cache: 'no-store' });
        if (r.ok) data = await r.json();
      } catch {
        // offline or signed out: the plain message below
      }
      // "main checkout · desk: a question on #3935"
      const what = { question: 'a question', permission: 'an approval', reply: 'your reply' };
      const where = (w) => {
        const place = `${w.task || 'main checkout'} · ${w.machine}`;
        const on = w.pr ? ` on #${w.pr}` : '';
        return what[w.waitingFor] ? `${place}: ${what[w.waitingFor]}${on}` : `${place}${w.pr ? ` · #${w.pr}` : ''}`;
      };
      // "#4012 CI FAIL: fix(chat): tabs keep their order"
      const line = (i) => `${i.number ? `#${i.number} ` : ''}${i.why}${i.title ? `: ${i.title}` : ''}`;
      const waits = data?.items ?? [];
      const act = data?.act ?? [];
      let title = 'Something needs you';
      let body = 'Open the Hub to see what.';
      if (!data) {
        // The plain message.
      } else if (!waits.length && !act.length) {
        title = 'Aurora Hub';
        body = 'Nothing needs you right now: notifications work.';
      } else if (!act.length) {
        title =
          waits.length > 1
            ? `${waits.length} of your Claude sessions are waiting for you`
            : 'Claude is waiting for you';
        body = waits.map(where).join('\n');
      } else {
        const n = waits.length + act.length;
        title = n > 1 ? `${n} things need you now` : line(act[0]);
        body = n > 1 ? [...waits.map(where), ...act.map(line)].join('\n') : 'Open Today to act on it.';
      }
      // One session waiting, connected to Remote Control: the click opens it at claude.ai
      // (only its owner's account can); anything more, Today, which has each one's link.
      const one = waits.length === 1 && !act.length ? waits[0].url : null;
      const url = typeof one === 'string' && SESSION_URL.test(one) ? one : null;
      // The previous one closed and a new one shown, rather than a shared tag:
      // Chrome on Linux updates a tagged notification in place, with no popup.
      for (const old of await self.registration.getNotifications()) old.close();
      await self.registration.showNotification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        data: url ? { url } : {},
      });
    })(),
  );
});

/** A Claude session's address at claude.ai: the same as web/src/sessionLinks.tsx `SAFE`. */
const SESSION_URL = /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]{1,100}$/;

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const session = event.notification.data?.url;
  event.waitUntil(
    (async () => {
      // A waiting session connected to Remote Control: the session itself.
      if (typeof session === 'string' && SESSION_URL.test(session)) return self.clients.openWindow(session);
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hub = windows.find((c) => new URL(c.url).origin === self.location.origin);
      // Today: where what the notification named is.
      if (hub) {
        await hub.focus();
        // Only a page the worker controls can be sent elsewhere: another stays where it is.
        return hub.navigate?.('/today').catch(() => undefined);
      }
      return self.clients.openWindow('/today');
    })(),
  );
});
