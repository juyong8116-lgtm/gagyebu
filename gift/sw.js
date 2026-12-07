// 경조사비 앱: 인터넷이 안 되는 곳(식장·장례식장 지하 등)에서도 열리도록 화면 파일을 보관.
// 기록은 이 파일과 상관없이 기기(브라우저) 안에만 저장됩니다.
const CACHE = 'gift-app-v3';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './template.xlsx'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('gift-app-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// 새 버전이 있으면 받아 쓰고, 인터넷이 없거나 3초 안에 응답이 없으면 보관본으로 엽니다.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    net.catch(() => {});
    const timeout = new Promise(ok => setTimeout(ok, 3000));
    try {
      const res = await Promise.race([net, timeout]);
      if (res) return res;
    } catch (err) { /* 오프라인 */ }
    const hit = await cache.match(req, {ignoreSearch: true});
    return hit || net;
  })());
});
