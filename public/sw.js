// FUEL service worker — shell cache-first, API network-only.
const CACHE = 'fuel-v74';
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/plains.js',
  'js/app.js', 'js/boot.js', 'js/store.js', 'js/off.js', 'js/charts.js', 'js/programs.js', 'js/train.js', 'js/exercise-media.js', 'js/sync.js', 'js/photos.js', 'js/autobak.js', 'js/recipes.js', 'js/analytics.js', 'js/calcalc.js', 'js/offlineauth.js', 'js/net.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/owner' || url.pathname === '/owner.html' || url.pathname === '/js/owner.js' || url.pathname === '/delete-account' || url.pathname === '/privacy' || url.pathname === '/terms' || url.hostname === 'world.openfoodfacts.org' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    return; // network handles these (the owner dashboard and legal pages must never be served stale)
  }
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(e.request).then((hit) => {
        const net = fetch(e.request)
          .then((r) => {
            if (r.ok) caches.open(CACHE).then((c) => c.put(e.request, r.clone()));
            return r;
          })
          .catch(() => hit);
        return hit || net;
      })
    );
  }
});
