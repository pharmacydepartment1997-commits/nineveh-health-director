/* Service Worker — Nineveh Health Standalone Director Mobile PWA (v2.27.0) */
const CACHE_NAME = 'nh-director-20261230-061236';
const SCOPE_URL = new URL('./', self.location.href);
const NETWORK_FIRST = ['./', './index.html', './app.js', './director-config.json'];
const STATIC_FILES = ['./manifest.json', './assets/icon-192.png', './assets/icon-512.png', './assets/logo.svg'];

const NF_PATHS = new Set(NETWORK_FIRST.map((p) => new URL(p, SCOPE_URL).pathname));
const ST_PATHS = new Set(STATIC_FILES.map((p) => new URL(p, SCOPE_URL).pathname));
const INDEX_PATH = new URL('./index.html', SCOPE_URL).pathname;
const PRECACHE = ['./', './index.html', './app.js'].concat(STATIC_FILES).map((p) => new URL(p, SCOPE_URL).pathname);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('nh-director-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (NF_PATHS.has(url.pathname) || req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && !url.pathname.endsWith('/director-config.json')) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match(INDEX_PATH, { ignoreSearch: true })))
    );
    return;
  }

  if (ST_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
  }
});
