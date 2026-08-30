/* QuestLog service worker — offline caching */
const CACHE = "questlog-v22";
const SIGIL_NAMES = ["tower","flame","moon","star","tree","key","sword","crown","shield","sun","droplet"];
const SIGILS = [
  ...SIGIL_NAMES.map((s) => `icons/sigils/${s}.png`),
  ...SIGIL_NAMES.map((s) => `icons/sigils-oblivion/${s}.png`),
];
const ASSETS = [
  "index.html",
  "styles.css",
  "app.js",
  "manifest.webmanifest",
  "fonts/PressStart2P.woff2",
  "fonts/MedievalSharp.woff2",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  ...SIGILS,
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      // elk asset apart, zodat 1 ontbrekend bestand (bv. font) de rest niet breekt
      Promise.allSettled(ASSETS.map((url) => c.add(url)))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// De app zelf (pagina, css, js, manifest) halen we eerst van het net, zodat een
// nieuwe versie meteen zichtbaar is; lukt dat niet, dan de cache — offline werkt
// dus gewoon door. Fonts en iconen andersom: eerst de cache, want die veranderen
// bijna nooit en zijn zwaar.
const FRESH = ["index.html", "styles.css", "app.js", "manifest.webmanifest"];

function isAppFile(req) {
  if (req.mode === "navigate") return true;
  const path = new URL(req.url).pathname;
  return FRESH.some((f) => path.endsWith("/" + f));
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;

  if (isAppFile(e.request)) {
    e.respondWith(
      fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() =>
        // offline: de opgeslagen versie, en voor een paginabezoek index.html
        caches.match(e.request).then((c) => c || caches.match("index.html"))
      )
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((cached) => {
      return cached || fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      }).catch(() => cached);
    })
  );
});
