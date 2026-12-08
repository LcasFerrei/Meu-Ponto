// Meu Banco de Horas — service worker mínimo para o app poder ser instalado.
// Rede primeiro: sempre carrega a versão mais nova; o cache só entra se estiver offline.
const CACHE = 'meu-ponto-v3';
const SHELL = ['/app', '/icons/icon-192.png?v=3', '/icons/icon-512.png?v=3'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // Supabase e IA: direto na rede

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (url.pathname === '/app' && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/app', copy));
          }
          return res;
        })
        .catch(() => caches.match(url.pathname === '/' ? '/' : '/app').then((r) => r || caches.match('/app')))
    );
  }
});
