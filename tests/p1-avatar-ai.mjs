// v0.5 试衣间 AI 优先模式：有 AI 时默认展示“让真人模特真正穿上这套”，
// 人台叠穿降级为快速预览。使用假 AI 配置 + 临时库，不消耗真实额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-avatar-ai-'));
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
const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
  // 假 AI：只用于让界面进入“AI 可用”状态；本测试不点击生成，不会发出真实 AI 请求。
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image', YISHEN_AI_DAILY_LIMIT: '30',
};
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

let c;
let ready = false;
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
  await sleep(150);
}
if (!ready) {
  console.error(SERVER_OUT);
  CHILD.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
  throw new Error('avatar AI test server did not start');
}

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
let ev;
const click = (sel) => ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing '+${JSON.stringify(sel)}); el.click(); return true; })()`);
let tryonRequests = 0;

try {
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  await c.send('DOM.enable');
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*api/ai/tryon*', requestStage: 'Request' }] });
  c.on('Fetch.requestPaused', async ({ requestId }) => {
    try {
      tryonRequests += 1;
      // 本测试不应该走到这里；继续请求只会打到 mock.invalid，仍会失败。
      await c.send('Fetch.continueRequest', { requestId });
    } catch {}
  });
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await ev(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Avatar AI'; document.querySelector('#authEmail').value='avatar-ai-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 15000 });

  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-ai-hero")', { timeout: 12000 });
  const aiStatus = await ev('fetch("/api/ai/status").then(r => r.json())');
  ok('假 AI 可用（测试环境）', aiStatus.ready === true, JSON.stringify({ ready: aiStatus.ready }));
  const mode0 = await ev('({ active: document.querySelector(".avatar-mode-btn.is-active")?.innerText.trim(), heading: document.querySelector(".avatar-ai-hero h2")?.innerText.replace(/\\s+/g," "), hasCanvas: !!document.querySelector("#avatarCanvas"), ctaDisabled: document.querySelector("[data-action=open-tryon-avatar]")?.disabled, modelLoaded: document.querySelector(".avatar-ai-hero-model img")?.naturalWidth > 0 })');
  ok('有 AI 时默认进入 AI 上身，不再先展示人台贴图', mode0.active === 'AI 上身' && mode0.heading === '让真人模特 真正穿上这套' && mode0.hasCanvas === false && mode0.modelLoaded === true, JSON.stringify(mode0));
  ok('未选衣服时 CTA 禁用，不会空生成', mode0.ctaDisabled === true);
  await c.screenshot(path.join(OUT, '01-avatar-ai-empty.png'));

  // 点选第一件单品：AI 模式没有画布，选择状态需要由 hero 的清单和 CTA 更新。
  await click('.avatar-option');
  await c.waitFor('document.querySelectorAll(".avatar-ai-chip").length >= 1 && document.querySelector("[data-action=open-tryon-avatar]")?.disabled === false', { timeout: 8000 });
  const picked = await ev('({ chips: [...document.querySelectorAll(".avatar-ai-chip")].map(x => x.innerText.trim()), cta: document.querySelector("[data-action=open-tryon-avatar]")?.innerText.trim(), disabled: document.querySelector("[data-action=open-tryon-avatar]")?.disabled })');
  ok('点选单品后 hero 立即显示搭配清单并启用 AI 上身', picked.chips.length >= 1 && picked.cta.includes('生成 AI 上身图') && picked.disabled === false, JSON.stringify(picked));
  await c.screenshot(path.join(OUT, '02-avatar-ai-picked.png'));

  // 切到快速叠穿：人台画布出现，保留已选单品，并提供回到 AI 的按钮。
  await click('[data-action="avatar-mode"][data-mode="quick"]');
  await c.waitFor('!!document.querySelector("#avatarCanvas") && !!document.querySelector(".avatar-stage")', { timeout: 12000 });
  await c.waitFor('!!document.querySelector("[data-action=open-tryon-avatar]")', { timeout: 12000 });
  const quick = await ev('({ active: document.querySelector(".avatar-mode-btn.is-active")?.innerText.trim(), head: document.querySelector(".avatar-head-sub")?.innerText, cta: document.querySelector("#avatarAiRow [data-action=open-tryon-avatar]")?.innerText.trim(), subtitle: document.querySelector(".avatar-ai-note")?.innerText })');
  ok('“快速叠穿”保留人台预览并明确标注不是真穿', quick.active === '快速叠穿' && quick.head.includes('只是版型预览') && quick.cta.includes('生成 AI 上身图') && quick.subtitle.includes('才会用 AI 生成上身图'), JSON.stringify(quick));
  await c.waitFor('document.querySelector("#avatarCanvas")?.classList.contains("is-ready")', { timeout: 15000 });
  const base = await ev('({ kind: document.querySelector("#avatarCanvas")?.dataset.base || "", tee: document.querySelector("#avatarCanvas")?.parentElement?.dataset.baseTee || "", trousers: document.querySelector("#avatarCanvas")?.parentElement?.dataset.baseTrousers || "" })');
  ok('选上装后不再露出底模白 T 恤，切到无上衣+长裤底图', base.kind === 'base-trousers' && base.tee === '0' && base.trousers === '1', JSON.stringify(base));
  await c.screenshot(path.join(OUT, '03-avatar-quick.png'));

  // 切回 AI：仍保留已选单品。
  await click('[data-action="avatar-mode"][data-mode="ai"]');
  await c.waitFor('!!document.querySelector(".avatar-ai-hero") && document.querySelectorAll(".avatar-ai-chip").length >= 1', { timeout: 8000 });
  ok('从快速叠穿切回 AI 后，已选单品没有丢失', (await ev('document.querySelectorAll(".avatar-ai-chip").length')) === picked.chips.length);

  // 审计 U2：离开试衣间再回来，选好的单品不应被清空。
  await c.evaluate('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("#requirement")', { timeout: 8000 });
  await c.evaluate('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-ai-hero") || !!document.querySelector("#avatarCanvas")', { timeout: 12000 });
  const keptAfterRoute = await ev('document.querySelectorAll(".avatar-ai-chip").length');
  ok('离开试衣间再回来，已选单品仍在', keptAfterRoute === picked.chips.length, `kept=${keptAfterRoute}`);

  // 点击真人试衣 CTA：进入模特选择页，且带去的是刚选的这一件。
  await click('[data-action="open-tryon-avatar"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 8000 });
  const screen = await ev('({ items: [...document.querySelectorAll(".tryon-set .tryon-item b")].map(x => x.innerText.trim()), models: document.querySelectorAll(".tryon-model").length, run: document.querySelector("[data-action=tryon-run]")?.innerText.trim(), title: document.querySelector(".screen-title")?.innerText.trim(), own: document.querySelector(".tryon-model-own")?.innerText.trim(), identityNote: document.querySelector(".tryon-identity-note")?.innerText.trim() })');
  ok('进入 AI 上身页时带上了试衣间选中的单品', screen.items.length === picked.chips.length && screen.title === 'AI 上身' && screen.models >= 4 && /生成 AI 上身图/.test(screen.run || ''), JSON.stringify(screen));
  ok('“用我的照片”明确提示人物会重绘，不承诺保留原脸', (screen.own || '').includes('人物会重绘') && (screen.identityNote || '').includes('脸和细节可能和本人有差异'), JSON.stringify({ own: screen.own, identityNote: screen.identityNote }));
  await c.screenshot(path.join(OUT, '04-tryon-picker.png'));

  // 关闭返回仍停在 AI 模式。
  await click('[data-action="close-screen"]');
  await c.waitFor('!!document.querySelector(".avatar-ai-hero") && document.querySelector(".avatar-mode-btn.is-active")?.innerText.includes("AI 上身")', { timeout: 8000 });
  ok('关闭模特页回到试衣间，仍是 AI 上身模式', true);
  ok('整段流程没有误触发 AI 生成', tryonRequests === 0, `tryonRequests=${tryonRequests}`);
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nAVATAR AI RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('AVATAR AI FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1600));
  console.log('errors:', c?.errors || []);
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('shots:', OUT);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (process.exitCode) console.log('kept tmp dir:', TMP);
  else { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
}
