// sw.js — minimal service worker: precache the app shell, serve it offline, never touch the API.
//
// Strategy:
//  - Precache the local shell on install (deterministic list).
//  - fetch(): bypass non-GET and /api/* entirely (so REST + the Live WebSocket always hit the
//    network and the key proxy keeps working). Same-origin shell + the @google/genai CDN are served
//    cache-first with runtime caching, so after one online visit the app loads offline too.
//  - Network is still required for inference (edits/voice) — only the navigation shell works offline.

const CACHE = "smv-shell-v18"; // bump to invalidate older shell caches when files/CDN change

const SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/manifest.webmanifest",
  "/js/state.js",
  "/js/logger.js",
  "/js/main.js",
  "/js/analytics.js",
  "/js/apiClient.js",
  "/js/actions/editImage.js",
  "/js/actions/setPhoto.js",
  "/js/actions/voiceSession.js",
  "/js/actions/history.js",
  "/js/actions/exportImage.js",
  "/js/actions/references.js",
  "/js/actions/select.js",
  "/js/actions/studio.js",
  "/js/cad/svgToDxf.js",
  "/js/cad/perception3d.js",
  "/js/cad/layerAlign.js",
  "/js/selectionOverlay.js",
  "/js/realMatches.js",
  "/js/audio/audioIO.js",
  "/js/audio/recorder-worklet.js",
  "/js/components/camera-capture.js",
  "/js/components/voice-indicator.js",
  "/js/components/edit-history.js",
  "/js/components/before-after.js",
  "/js/components/reference-tray.js",
  "/js/components/room-3d-viewer.js",
  "/js/db/idb.js",
  "/js/zoomPan.js",
  "/js/settings.js",
  "/js/export.js",
  "/js/studio.js",
  "/js/theme.js",
  "/js/toast.js",
  "/js/pwa.js",
  "/assets/sample-room.jpg",
  "/assets/icon-192.png",
  "/assets/icon-512.png",
];

// Hosts whose responses we runtime-cache (the ESM CDN for @google/genai).
const CDN_HOSTS = new Set(["esm.sh", "esm.run", "cdn.jsdelivr.net"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never intercept non-GET or the API (REST + WS upgrades) — they must reach the proxy/network.
  if (request.method !== "GET" || url.pathname.startsWith("/api/")) return;

  const sameOrigin = url.origin === location.origin;
  const isCdn = CDN_HOSTS.has(url.hostname);
  if (!sameOrigin && !isCdn) return; // other cross-origin: let the browser handle it

  // Network-first for same-origin app shell (HTML/JS/CSS/manifest) so online users always receive
  // fresh deploys immediately while offline visits fall back to the cached shell.
  const isAppShell = sameOrigin && (request.mode === "navigate" || !url.pathname.startsWith("/assets/"));
  if (isAppShell) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok && res.type === "basic") {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
          }
          return res;
        })
        .catch(() =>
          caches.match(request).then((cached) =>
            cached || (request.mode === "navigate" ? caches.match("/index.html") : Response.error())
          )
        )
    );
    return;
  }

  // Cache-first for static image assets and pinned CDN modules.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          if (res.ok && (res.type === "basic" || res.type === "cors")) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
          }
          return res;
        })
        .catch(() => Response.error());
    })
  );
});
