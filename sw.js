/* localtime service worker - offline app shell cache.
 * Bump CACHE_VERSION whenever the shell files change so clients refresh. */
const CACHE_VERSION = "localtime-v15";

// Relative URLs so the app works from any sub-path on a static host.
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./tz-locale.js",
  "./cities.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png",
  "./favicon-32.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

// Cache-first for the app shell; network fallback keeps it fresh when online.
// Network-first for same-origin GETs: when online the freshest version always
// wins (so updates show on reload), and the cache is refreshed for offline use.
// Falls back to cache (then index.html for navigations) when the network fails.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === "navigate") return caches.match("./index.html");
          return undefined;
        })
      )
  );
});
