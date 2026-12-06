// Service worker simples: deixa o app abrir rápido e instalável.
// Os dados sempre vêm do servidor — nada fica só no celular.
// Funciona na raiz e no caminho /gestao-revenda (AlwaysData).
const CACHE = "cosmetiq-v5";
const SCOPE = self.registration.scope;
const CORE = [
  "",
  "index.html",
  "styles.css",
  "app.js",
  "manifest.webmanifest",
  "cosmetiq.svg",
  "icon-192.png",
  "icon-512.png",
  "fonts/dm-sans-latin.woff2",
  "fonts/dm-serif-display-latin.woff2",
].map((p) => SCOPE + p);
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(CORE))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) =>
        Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});
// Rede primeiro: sempre pega a versão nova do app; o cache só entra quando estiver sem internet.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  if (new URL(e.request.url).pathname.includes("/api/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches
          .match(e.request)
          .then((hit) => hit || caches.match(SCOPE + "index.html")),
      ),
  );
});
