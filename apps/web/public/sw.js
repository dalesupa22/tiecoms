// Service worker mínimo: permite instalar la PWA y abrir la app sin red.
// Los datos nunca se cachean aquí: la API siempre valida acceso.
const SHELL = 'tiecoms-shell-v3';
// Lo compartido desde otras apps (Web Share Target con archivos) espera aquí hasta que la pantalla /share lo lee.
const SHARE = 'tiecoms-share';
const ROOT = new URL(self.registration.scope).pathname; // '/app/' en la web, '/' en apps
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll([ROOT]))); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== SHARE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.pathname === ROOT + 'share') { e.respondWith(receiveShare(e.request)); return; }
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(ROOT, copy)); return r; }).catch(() => caches.match(ROOT)));
    return;
  }
  if (url.pathname.startsWith(ROOT + 'assets/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); return r; })));
  }
});

/** Guarda texto y archivos compartidos y abre /share?shared=<id>. Solo vive en este dispositivo y se borra al leerlo. */
async function receiveShare(request) {
  const id = String(Date.now());
  try {
    const form = await request.formData();
    const cache = await caches.open(SHARE);
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0).slice(0, 10);
    const meta = { title: form.get('title') || '', text: form.get('text') || '', url: form.get('url') || '', files: [] };
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const key = `${ROOT}__share/${id}/${i}`;
      await cache.put(key, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || `archivo-${i + 1}`) } }));
      meta.files.push(key);
    }
    await cache.put(`${ROOT}__share/${id}/meta`, new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
  } catch (e) { /* si el navegador no entrega nada, /share muestra el estado vacío */ }
  return Response.redirect(`${ROOT}share?shared=${id}`, 303);
}

// ---------- Web Push (CH092) ----------
// El servidor manda {title, body, tag, path}: se muestra aunque la pestaña esté dormida o cerrada. Con la app de
// escritorio abierta o una pestaña de chaggu a la vista el servidor no lo manda (avisa el otro lado).
self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (err) { p = { title: 'chaggu', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(showPush(p));
});

/**
 * CH105: en macOS, Chrome reemplaza EN SILENCIO un aviso con la misma etiqueta que siga en el Centro de notificaciones
 * (`renotify` no sirve allí): con la etiqueta = chat, después del primer mensaje ya no salía ningún aviso. Se cierra el
 * aviso anterior de ese chat y el nuevo lleva una etiqueta propia, así macOS lo muestra.
 */
async function showPush(p) {
  const group = p.tag || '';
  if (group) {
    const old = await self.registration.getNotifications().catch(() => []);
    for (const n of old) if (n.tag === group || (n.data && n.data.group === group)) n.close();
  }
  await self.registration.showNotification(p.title || 'chaggu', {
    body: p.body || '', tag: group ? `${group}:${Date.now()}` : undefined, icon: ROOT + 'icon-192.png', badge: ROOT + 'icon-192.png',
    data: { path: p.path || '', group },
    // Llamada entrante (CH102): queda fija hasta que la atiendan o la cierren, y vibra como un teléfono.
    ...(p.call ? { requireInteraction: true, silent: false, vibrate: [500, 250, 500, 250, 500, 250, 500] } : {}),
  });
}

// Clic: si ya hay una pestaña de chaggu, la trae al frente y abre el chat allí; si no, abre una nueva.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const path = (e.notification.data && e.notification.data.path) || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const tab = list.find((c) => new URL(c.url).pathname.startsWith(ROOT));
    if (tab) return tab.focus().then((c) => { (c || tab).postMessage({ type: 'chaggu.open', path }); });
    return self.clients.openWindow(ROOT + path);
  }));
});
