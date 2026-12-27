/* 一身 · 离线缓存（只在 HTTPS 或 localhost 下生效） */
// 改了缓存资源就换版本号；否则已安装的 PWA 还会拿旧的 app.js。
const CACHE = 'yishen-v0.6.0';
const CORE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './js/logic.js',
  './js/store.js',
  './js/icons.js',
  './js/avatar3d.js',
  './vendor/three.module.min.js',
  './js/humanforge.js',
  './vendor/human/body.glb.gz',
  './vendor/human/eyes/brownlight.webp',
  './vendor/human/manifest.json',
  './vendor/human/proxies/clothes-shoes05.glb.gz',
  './vendor/human/proxies/eyebrows-eyebrow001.glb.gz',
  './vendor/human/proxies/eyelashes-eyelashes01.glb.gz',
  './vendor/human/proxies/eyes-high-poly.glb.gz',
  './vendor/human/proxies/hair-cortu_straight_bangs.glb.gz',
  './vendor/human/proxies/hair-ponytail01.glb.gz',
  './vendor/human/proxies/teeth-teeth_base.glb.gz',
  './vendor/human/proxies/tongue-tongue01.glb.gz',
  './vendor/human/shapes.bin.gz',
  './vendor/human/skins/young_asian_female_1k.webp',
  './vendor/human/textures/clothes-shoes05.webp',
  './vendor/human/textures/eyebrows-eyebrow001.webp',
  './vendor/human/textures/eyelashes-eyelashes01.webp',
  './vendor/human/textures/eyes-high-poly.webp',
  './vendor/human/textures/hair-cortu_straight_bangs.webp',
  './vendor/human/textures/hair-ponytail01.webp',
  './vendor/human/textures/teeth-teeth_base.webp',
  './vendor/human/textures/tongue-tongue01.webp',
  './js/sample.js',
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

  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    }),
  );
});
