const CACHE = 'paper-reader-v180';
const SHARE_CACHE = 'paper-share';
const SNAPSHOT_CACHE = 'paper-snapshots';
// Rutas relativas al propio service worker: la app funciona igual en la raíz
// de un dominio (Vercel) que en una subcarpeta (GitHub Pages: /pdf-reader/).
const CORE = ['./', 'index.html', 'reader-ui.css?v=32', 'reader-v3.css?v=11', 'reader-v6.css?v=37', 'reader-v7.css?v=24', 'app.js?v=163', 'desktop.js?v=2', 'code-editor.js?v=2', 'storage.js?v=2', 'sync.js?v=4', 'doc-format.js?v=1', 'doc-editor.js?v=2', 'pdf-to-doc-ui.js?v=1', 'pdf-to-doc.js?v=1', 'doc-editor.css?v=1', 'pdf-correct.js?v=1', 'pdf-correct-core.js?v=1', 'pdf-correct.css?v=1', 'editor/editor.js?v=1', 'editor/katex.css?v=1', 'editor/fonts/KaTeX_AMS-Regular.woff2', 'editor/fonts/KaTeX_Caligraphic-Bold.woff2', 'editor/fonts/KaTeX_Caligraphic-Regular.woff2', 'editor/fonts/KaTeX_Fraktur-Bold.woff2', 'editor/fonts/KaTeX_Fraktur-Regular.woff2', 'editor/fonts/KaTeX_Main-Bold.woff2', 'editor/fonts/KaTeX_Main-BoldItalic.woff2', 'editor/fonts/KaTeX_Main-Italic.woff2', 'editor/fonts/KaTeX_Main-Regular.woff2', 'editor/fonts/KaTeX_Math-BoldItalic.woff2', 'editor/fonts/KaTeX_Math-Italic.woff2', 'editor/fonts/KaTeX_SansSerif-Bold.woff2', 'editor/fonts/KaTeX_SansSerif-Italic.woff2', 'editor/fonts/KaTeX_SansSerif-Regular.woff2', 'editor/fonts/KaTeX_Script-Regular.woff2', 'editor/fonts/KaTeX_Size1-Regular.woff2', 'editor/fonts/KaTeX_Size2-Regular.woff2', 'editor/fonts/KaTeX_Size3-Regular.woff2', 'editor/fonts/KaTeX_Size4-Regular.woff2', 'editor/fonts/KaTeX_Typewriter-Regular.woff2', 'salas.js?v=2', 'references.js?v=5', 'epub.js?v=2', 'html-doc.js?v=6', 'pdf-engine.js?v=19', 'linze.js?v=12', 'linze-worker.js?v=3', 'xfa-layer.css?v=1', 'form-layer.css?v=1', 'ai-worker.js?v=1', 'manifest.json', 'favicon.svg', 'icon.svg', 'icon-192.png', 'icon-512.png'];
// Solo se descarga si se usa Linze. La clave incluye la versión del binario.
const LINZE = new URL('linze.wasm?v=10', self.location).href;
const INDEX = new URL('index.html', self.location).href;
const appUrl = (path) => new URL(path, self.registration.scope).href;
const PDFJS = ['https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs'];

// El precacheo es tolerante a fallos: si un recurso concreto no se puede
// guardar, la instalación no se aborta (antes un único 404 la tumbaba).
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all([...CORE, ...PDFJS].map(url => cache.add(url).catch(() => {})));
  })());
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Conservar también el WASM de una instalación anterior sin pedirlo a la red.
    const anterior = await caches.match(LINZE);
    if (anterior) {
      const motor = await caches.open(LINZE);
      if (!(await motor.match(LINZE))) await motor.put(LINZE, anterior).catch(() => {});
    }
    // Elimina cachés antiguas (incluida la del antiguo lince.wasm).
    for (const key of await caches.keys()) if (key !== LINZE && key !== CACHE && key !== SHARE_CACHE && key !== SNAPSHOT_CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  // Compartir con Paper Reader (share_target del manifest): los archivos se
  // guardan un momento en una caché propia y la app los recoge al abrirse.
  if (request.method === 'POST' && url.origin === self.location.origin && url.href.split('?')[0] === appUrl('share-target')) {
    event.respondWith((async () => {
      try {
        const form = await request.formData();
        const files = form.getAll('files').filter(file => file && typeof file !== 'string');
        const cache = await caches.open(SHARE_CACHE);
        // Compartir un enlace (p. ej. un artículo de arXiv desde el navegador):
        // la app lo descarga al abrirse.
        if (!files.length) {
          const link = [form.get('url'), form.get('text'), form.get('title')].map(value => String(value || '').match(/https?:\/\/\S+|\d{4}\.\d{4,5}/)?.[0]).find(Boolean);
          if (link) {
            await cache.put(appUrl(`__shared/${Date.now()}-url`), new Response('', { headers: { 'X-Shared-Url': encodeURIComponent(link) } }));
            return Response.redirect(appUrl('./?shared=1'), 303);
          }
        }
        await Promise.all(files.map((file, index) => cache.put(
          appUrl(`__shared/${Date.now()}-${index}`),
          new Response(file, { headers: { 'Content-Type': file.type || 'application/pdf', 'X-File-Name': encodeURIComponent(file.name || 'documento.pdf') } }),
        )));
        return Response.redirect(appUrl(`./?shared=${files.length}`), 303);
      } catch {
        return Response.redirect(appUrl('./?shared=0'), 303);
      }
    })());
    return;
  }
  if (request.method !== 'GET') return;
  // «Leer juntos» habla siempre con el servidor: nunca desde la caché.
  if (url.pathname.startsWith('/api/')) return;

  // Navegación: la app se abre al instante desde la copia guardada y la versión
  // nueva se descarga en segundo plano (se aplica en la siguiente apertura).
  // Antes se esperaba a la red en cada arranque: con mala cobertura, segundos.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = (await cache.match(INDEX)) || (await caches.match(request, { ignoreSearch: true }));
      const network = fetch(request).then(async (fresh) => {
        if (fresh && fresh.ok) await cache.put(INDEX, fresh.clone());
        return fresh;
      });
      if (cached) {
        event.waitUntil(network.catch(() => {}));
        return cached;
      }
      try {
        return await network;
      } catch {
        return Response.error();
      }
    })());
    return;
  }

  // Resto de recursos (scripts, estilos, fuentes de pdf.js, imágenes): caché
  // primero y, si no está, red. Nunca se devuelve el HTML como sustituto: un
  // módulo servido como text/html rompe la app con un error de tipo MIME.
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response && (response.ok || response.type === 'opaque')) {
        const cache = await caches.open(request.url === LINZE ? LINZE : CACHE);
        event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      }
      return response;
    } catch {
      return Response.error();
    }
  })());
});
