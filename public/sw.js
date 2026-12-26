// Only the files used by this recorder are cached. Speech data has a separate verified cache.
const CACHE = 'kewas-shell-__BUILD__';
const BASE = new URL('./', self.location.href).pathname;
const files = new Set([BASE, BASE + 'config.html', BASE + 'models/manifest.json', BASE + 'manifest.json']);
const initial = [...files, .../*initial*/[].map(name => BASE + name)];
const belongs = path => path === BASE + 'favicon.svg' || files.has(path) || path.startsWith(BASE + 'assets/') || path.startsWith(BASE + 'audio/');
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(initial)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(
    names.filter(name => name.startsWith('kewas-shell-') && name !== CACHE).map(name => caches.delete(name))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.search || !belongs(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const hit = await cache.match(req);
      if (hit && !files.has(url.pathname)) return hit;
      const res = await fetch(req);
      if (res.status === 200 && !res.redirected) {
        await cache.put(req, res.clone()).catch(() => undefined);
      }
      return res;
    } catch (error) {
      const hit = await cache.match(req);
      if (hit) return hit;
      throw error;
    }
  })());
});
