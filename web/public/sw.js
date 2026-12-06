// Shows "download finished" notifications: pushed by the server, so they arrive even when
// PackRate is closed or the phone froze its tab. Caches nothing.
self.addEventListener("push", e => {
  const n = e.data ? e.data.json() : { title: "PackRate" }
  // App icon badge: downloads still running (Badging API: installed app on desktop Chrome/Edge and iOS)
  if (typeof n.running === "number" && self.navigator.setAppBadge) self.navigator.setAppBadge(n.running).catch(() => {})
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(ws => {
    if (ws.some(w => w.visibilityState === "visible")) return // the open page shows its own message
    return self.registration.showNotification(n.title, { body: n.body, tag: n.tag, icon: n.icon || "icon-192.png", badge: "icon-badge.png" })
  }))
})

self.addEventListener("notificationclick", e => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(ws => ws.length ? ws[0].focus() : self.clients.openWindow(self.registration.scope)))
})
