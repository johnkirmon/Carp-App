const CACHE_NAME = 'carpenter-app-v61';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=61',
  './app.js?v=61',
  './images/vm-logo.png',
  './images/vm-logo.jpg',
  './manifest.json',
  './icon.svg',
  './images/hero-woodwork.jpg',
  './images/site-carpentry.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // Never cache Firebase / Google Apps Script / external API sync requests
  if (url.origin !== self.location.origin) {
    return;
  }
  // Network-First so GitHub Pages updates appear immediately when online, offline falls back to cache
  event.respondWith(
    fetch(event.request, { cache: 'no-store' })
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
