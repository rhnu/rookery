// Bump this version when one of the offline assets changes.
const offlineCache = "rookery-offline-v3";
const offlinePage = "/offline.html";
const offlineAssets = [offlinePage, "/entry.css", "/language.js", "/icons/rookery.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(offlineCache);
    const requests = offlineAssets.map((path) =>
      new Request(path, { cache: "reload", credentials: "omit", redirect: "error" })
    );
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("rookery-offline-") && name !== offlineCache) {
        await caches.delete(name);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  const opensInbox = request.mode === "navigate" && url.pathname === "/";
  if (!opensInbox && (url.search || !offlineAssets.includes(url.pathname))) return;

  // Only the public offline page and its assets are available without a connection.
  event.respondWith(fetch(request).catch(async () => {
    const fallback = opensInbox ? offlinePage : url.pathname;
    return await caches.match(fallback, { cacheName: offlineCache }) ?? Response.error();
  }));
});
