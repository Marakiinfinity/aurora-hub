// Service worker: makes the Hub installable and gives it an offline page.
// The dashboard itself and the API are never cached: they need a session
// and show live data. Only the fingerprinted build files (immutable), the
// icons and the offline page are kept.
const CACHE = 'hub-static-v1';
const PRECACHE = ['/offline.html', '/theme.js', '/icons/favicon.svg', '/icons/icon-192.png'];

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
    // Network only; the offline page when there is no network at all.
    event.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
  // Everything else (the API, the sign-in pages) goes to the network untouched.
});

// Notifications: a push carries nothing (no data of ours goes through the
// push service). The worker asks the Hub, with the person's session, which
// of their sessions are waiting, and shows that.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let items = null;
      try {
        const r = await fetch('/api/push/waiting', { credentials: 'same-origin', cache: 'no-store' });
        if (r.ok) items = (await r.json()).items;
      } catch {
        // offline or signed out: the plain message below
      }
      const where = (w) => `${w.task || 'main checkout'} · ${w.machine}`;
      let title = 'Claude is waiting for you';
      let body = 'Open the Hub to see which session.';
      if (items && items.length > 1) {
        title = `${items.length} of your Claude sessions are waiting for you`;
        body = items.map(where).join('\n');
      } else if (items && items.length === 1) {
        body = where(items[0]);
      } else if (items) {
        title = 'Aurora Hub';
        body = 'Nothing is waiting for you right now: notifications work.';
      }
      // The previous one closed and a new one shown, rather than a shared tag:
      // Chrome on Linux updates a tagged notification in place, with no popup.
      for (const old of await self.registration.getNotifications()) old.close();
      await self.registration.showNotification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hub = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (hub) return hub.focus();
      return self.clients.openWindow('/');
    })(),
  );
});
