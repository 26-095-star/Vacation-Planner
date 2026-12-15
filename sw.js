/* 인터넷이 되면 항상 새 파일을 받고, 끊겼을 때만 저장해 둔 파일로 열어요 */
const CACHE = "vacation-v41";
const FILES = ["./", "index.html", "hoop-data.js", "hoop.js", "sync-config.js", "sync.js", "hoop.css", "app.css", "planner.css", "anthropic-sdk.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-180.png"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("vacation-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  const font = /(^|\.)cdn\.jsdelivr\.net$/.test(u.hostname);
  if (e.request.method !== "GET" || (u.origin !== location.origin && !font)) return;   // Claude API 요청은 건드리지 않음
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok || r.type === "opaque") { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await (await caches.open(CACHE)).match(e.request)) || Response.error()));
});
/* 일정 알림을 누르면 그 날짜 화면으로 */
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const hash = e.notification.data || "";
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(async ws => {
    if (!ws.length) return self.clients.openWindow("./" + hash);
    await ws[0].focus(); return ws[0].navigate("./" + hash);
  }));
});
