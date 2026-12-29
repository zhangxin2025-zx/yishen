// 端到端冒烟：注册 → 示例衣橱 → 搭一套 → 存图鉴/穿 → 衣橱添加 → 设置 → 退出/登录 → B 账号隔离。
// 运行前要先起好 server.mjs，并设置 BASE_URL（默认 http://127.0.0.1:5173/）。
// 管理后台部分只有当前账号是管理员时才会执行：用 YISHEN_ADMIN_EMAIL 指定和 SMOKE_EMAIL 相同的邮箱后启动服务。
import fs from 'node:fs';
import { launchChrome, sleep, assert } from './cdp.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const OUT = process.env.SHOT_DIR || '/tmp/ys-smoke-v02';
fs.mkdirSync(OUT, { recursive: true });
const EMAIL = process.env.SMOKE_EMAIL || `ui-${Date.now()}@example.test`;
const PASS = process.env.SMOKE_PASS || 'ui-pass-12345';

const c = await launchChrome({ profile: '/tmp/ys-e2e-profile' });
const shot = async (name) => {
  const file = `${OUT}/${name}.png`;
  await c.screenshot(file);
  console.log('  📸', file);
};
const click = (sel) => c.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no element: ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
const text = () => c.evaluate('document.body.innerText');
const fillAuth = (email, pass, name, mode = 'login') => c.evaluate(`(() => {
  ${mode === 'register' ? `document.querySelector('[data-action="auth-mode"][data-mode="register"]').click();
  document.querySelector('#authName').value = ${JSON.stringify(name || '')};` : ''}
  document.querySelector('#authEmail').value = ${JSON.stringify(email)};
  document.querySelector('#authPassword').value = ${JSON.stringify(pass)};
  document.querySelector('#authForm').requestSubmit();
  return true;
})()`);
const setTemp14 = () => c.evaluate(`(() => { const s = document.querySelector('#tempSlider'); s.value = 14; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);

try {
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  assert((await text()).includes('创建账号'), 'auth page');
  await shot('01-auth-login');

  await click('[data-action="auth-mode"][data-mode="register"]');
  await c.waitFor('!!document.querySelector("#authName")');
  await shot('02-auth-register');
  await fillAuth(EMAIL, PASS, '张欣', 'register');
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  assert((await text()).includes('先把最常穿的'), 'new account starts empty');
  await shot('03-today-empty');

  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelector(".quick-stats") && document.querySelectorAll(".stat").length === 3', { timeout: 15000 });
  assert((await text()).includes('26'), 'sample count should show 26');
  await shot('04-today-26');

  await setTemp14();
  await c.waitFor('document.querySelector("#tempNum").textContent === "14"');
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen .result-h")');
  const names1 = await c.evaluate('[...document.querySelectorAll(".screen .look-name")].map(e => e.textContent)');
  assert(names1.length >= 3, 'outfit should have at least 3 items');
  await shot('05-result-14c');

  // 回归：结果页连点保存，只能存出 1 套图鉴。
  await c.evaluate(`(() => { const b = document.querySelector('[data-action="save-result"]'); b.click(); b.click(); b.click(); return true; })()`);
  await c.waitFor('document.body.innerText.includes("已在图鉴")');
  await c.evaluate(`(() => { const b = document.querySelector('[data-action="wear-result"]'); b.click(); b.click(); return true; })()`);
  await c.waitFor('!!document.querySelector(".worn-banner")', { timeout: 15000 });
  await shot('06-today-worn');

  await c.evaluate('location.hash = "#/looks"');
  await c.waitFor('document.querySelectorAll(".look-card").length === 1');
  await shot('07-looks');

  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26');
  await click('.item-card');
  await c.waitFor('!!document.querySelector("#itemName")');
  await click('[data-action="close-screen"]');
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26');
  await click('[data-action="add-item"]');
  await c.waitFor('!!document.querySelector("#itemName")');
  await c.evaluate(`(() => { document.querySelector('#itemName').value = '测试 黑色羽绒马甲'; document.querySelector('#itemName').dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await click('[data-action="pick-category"][data-value="outer"]');
  await click('[data-action="pick-color"][data-value="黑色"]');
  await click('[data-action="pick-warmth"][data-value="5"]');
  // 回归：网络慢时连点 3 次，只能保存 1 件（此前会生成 3 个不同 id 的重复单品）。
  await c.evaluate(`(() => { const b = document.querySelector('[data-action="save-edit"]'); b.click(); b.click(); b.click(); return true; })()`);
  await c.waitFor('document.querySelectorAll(".item-card").length === 27', { timeout: 15000 });
  const added = await c.evaluate('[...document.querySelectorAll(".item-card")].filter(e => e.innerText.includes("测试 黑色羽绒马甲")).length');
  assert(added === 1, 'rapid save clicks must add exactly one item');
  await shot('08-closet-after-add');

  await c.evaluate('location.hash = "#/me"');
  await c.waitFor('document.body.innerText.includes("只属于你的小衣橱")');
  await shot('09-me');

  await c.evaluate('location.hash = "#/settings"');
  await c.waitFor('document.body.innerText.includes("账号、安全与登录设备")');
  await c.waitFor('!!document.querySelector(".session-row") && !!document.querySelector(".audit-row")', { timeout: 15000 });
  await shot('10-settings');
  assert((await text()).includes('登录设备'), 'sessions section');
  assert((await text()).includes('安全日志'), 'audit section');

  await c.evaluate(`(() => { document.querySelector('#settingsName').value = '张欣'; document.querySelector('#settingsName').dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await click('[data-action="save-profile"]');
  await c.waitFor('document.querySelector("#settingsName").value === "张欣"', { timeout: 15000 });

  const smokeIsAdmin = await c.evaluate('fetch("/api/auth/me").then(r => r.json()).then(j => j.user.role === "admin")');
  if (smokeIsAdmin) {
    await c.evaluate('location.hash = "#/admin"');
    await c.waitFor('!!document.querySelector(".admin-stats")', { timeout: 15000 });
    assert((await text()).includes(EMAIL), 'admin overview lists user email');
    await shot('11-admin');
  } else {
    console.log('SMOKE: 当前账号是普通用户，跳过管理后台视图（用 YISHEN_ADMIN_EMAIL 指定 SMOKE_EMAIL 可覆盖）');
  }
  await c.evaluate('location.hash = "#/settings"');
  await c.waitFor(`!!document.querySelector('[data-action="logout"]')`);
  await click('[data-action="logout"]');
  await c.waitFor('!!document.querySelector("#authForm")');
  await shot('12-auth-after-logout');

  await fillAuth(EMAIL, PASS, '', 'login');
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('document.body.innerText.includes("27")', { timeout: 15000 });
  await shot('13-today-after-login');

  // 第二个浏览器 = 另一台设备，注册 B → 不能看到 A 的衣橱，也不能进管理后台
  const c2 = await launchChrome({ port: 9334, profile: '/tmp/ys-e2e-profile-b' });
  try {
    await c2.goto(BASE);
    await c2.waitFor('!!document.querySelector("#authForm")');
    await c2.evaluate(`(() => {
      document.querySelector('[data-action="auth-mode"][data-mode="register"]').click();
      document.querySelector('#authName').value = 'Beta';
      document.querySelector('#authEmail').value = ${JSON.stringify('beta-' + EMAIL)};
      document.querySelector('#authPassword').value = 'beta-pass-12345';
      document.querySelector('#authForm').requestSubmit();
      return true;
    })()`);
    await c2.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
    const bText = await c2.evaluate('document.body.innerText');
    assert(bText.includes('先把最常穿的'), 'B starts with an empty wardrobe');
    assert(!bText.includes('测试 黑色羽绒马甲'), 'B must not see A items');
    await c2.screenshot(`${OUT}/14-b-account-empty.png`);
    await c2.evaluate('location.hash = "#/admin"');
    await c2.waitFor('document.body.innerText.includes("没有权限")');
    await c2.screenshot(`${OUT}/15-b-admin-denied.png`);
    assert(c2.errors.length === 0, 'B no uncaught errors: ' + c2.errors.slice(0, 3));
  } finally {
    await c2.close();
  }

  console.log('\n✅ smoke passed');
  assert(c.errors.length === 0, 'no uncaught JS errors: ' + c.errors.slice(0, 3));
  console.log('js errors:', c.errors.length ? c.errors : '(none)');
} catch (err) {
  console.error('\n❌ smoke failed:', err);
  console.log('page text:', (await text()).slice(0, 1500));
  console.log('console logs:', c.logs.slice(-20));
  console.log('js errors:', c.errors);
  await shot('99-failure');
  process.exitCode = 1;
} finally {
  await c.close();
}
