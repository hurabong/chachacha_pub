// 겉 페이지를 인터넷 없이도 열어 준다. 게임 파일과 버전 확인은 shell.js가 맡는다.
const CACHE = 'chachacha-shell';
const KEEP = [CACHE, 'chachacha-game'];
const FILES = ['./', 'shell.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
const WAIT_MS = 2500;
const urls = new Set(FILES.map((f) => new URL(f, registration.scope).href));

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // 같은 github.io 주소를 쓰는 다른 페이지의 보관함은 건드리지 않는다.
    for (const k of await caches.keys()) if (k.startsWith('chachacha-') && !KEEP.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const key = request.mode === 'navigate' ? registration.scope : request.url;
  if (!urls.has(key)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(key, { cache: 'no-cache' }).then(async (r) => {
      if (r.ok) await cache.put(key, r.clone());
      return r;
    });
    e.waitUntil(net.catch(() => {}));
    const late = new Promise((_, no) => setTimeout(no, WAIT_MS, new Error('느림')));
    try {
      const r = await Promise.race([net, late]);
      if (r.ok) return r;
    } catch { /* 아래에서 보관한 것을 쓴다 */ }
    return await cache.match(key) ?? net;
  })());
});
