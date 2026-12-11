// Decoinks CRM service worker — sirf push notifications ke liye.
// Jaan boojh kar koi caching nahi: har deploy ka naya code foran mile (purana
// JS phone par atka na rahe).
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let d = {}
  try { d = event.data ? event.data.json() : {} } catch { d = { body: event.data ? event.data.text() : '' } }
  const title = d.title || 'Decoinks CRM'
  const opts = {
    body: d.body || 'New message',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: '/icons/crm-192.png',
    badge: '/icons/crm-192.png',
    data: { url: d.url || '/dashboard' },
  }
  event.waitUntil((async () => {
    await self.registration.showNotification(title, opts)
    // App ke icon par ginti (iOS 16.4+ Home Screen app, Chrome/Edge).
    try {
      if (typeof d.badge === 'number' && self.navigator && 'setAppBadge' in self.navigator) {
        if (d.badge > 0) await self.navigator.setAppBadge(d.badge)
        else await self.navigator.clearAppBadge()
      }
    } catch { /* unsupported */ }
  })())
})

// Notification dabao → wahi chat khule. App pehle se khuli ho to usi ko le aao.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || '/dashboard', self.location.origin).href
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus()
        try { await w.navigate(url) } catch { w.postMessage({ type: 'open-url', url }) }
        return
      }
    }
    await self.clients.openWindow(url)
  })())
})
