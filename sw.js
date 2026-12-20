// Service worker: bruges kun til at vise beskeder, når et hold får et bord.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => x.url.includes('#hold')) || cs[0];
    return c ? c.focus() : self.clients.openWindow('./#hold');
  }));
});
