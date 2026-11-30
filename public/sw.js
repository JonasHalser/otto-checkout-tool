self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
// Deliberately no fetch cache: account data and payment links stay private.
self.addEventListener('push', event => {
  let payload = {}; try { payload = event.data?.json() || {}; } catch {}
  const url = /^\/checkouts\/[a-f0-9]{32}$/.test(payload.url) ? payload.url : '/checkouts';
  event.waitUntil(self.registration.showNotification(payload.title || 'Checkout Desk', {
    body: payload.body || 'Ein Checkout wartet auf dich.', icon: '/icon-192.png', badge: '/icon-192.png', data: { url }, tag: url
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/checkouts', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin && 'navigate' in client) { await client.navigate(url); return client.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
