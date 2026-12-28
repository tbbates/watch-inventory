// Android share target: keep shared photos in a cache; the Photos page uploads them.
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
const MAX_BYTES = 20971520;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/photos/share') return;
  event.respondWith((async () => {
    let skipped = 0;
    try {
      const form = await event.request.formData();
      const cache = await caches.open('shared-photos');
      let n = 0;
      for (const file of form.getAll('photos')) {
        if (!(file instanceof File)) continue;
        if (!TYPES.includes(file.type) || file.size > MAX_BYTES) {
          skipped++;
          continue;
        }
        await cache.put('/shared/' + Date.now() + '-' + n++, new Response(file, {
          headers: { 'Content-Type': file.type, 'X-Filename': encodeURIComponent(file.name || 'photo') },
        }));
      }
    } catch {
      return Response.redirect('/photos?message=' + encodeURIComponent('The shared photos could not be received. Try again.'), 303);
    }
    return Response.redirect('/photos?shared=1' + (skipped ? '&skipped=' + skipped : ''), 303);
  })());
});
