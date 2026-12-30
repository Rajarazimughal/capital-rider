
/* Capital Rider Web Push service worker */
self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch {}
  const note = payload.notification || payload;
  event.waitUntil(self.registration.showNotification(note.title || "Capital Rider", {
    body: note.body || "You have a new ride update.",
    icon: "/favicon.ico",
    badge: "/favicon.ico",
    data: note.data || payload.data || { url: "/" },
    tag: note.tag || "capital-rider-update",
    renotify: true
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      if ("focus" in client) { client.navigate(target); return client.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
