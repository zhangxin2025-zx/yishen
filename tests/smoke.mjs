// 端到端冒烟：用无头 Chrome 走一遍「载入示例 → 今天穿什么 → 存图鉴 → 穿这套 → 衣橱 → 添加单品 → 我的」
// 运行：node tests/smoke.mjs   （需要本机有 Chrome，并且 server.mjs 已经起在 5173）
import fs from 'node:fs';
import { launchChrome, sleep, assert } from './cdp.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/';
const OUT = process.env.SHOT_DIR || '/tmp/ys-smoke';
fs.mkdirSync(OUT, { recursive: true });

const c = await launchChrome({ profile: '/tmp/ys-e2e-profile' });
const shot = async (name) => {
  const file = `${OUT}/${name}.png`;
  await c.screenshot(file);
  console.log('  📸', file);
};
const click = (selector) => c.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no element: ' + ${JSON.stringify(selector)}); el.click(); return true; })()`);
const text = () => c.evaluate('document.body.innerText');

try {
  await c.goto(BASE);
  assert((await text()).includes('先把最常穿的'), 'empty state should show starter card');
  assert((await c.evaluate('document.querySelectorAll(".tab").length')) === 4, '4 tabs');
  await shot('01-today-empty');

  // 载入示例
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelector(".quick-stats") && document.querySelectorAll(".stat").length === 3');
  assert((await text()).includes('26'), 'sample count should show 26');
  await shot('02-today-26-items');

  // 把温度调到 14℃
  await c.evaluate(`(() => { const s = document.querySelector('#tempSlider'); s.value = 14; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
  await c.waitFor('document.querySelector("#tempNum").textContent === "14"');

  // 搭一套
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen .result-h")');
  const names1 = await c.evaluate('[...document.querySelectorAll(".screen .look-name")].map(e => e.textContent)');
  assert(names1.length >= 3, 'outfit should have at least 3 items, got ' + names1.length);
  console.log('  搭配 1:', names1.join(' / '));
  assert((await text()).includes('14℃'), 'result should show 14℃');
  await shot('03-result-14c');

  // 换一套
  await click('[data-action="reroll"]');
  await sleep(300);
  const names2 = await c.evaluate('[...document.querySelectorAll(".screen .look-name")].map(e => e.textContent)');
  assert(JSON.stringify(names1) !== JSON.stringify(names2), 'reroll should change outfit');
  console.log('  换一套:', names2.join(' / '));

  // 逐件换：点第一件的「换」
  await click('.swap-dot');
  await c.waitFor('!!document.querySelector(".swap-list")');
  await shot('04-swap-list');
  const beforeSwap = await c.evaluate('document.querySelector(".swap-main b").textContent');
  await click('.swap-row');
  await c.waitFor('!!document.querySelector(".screen .result-h")');
  const afterNames = await c.evaluate('[...document.querySelectorAll(".screen .look-name")].map(e => e.textContent)');
  assert(afterNames.includes(beforeSwap), 'picked swap item should be in outfit');
  await shot('05-result-after-swap');

  // 存图鉴 → 今天穿这套
  await click('[data-action="save-result"]');
  await c.waitFor('document.body.innerText.includes("已在图鉴")');
  await shot('06-result-saved');
  await click('[data-action="wear-result"]');
  await c.waitFor('!!document.querySelector(".worn-banner")');
  await shot('07-today-worn');

  // 图鉴
  await c.evaluate('location.hash = "#/looks"');
  await c.waitFor('document.body.innerText.includes("穿搭图鉴") && document.querySelectorAll(".look-card").length >= 1');
  await shot('08-looks');
  await click('.look-card');
  await c.waitFor('!!document.querySelector(".screen")');
  await shot('09-look-detail');
  await click('[data-action="close-screen"]');
  await sleep(200);

  // 衣橱
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.body.innerText.includes("我的衣橱") && document.querySelectorAll(".item-card").length === 26');
  await shot('10-closet');
  await click('.item-card');
  await c.waitFor('!!document.querySelector("#itemName")');
  await shot('11-item-editor');
  await click('[data-action="close-screen"]');
  await sleep(200);

  // 搜索
  await c.evaluate(`(() => { const i = document.querySelector('#closet-search'); i.value = '毛衣'; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(200);
  const searchCount = await c.evaluate('document.querySelectorAll(".item-card").length');
  assert(searchCount >= 1 && searchCount < 26, 'search should filter, got ' + searchCount);
  await shot('12-closet-search');
  await c.evaluate(`(() => { const i = document.querySelector('#closet-search'); i.value = ''; i.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(200);
  assert((await c.evaluate('document.querySelectorAll(".item-card").length')) === 26, 'clearing search should restore 26 items');

  // 添加单品（不拍照，直接填）
  await click('[data-action="add-item"]');
  await c.waitFor('!!document.querySelector("#itemName")');
  await c.evaluate(`(() => { const n = document.querySelector('#itemName'); n.value = '测试 黑色羽绒马甲'; n.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await click('[data-action="pick-category"][data-value="outer"]');
  await click('[data-action="pick-color"][data-value="黑色"]');
  await click('[data-action="pick-warmth"][data-value="5"]');
  await shot('13-add-item-filled');
  await click('[data-action="save-edit"]');
  await c.waitFor('document.querySelectorAll(".item-card").length === 27');
  assert((await text()).includes('测试 黑色羽绒马甲'), 'new item should appear');
  await shot('14-closet-after-add');

  // 我的
  await c.evaluate('location.hash = "#/me"');
  await c.waitFor('document.body.innerText.includes("只给自己用的小衣橱")');
  await shot('15-me');

  console.log('\n✅ smoke passed');
  console.log('console logs:', c.logs.length ? c.logs : '(none)');
  console.log('js errors:', c.errors.length ? c.errors : '(none)');
  assert(c.errors.length === 0, 'no uncaught JS errors expected');
} catch (err) {
  console.error('\n❌ smoke failed:', err);
  console.log('page text:', (await text()).slice(0, 1000));
  console.log('console logs:', c.logs);
  console.log('js errors:', c.errors);
  await shot('99-failure');
  process.exitCode = 1;
} finally {
  await c.close();
}
