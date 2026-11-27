/* QuestLog service worker — offline caching
   Verhoog CACHE bij elke wijziging aan fonts of iconen. Voor de app-bestanden
   zelf hoeft dat niet (die komen altijd eerst van het net), maar het kan geen
   kwaad: dan wordt ook de offline-kopie meteen ververst. */
const CACHE = "questlog-v25";
const ASSETS = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "manifest.webmanifest",
  "fonts/PressStart2P.woff2",
  "fonts/MedievalSharp.woff2",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      // elk bestand apart, zodat één ontbrekend bestand de rest niet breekt.
      // no-store, anders vult de browser de verse cache met oude bestanden
      // uit zijn eigen HTTP-cache.
      Promise.allSettled(ASSETS.map((url) =>
        fetch(new Request(url, { cache: "no-store" })).then((res) => { if (res.ok) return c.put(url, res); })
      ))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith("questlog-") && k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// De app zelf (pagina, css, js, manifest) halen we eerst van het net, zodat een
// nieuwe versie meteen zichtbaar is. Duurt dat langer dan een paar seconden
// (slecht bereik) of lukt het niet, dan de opgeslagen versie: de app start dus
// altijd snel en werkt offline gewoon door. Fonts en iconen andersom: eerst de
// cache, want die veranderen bijna nooit.
const FRESH = ["index.html", "styles.css", "app.js", "manifest.webmanifest"];
const NET_TIMEOUT = 3000;

function isAppFile(req) {
  if (req.mode === "navigate") return true;
  const path = new URL(req.url).pathname;
  return FRESH.some((f) => path.endsWith("/" + f));
}

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true })
    .then((c) => c || (req.mode === "navigate" ? caches.match("index.html") : undefined));
}

function networkFirst(req) {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = () => fromCache(req).then((c) => {
      if (settled) return;
      if (c) { settled = true; resolve(c); }
    });
    const timer = setTimeout(fallback, NET_TIMEOUT);
    // no-store: anders beantwoordt de browser deze fetch uit zijn eigen
    // HTTP-cache en zie je alsnog de vorige versie.
    fetch(new Request(req.url, { cache: "no-store", credentials: "same-origin" }))
      .then((res) => {
        clearTimeout(timer);
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        if (!settled) { settled = true; resolve(res); }
      })
      .catch(() => {
        clearTimeout(timer);
        fromCache(req).then((c) => {
          if (settled) return;
          settled = true;
          resolve(c || new Response("Offline", { status: 503, statusText: "Offline" }));
        });
      });
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  if (isAppFile(req)) { e.respondWith(networkFirst(req)); return; }

  e.respondWith(
    caches.match(req).then((cached) =>
      cached || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
    )
  );
});
