const cacheName = 'wayfarer-shell-v7';
const shell = [
  './index.html', './styles.css?v=route', './app.js?v=route', './booking-import.js', './icons.js', './storage.js?v=route', './location-art.js',
  './route-planner.js', './vendor/leaflet/leaflet.css', './assets/mapy-logo.svg',
  './assets/mark.png', './assets/amalfi.jpg',
  './assets/sample-flight.pdf', './assets/sample-stay.pdf', './assets/sample-train.pdf',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('wayfarer-shell-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')
    || url.pathname.endsWith('/mapy-config.json')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.match(new URL('./index.html', self.location.href))) ?? Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then(stored => stored ?? fetch(request)));
});
