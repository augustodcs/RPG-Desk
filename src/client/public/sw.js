const STATIC_CACHE = 'rpgdesk-static-v2';
const HTML_CACHE = 'rpgdesk-html-v2';

const OFFLINE_FALLBACK_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RPG Desk — Aguardando Serviço Local</title>
  <style>
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #0e1016; color: #f1ede4; font-family: system-ui, sans-serif; padding: 24px; text-align: center; }
    .card { max-width: 420px; background: #151923; border: 1px solid #3b4763; border-radius: 16px; padding: 24px; }
    h1 { font-size: 1.15rem; margin: 0 0 8px; color: #f59e0b; }
    p { font-size: 0.875rem; color: #b8b2a6; line-height: 1.5; margin: 0 0 16px; }
    button { background: #f59e0b; color: #111318; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Serviço RPG Desk indisponível no momento</h1>
    <p>Inicie o RPG Desk pelo arquivo <strong>Iniciar RPG Desk.cmd</strong> (ou pelo ícone na Bandeja do Windows 11) e tente novamente.</p>
    <button type="button" onclick="location.reload()">Tentar Conectar Novamente</button>
  </div>
</body>
</html>`;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== STATIC_CACHE && k !== HTML_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  // 1. Navigation HTML: Always check network bypassing HTTP disk cache so updates appear immediately
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-store' })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(HTML_CACHE).then((cache) => cache.put('/', copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = (await caches.match(req)) || (await caches.match('/'));
          if (cached) return cached;
          return new Response(OFFLINE_FALLBACK_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        })
    );
    return;
  }

  // 2. Versioned Vite hashed assets (/assets/*) & fonts: CacheFirst for fast LAN Wi-Fi loads
  if (url.pathname.includes('/assets/') || url.pathname.endsWith('.woff2')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
  }
});
