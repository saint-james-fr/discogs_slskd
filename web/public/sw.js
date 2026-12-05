// The installable shell. The app is one HTML file plus hashed assets, so the cache is the shell and the assets it
// loaded; API calls, SSE and auth are never cached. Registration is skipped on plain-HTTP LAN origins by pwa.ts.
//
// Bump VERSION when the precache list or the fetch strategy changes.
const VERSION = "darksoulseek-v1";
const SHELL = [
  "/",
  "/index.html",
  "/offline.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

// Same-origin paths that must always go to the daemon: a cached 401 or a cached event stream is worse than offline.
const BYPASS = ["/api/", "/events", "/healthz", "/login", "/register", "/auth/status", "/logout"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (BYPASS.some((path) => url.pathname === path || url.pathname.startsWith(path))) {
    return;
  }

  // A navigation goes to the network first, so a new daemon build is picked up; the cached shell is the offline copy.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          void caches.open(VERSION).then((cache) => cache.put("/index.html", copy));
          return response;
        })
        .catch(() => caches.match("/index.html").then((cached) => cached ?? caches.match("/offline.html"))),
    );
    return;
  }

  // Hashed assets and icons are immutable; the first copy is kept.
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        }),
    ),
  );
});
