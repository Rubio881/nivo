// Only Nivo's static files belong in this cache. Account data stays in IndexedDB.
const scope = self.registration.scope;
const prefix = "nivo-pwa-" + encodeURIComponent(scope) + "-";
const cacheName = prefix + "0e96bc4a820e7a0e";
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
          if (i === 0) {
            const html = await response.clone().text();
            if (
              !html.includes('<meta name="nivo-app"') ||
              !html.trimEnd().endsWith("</html>")
            )
              throw Error("Unexpected page");
          }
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
// Use a complete current response if it arrives quickly. A stalled stream,
// captive portal or empty HTML response must not hide a working saved copy.
async function staticResponse(request, canonical) {
  const controller = new AbortController();
  const cached = caches
    .open(cacheName)
    .then((cache) => cache.match(canonical, { ignoreVary: true }))
    .catch(() => undefined);
  const online = (async () => {
    try {
      const response = await fetch(request, {
        signal: controller.signal,
        cache: "no-cache",
      });
      if (!response.ok || response.redirected) return;
      if (canonical === scope) {
        if (!response.headers.get("content-type")?.includes("text/html"))
          return;
        const html = await response.clone().text();
        if (
          !html.includes('<meta name="nivo-app"') ||
          !html.trimEnd().endsWith("</html>")
        )
          return;
      }
      return response;
    } catch {
      return undefined;
    }
  })();
  let soft, hard;
  const fallback = new Promise((resolve) => {
    soft = setTimeout(() => {
      cached.then((copy) => {
        if (copy) resolve({ copy });
      });
    }, 1600);
  });
  const deadline = new Promise((resolve) => {
    hard = setTimeout(() => resolve(undefined), 12000);
  });
  try {
    const response = await Promise.race([
      online.then((fresh) => fresh || cached),
      fallback,
      deadline,
    ]);
    if (response?.copy) {
      controller.abort();
      return response.copy;
    }
    if (response) return response;
    controller.abort();
    if (canonical !== scope) return Response.error();
    return new Response(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nivo</title><main style="font:17px system-ui;margin:12vh auto;max-width:28rem;padding:24px;color:#151936"><h1>Nivo</h1><p>Check your connection and try again.</p><p lang="fr">Vérifie ta connexion et réessaie.</p><a href="./">Try again · Réessayer</a></main>',
      {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      },
    );
  } finally {
    clearTimeout(soft);
    clearTimeout(hard);
  }
}
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  url.search = "";
  url.hash = "";
  const canonical = url.href === index ? scope : url.href;
  if (!urls.includes(canonical)) return;
  event.respondWith(staticResponse(event.request, canonical));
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
