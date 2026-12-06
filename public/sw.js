// Service worker simples: deixa o app abrir rápido e instalável.
// Os dados sempre vêm do servidor — nada fica só no celular.
// Funciona na raiz e no caminho /gestao-revenda (AlwaysData).
const CACHE = 'gestao-revenda-v2';
const SCOPE = self.registration.scope;
const CORE = ['', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'].map((p) => SCOPE + p);
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // API nunca vai para o cache: sempre busca o dado atualizado do servidor.
  if (url.pathname.includes('/api/')) return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(SCOPE + 'index.html')))
  );
});
