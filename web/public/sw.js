// Only here so phones can show "download finished" notifications; it caches nothing.
self.addEventListener("notificationclick", e => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(ws => ws.length ? ws[0].focus() : self.clients.openWindow(self.registration.scope)))
})
