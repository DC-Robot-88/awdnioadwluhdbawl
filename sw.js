/* Service worker: keeps the app working offline.
   Files are served from the cache at once and refreshed from the network in the
   background, so an uploaded update shows on the next launch.
   Raise VERSION when files are added or removed from FILES. */
"use strict";

const VERSION = "cpfx-v5";
// "./" and not "index.html": some hosts redirect /index.html to /,
// and Safari refuses a redirected response for a page load.
const FILES = [
  "./",
  "style.css",
  "i18n.js",
  "app.js",
  "manifest.webmanifest",
  "logo.png",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

/** Store a fresh copy; skip redirects and errors (e.g. a sign-in page). */
function refresh(cache, key, request) {
  return fetch(request, { cache: "no-cache" }).then((response) => {
    if (response.ok && !response.redirected && response.type === "basic") {
      cache.put(key, response.clone());
    }
    return response;
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  // Every page load is the app's one page.
  const key = request.mode === "navigate" ? new URL("./", self.registration.scope).href : request;

  // waitUntil and respondWith are both called now, while the event is dispatched:
  // Safari rejects a waitUntil call made later.
  const cache = caches.open(VERSION);
  const network = cache.then((c) => refresh(c, key, request.mode === "navigate" ? key : request));
  event.waitUntil(network.catch(() => {}));
  event.respondWith(
    cache
      .then((c) => c.match(key, { ignoreSearch: true }))
      .then((cached) => cached || network),
  );
});
