/* 一身 · 离线缓存（只在 HTTPS 或 localhost 下生效） */
// 页面 meta、SW 缓存名和 /api/health 共用 build.json 里的构建号；服务器启动时注入。
const CACHE = 'yishen-__YISHEN_BUILD__';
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
  './assets/mannequin-base-trousers.webp',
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

// 隧道/弱网下并发抓 24 个资源，任意一个被重置都会让整个安装失败，旧版就一直留着。
// 这里改成逐个抓取 + 自动重试；图片/图标允许缺失（用到时会按需再抓），
// 关键代码资源仍缺失时放弃这次安装，保留原来可用的旧版。
const OPTIONAL_ASSET = /^\.\/(?:assets|icons)\//;
async function fetchWithRetry(url, attempts = 5) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { cache: 'reload' });
      if (res && res.ok) return res;
      lastErr = new Error('HTTP ' + (res && res.status));
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 350 * (i + 1)));
  }
  throw lastErr || new Error('fetch failed');
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      // 小批量并发，兼顾安装速度和隧道稳定性；每个资源仍然各自重试。
      for (let i = 0; i < CORE.length; i += 8) {
        const batch = CORE.slice(i, i + 8);
        const failed = await Promise.all(batch.map(async (url) => {
          try {
            const res = await fetchWithRetry(url);
            await cache.put(url, res);
            return null;
          } catch (err) {
            return { url, err };
          }
        }));
        const critical = failed.find((x) => x && !OPTIONAL_ASSET.test(x.url));
        if (critical) {
          throw critical.err;
        }
      }
    } catch (err) {
      await caches.delete(CACHE);
      throw err;
    }
    await self.skipWaiting();
  })());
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
