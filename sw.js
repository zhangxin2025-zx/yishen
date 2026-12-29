/* 一身 · 离线缓存（只在 HTTPS 或 localhost 下生效） */
// 改了缓存资源就换版本号；否则已安装的 PWA 还会拿旧的 app.js。
const CACHE = 'yishen-v0.13.0';
const CORE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './js/logic.js',
  './js/store.js',
  './js/icons.js',
  './js/avatar3d.js',
  './js/mannequin-art.js',
  './js/overlay-layout.js',
  './js/garments.js',
  './js/sample.js',
  './assets/mannequin-tee-trousers.webp',
  './assets/mannequin-tee.webp',
  './assets/mannequin-base.webp',
  './assets/models/xiaohe.webp',
  './assets/models/alan.webp',
  './assets/models/nannan.webp',
  './js/virtual-models.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 天气 API 等跨域请求交给浏览器
  const apiPath = new URL('./api/', self.registration.scope).pathname;
  if (url.pathname.startsWith(apiPath)) return; // 账号 / 衣橱数据永远走网络，不缓存

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  // 代码和样式优先走网络：上线新版本后不用等 SW 再次升级。
  // 离线时回退到缓存；图片 / 字体等静态资源仍缓存优先。
  const fresh = /\.(?:js|css|webmanifest)$/.test(url.pathname);
  const networkFirst = () =>
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error()));
  event.respondWith(
    fresh
      ? networkFirst()
      : caches.match(req).then((hit) => hit || networkFirst()),
  );
});
