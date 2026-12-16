/* Service worker mínimo.
   Serve só para o jogo poder ser instalado no ecrã inicial do telemóvel.
   NÃO guarda nada em cache de propósito: assim, quando atualizares o jogo no
   servidor, toda a gente recebe logo a versão nova (sem ficheiros velhos presos).
   Os ícones são a única exceção, porque nunca mudam. */
const ICONES = 'gringo-icones-1';

self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const ehIcone = /icon-|apple-touch-icon|manifest\.json$/.test(url.pathname);
  if (e.request.method !== 'GET' || !ehIcone) return; // tudo o resto vai à rede como sempre
  e.respondWith(
    caches.open(ICONES).then((c) => c.match(e.request).then((guardado) => {
      const rede = fetch(e.request).then((r) => {
        if (r.ok) c.put(e.request, r.clone());
        return r;
      }).catch(() => guardado);
      return guardado || rede;
    }))
  );
});
