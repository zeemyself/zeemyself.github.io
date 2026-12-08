const CACHE_PREFIX = "umamusume-tp-";
const CACHE_NAME = CACHE_PREFIX + "v2";

const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./config.js",
  "./app.js",
  "./favicon.svg",
  "./manifest.webmanifest",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Navigation requests: network-first with cached app shell fallback
  if (request.mode === "navigate") {
    let cacheWrite = Promise.resolve();
    const networkFetch = fetch(request).then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        cacheWrite = caches
          .open(CACHE_NAME)
          .then((cache) => cache.put("./index.html", copy))
          .catch(() => {});
      }
      return response;
    });

    event.waitUntil(networkFetch.then(() => cacheWrite).catch(() => {}));

    event.respondWith(
      networkFetch.catch(() =>
        caches
          .open(CACHE_NAME)
          .then((cache) => cache.match("./index.html").then((cached) => cached || cache.match("./")))
      )
    );
    return;
  }

  // Same-origin static assets
  if (url.origin === self.location.origin) {
    // Runtime config: network-first so CI secret/topic rotations apply immediately
    if (url.pathname.endsWith("/config.js")) {
      const cachePromise = caches.open(CACHE_NAME);
      let cacheWrite = Promise.resolve();
      const networkFetch = fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          cacheWrite = cachePromise
            .then((cache) => cache.put("./config.js", copy))
            .catch(() => {});
        }
        return response;
      });

      event.waitUntil(networkFetch.then(() => cacheWrite).catch(() => {}));

      event.respondWith(
        networkFetch.catch(() =>
          cachePromise.then((cache) =>
            cache.match("./config.js").then((cached) => cached || cache.match(request))
          )
        )
      );
      return;
    }

    // Other same-origin static assets: stale-while-revalidate
    const cachePromise = caches.open(CACHE_NAME);
    let cacheWrite = Promise.resolve();
    const networkFetch = fetch(request).then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        cacheWrite = cachePromise
          .then((cache) => cache.put(request, copy))
          .catch(() => {});
      }
      return response;
    });

    event.waitUntil(networkFetch.then(() => cacheWrite).catch(() => {}));

    event.respondWith(
      cachePromise
        .then((cache) => cache.match(request))
        .then((cached) => cached || networkFetch)
    );
    return;
  }

  // Cache Google Fonts stylesheets & font files for offline styling
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((response) => {
              if (response && (response.ok || response.type === "opaque")) {
                return cache
                  .put(request, response.clone())
                  .catch(() => {})
                  .then(() => response);
              }
              return response;
            })
            .catch(() => new Response("", { status: 504 }));
        })
      )
    );
  }
});
