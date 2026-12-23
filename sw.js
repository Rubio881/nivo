// Only Nivo's static files belong in this cache. Account data stays in IndexedDB.
const scope = self.registration.scope;
const prefix = "nivo-pwa-" + encodeURIComponent(scope) + "-";
const cacheName = prefix + "60457c8b4d257abc";
const paths = [
  "./",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
];
const urls = paths.map((path) => new URL(path, scope).href);
const index = new URL("index.html", scope).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // A login redirect or an HTML error from a host must not become the offline app.
      const items = await Promise.all(
        urls.map(async (url, i) => {
          const response = await fetch(url, {
            cache: "reload",
            credentials: "same-origin",
            redirect: "error",
          });
          if (!response.ok || response.type !== "basic")
            throw Error("No app file");
          if (
            i === 0 &&
            !(await response.clone().text()).includes('<meta name="nivo-app"')
          )
            throw Error("Unexpected page");
          if (i === 1 && (await response.clone().json()).short_name !== "Nivo")
            throw Error("Unexpected manifest");
          if (
            i >= 2 &&
            !response.headers.get("content-type")?.startsWith("image/png")
          )
            throw Error("Unexpected icon");
          return response;
        }),
      );
      const cache = await caches.open(cacheName);
      await Promise.all(items.map((item, i) => cache.put(urls[i], item)));
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const oldLocal = scope === "http://127.0.0.1:4173/";
      await Promise.all(
        keys
          .filter(
            (k) =>
              (k.startsWith(prefix) && k !== cacheName) ||
              (oldLocal && /^nivo-v1-[0-9a-f]{16}$/.test(k)),
          )
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  url.search = "";
  url.hash = "";
  const canonical = url.href === index ? scope : url.href;
  if (!urls.includes(canonical)) return;
  event.respondWith(
    (async () => {
      try {
        const fresh = await fetch(event.request);
        if (fresh.status < 500) return fresh;
      } catch {}
      const cache = await caches.open(cacheName);
      return (
        (await cache.match(canonical, { ignoreVary: true })) || Response.error()
      );
    })(),
  );
});
self.addEventListener("message", (event) => {
  if (event.data !== "nivo-offline" || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const items = await Promise.all(
        urls.map((url) => cache.match(url, { ignoreVary: true })),
      );
      event.ports[0].postMessage(items.every(Boolean));
    })(),
  );
});
