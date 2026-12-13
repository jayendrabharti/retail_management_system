const cacheName = "seed-staff-shell-v1";
const publicShell = [
  "/pwa/offline.html", "/pwa/seed-192.png", "/pwa/seed-512.png",
  "/pwa/seed-maskable-512.png", "/pwa/seed-apple-180.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) =>
    cache.addAll(publicShell.map((path) => new Request(path, { cache: "reload", credentials: "omit" }))
  )).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names
    .filter((name) => name.startsWith("seed-staff-shell-") && name !== cacheName)
    .map((name) => caches.delete(name))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === "/staff") {
    event.respondWith(fetch(request, { cache: "no-store" }).catch(async () =>
      (await caches.match("/pwa/offline.html", { cacheName })) ?? Response.error()
    ));
  } else if (!url.search && publicShell.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName }).then((cached) => cached ?? fetch(request)));
  }
});

