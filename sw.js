/* 一身 · 离线缓存（只在 HTTPS 或 localhost 下生效） */
// 改了缓存资源就换版本号；否则已安装的 PWA 还会拿旧的 app.js。
const CACHE = 'yishen-v0.15.0';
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

  // /reset 必须走网络，否则会被缓存里的旧 index.html 拦住。
  const resetPath = new URL('./reset', self.registration.scope).pathname;
  if (url.pathname === resetPath || url.pathname === resetPath + '/') return;

  if (req.mode === 'navigate') {
    // 页面导航也优先用本地缓存：隧道慢/断开时仍能立刻打开应用，
    // 数据由应用自己从 /api/state 用网络同步（离线时用上次本地数据）。
    // 新版本由 CACHE 版本号 + sw.js 更新触发；/reset 已单独排除。
    event.respondWith(
      caches.match('./index.html').then((hit) => {
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
            }
            return res;
          })
          .catch(() => hit || Response.error());
        return hit || network;
      }),
    );
    return;
  }

  // 静态资源一律缓存优先：新版靠 CACHE 版本号切换（发布时务必 bump CACHE）。
  // 这样手机每次重新打开只走必要的 API（账号/参数/衣橱数据），
  // 不再每次都穿过隧道重新下载 app.js、模块和样式；离线也仍然可用。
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
    caches.match(req).then((hit) => hit || networkFirst()),
  );
});
