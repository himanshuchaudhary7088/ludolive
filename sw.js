const CACHE_NAME = 'ludolive-offline-v13';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './css/style.css',
  './css/board.css',
  './css/responsive.css',
  './js/config.js',
  './js/utils.js',
  './js/storage.js',
  './js/supabase-client.js',
  './js/game-engine.js',
  './js/bot-ai.js',
  './js/board-renderer.js',
  './js/dice.js',
  './js/sound-manager.js',
  './js/multiplayer.js',
  './js/room-manager.js',
  './js/video-call.js',
  './js/face-effects.js',
  './js/main.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Never cache Supabase auth/API or cross-origin requests
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/auth/') || url.pathname.includes('/rest/')) return;

  // Serve cached shell immediately for standalone PWA / navigation launches
  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cachedShell) => {
        const networkFetch = fetch(event.request)
          .then((response) => {
            if (response && response.status === 200) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy));
            }
            return response;
          })
          .catch(() => cachedShell);
        return cachedShell || networkFetch;
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      });
    })
  );
});
