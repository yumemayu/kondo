const cacheName = 'kondo-pwa-shell-v1';
const scope = new URL(self.registration.scope);
const shell = new URL('./index.html', scope);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.add(new Request(shell,{cache:'reload'}))));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || event.request.mode !== 'navigate' ||
      url.origin !== scope.origin || ![scope.pathname, shell.pathname].includes(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(async () =>
    (await caches.match(shell,{cacheName})) || Response.error()
  ));
});