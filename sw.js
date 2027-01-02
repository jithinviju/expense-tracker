// Keeps the app shell (page, icons) on the device so it opens instantly.
// Data requests to Apps Script always go to the network and are never cached.
const CACHE = 'expense-tracker-v35';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys() // other apps on this address keep their caches here too: only remove our own
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('expense-tracker-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API calls: network only
  // Network first, so a new version shows up straight away; fall back to the cache when offline.
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }) // GitHub lets browsers reuse a page for 10 minutes; always ask for the latest
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});
