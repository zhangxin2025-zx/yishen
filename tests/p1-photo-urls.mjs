// E1 浏览器回归：原图从 /api/state 拆到独立鉴权地址；页面可用；导出备份会把照片重新打包成 data URI，
// 清空后再导入仍能恢复并由服务端重新存成 URL。自己起临时 server + Chrome，不消耗 AI。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-photo-urls-'));
const OUT = path.join(TMP, 'shots');
fs.mkdirSync(OUT, { recursive: true });

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite') };
for (const k of Object.keys(env)) if (k.startsWith('YISHEN_AI_')) delete env[k];
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
let c;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server did not start: ' + SERVER_OUT.slice(-400));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Photo URL'; document.querySelector('#authEmail').value='photo-url-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });

  const me = await c.evaluate('fetch("/api/auth/me").then(r => r.json())');
  const jpeg = await c.evaluate(`(() => { const cv=document.createElement('canvas'); cv.width=200; cv.height=200; const x=cv.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,200,200); x.fillStyle='#b24f2d'; x.fillRect(40,30,120,140); return cv.toDataURL('image/jpeg', 0.86); })()`);
  const thumb = await c.evaluate(`(() => { const cv=document.createElement('canvas'); cv.width=100; cv.height=100; const x=cv.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,100,100); x.fillStyle='#b24f2d'; x.fillRect(20,15,60,70); return cv.toDataURL('image/webp', 0.72); })()`);
  const created = await c.evaluate(`fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": ${JSON.stringify(me.csrfToken)} }, body: JSON.stringify({ item: { id: "it_photo_url_1", name: "原图地址测试上衣", category: "top", color: "白色", warmth: 3, occasions: ["日常"], note: "", photo: ${JSON.stringify(jpeg)}, thumb: ${JSON.stringify(thumb)} } }) }).then(async r => ({ status: r.status, body: await r.json() }))`);
  const storedUrl = created?.body?.item?.photo || '';
  const storedThumb = created?.body?.item?.thumb || '';
  ok('创建单品时 data URI 原图和缩略图都被服务端收进独立地址', created.status === 201 && /^\/api\/photos\/[a-f0-9]{64}$/.test(storedUrl) && /^\/api\/photos\/[a-f0-9]{64}$/.test(storedThumb) && storedThumb !== storedUrl && !JSON.stringify(created.body).includes('data:image'), JSON.stringify({ status: created.status, photo: storedUrl, thumb: storedThumb }));

  await c.evaluate('location.hash = "#/closet"');
  await c.evaluate('location.reload()');
  await c.waitFor('document.querySelectorAll(".item-card").length === 1', { timeout: 20000 });
  await c.waitFor('document.querySelector(".item-card img")?.naturalWidth > 0', { timeout: 15000 });
  const ui = await c.evaluate(`(() => { const img = document.querySelector('.item-card img'); return { src: img?.getAttribute('src'), naturalWidth: img?.naturalWidth || 0, bodyHasDataImage: document.body.innerHTML.includes('data:image') }; })()`);
  ok('衣橱列表用的是缩略图地址并正常显示，页面里没有 data:image', ui.src === storedThumb && ui.naturalWidth > 0 && !ui.bodyHasDataImage, JSON.stringify(ui));

  const rawState = await c.evaluate('fetch("/api/state").then(r => r.text())');
  ok('/api/state 只剩元数据和图片地址，不再含 base64 原图', !rawState.includes('data:image') && rawState.includes(storedUrl) && rawState.length < 6000, `bytes=${rawState.length}`);
  const asset = await c.evaluate(`fetch(${JSON.stringify(storedUrl)}).then(async r => ({ status: r.status, ct: r.headers.get('content-type'), cache: r.headers.get('cache-control'), nosniff: r.headers.get('x-content-type-options'), bytes: (await r.arrayBuffer()).byteLength }))`);
  ok('图片地址需要登录，返回正确类型、私有长缓存和 nosniff', asset.status === 200 && asset.ct === 'image/jpeg' && /private/.test(asset.cache || '') && /immutable/.test(asset.cache || '') && asset.nosniff === 'nosniff' && asset.bytes > 200, JSON.stringify(asset));
  const thumbAsset = await c.evaluate(`fetch(${JSON.stringify(storedThumb)}).then(async r => ({ status: r.status, ct: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength }))`);
  ok('缩略图走同一鉴权地址，类型为 WebP 且比原图小', thumbAsset.status === 200 && thumbAsset.ct === 'image/webp' && thumbAsset.bytes > 0 && thumbAsset.bytes < asset.bytes, JSON.stringify(thumbAsset));

  // 导出：在页面里捕获生成的 Blob，读回备份 JSON。
  await c.evaluate('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector("[data-action=export-data]")', { timeout: 10000 });
  await c.evaluate(`(() => {
    window.__ysExportBlob = null;
    window.__ysExportName = '';
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { window.__ysExportBlob = blob; return orig(blob); };
    HTMLAnchorElement.prototype.click = function () { window.__ysExportName = this.download; };
    return true;
  })()`);
  await c.evaluate(`document.querySelector('[data-action="export-data"]').click()`);
  await c.waitFor('!!window.__ysExportBlob', { timeout: 15000 });
  const exported = await c.evaluate(`(async () => ({ name: window.__ysExportName, text: await window.__ysExportBlob.text(), type: window.__ysExportBlob.type }))()`);
  let backup = null;
  try { backup = JSON.parse(exported.text); } catch {}
  const backupPhoto = backup?.items?.[0]?.photo || '';
  const backupThumb = backup?.items?.[0]?.thumb || '';
  ok('导出备份会把原图和缩略图都重新打包成 data URI', exported.name.startsWith('一身备份-') && exported.type === 'application/json' && backupPhoto.startsWith('data:image/jpeg;base64,') && backupThumb.startsWith('data:image/webp;base64,') && !exported.text.includes('/api/photos/'), JSON.stringify({ name: exported.name, bytes: exported.text.length, photo: backupPhoto.slice(0, 28), thumb: backupThumb.slice(0, 28) }));
  await c.screenshot(path.join(OUT, '01-export.png'));

  // 清空服务端数据后，通过页面导入刚才的备份文件，照片应恢复为 URL。
  const csrf = me.csrfToken;
  await c.evaluate(`fetch("/api/data/clear", { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": ${JSON.stringify(csrf)} }, body: "{}" }).then(r => r.json())`);
  const cleared = await c.evaluate('fetch("/api/state").then(r => r.json())');
  // 图片地址带 immutable 长缓存，这里绕过浏览器缓存，确认服务端真的释放了资源。
  const afterClearAsset = await c.evaluate(`fetch(${JSON.stringify(storedUrl)} + '?after-clear=1', { cache: 'no-store' }).then(r => r.status)`);
  const afterClearThumb = await c.evaluate(`fetch(${JSON.stringify(storedThumb)} + '?after-clear=1', { cache: 'no-store' }).then(r => r.status)`);
  ok('清空数据会同时释放独立原图和缩略图资源', cleared.items.length === 0 && afterClearAsset === 404 && afterClearThumb === 404, JSON.stringify({ items: cleared.items.length, oldAssetStatus: afterClearAsset, oldThumbStatus: afterClearThumb }));
  const backupFile = path.join(TMP, 'backup.json');
  fs.writeFileSync(backupFile, exported.text);
  await c.evaluate(`document.querySelector('[data-action="import-data"]').click()`);
  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#importFile' });
  if (!nodeId) throw new Error('missing #importFile');
  await c.send('DOM.setFileInputFiles', { nodeId, files: [backupFile] });
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 10000 });
  const modal = await c.evaluate(`({ title: document.querySelector('.modal h3')?.innerText || '', body: document.querySelector('.modal-body')?.innerText || '', confirm: document.querySelector('[data-action=modal-confirm]')?.innerText.trim() })`);
  ok('导入前说明会整体替换当前数据', modal.body.includes('整体替换') && modal.confirm === '替换数据', JSON.stringify(modal));
  await c.evaluate(`document.querySelector('[data-action="modal-confirm"]').click()`);
  await c.waitFor('!document.querySelector(".modal")', { timeout: 15000 });
  let restored = null;
  for (let i = 0; i < 60; i++) {
    restored = await c.evaluate('fetch("/api/state").then(r => r.json())');
    if (restored.items.length === 1 && !restored.items[0].aiPending) break;
    await sleep(250);
  }
  const restoredPhoto = restored?.items?.[0]?.photo || '';
  const restoredThumb = restored?.items?.[0]?.thumb || '';
  const restoredAsset = await c.evaluate(`fetch(${JSON.stringify(restoredPhoto)}).then(async r => ({ status: r.status, ct: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength }))`).catch(() => ({}));
  const restoredThumbAsset = await c.evaluate(`fetch(${JSON.stringify(restoredThumb)}).then(async r => ({ status: r.status, ct: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength }))`).catch(() => ({}));
  ok('导入含 data URI 的备份后服务端重新存成 URL，原图和缩略图都可读', restored.items.length === 1 && restored.items[0].name === '原图地址测试上衣' && /^\/api\/photos\/[a-f0-9]{64}$/.test(restoredPhoto) && /^\/api\/photos\/[a-f0-9]{64}$/.test(restoredThumb) && restoredThumb !== restoredPhoto && restoredAsset.status === 200 && restoredAsset.ct === 'image/jpeg' && restoredAsset.bytes > 200 && restoredThumbAsset.status === 200 && restoredThumbAsset.ct === 'image/webp', JSON.stringify({ photo: restoredPhoto, thumb: restoredThumb, asset: { status: restoredAsset.status, ct: restoredAsset.ct, bytes: restoredAsset.bytes }, thumbAsset: { status: restoredThumbAsset.status, ct: restoredThumbAsset.ct, bytes: restoredThumbAsset.bytes } }));

  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 1', { timeout: 15000 });
  await c.waitFor('document.querySelector(".item-card img")?.naturalWidth > 0', { timeout: 15000 });
  const restoredUi = await c.evaluate(`(() => { const img = document.querySelector('.item-card img'); return { src: img?.getAttribute('src'), w: img?.naturalWidth || 0 }; })()`);
  ok('导入后刷新衣橱仍通过缩略图地址显示', restoredUi.w > 0 && restoredUi.src === restoredThumb, JSON.stringify(restoredUi));
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('PHOTO URLS FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 900)); } catch {}
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (!process.exitCode) {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  } else {
    console.log('kept tmp dir:', TMP);
  }
  const passed = results.filter(Boolean).length;
  console.log(`\nPHOTO URLS RESULT ${passed}/${results.length}`);
}
