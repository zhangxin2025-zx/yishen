// v0.14 视觉/无障碍回归：对比度、44px 触控热区、衣橱 FAB 留白、重置页返回按钮、
// 320/390 试衣弹层模特区与衣物区布局、元信息字号。
// 自己起临时 server + 临时 SQLite + 临时 Chrome；假 AI 配置只让界面进入「AI 可用」状态，
// 不点击生成、不发出真实 AI 请求，不碰生产数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = '/private/tmp/ys-a11y-v14';
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) {
  if (/^(auth-reset-320|calendar-390|closet-fab-390|tryon-models-(320|390)|tryon-clothes-320|failure)\.png$/.test(f)) fs.rmSync(path.join(OUT, f), { force: true });
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-a11y-v14-'));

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
const EMAIL = `a11y-v14-${Date.now()}@example.test`;
const PASS = 'A11y-v14-pass-2026';
const TODAY = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();

const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
  // 假 AI：只用于让界面进入 AI 可用状态；本测试不点击生成，不会发出真实 AI 请求。
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image', YISHEN_AI_DAILY_LIMIT: '30',
  YISHEN_REG_LIMIT_PER_HOUR: '0',
};
for (const key of Object.keys(env)) if (key.startsWith('YISHEN_AI_') && !['YISHEN_AI_BASE_URL', 'YISHEN_AI_KEY', 'YISHEN_AI_VISION_MODEL', 'YISHEN_AI_IMAGE_MODEL', 'YISHEN_AI_DAILY_LIMIT'].includes(key)) delete env[key];

const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d; });
child.stderr.on('data', (d) => { serverOut += d; });

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
let c;
let ev;
let tryonRequests = 0;
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
const overflow = () => ev('document.documentElement.scrollWidth - window.innerWidth');
const setViewport = async (width, height = 720) => {
  await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await sleep(280);
};
const scrollBottom = async () => {
  await ev('window.scrollTo(0, document.documentElement.scrollHeight); true');
  await sleep(300);
};
const contrastOk = async (name, sel) => {
  const r = await ev(`window.__ysA11y.contrastOf(${JSON.stringify(sel)})`);
  const pass = !!r && r.contrast >= 4.5;
  ok(`对比度 ${name} >= 4.5`, pass, r ? `${r.contrast} (${r.fg} on ${r.bg})` : 'missing ' + sel);
  return pass;
};

const injectHelpers = () => ev(`(() => {
    const A = window.__ysA11y = {
      parse(c) {
        c = String(c || '').trim();
        if (c.startsWith('#')) {
          const h = c.slice(1);
          const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h.slice(0, 6);
          return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16), a: 1 };
        }
        const m = c.match(/rgba?\\(([^)]+)\\)/);
        if (!m) return null;
        const p = m[1].split(',').map((x) => parseFloat(x));
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      },
      lum(c) {
        const p = A.parse(c);
        const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(p.r) + 0.7152 * f(p.g) + 0.0722 * f(p.b);
      },
      blend(fg, bg) {
        const f = A.parse(fg), b = A.parse(bg);
        return 'rgb(' + Math.round(f.r * f.a + b.r * (1 - f.a)) + ',' + Math.round(f.g * f.a + b.g * (1 - f.a)) + ',' + Math.round(f.b * f.a + b.b * (1 - f.a)) + ')';
      },
      ratio(fg, bg) {
        let f = A.parse(fg), b = A.parse(bg);
        if (!f || !b) return 0;
        if (f.a < 1) f = A.parse(A.blend(fg, bg));
        const L1 = A.lum('rgb(' + f.r + ',' + f.g + ',' + f.b + ')');
        const L2 = A.lum('rgb(' + b.r + ',' + b.g + ',' + b.b + ')');
        return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      },
      probe(spec) {
        const host = document.createElement('div');
        host.setAttribute('data-a11y-probe', '1');
        host.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;pointer-events:none;';
        if (spec.bg && spec.bg !== 'auto') host.style.background = spec.bg;
        host.innerHTML = spec.html;
        document.body.appendChild(host);
        const el = host.querySelector(spec.sel);
        if (!el) { host.remove(); return null; }
        const cs = getComputedStyle(el);
        const bg = spec.bg === 'auto' ? cs.backgroundColor : spec.bg;
        const out = { color: cs.color, fontSize: parseFloat(cs.fontSize), bg, contrast: bg ? Math.round(A.ratio(cs.color, bg) * 100) / 100 : null };
        host.remove();
        return out;
      },
      contrastOf(sel) {
        const el = document.querySelector(sel);
        if (!el) return null;
        const fg = getComputedStyle(el).color;
        const layers = [];
        let n = el;
        while (n) {
          const p = A.parse(getComputedStyle(n).backgroundColor);
          if (p && p.a > 0) { layers.push(p); if (p.a >= 0.999) break; }
          n = n.parentElement;
        }
        let base = { r: 244, g: 238, b: 226 };
        for (let i = layers.length - 1; i >= 0; i--) {
          const l = layers[i];
          base = { r: l.r * l.a + base.r * (1 - l.a), g: l.g * l.a + base.g * (1 - l.a), b: l.b * l.a + base.b * (1 - l.a) };
        }
        const bg = 'rgb(' + Math.round(base.r) + ',' + Math.round(base.g) + ',' + Math.round(base.b) + ')';
        return { fg, bg, contrast: Math.round(A.ratio(fg, bg) * 100) / 100 };
      },
    };
    window.__ysTargets = (sel) => [...document.querySelectorAll(sel)].map((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, text: (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24), visible: r.width > 0 && r.height > 0 };
    });
    // 可见文字 < 11px 的扫描；图片上的角标/推荐标签/厚薄小字允许更小。
    window.__ysSmallText = () => {
      const allow = ['.avatar-ai-hero-model span', '.tryon-model-rec', '.warmth-option span', '.tab-badge', '.batch-index'];
      const bad = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el instanceof SVGElement) continue;
        if (el.closest('script, style, noscript')) continue;
        let text = '';
        for (const node of el.childNodes) if (node.nodeType === 3) text += node.textContent.trim() + ' ';
        text = text.trim();
        if (!text) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const fs = parseFloat(cs.fontSize);
        if (fs >= 11 - 0.01) continue;
        if (allow.some((sel) => el.matches(sel))) continue;
        bad.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 36), text: text.slice(0, 18), fs });
      }
      return bad;
    };
    return true;
  })()`);

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server not ready: ' + serverOut.slice(-400));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  await c.send('DOM.enable');
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*api/ai/tryon*', requestStage: 'Request' }] });
  c.on('Fetch.requestPaused', async ({ requestId }) => {
    try { tryonRequests += 1; await c.send('Fetch.continueRequest', { requestId }); } catch {}
  });
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 30000 });

  await injectHelpers();

  // --- 1) 配色变量基线：--muted / --accent / --accent-2 在所有浅底上 >= 4.5:1 ---
  const palette = await ev(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const pick = (n) => cs.getPropertyValue(n).trim();
    return { bg: pick('--bg'), paper: pick('--paper'), paper2: pick('--paper-2'), soft: pick('--accent-soft'), bg2: pick('--bg-2'), cover: '#ede6d9', muted: pick('--muted'), accent: pick('--accent'), accent2: pick('--accent-2'), ink: pick('--ink'), ink2: pick('--ink-2') };
  })()`);
  ok('色值 --muted / --accent / --accent-2 为 v0.14 取值', palette.muted === '#6b6051' && palette.accent === '#a34325' && palette.accent2 === '#963f22', JSON.stringify({ muted: palette.muted, accent: palette.accent, accent2: palette.accent2 }));
  const bgs = [['--bg', palette.bg], ['--paper', palette.paper], ['--paper-2', palette.paper2], ['--accent-soft', palette.soft], ['--bg-2', palette.bg2], ['#ede6d9', palette.cover]];
  for (const fgName of ['muted', 'accent', 'accent2', 'ink2']) {
    const vals = await ev(`(() => {
      const A = window.__ysA11y;
      const fg = ${JSON.stringify(palette[fgName])};
      return ${JSON.stringify(bgs)}.map(([n, bg]) => [n, Math.round(A.ratio(fg, bg) * 100) / 100]);
    })()`);
    const min = Math.min(...vals.map((v) => v[1]));
    ok(`--${fgName} 在 6 种浅底上 >= 4.5:1`, min >= 4.5, `${JSON.stringify(vals)} min=${min}`);
  }
  const whiteOnAccent = await ev(`Math.round(window.__ysA11y.ratio('#ffffff', ${JSON.stringify(palette.accent)}) * 100) / 100`);
  ok('白字在 --accent 上 >= 4.5:1', whiteOnAccent >= 4.5, String(whiteOnAccent));

  // --- 2) 关键选择器对比度 + 元信息字号（放置到真实 DOM 里的探针，不影响页面布局） ---
  const probes = [
    { name: 'item-meta / 页面底色', html: '<div class="item-meta">上装 · 黑色</div>', sel: '.item-meta', bg: '#f4eee2' },
    { name: 'kicker / 纸色', html: '<span class="kicker">MY WARDROBE</span>', sel: '.kicker', bg: '#fbf7ef' },
    { name: 'tiny-note / paper-2', html: '<p class="tiny-note">说明</p>', sel: '.tiny-note', bg: '#f6f0e4' },
    { name: 'chip / 纸色', html: '<button class="chip">通勤</button>', sel: '.chip', bg: '#fbf7ef' },
    { name: 'chip.is-active / 强调底', html: '<button class="chip is-active">通勤</button>', sel: '.chip.is-active', bg: 'auto' },
    { name: 'btn-primary / 强调底', html: '<button class="btn btn-primary">保存</button>', sel: '.btn-primary', bg: 'auto' },
    { name: 'link-btn / 纸色', html: '<button class="link-btn">忘记密码</button>', sel: '.link-btn', bg: '#fbf7ef' },
    { name: 'back-link / 纸色', html: '<button class="back-link">返回登录</button>', sel: '.back-link', bg: '#fbf7ef' },
    { name: 'form-error', html: '<p class="form-error">密码不对</p>', sel: '.form-error', bg: 'auto' },
    { name: 'cal-scene / paper-2', html: '<span class="cal-scene">日常</span>', sel: '.cal-scene', bg: '#f6f0e4' },
    { name: 'cal-kind.is-plan', html: '<span class="cal-kind is-plan">计划</span>', sel: '.cal-kind.is-plan', bg: 'auto' },
    { name: 'cal-kind.is-worn', html: '<span class="cal-kind is-worn">已穿</span>', sel: '.cal-kind.is-worn', bg: 'auto' },
    { name: 'cal-ai-tag', html: '<span class="cal-ai-tag">AI 上身</span>', sel: '.cal-ai-tag', bg: '#f1e6d8' },
    { name: 'cal-today-tag', html: '<span class="cal-today-tag">今天</span>', sel: '.cal-today-tag', bg: 'auto' },
    { name: 'tryon-model small / 纸色', html: '<div class="tryon-model"><small>清冷 · 利落</small></div>', sel: '.tryon-model small', bg: '#fbf7ef' },
    { name: 'tryon-model-rec', html: '<div class="tryon-model"><span class="tryon-model-rec">档案推荐</span></div>', sel: '.tryon-model-rec', bg: 'auto' },
    { name: 'tryon-privacy / 页面底色', html: '<p class="tryon-privacy">虚拟模特由 AI 生成</p>', sel: '.tryon-privacy', bg: '#f4eee2' },
    { name: 'recent-ai-meta / paper-2', html: '<span class="recent-ai-meta">今天 10:00</span>', sel: '.recent-ai-meta', bg: '#f6f0e4' },
    { name: 'worn-text b / 已穿底', html: '<div class="worn-text"><b>今天已穿</b></div>', sel: '.worn-text b', bg: '#eef1e6' },
    { name: 'life-tag', html: '<span class="life-tag">小签</span>', sel: '.life-tag', bg: 'auto' },
    { name: 'worn-check', html: '<span class="worn-check">✓</span>', sel: '.worn-check', bg: 'auto' },
    { name: 'mini-badge.is-warn', html: '<span class="mini-badge is-warn">已停用</span>', sel: '.mini-badge.is-warn', bg: 'auto' },
    { name: 'role-pill / accent-soft', html: '<span class="role-pill">普通用户</span>', sel: '.role-pill', bg: '#f2ddcf' },
    { name: 'soft-tag / paper-2', html: '<span class="soft-tag">可选</span>', sel: '.soft-tag', bg: '#f6f0e4' },
    { name: 'avatar-tab / 纸色', html: '<button class="avatar-tab">上装</button>', sel: '.avatar-tab', bg: '#fbf7ef' },
    { name: 'avatar-mode-btn / paper-2', html: '<button class="avatar-mode-btn">AI 上身</button>', sel: '.avatar-mode-btn', bg: '#f6f0e4' },
    { name: 'audit-meta / 纸色', html: '<span class="audit-meta">9月1日</span>', sel: '.audit-meta', bg: '#fbf7ef' },
    { name: 'swap-main small / 纸色', html: '<span class="swap-main"><small>黑色 · 厚</small></span>', sel: '.swap-main small', bg: '#fbf7ef' },
    { name: 'look-meta / 纸色', html: '<div class="look-meta">上装 · 黑色</div>', sel: '.look-meta', bg: '#fbf7ef' },
    { name: 'cal-shelf-card small / 纸色', html: '<div class="cal-shelf-card"><small>20℃ · 日常</small></div>', sel: '.cal-shelf-card small', bg: '#fbf7ef' },
    { name: 'body-card-row small / 纸色', html: '<div class="body-card-row"><small>168cm</small></div>', sel: '.body-card-row small', bg: '#fbf7ef' },
    { name: 'form-label em / 纸色', html: '<label class="form-label">昵称 <em>可选</em></label>', sel: '.form-label em', bg: '#fbf7ef' },
    { name: 'warmth-option span / 纸色', html: '<button class="warmth-option"><b>薄</b><span>初夏 / 20–28℃</span></button>', sel: '.warmth-option span', bg: '#fbf7ef' },
    { name: 'danger / 纸色', html: '<button class="link-btn center danger">删除</button>', sel: '.danger', bg: '#fbf7ef' },
    { name: 'avatar-ai-outfit-label / 纸色', html: '<span class="avatar-ai-outfit-label">这套要穿</span>', sel: '.avatar-ai-outfit-label', bg: '#fbf7ef' },
    { name: 'cal-shelf-name / 纸色', html: '<span class="cal-shelf-name">黑色大衣</span>', sel: '.cal-shelf-name', bg: '#fbf7ef' },
  ];
  const probeOut = await ev(`(() => {
    const specs = ${JSON.stringify(probes)};
    return specs.map((s) => { const r = window.__ysA11y.probe(s); return { name: s.name, ...(r || {}) }; });
  })()`);
  const probeMap = Object.fromEntries(probeOut.map((p) => [p.name, p]));
  for (const p of probeOut) ok(`对比度 ${p.name} >= 4.5`, !!p && p.contrast >= 4.5, p && p.contrast != null ? `${p.contrast} (${p.color} on ${p.bg})` : 'probe missing');
  const fontMins = [
    ['item-meta / 页面底色', 11], ['recent-ai-meta / paper-2', 11], ['cal-scene / paper-2', 11], ['tryon-model small / 纸色', 11],
    ['tryon-privacy / 页面底色', 11], ['look-meta / 纸色', 11], ['swap-main small / 纸色', 11], ['audit-meta / 纸色', 11],
    ['cal-kind.is-plan', 11], ['cal-ai-tag', 11], ['cal-shelf-card small / 纸色', 11], ['body-card-row small / 纸色', 11],
    ['form-label em / 纸色', 11], ['tiny-note / paper-2', 11], ['tryon-model-rec', 10.5], ['warmth-option span / 纸色', 10],
  ];
  for (const [name, min] of fontMins) {
    const p = probeMap[name];
    ok(`元信息字号 ${name} >= ${min}px`, !!p && p.fontSize >= min, p ? `${p.fontSize}px` : 'probe missing');
  }

  // --- 3) 登录/注册页触控热区；重置页 button.back-link 样式与高度 ---
  let t = await ev(`window.__ysTargets('.auth-tab')`);
  ok('390 登录/注册 tabs 热区 >= 44px', t.length === 2 && t.every((x) => x.h >= 44), JSON.stringify(t));
  t = await ev(`window.__ysTargets('.auth-forgot-row .link-btn')`);
  ok('390「忘记密码」文字链接热区 >= 44px', t.length === 1 && t[0].h >= 44, JSON.stringify(t));
  t = await ev(`window.__ysTargets('#authForm .btn-primary')`);
  ok('390 登录主按钮热区 >= 44px', t.length === 1 && t[0].h >= 44, JSON.stringify(t));
  ok('390 登录页无横向溢出', (await overflow()) <= 1);
  await contrastOk('登录/注册 tab', '.auth-tab:not(.is-active)');
  await contrastOk('忘记密码 link-btn', '.auth-forgot-row .link-btn');
  await contrastOk('登录提示 hint', '.auth-note');
  let small = await ev('window.__ysSmallText()');
  ok('390 登录页无 <11px 的正文元信息', small.length === 0, JSON.stringify(small.slice(0, 4)));

  await click('[data-action="auth-mode"][data-mode="reset"]');
  await c.waitFor('!!document.querySelector("button.back-link.auth-back")', { timeout: 8000 });
  const backStyle = await ev(`(() => {
    const el = document.querySelector('button.back-link.auth-back');
    const cs = getComputedStyle(el);
    const b = getComputedStyle(document.body);
    const r = el.getBoundingClientRect();
    return { tag: el.tagName, h: Math.round(r.height * 10) / 10, w: Math.round(r.width * 10) / 10, borderTop: cs.borderTopWidth, borderRight: cs.borderRightWidth, borderBottom: cs.borderBottomWidth, borderLeft: cs.borderLeftWidth, bg: cs.backgroundColor, bgImg: cs.backgroundImage, cursor: cs.cursor, fontFamily: cs.fontFamily, bodyFont: b.fontFamily, fontSize: cs.fontSize, padding: cs.padding, appearance: cs.appearance };
  })()`);
  ok('重置页「返回登录」是 button.back-link 且去掉浏览器默认外观',
    backStyle.tag === 'BUTTON' && ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'].every((k) => backStyle[k] === '0px') &&
    backStyle.bg === 'rgba(0, 0, 0, 0)' && backStyle.bgImg === 'none' && backStyle.cursor === 'pointer' &&
    backStyle.fontFamily === backStyle.bodyFont && backStyle.fontSize === '13px' && backStyle.padding === '12px 0px',
    JSON.stringify(backStyle));
  ok('重置页「返回登录」点击高度 >= 44px', backStyle.h >= 44, `${backStyle.w}x${backStyle.h}`);
  await contrastOk('重置页返回登录', '.auth-back');
  await contrastOk('重置页说明 hint', '.auth-note');
  await setViewport(320);
  ok('320 重置页无横向溢出', (await overflow()) <= 1);
  const back320 = await ev(`(() => { const el = document.querySelector('button.back-link.auth-back'); const r = el.getBoundingClientRect(); return { h: Math.round(r.height * 10) / 10, text: (el.innerText || '').trim() }; })()`);
  ok('320 重置页「返回登录」热区 >= 44px 且文字为返回登录', back320.h >= 44 && back320.text.includes('返回登录'), JSON.stringify(back320));
  await c.screenshot(path.join(OUT, 'auth-reset-320.png'));

  // --- 注册并载入示例（继续停留在 320px） ---
  await click('button.back-link.auth-back');
  await c.waitFor('!!document.querySelector(".auth-tab")', { timeout: 8000 });
  await click('[data-action="auth-mode"][data-mode="register"]');
  await c.waitFor('!!document.querySelector("#authName")', { timeout: 8000 });
  const regTabs = await ev(`window.__ysTargets('.auth-tab')`);
  ok('320 注册页 tabs 热区 >= 44px', regTabs.length === 2 && regTabs.every((x) => x.h >= 44), JSON.stringify(regTabs));
  await ev(`(() => { document.querySelector('#authName').value='无障碍十四'; document.querySelector('#authEmail').value=${JSON.stringify(EMAIL)}; document.querySelector('#authPassword').value=${JSON.stringify(PASS)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 25000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 12000 });
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26 || document.querySelectorAll(".stat").length >= 2', { timeout: 25000 });

  // --- 4) 衣橱：FAB 留白、分类 chip 热区、无横向溢出 ---
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 15000 });
  await setViewport(320);
  const chips320 = await ev(`window.__ysTargets('.cat-chips .chip')`);
  ok('320 衣橱分类 chip 热区 >= 44px', chips320.length >= 7 && chips320.every((x) => x.h >= 44), JSON.stringify(chips320));
  const pagePad = await ev(`(() => { const m = document.querySelector('main.page'); const cs = getComputedStyle(m); return { hasFabClass: m.classList.contains('has-fab'), paddingBottom: parseFloat(cs.paddingBottom), fab: (() => { const f = document.querySelector('.fab'); const r = f.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; })() }; })()`);
  ok('衣橱 main 底部留白 >= 150px（.has-fab 或 :has 兜底）', pagePad.paddingBottom >= 150, JSON.stringify(pagePad));
  ok('衣橱 FAB 高度 >= 44px', pagePad.fab.h >= 44, JSON.stringify(pagePad.fab));
  const fabAt = async (label) => {
    await scrollBottom();
    const m = await ev(`(() => {
      const cards = [...document.querySelectorAll('.item-card')];
      const last = cards[cards.length - 1];
      const meta = last.querySelector('.item-meta');
      const fab = document.querySelector('.fab');
      const tabbar = document.querySelector('.tabbar');
      const lr = last.getBoundingClientRect(), mr = meta.getBoundingClientRect(), fr = fab.getBoundingClientRect(), tr = tabbar.getBoundingClientRect();
      return { cards: cards.length, lastBottom: Math.round(lr.bottom * 10) / 10, metaBottom: Math.round(mr.bottom * 10) / 10, fabTop: Math.round(fr.top * 10) / 10, fabBottom: Math.round(fr.bottom * 10) / 10, tabbarTop: Math.round(tr.top * 10) / 10, innerHeight: window.innerHeight, lastText: last.innerText.replace(/\\s+/g, ' ').slice(0, 40) };
    })()`);
    ok(`${label} 滚到底：最后一件及元信息不被 FAB 覆盖`, m.cards === 26 && m.metaBottom <= m.fabTop - 4 && m.lastBottom <= m.fabTop - 4 && m.metaBottom < m.tabbarTop, JSON.stringify(m));
    return m;
  };
  // 等载入示例的 toast 消失，再做 FAB 留白测量与截图（toast 只是短暂提示，不属于页面布局）。
  await c.waitFor('!document.querySelector(".toast.show")', { timeout: 8000 });
  await fabAt('320');
  ok('320 衣橱无横向溢出', (await overflow()) <= 1);
  await setViewport(390);
  await fabAt('390');
  ok('390 衣橱无横向溢出', (await overflow()) <= 1);
  await c.screenshot(path.join(OUT, 'closet-fab-390.png'));
  await contrastOk('衣橱 item-meta', '.item-meta');
  await contrastOk('衣橱分类 chip', '.cat-chips .chip:not(.is-active)');
  await contrastOk('衣橱底部 tab', '.tab:not(.is-active)');
  small = await ev('window.__ysSmallText()');
  ok('390 衣橱页无 <11px 的正文元信息', small.length === 0, JSON.stringify(small.slice(0, 4)));

  // --- 5) 添加/编辑页：photo-remove 命中区 44px（视觉圆点仍 32px）、按钮热区、小屏不溢出 ---
  await setViewport(320);
  await ev('window.scrollTo(0, 0); true');
  await click('.item-card');
  await c.waitFor('!!document.querySelector("#itemName")', { timeout: 10000 });
  await c.waitFor('!!document.querySelector(".photo-remove")', { timeout: 10000 });
  const remove = await ev(`(() => { const el = document.querySelector('.photo-remove'); const r = el.getBoundingClientRect(); const b = getComputedStyle(el, '::before'); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, beforeW: b.width, beforeH: b.height, bg: getComputedStyle(el).backgroundColor }; })()`);
  ok('photo-remove 命中区 >= 44x44', remove.w >= 44 && remove.h >= 44, JSON.stringify(remove));
  ok('photo-remove 视觉圆点保持 32px（只扩大命中区）', remove.beforeW === '32px' && remove.beforeH === '32px' && remove.bg === 'rgba(0, 0, 0, 0)', JSON.stringify(remove));
  const editTargets = await ev(`({ icons: window.__ysTargets('.screen-top .icon-btn:not(.invisible)'), btns: window.__ysTargets('.edit-actions .btn'), chips: window.__ysTargets('.screen .chip') })`);
  ok('320 编辑页图标按钮 44x44', editTargets.icons.length >= 1 && editTargets.icons.every((x) => x.h >= 44 && x.w >= 44), JSON.stringify(editTargets.icons));
  ok('320 编辑页主按钮热区 >= 44px', editTargets.btns.length >= 1 && editTargets.btns.every((x) => x.h >= 44), JSON.stringify(editTargets.btns));
  ok('320 编辑页 chip 热区 >= 44px', editTargets.chips.length >= 1 && editTargets.chips.every((x) => x.h >= 44), JSON.stringify(editTargets.chips.slice(0, 3)));
  ok('320 编辑页无横向溢出', (await overflow()) <= 1);
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });

  // --- 6) 试衣间：tabs / 模式切换 / 重置整套 热区 ---
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-tabs")', { timeout: 12000 });
  await sleep(350);
  await setViewport(320);
  const av = await ev(`({ tabs: window.__ysTargets('.avatar-tab'), mode: window.__ysTargets('.avatar-mode-btn'), reset: window.__ysTargets('.avatar-reset-all'), overflow: document.documentElement.scrollWidth - window.innerWidth })`);
  ok('320 试衣分类 tabs 热区 >= 44x44', av.tabs.length === 6 && av.tabs.every((x) => x.h >= 44 && x.w >= 44), JSON.stringify(av.tabs));
  ok('320 试衣模式切换热区 >= 44px', av.mode.length === 2 && av.mode.every((x) => x.h >= 44), JSON.stringify(av.mode));
  ok('320「重置整套」热区 44x44', av.reset.length === 1 && av.reset[0].h >= 44 && av.reset[0].w >= 44, JSON.stringify(av.reset));
  ok('320 试衣页无横向溢出', av.overflow <= 1);
  await contrastOk('试衣页副标题', '.avatar-head-sub');
  await contrastOk('试衣分类 tab', '.avatar-tab:not(.is-active)');
  await contrastOk('试衣模式按钮', '.avatar-mode-btn:not(.is-active)');
  await contrastOk('试衣 AI 说明', '.avatar-ai-foot');
  small = await ev('window.__ysSmallText()');
  ok('320 试衣页无 <11px 的正文元信息（图片角标除外）', small.length === 0, JSON.stringify(small.slice(0, 4)));
  await setViewport(390);
  const av390 = await ev(`({ tabs: window.__ysTargets('.avatar-tab'), reset: window.__ysTargets('.avatar-reset-all'), overflow: document.documentElement.scrollWidth - window.innerWidth })`);
  ok('390 试衣分类 tabs 热区 >= 44x44', av390.tabs.length === 6 && av390.tabs.every((x) => x.h >= 44 && x.w >= 44), JSON.stringify(av390.tabs));
  ok('390 试衣页无横向溢出', av390.overflow <= 1);

  // --- 7) AI 上身弹层：<=420px 模特 2 列网格、衣物换行，320/390 不裁切、不横向溢出 ---
  // 选 4 个品类各一件，让试衣弹层的衣物横条有足够内容验证「换行而不是横向裁切」。
  await click('.avatar-option');
  for (const cat of ['bottom', 'outer', 'shoes']) {
    await click(`.avatar-tab[data-cat="${cat}"]`);
    await c.waitFor('!!document.querySelector("#avatarRail .avatar-option")', { timeout: 8000 });
    await click('#avatarRail .avatar-option');
    await sleep(150);
  }
  await c.waitFor('document.querySelectorAll(".avatar-ai-chip").length >= 4', { timeout: 8000 });
  await c.waitFor('!!document.querySelector(".avatar-ai-hero [data-action=open-tryon-avatar]:not([disabled])")', { timeout: 10000 });
  await click('.avatar-ai-hero [data-action="open-tryon-avatar"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 12000 });
  // 当前固定模特清单是 3 个虚拟模特 + 用我的照片 = 4 张卡；若以后新增模特，断言仍按实际渲染数量覆盖。
  await c.waitFor('!!document.querySelector(".tryon-model-grid") && document.querySelectorAll(".tryon-model").length >= 4', { timeout: 10000 });
  await sleep(250);

  const measureTryon = () => ev(`(() => {
    const screen = document.querySelector('.screen');
    const body = document.querySelector('.screen-body');
    const grid = document.querySelector('.tryon-model-grid');
    const set = document.querySelector('.tryon-set');
    const setItems = [...document.querySelectorAll('.tryon-set .tryon-item')].map((el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, text: (el.innerText || '').replace(/\\s+/g, ' ').slice(0, 16) }; });
    const models = [...document.querySelectorAll('.tryon-model')];
    const cs = getComputedStyle(grid);
    const cols = cs.gridTemplateColumns.trim().split(/\\s+/).filter(Boolean);
    const sr = screen.getBoundingClientRect(), br = body.getBoundingClientRect(), gr = grid.getBoundingClientRect();
    const rows = {};
    const rects = models.map((m) => {
      const r = m.getBoundingClientRect();
      const top = Math.round(r.top);
      rows[top] = (rows[top] || 0) + 1;
      return { top: Math.round(r.top * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10, text: (m.innerText || '').replace(/\\s+/g, ' ').slice(0, 24), scrollW: m.scrollWidth, clientW: m.clientWidth };
    });
    return {
      display: cs.display, cols, overflowX: cs.overflowX, gridScrollW: grid.scrollWidth, gridClientW: grid.clientWidth,
      gridLeft: Math.round(gr.left * 10) / 10, gridRight: Math.round(gr.right * 10) / 10,
      bodyLeft: Math.round(br.left * 10) / 10, bodyRight: Math.round(br.right * 10) / 10, innerW: window.innerWidth, innerH: window.innerHeight,
      setWrap: getComputedStyle(set).flexWrap, setOverflowX: getComputedStyle(set).overflowX, setScrollW: set.scrollWidth, setClientW: set.clientWidth, setItems,
      modelCount: models.length, rows, rects, screenScrollHeight: screen.scrollHeight, screenClientHeight: screen.clientHeight,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      ownText: (document.querySelector('.tryon-model-own')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 40),
    };
  })()`);
  const checkTryon = async (label) => {
    await ev('(() => { const s = document.querySelector(".screen"); s.scrollTop = 0; return true; })()');
    await sleep(220);
    const m = await measureTryon();
    const rowCounts = Object.values(m.rows);
    ok(`${label} 试衣弹层模特区为 2 列网格`, m.display === 'grid' && m.cols.length === 2 && m.overflowX === 'visible' && rowCounts.length >= 2 && rowCounts.every((n) => n <= 2), JSON.stringify({ display: m.display, cols: m.cols, overflowX: m.overflowX, rows: m.rows }));
    ok(`${label} 模特/衣物区不横向滚动、不被裁切`, m.gridScrollW <= m.gridClientW + 1 && m.gridLeft >= m.bodyLeft - 1 && m.gridRight <= m.bodyRight + 1 && m.setWrap === 'wrap' && m.setScrollW <= m.setClientW + 1 && m.docOverflow <= 1, JSON.stringify({ gridScrollW: m.gridScrollW, gridClientW: m.gridClientW, gridLeft: m.gridLeft, gridRight: m.gridRight, bodyLeft: m.bodyLeft, bodyRight: m.bodyRight, setWrap: m.setWrap, setScrollW: m.setScrollW, setClientW: m.setClientW, docOverflow: m.docOverflow }));
    const cardsOk = m.modelCount >= 4 && m.rects.every((r) => r.height >= 44 && r.left >= m.bodyLeft - 1 && r.right <= m.bodyRight + 1 && r.width >= 100 && r.scrollW <= r.clientW + 1);
    ok(`${label} 全部模特卡（含用我的照片）都在屏内且内容不溢出`, cardsOk && m.ownText.includes('用我的照片'), JSON.stringify({ count: m.modelCount, names: m.rects.map((r) => r.text), own: m.ownText, worst: m.rects.filter((r) => r.right > m.bodyRight + 1 || r.height < 44 || r.scrollW > r.clientW + 1).slice(0, 2) }));
    const setItemsOk = m.setItems.length >= 4 && m.setItems.every((r) => r.left >= m.bodyLeft - 1 && r.right <= m.bodyRight + 1);
    ok(`${label} 衣物横条（${m.setItems.length} 件）全部在屏内不裁切`, setItemsOk, JSON.stringify(m.setItems));
    if (label === '320') {
      const setRows = new Set(m.setItems.map((r) => Math.round(r.top))).size;
      ok('320 衣物横条改为换行显示（不靠横向滚动）', setRows >= 2 && m.setWrap === 'wrap', JSON.stringify({ rows: setRows, wrap: m.setWrap }));
    }
    // 先截一张弹层顶部，人工确认衣物横条换行。
    await ev('(() => { const s = document.querySelector(".screen"); s.scrollTop = 0; return true; })()');
    await sleep(240);
    if (label === '320') await c.screenshot(path.join(OUT, 'tryon-clothes-320.png'));
    // 滚到底：最后一张「用我的照片」必须能通过纵向滚动看到，不被弹层裁掉。
    await ev('(() => { const s = document.querySelector(".screen"); s.scrollTop = s.scrollHeight; return true; })()');
    await sleep(320);
    const reach = await ev(`(() => {
      const s = document.querySelector('.screen');
      const models = [...document.querySelectorAll('.tryon-model')];
      const last = models[models.length - 1];
      const r = last.getBoundingClientRect();
      return { scrollTop: Math.round(s.scrollTop), scrollHeight: s.scrollHeight, clientHeight: s.clientHeight, lastTop: Math.round(r.top * 10) / 10, lastBottom: Math.round(r.bottom * 10) / 10, lastLeft: Math.round(r.left * 10) / 10, lastRight: Math.round(r.right * 10) / 10, innerW: window.innerWidth, innerH: window.innerHeight };
    })()`);
    ok(`${label} 纵向滚到底可完整看到「用我的照片」卡片`, reach.lastTop >= 0 && reach.lastBottom <= reach.innerH + 1 && reach.lastLeft >= 0 && reach.lastRight <= reach.innerW + 1 && m.screenScrollHeight > m.screenClientHeight, JSON.stringify(reach));
    // 截到网格位置，供人工确认。
    await ev('(() => { const s = document.querySelector(".screen"); const g = document.querySelector(".tryon-model-grid"); const r = g.getBoundingClientRect(); s.scrollTop += r.top - 74; return true; })()');
    await sleep(280);
    await c.screenshot(path.join(OUT, `tryon-models-${label}.png`));
  };
  await setViewport(320);
  await sleep(300);
  await checkTryon('320');
  const tryonC = await ev(`({ model: window.__ysA11y.contrastOf('.tryon-model small'), own: window.__ysA11y.contrastOf('.tryon-model-own small'), privacy: window.__ysA11y.contrastOf('.tryon-privacy'), hint: window.__ysA11y.contrastOf('.screen-body > .hint') })`);
  for (const [k, v] of Object.entries(tryonC)) ok(`对比度 试衣弹层 ${k} >= 4.5`, v && v.contrast >= 4.5, v ? `${v.contrast} (${v.fg} on ${v.bg})` : 'missing');
  small = await ev('window.__ysSmallText()');
  ok('320 试衣弹层无 <11px 的正文元信息（图片角标/推荐标签除外）', small.length === 0, JSON.stringify(small.slice(0, 4)));
  await setViewport(390);
  await sleep(350);
  await checkTryon('390');
  const tryonScreenTargets = await ev(`({ icons: window.__ysTargets('.screen-top .icon-btn:not(.invisible)'), models: window.__ysTargets('.tryon-model') })`);
  ok('390 试衣弹层图标按钮 44x44、模特卡热区 >= 44px', tryonScreenTargets.icons.every((x) => x.h >= 44 && x.w >= 44) && tryonScreenTargets.models.every((x) => x.h >= 44), JSON.stringify({ icons: tryonScreenTargets.icons, modelHeights: tryonScreenTargets.models.map((x) => x.h) }));
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });

  // --- 8) 日历：.cal-actions .btn / 翻周按钮 热区与对比度 ---
  const me = await ev('fetch("/api/auth/me").then(r => r.json())');
  const csrf = me.csrfToken;
  const state = await ev('fetch("/api/state").then(r => r.json())');
  const top = state.items.find((i) => i.category === 'top');
  const bottom = state.items.find((i) => i.category === 'bottom');
  if (!top || !bottom) throw new Error('sample items missing top/bottom');
  const outfitId = 'a11y-v14-outfit';
  const api = (p, method = 'GET', body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ${JSON.stringify(csrf)} }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))`);
  const saved = await api('/api/outfits', 'POST', { outfit: { id: outfitId, itemIds: [top.id, bottom.id], temp: 20, scene: '日常', createdAt: Date.now() } });
  if (saved.status !== 201) throw new Error('outfit save failed: ' + JSON.stringify(saved));
  const planned = await api('/api/calendar', 'POST', { date: TODAY, outfitId });
  if (planned.status !== 200) throw new Error('calendar plan failed: ' + JSON.stringify(planned));
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await injectHelpers();
  await setViewport(320);
  await ev('location.hash = "#/calendar"');
  await c.waitFor('!!document.querySelector(".cal-actions .btn") && !!document.querySelector(".cal-scene")', { timeout: 15000 });
  const cal320 = await ev(`({ btns: window.__ysTargets('.cal-actions .btn'), week: window.__ysTargets('.cal-week-title'), icons: window.__ysTargets('.calendar-card .icon-btn'), overflow: document.documentElement.scrollWidth - window.innerWidth })`);
  ok('320 日历操作按钮热区 >= 44px', cal320.btns.length >= 2 && cal320.btns.every((x) => x.h >= 44), JSON.stringify(cal320.btns));
  ok('320 日历翻周/周标题热区 >= 44px', cal320.icons.length === 2 && cal320.icons.every((x) => x.h >= 44 && x.w >= 44) && cal320.week.length === 1 && cal320.week[0].h >= 44, JSON.stringify({ icons: cal320.icons, week: cal320.week }));
  ok('320 日历无横向溢出', cal320.overflow <= 1);
  await contrastOk('日历场景标签 cal-scene', '.cal-scene');
  await contrastOk('日历计划标签', '.cal-kind.is-plan');
  await contrastOk('日历轮廓按钮', '.cal-actions .btn-outline');
  await contrastOk('日历文字按钮', '.cal-actions .btn-ghost');
  await contrastOk('日历周标题小字', '.cal-week-title small');
  await contrastOk('日历图鉴卡小字', '.cal-shelf-card small');
  small = await ev('window.__ysSmallText()');
  ok('320 日历页无 <11px 的正文元信息', small.length === 0, JSON.stringify(small.slice(0, 4)));
  await setViewport(390);
  const cal390 = await ev(`({ btns: window.__ysTargets('.cal-actions .btn'), overflow: document.documentElement.scrollWidth - window.innerWidth })`);
  ok('390 日历操作按钮热区 >= 44px 且无横向溢出', cal390.btns.length >= 2 && cal390.btns.every((x) => x.h >= 44) && cal390.overflow <= 1, JSON.stringify(cal390.btns));
  await ev('(() => { const d = document.querySelector(".cal-day.is-today"); if (d) d.scrollIntoView({ block: "center" }); return true; })()');
  await sleep(300);
  await c.screenshot(path.join(OUT, 'calendar-390.png'));

  // --- 9) 今天页：已穿横幅对比度、温度步进按钮/场景 chip 热区 ---
  const wear = await api(`/api/outfits/${outfitId}/wear`, 'POST', { date: TODAY });
  if (wear.status !== 200) throw new Error('wear failed: ' + JSON.stringify(wear));
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await injectHelpers();
  await setViewport(320);
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector(".worn-banner")', { timeout: 15000 });
  const todayTargets = await ev(`({ rounds: window.__ysTargets('.round-btn'), chips: window.__ysTargets('.chip'), btns: window.__ysTargets('.btn'), mention: window.__ysTargets('[data-action=req-mention-open]'), overflow: document.documentElement.scrollWidth - window.innerWidth })`);
  ok('320 今天页温度步进按钮 44x44', todayTargets.rounds.length === 2 && todayTargets.rounds.every((x) => x.h >= 44 && x.w >= 44), JSON.stringify(todayTargets.rounds));
  ok('320 今天页场景 chip / 主按钮 / @ 选单品 热区 >= 44px', todayTargets.chips.length >= 1 && todayTargets.chips.every((x) => x.h >= 44) && todayTargets.btns.length >= 1 && todayTargets.btns.every((x) => x.h >= 44) && todayTargets.mention.length === 1 && todayTargets.mention[0].h >= 44, JSON.stringify({ chips: todayTargets.chips.slice(0, 4), btns: todayTargets.btns, mention: todayTargets.mention }));
  ok('320 今天页无横向溢出', todayTargets.overflow <= 1);
  await contrastOk('今天已穿标题', '.worn-text b');
  await contrastOk('今天已穿对勾', '.worn-check');
  await contrastOk('今天统计小字', '.stat span');
  await contrastOk('今天 hero 副标题', '.hero-sub');
  await contrastOk('今天温度刻度', '.temp-scale');
  small = await ev('window.__ysSmallText()');
  ok('320 今天页无 <11px 的正文元信息', small.length === 0, JSON.stringify(small.slice(0, 4)));

  ok('整段流程没有触发 AI 生成请求', tryonRequests === 0, `tryonRequests=${tryonRequests}`);
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));

  const failed = results.filter((x) => !x).length;
  console.log(`\nA11Y V14 RESULT ${results.length - failed}/${results.length}`);
  console.log('screenshots:', OUT);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('A11Y V14 FAILED', err?.stack || err);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1200));
  console.log('errors:', c?.errors || []);
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('screenshots:', OUT);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM');
  await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (process.exitCode) console.log('kept tmp dir:', TMP);
  else { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
}
