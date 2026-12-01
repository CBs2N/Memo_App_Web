// Service Worker：网络优先（保证更新即时生效），离线时回退缓存
const CACHE = 'memo-cache-v5';   // v5：资源改成 ?v=版本号寻址，升一版把旧条目清掉

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // API / WebSocket 不走缓存
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api')) return;
  // 跨域（比如网盘的外链）别碰，交给浏览器自己处理
  if (url.origin !== self.location.origin) return;

  // 关键：cache:'no-cache' 强制向服务器做一次校验（带 ETag，通常只回 304），
  // 而不是直接用浏览器 HTTP 缓存。否则服务器发的 Cache-Control: max-age=60
  // 会让 js/css 有最多一分钟的滞后 —— 表现就是"发了新版本，页脚版本号还是旧的"。
  // 用 fetch(e.request, {cache}) 而不是 new Request(...)：后者会把原始请求的
  // 头部（Range、Accept 等）全部丢掉。
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        // 只缓存成功的同源响应，避免把 404/500 的响应体缓存下来
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
