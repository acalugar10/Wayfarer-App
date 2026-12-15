const cacheName = 'wayfarer-shell-v11';
const shell = [
  './index.html', './styles.css?v=fast1', './app.js?v=fast1', './booking-import.js', './icons.js', './storage.js?v=fast1', './location-art.js',
  './route-planner.js?v=fast1', './charging-stations.js?v=fast1', './vendor/leaflet/leaflet.css', './vendor/leaflet/leaflet.js', './assets/mapy-logo.svg',
  './assets/fast-chargers.json?v=fast1', './assets/mark.png', './assets/amalfi.jpg',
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
  // Refresh application code from the network. The shell cache supports offline use.
  if (['script', 'style'].includes(request.destination) || /\.(?:js|css)$/.test(url.pathname)) {
    event.respondWith(fetch(request, { cache: 'no-cache' }).then(async response => {
      if (!response.ok) return (await caches.match(request)) ?? response;
      const cache = await caches.open(cacheName);
      await cache.put(request, response.clone()).catch(() => {});
      return response;
    }).catch(async () => (await caches.match(request)) ?? Response.error()));
    return;
  }
  event.respondWith(caches.match(request).then(stored => stored ?? fetch(request)));
});
