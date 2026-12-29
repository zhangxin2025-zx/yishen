// 清理旧版 Service Worker 与离线缓存，然后重新进入应用。
// 只清本站缓存，不动登录 Cookie；所以旧版本升级时无需重新登录。
(async () => {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
  } catch {}
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {}
  location.replace(new URL('/', location.href).href);
})();
