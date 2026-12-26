// 一身 · 个人电子衣橱 PWA —— v0.1
// 纯前端、无构建步骤。数据存在这台设备的 IndexedDB 里。

import { openDb, getAll, putOne, delOne, clearOne, getMetaAll, setMeta } from './js/store.js';
import {
  CATS, CAT_LABEL, WARMTHS, WARMTH_LABEL, COLORS, SCENES, DEFAULT_TEMP,
  clamp, tempPlan, weatherLabel, recommend, outfitSignature, describeOutfit,
  LIFE_TIPS, tipForDay,
} from './js/logic.js';
import { makeSampleItems } from './js/sample.js';
import { icon } from './js/icons.js';

const app = document.getElementById('app');
const ROUTES = ['today', 'closet', 'looks', 'me'];

const state = {
  ready: false,
  route: 'today',
  items: [],
  outfits: [],
  meta: {},
  ui: {
    temp: DEFAULT_TEMP,
    scene: '日常',
    requirement: '',
    search: '',
    catFilter: 'all',
    tipOffset: 0,
    screen: null, // result | item | saved | swap
    result: null,
    edit: null,
    outfitView: null,
    swap: null,
    cityDraft: '',
    loadingWeather: false,
  },
};

/* ---------- 小工具 ---------- */

const pad2 = (n) => String(n).padStart(2, '0');
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dateLabel(d = new Date()) {
  return `${d.getMonth() + 1}月${d.getDate()}日 · 周${'日一二三四五六'[d.getDay()]}`;
}

function shortDate(ts) {
  const d = new Date(ts || Date.now());
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function nextCode() {
  return state.items.reduce((m, it) => Math.max(m, Number(it.code) || 0), 0) + 1;
}

function wearLog() {
  return Array.isArray(state.meta.wearLog) ? state.meta.wearLog : [];
}

function todayWorn() {
  return wearLog().find((x) => x.date === dateKey()) || null;
}

function itemsByIds(ids) {
  return (ids || []).map((id) => state.items.find((it) => it.id === id)).filter(Boolean);
}

function toast(message) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  requestAnimationFrame(() => el.classList.add('show'));
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove('show'), 2400);
}

function routeFromHash() {
  const h = (location.hash || '').replace(/^#\/?/, '') || 'today';
  return ROUTES.includes(h) ? h : 'today';
}

/* ---------- 页面渲染 ---------- */

function render(opts = {}) {
  if (!state.ready) return;
  const winY = window.scrollY;
  const oldScreen = document.querySelector('.screen');
  const oldScreenTop = oldScreen ? oldScreen.scrollTop : 0;

  document.documentElement.classList.toggle('locked', !!state.ui.screen);

  let html = '';
  if (state.route === 'today') html = renderToday();
  else if (state.route === 'closet') html = renderCloset();
  else if (state.route === 'looks') html = renderLooks();
  else html = renderMe();

  const screenHtml = state.ui.screen ? renderScreen() : '';
  app.innerHTML = `<main class="page">${html}</main>${state.ui.screen ? '' : renderTabbar()}${screenHtml}`;

  window.scrollTo(0, opts.resetScroll ? 0 : winY);
  const newScreen = document.querySelector('.screen');
  if (newScreen) newScreen.scrollTop = opts.newScreen ? 0 : oldScreenTop;
}

function renderTabbar() {
  const tabs = [
    ['today', '今天', 'sun'],
    ['closet', '衣橱', 'hanger'],
    ['looks', '图鉴', 'book'],
    ['me', '我的', 'user'],
  ];
  return `<nav class="tabbar" aria-label="主导航">${tabs
    .map(
      ([id, label, ic]) =>
        `<a href="#/${id}" class="tab ${state.route === id ? 'is-active' : ''}">${icon(ic, 22)}<span>${label}</span></a>`,
    )
    .join('')}</nav>`;
}

function renderScreen() {
  if (state.ui.screen === 'item') return renderEditor();
  if (state.ui.screen === 'result') return renderResult();
  if (state.ui.screen === 'saved') return renderSavedOutfit();
  if (state.ui.screen === 'swap') return renderSwap();
  return '';
}

/* ---------- 今天 ---------- */

function renderToday() {
  const hasItems = state.items.length > 0;
  const tip = tipForDay(state.ui.tipOffset);
  return `
    <header class="hero">
      <div class="hero-row">
        <span class="brand-mark"><span class="brand-glyph">${icon('hanger', 16)}</span>一身</span>
        <span class="hero-date">${dateLabel()}</span>
      </div>
      <h1>今天<br><em>穿什么</em><span class="q">？</span></h1>
      <p class="hero-sub">滑一下温度，剩下的交给我。</p>
    </header>
    ${todayWornBanner()}
    ${hasItems ? renderTempCard() : renderStarter()}
    ${hasItems ? renderPlanCard() : ''}
    ${hasItems ? renderQuickStats() : ''}
    ${renderLifeTip(tip)}
  `;
}

function todayWornBanner() {
  const w = todayWorn();
  if (!w) return '';
  const items = itemsByIds(w.itemIds);
  const outfit = w.outfitId ? state.outfits.find((o) => o.id === w.outfitId) : null;
  const names = items.length ? items.slice(0, 2).map((i) => i.name).join(' + ') + (items.length > 2 ? ` 等 ${items.length} 件` : '') : '一套搭配';
  const tag = outfit ? 'button' : 'div';
  return `<${tag} class="worn-banner" ${outfit ? `type="button" data-action="view-outfit" data-id="${esc(outfit.id)}"` : ''}>
    <span class="worn-check">${icon('check', 15)}</span>
    <span class="worn-text"><b>今天已穿</b>${esc(names)}</span>
    ${outfit ? `<span class="worn-arrow">${icon('chevron-right', 16)}</span>` : ''}
  </${tag}>`;
}

function renderTempCard() {
  const w = state.meta.weather;
  const chip = w
    ? `<button type="button" class="weather-chip" data-action="use-weather" title="点一下用天气的体感温度">${icon('cloud', 15)} ${esc(w.city)} ${Math.round(w.apparent)}℃ · ${weatherLabel(w.code)}</button>`
    : `<a class="weather-chip plain" href="#/me">去「我的」设城市 →</a>`;
  return `
    <section class="card temp-card">
      <div class="card-top">
        <span class="kicker">${icon('thermometer', 15)} 出门温度</span>
        ${chip}
      </div>
      <div class="temp-display"><span id="tempNum">${state.ui.temp}</span><span class="deg">℃</span></div>
      <div class="temp-row">
        <button type="button" class="round-btn" data-action="temp-step" data-step="-1" aria-label="降一度">${icon('minus', 20)}</button>
        <input id="tempSlider" class="temp-slider" type="range" min="-10" max="38" step="1" value="${state.ui.temp}" aria-label="今天的温度">
        <button type="button" class="round-btn" data-action="temp-step" data-step="1" aria-label="升一度">${icon('plus', 20)}</button>
      </div>
      <div class="temp-scale"><span>−10</span><span>0</span><span>10</span><span>20</span><span>30</span><span>38</span></div>
      <p class="hint" id="tempTip">${tempPlan(state.ui.temp).tip}</p>
    </section>`;
}

function renderStarter() {
  return `
    <section class="card starter">
      <p class="kicker">第一次用 · 3 步就好</p>
      <h2>先把最常穿的<br>20 件衣服录进来</h2>
      <ol class="starter-steps">
        <li><b>1</b><span>拍一张，或从相册选</span></li>
        <li><b>2</b><span>选类别、厚薄、场合</span></li>
        <li><b>3</b><span>回到这里，滑温度 → 搭一套</span></li>
      </ol>
      <a class="btn btn-primary btn-lg btn-block" href="#/closet">去衣橱，添加第一件</a>
      <button type="button" class="link-btn center" data-action="load-sample">没有照片？先载入 26 件示例试试</button>
    </section>`;
}

function renderPlanCard() {
  const choices = ['', ...SCENES];
  return `
    <section class="card plan-card">
      <div class="kicker">${icon('compass', 15)} 今天去哪 · 想怎么穿</div>
      <div class="chips scene-chips">
        ${choices
          .map(
            (s) =>
              `<button type="button" class="chip ${state.ui.scene === s ? 'is-active' : ''}" data-action="scene" data-scene="${s}">${s || '不限'}</button>`,
          )
          .join('')}
      </div>
      <textarea id="requirement" class="req-input" rows="2" maxlength="60" placeholder="想穿哪件？比如：12号；不要裙子">${esc(state.ui.requirement)}</textarea>
      <button type="button" class="btn btn-primary btn-lg btn-block" data-action="recommend">${icon('sparkle', 18)} 直接给我搭一套</button>
    </section>`;
}

function renderQuickStats() {
  const days = new Set(wearLog().map((x) => x.date)).size;
  return `
    <div class="quick-stats">
      <a href="#/closet" class="stat"><strong>${state.items.length}</strong><span>件单品</span></a>
      <a href="#/looks" class="stat"><strong>${state.outfits.length}</strong><span>套图鉴</span></a>
      <div class="stat"><strong>${days}</strong><span>天穿过</span></div>
    </div>`;
}

function renderLifeTip(tip) {
  return `
    <article class="life-tip">
      <div class="life-tip-top"><span class="kicker">今日生活小签</span><span class="life-tag">${esc(tip.tag)}</span></div>
      <h3>${esc(tip.title)}</h3>
      <p>${esc(tip.body)}</p>
      <div class="life-tip-foot"><span>${esc(tip.source)}</span><button type="button" class="link-btn" data-action="next-tip">换一条 ${icon('refresh', 13)}</button></div>
    </article>`;
}

/* ---------- 衣橱 ---------- */

function filteredClosetItems() {
  const q = state.ui.search.trim().toLowerCase();
  return state.items
    .filter((it) => {
      if (state.ui.catFilter !== 'all' && it.category !== state.ui.catFilter) return false;
      if (!q) return true;
      return `${it.name || ''} ${it.color || ''} ${CAT_LABEL[it.category] || ''}`.toLowerCase().includes(q);
    })
    .sort((a, b) => (Number(a.code) || 0) - (Number(b.code) || 0));
}

function renderCloset() {
  if (!state.items.length) {
    return `
      <header class="page-head">
        <p class="kicker">MY WARDROBE</p>
        <h1>我的衣橱</h1>
        <p class="page-sub">想到一件，加一件。</p>
      </header>
      <div class="empty">
        <div class="empty-icon">${icon('hanger', 40)}</div>
        <h3>衣橱还是空的</h3>
        <p>先把最常穿的 20 件录进来。<br>系统知道你有些什么，才搭得出来。</p>
        <button type="button" class="btn btn-primary btn-lg" data-action="add-item">${icon('plus', 18)} 添加第一件</button>
        <button type="button" class="link-btn center" data-action="load-sample">先载入示例衣橱试试</button>
      </div>`;
  }

  const counts = { all: state.items.length };
  for (const c of CATS) counts[c.id] = state.items.filter((i) => i.category === c.id).length;
  const chip = (id, label) =>
    `<button type="button" class="chip ${state.ui.catFilter === id ? 'is-active' : ''}" data-action="cat-filter" data-cat="${id}">${label} <span class="chip-count">${counts[id]}</span></button>`;

  return `
    <header class="page-head">
      <div class="page-head-top">
        <p class="kicker">MY WARDROBE</p>
        <button type="button" class="text-btn" data-action="add-item">${icon('plus', 17)} 添加</button>
      </div>
      <h1>我的衣橱</h1>
      <p class="page-sub">已录入 <b>${state.items.length}</b> 件，想到一件加一件。</p>
    </header>
    <div class="closet-tools">
      <div class="search-wrap">
        ${icon('search', 18)}
        <input id="closet-search" type="search" placeholder="搜名称或颜色，如「黑大衣」" value="${esc(state.ui.search)}" autocomplete="off">
      </div>
      <div class="chips cat-chips">
        ${chip('all', '全部')}
        ${CATS.map((c) => chip(c.id, c.label)).join('')}
      </div>
    </div>
    <div id="closetList">${renderClosetList()}</div>
    <button type="button" class="fab" data-action="add-item">${icon('plus', 20)}<span>添加单品</span></button>`;
}

function renderClosetList() {
  const list = filteredClosetItems();
  if (!list.length) {
    return `<div class="empty small"><p>没有找到符合条件的单品。</p><button type="button" class="link-btn" data-action="clear-search">清空搜索</button></div>`;
  }
  return `<div class="item-grid">${list
    .map(
      (it) => `<button type="button" class="item-card" data-action="open-item" data-id="${esc(it.id)}">
        <div class="item-photo">
          ${it.photo ? `<img src="${esc(it.photo)}" alt="" loading="lazy">` : `<span class="photo-fallback">${icon('shirt', 34)}</span>`}
          <span class="item-code">No.${it.code}</span>
        </div>
        <div class="item-name">${esc(it.name)}</div>
        <div class="item-meta">${CAT_LABEL[it.category] || '未分类'} · ${esc(it.color || '未设颜色')} · ${WARMTH_LABEL[it.warmth] || '未设厚薄'}</div>
      </button>`,
    )
    .join('')}</div>`;
}

/* ---------- 添加 / 编辑单品 ---------- */

function renderEditor() {
  const e = state.ui.edit;
  if (!e) return '';
  const chip = (value, label, field) =>
    `<button type="button" class="chip ${e[field] === value ? 'is-active' : ''}" data-action="pick-${field}" data-value="${esc(value)}">${label}</button>`;
  const warmth = WARMTHS.map(
    (w) => `<button type="button" class="warmth-option ${Number(e.warmth) === w.v ? 'is-active' : ''}" data-action="pick-warmth" data-value="${w.v}">
        <b>${w.label}</b><span>${w.hint}</span>
      </button>`,
  ).join('');
  const occ = SCENES.map(
    (s) => `<button type="button" class="chip ${(e.occasions || []).includes(s) ? 'is-active' : ''}" data-action="toggle-occ" data-value="${esc(s)}">${s}</button>`,
  ).join('');

  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="${e.id ? '编辑单品' : '添加单品'}">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">${e.id ? '编辑单品' : '添加单品'}</span>
        <span class="screen-code">${e.code ? `No.${e.code}` : ''}</span>
      </header>
      <div class="screen-body">
        <div class="photo-picker">
          ${e.photo
            ? `<div class="photo-preview"><img src="${esc(e.photo)}" alt="单品照片"><button type="button" class="photo-remove" data-action="remove-photo" aria-label="移除照片">${icon('x', 18)}</button></div>`
            : `<div class="photo-empty">${icon('camera', 30)}<span>拍一张，或者从相册选</span></div>`}
          <div class="photo-actions">
            <label class="btn btn-outline btn-sm">${icon('camera', 17)} 拍照<input id="photoCamera" type="file" accept="image/*" capture="environment" hidden></label>
            <label class="btn btn-outline btn-sm">${icon('image', 17)} 从相册选<input id="photoLibrary" type="file" accept="image/*" hidden></label>
          </div>
        </div>

        <label class="form-label" for="itemName">名称</label>
        <input id="itemName" class="text-input" maxlength="24" placeholder="比如：燕麦色圆领毛衣" value="${esc(e.name || '')}">

        <div class="form-block">
          <span class="form-label">类别</span>
          <div class="chips wrap">${CATS.map((c) => chip(c.id, c.label, 'category')).join('')}</div>
        </div>

        <div class="form-block">
          <span class="form-label">颜色</span>
          <div class="chips wrap">${COLORS.map((c) => chip(c, c, 'color')).join('')}</div>
        </div>

        <div class="form-block">
          <span class="form-label">厚薄 <em>不知道选哪个？想想它适合什么天气</em></span>
          <div class="warmth-grid">${warmth}</div>
        </div>

        <div class="form-block">
          <span class="form-label">适合的场合 <em>可多选</em></span>
          <div class="chips wrap">${occ}</div>
        </div>

        <label class="form-label" for="itemNote">备注 <em>可选</em></label>
        <input id="itemNote" class="text-input" maxlength="40" placeholder="比如：只能干洗 / 配腰带" value="${esc(e.note || '')}">

        <div class="edit-actions">
          ${e.id ? `<button type="button" class="btn btn-ghost danger" data-action="delete-edit">删除</button>` : ''}
          <button type="button" class="btn btn-primary btn-lg grow" data-action="save-edit">${e.id ? '保存修改' : '放进衣橱'}</button>
        </div>
      </div>
    </section>`;
}

/* ---------- 搭配结果 ---------- */

function titleForTemp(temp) {
  const band = tempPlan(temp).band;
  return { hot: '清凉的一套', warm: '轻快的一套', mild: '刚刚好的一套', cool: '有层次的一套', chilly: '保暖的一套', cold: '厚实的一套', freezing: '裹紧的一套' }[band] || '这一套';
}

function renderLookItem(it) {
  return `<div class="look-item">
    <div class="look-photo">
      ${it.photo ? `<img src="${esc(it.photo)}" alt="">` : `<span class="photo-fallback">${icon('shirt', 30)}</span>`}
      <button type="button" class="swap-dot" data-action="swap" data-id="${esc(it.id)}">${icon('swap', 13)} 换</button>
    </div>
    <div class="look-info">
      <div class="look-name">${esc(it.name)}</div>
      <div class="look-meta">${CAT_LABEL[it.category] || ''} · ${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''}</div>
    </div>
  </div>`;
}

function renderResult() {
  const r = state.ui.result;
  if (!r) return '';
  const items = itemsByIds(r.itemIds);
  const saved = !!r.savedId;
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="搭配结果">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">搭好了</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <div class="result-tags">
          <span class="pill accent">${icon('thermometer', 14)} ${r.temp}℃</span>
          ${r.scene ? `<span class="pill">${esc(r.scene)}</span>` : ''}
          <span class="pill">${esc(state.ui.requirement ? '按你的要求' : '千挑万选')}</span>
        </div>
        <h2 class="result-h">${titleForTemp(r.temp)}</h2>
        <p class="result-sub">${esc(r.explanation)}</p>
        ${r.requestNotes && r.requestNotes.length ? `<div class="req-notes">${r.requestNotes.map((n) => `<span class="note-chip">${esc(n)}</span>`).join('')}</div>` : ''}
        <div class="outfit-grid">${items.map(renderLookItem).join('')}</div>
        <div class="result-actions">
          <button type="button" class="btn btn-outline" data-action="reroll">${icon('refresh', 18)} 换一套</button>
          <button type="button" class="btn btn-outline ${saved ? 'is-done' : ''}" data-action="save-result">${icon(saved ? 'check' : 'book', 18)} ${saved ? '已在图鉴' : '存进图鉴'}</button>
        </div>
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="wear-result">${icon('check', 18)} 今天就穿这套</button>
        <p class="tiny-note center">不喜欢某一件？点图片上的「换」。</p>
      </div>
    </section>`;
}

function renderSavedOutfit() {
  const o = state.outfits.find((x) => x.id === state.ui.outfitView);
  if (!o) return '';
  const items = itemsByIds(o.itemIds);
  const worn = (o.wornDates || []).length;
  const isToday = wearLog().some((x) => x.date === dateKey() && x.outfitId === o.id);
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="图鉴里的这套搭配">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">图鉴里的一套</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <div class="result-tags">
          <span class="pill accent">${icon('thermometer', 14)} ${o.temp}℃</span>
          ${o.scene ? `<span class="pill">${esc(o.scene)}</span>` : ''}
          <span class="pill">穿过 ${worn} 次</span>
        </div>
        <h2 class="result-h">${titleForTemp(o.temp)}</h2>
        <p class="result-sub">${esc(describeOutfit(items, o.temp, o.scene || ''))}</p>
        <div class="outfit-grid">${items.map((it) => `<div class="look-item"><div class="look-photo">${it.photo ? `<img src="${esc(it.photo)}" alt="">` : `<span class="photo-fallback">${icon('shirt', 30)}</span>`}</div><div class="look-info"><div class="look-name">${esc(it.name)}</div><div class="look-meta">${CAT_LABEL[it.category] || ''} · ${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''}</div></div></div>`).join('')}</div>
        <p class="tiny-note center">${shortDate(o.createdAt)} 收藏 · 最近穿：${(o.wornDates || []).slice(-1)[0] || '还没穿过'}</p>
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="wear-outfit" data-id="${esc(o.id)}" ${isToday ? 'disabled' : ''}>${isToday ? '今天已经穿这套了' : '今天穿这套'}</button>
        <button type="button" class="link-btn center danger" data-action="delete-outfit" data-id="${esc(o.id)}">删除这套搭配</button>
      </div>
    </section>`;
}

function renderSwap() {
  const r = state.ui.result;
  if (!r) return '';
  const cur = itemsByIds(r.itemIds).find((x) => x.id === state.ui.swap);
  if (!cur) return '';
  const target = cur.category === 'outer' ? tempPlan(r.temp).outer : cur.category === 'shoes' ? Math.max(1, tempPlan(r.temp).core - 0.6) : tempPlan(r.temp).core;
  const cands = state.items
    .filter((it) => it.category === cur.category && it.id !== cur.id)
    .sort((a, b) => Math.abs((Number(a.warmth) || 3) - target) - Math.abs((Number(b.warmth) || 3) - target));
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="换一件">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="swap-back" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">换一件 · ${CAT_LABEL[cur.category] || ''}</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <p class="hint">现在穿的是「${esc(cur.name)}」。从同类别里换一件：</p>
        ${cands.length
          ? `<div class="swap-list">${cands
              .map(
                (it) => `<button type="button" class="swap-row" data-action="swap-pick" data-id="${esc(it.id)}">
                  <span class="swap-thumb">${it.photo ? `<img src="${esc(it.photo)}" alt="">` : icon('shirt', 24)}</span>
                  <span class="swap-main"><b>${esc(it.name)}</b><small>${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''} · ${esc((it.occasions || []).join(' / '))}</small></span>
                  <span class="swap-go">${icon('chevron-right', 18)}</span>
                </button>`,
              )
              .join('')}</div>`
          : `<div class="empty small"><p>这个类别还没有别的单品，去衣橱再加一件吧。</p></div>`}
      </div>
    </section>`;
}

/* ---------- 图鉴 ---------- */

function renderLooks() {
  return `
    <header class="page-head">
      <p class="kicker">OUTFIT BOOK</p>
      <h1>穿搭图鉴</h1>
      <p class="page-sub">穿过的、搭好的都放这里。共 <b>${state.outfits.length}</b> 套。</p>
    </header>
    ${state.outfits.length
      ? `<div class="looks-list">${[...state.outfits].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map(renderOutfitCard).join('')}</div>`
      : `<div class="empty"><div class="empty-icon">${icon('book', 40)}</div><h3>还没有收藏的搭配</h3><p>去「今天」搭一套，<br>喜欢就点「存进图鉴」。</p><a class="btn btn-primary" href="#/today">去搭一套</a></div>`}`;
}

function renderOutfitCard(o) {
  const items = itemsByIds(o.itemIds);
  const covers = items.slice(0, 4);
  return `<button type="button" class="look-card" data-action="view-outfit" data-id="${esc(o.id)}">
    <div class="look-cover c${Math.min(covers.length, 4)}">
      ${covers.map((it) => `<span class="cover-cell">${it.photo ? `<img src="${esc(it.photo)}" alt="" loading="lazy">` : icon('shirt', 24)}</span>`).join('')}
      ${items.length > 4 ? `<span class="cover-more">+${items.length - 4}</span>` : ''}
    </div>
    <div class="look-card-body">
      <div class="look-card-top"><span class="look-temp">${o.temp}℃</span>${o.scene ? `<span class="look-scene">${esc(o.scene)}</span>` : ''}<span class="look-date">${shortDate(o.createdAt)}</span></div>
      <div class="look-card-names">${esc(items.slice(0, 3).map((i) => i.name).join('、'))}${items.length > 3 ? '…' : ''}</div>
      <div class="look-card-foot">${items.length} 件 · 穿过 ${(o.wornDates || []).length} 次 <span class="look-arrow">${icon('chevron-right', 16)}</span></div>
    </div>
  </button>`;
}

/* ---------- 我的 ---------- */

function renderMe() {
  const w = state.meta.weather;
  const days = new Set(wearLog().map((x) => x.date)).size;
  return `
    <header class="page-head">
      <p class="kicker">JUST FOR ME</p>
      <h1>我的</h1>
      <p class="page-sub">只给自己用的小衣橱。</p>
    </header>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('cloud', 15)} 天气</span></div>
      <div class="inline-field">
        <input id="cityInput" class="text-input" placeholder="城市，比如：上海" value="${esc(state.ui.cityDraft)}" autocomplete="off">
        <button type="button" class="btn btn-primary btn-sm" data-action="fetch-weather" ${state.ui.loadingWeather ? 'disabled' : ''}>${state.ui.loadingWeather ? '获取中…' : '获取天气'}</button>
      </div>
      <p class="hint">${w
        ? `当前 ${esc(w.city)}：${Math.round(w.temp)}℃，体感 ${Math.round(w.apparent)}℃ · ${weatherLabel(w.code)} · ${timeAgo(w.fetchedAt)}更新`
        : '设置城市后，可以把今天的体感温度一键带进「今天穿什么」。'}</p>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">我的数据</span></div>
      <div class="me-stats">
        <div><strong>${state.items.length}</strong><span>件单品</span></div>
        <div><strong>${state.outfits.length}</strong><span>套图鉴</span></div>
        <div><strong>${days}</strong><span>天穿过</span></div>
      </div>
      <div class="me-actions">
        <button type="button" class="menu-row" data-action="export-data">${icon('download', 18)}<span>导出备份</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row" data-action="import-data">${icon('upload', 18)}<span>导入备份</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row" data-action="load-sample">${icon('sparkle', 18)}<span>加入示例衣橱</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row danger" data-action="clear-data">${icon('trash', 18)}<span>清空所有数据</span>${icon('chevron-right', 16)}</button>
      </div>
      <input id="importFile" type="file" accept=".json,application/json" hidden>
    </section>

    <section class="card me-card about">
      <p class="about-title">一身 <span>v0.1</span></p>
      <p class="hint">现在这版是本地规则搭配：按温度、厚薄、场合，从你的衣橱里挑一套。还没接大模型，所以录入要手动选一下类别。<br><br>照片和数据只在这台手机的这个浏览器里。换浏览器、清缓存可能会丢，记得偶尔「导出备份」。</p>
      <p class="tiny-note">下一步：今天吃什么 · 今晚怎么睡 · 生活小百科</p>
    </section>

    <p class="page-foot">衣服是穿给自己的。</p>`;
}

/* ---------- 事件 ---------- */

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'swap-back' || action === 'close-screen') e.preventDefault();
  Promise.resolve(handleAction(action, el)).catch((err) => {
    console.error(err);
    toast('出了点小问题，再试一次？');
  });
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'tempSlider') {
    state.ui.temp = clamp(Number(t.value), -10, 38);
    updateTempDisplay();
  } else if (t.id === 'requirement') {
    state.ui.requirement = t.value;
  } else if (t.id === 'closet-search') {
    state.ui.search = t.value;
    const list = document.getElementById('closetList');
    if (list) list.innerHTML = renderClosetList();
  } else if (t.id === 'cityInput') {
    state.ui.cityDraft = t.value;
  } else if (t.id === 'itemName' && state.ui.edit) {
    state.ui.edit.name = t.value;
  } else if (t.id === 'itemNote' && state.ui.edit) {
    state.ui.edit.note = t.value;
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'tempSlider') {
    void setMeta('lastTemp', state.ui.temp);
  } else if (t.id === 'photoCamera' || t.id === 'photoLibrary') {
    const file = t.files && t.files[0];
    t.value = '';
    if (file) handlePhotoFile(file).catch((err) => { console.error(err); toast('这张图片读不出来，换一张试试'); });
  } else if (t.id === 'importFile') {
    const file = t.files && t.files[0];
    t.value = '';
    if (file) importBackupFile(file).catch((err) => { console.error(err); toast('这个文件看起来不是一份有效的备份'); });
  }
});

window.addEventListener('hashchange', () => {
  state.route = routeFromHash();
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  render({ resetScroll: true });
});

async function handleAction(action, el) {
  switch (action) {
    case 'scene':
      state.ui.scene = el.dataset.scene || '';
      void setMeta('lastScene', state.ui.scene);
      render();
      break;
    case 'temp-step':
      state.ui.temp = clamp(state.ui.temp + Number(el.dataset.step || 0), -10, 38);
      updateTempDisplay();
      void setMeta('lastTemp', state.ui.temp);
      break;
    case 'use-weather': {
      const w = state.meta.weather;
      if (!w) break;
      state.ui.temp = Math.round(w.apparent);
      updateTempDisplay();
      void setMeta('lastTemp', state.ui.temp);
      toast(`已用 ${w.city} 的体感 ${state.ui.temp}℃`);
      break;
    }
    case 'recommend':
      onRecommend();
      break;
    case 'next-tip':
      state.ui.tipOffset = (state.ui.tipOffset + 1) % LIFE_TIPS.length;
      void setMeta('tipOffset', state.ui.tipOffset);
      render();
      break;
    case 'load-sample':
      await addSample();
      break;
    case 'add-item':
      openEditor(null);
      break;
    case 'open-item': {
      const it = state.items.find((x) => x.id === el.dataset.id);
      if (it) openEditor(it);
      break;
    }
    case 'close-screen':
      closeScreen();
      break;
    case 'reroll':
      onReroll();
      break;
    case 'save-result':
      await saveResult();
      break;
    case 'wear-result':
      await wearResult();
      break;
    case 'swap':
      openSwap(el.dataset.id);
      break;
    case 'swap-pick':
      pickSwap(el.dataset.id);
      break;
    case 'swap-back':
      state.ui.swap = null;
      state.ui.screen = 'result';
      render({ newScreen: true });
      break;
    case 'view-outfit':
      openOutfit(el.dataset.id);
      break;
    case 'wear-outfit':
      await wearOutfitById(el.dataset.id);
      break;
    case 'delete-outfit':
      await removeOutfit(el.dataset.id);
      break;
    case 'pick-category':
    case 'pick-color':
      if (state.ui.edit) {
        state.ui.edit[action === 'pick-category' ? 'category' : 'color'] = el.dataset.value;
        render();
      }
      break;
    case 'pick-warmth':
      if (state.ui.edit) {
        state.ui.edit.warmth = Number(el.dataset.value);
        render();
      }
      break;
    case 'toggle-occ':
      if (state.ui.edit) {
        const v = el.dataset.value;
        const arr = state.ui.edit.occasions || [];
        state.ui.edit.occasions = arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];
        render();
      }
      break;
    case 'remove-photo':
      if (state.ui.edit) {
        state.ui.edit.photo = '';
        render();
      }
      break;
    case 'save-edit':
      await saveEdit();
      break;
    case 'delete-edit':
      await deleteEditing();
      break;
    case 'cat-filter':
      state.ui.catFilter = el.dataset.cat || 'all';
      render();
      break;
    case 'clear-search':
      state.ui.search = '';
      state.ui.catFilter = 'all';
      render();
      break;
    case 'fetch-weather':
      await refreshWeather(state.ui.cityDraft, { apply: true });
      break;
    case 'export-data':
      exportBackup();
      break;
    case 'import-data':
      document.getElementById('importFile')?.click();
      break;
    case 'clear-data':
      await clearAllData();
      break;
    default:
      console.warn('unknown action', action);
  }
}

function updateTempDisplay() {
  const n = document.getElementById('tempNum');
  if (n) n.textContent = state.ui.temp;
  const s = document.getElementById('tempSlider');
  if (s) s.value = state.ui.temp;
  const tip = document.getElementById('tempTip');
  if (tip) tip.textContent = tempPlan(state.ui.temp).tip;
}

function closeScreen() {
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  render();
}

/* ---------- 添加 / 编辑 ---------- */

function openEditor(item) {
  state.ui.edit = item
    ? { ...item, occasions: [...(item.occasions || [])] }
    : { id: null, code: null, name: '', category: '', color: '', warmth: 0, occasions: ['日常'], note: '', photo: '', createdAt: null };
  state.ui.screen = 'item';
  render({ newScreen: true });
}

async function handlePhotoFile(file) {
  if (!state.ui.edit) return;
  toast('正在处理图片…');
  const data = await shrinkImage(file);
  if (!state.ui.edit) return;
  state.ui.edit.photo = data;
  render();
}

function shrinkImage(file, maxDim = 900, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image load failed'));
    };
    img.src = url;
  });
}

async function saveEdit() {
  const e = state.ui.edit;
  if (!e) return;
  if (!e.category) {
    toast('先选一个类别');
    return;
  }
  if (!e.warmth) {
    toast('选一下厚薄');
    return;
  }
  const name = (e.name || '').trim() || `${e.color || ''}${CAT_LABEL[e.category] || '单品'}`;
  const item = {
    id: e.id || newId(),
    code: e.code || nextCode(),
    name,
    category: e.category,
    color: e.color || '其他',
    warmth: Number(e.warmth),
    occasions: e.occasions && e.occasions.length ? e.occasions : ['日常'],
    note: e.note || '',
    photo: e.photo || '',
    createdAt: e.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  await putOne('items', item);
  const i = state.items.findIndex((x) => x.id === item.id);
  if (i >= 0) state.items[i] = item;
  else state.items.push(item);
  state.ui.screen = null;
  state.ui.edit = null;
  render();
  toast(e.id ? '改好了' : '已放进衣橱');
}

async function deleteEditing() {
  const e = state.ui.edit;
  if (!e || !e.id) return;
  if (!confirm(`删除「${e.name}」？含它的图鉴搭配也会被移除。`)) return;
  await deleteItem(e.id);
  state.ui.screen = null;
  state.ui.edit = null;
  render();
  toast('删掉了');
}

async function deleteItem(id) {
  await delOne('items', id);
  state.items = state.items.filter((x) => x.id !== id);
  for (const o of [...state.outfits]) {
    if (!o.itemIds.includes(id)) continue;
    const ids = o.itemIds.filter((x) => x !== id);
    if (ids.length >= 2) {
      o.itemIds = ids;
      await putOne('outfits', o);
    } else {
      await delOne('outfits', o.id);
      state.outfits = state.outfits.filter((x) => x.id !== o.id);
    }
  }
}

/* ---------- 推荐 / 图鉴 ---------- */

function recentItemIdSet() {
  const today = new Date();
  const cutoff = dateKey(new Date(today.getTime() - 3 * 86400000));
  return new Set(wearLog().filter((x) => x.date >= cutoff).flatMap((x) => x.itemIds || []));
}

function onRecommend() {
  const r = recommend(state.items, {
    temp: state.ui.temp,
    scene: state.ui.scene,
    requirement: state.ui.requirement,
    recentItemIds: recentItemIdSet(),
  });
  if (!r.ok) {
    toast(r.message);
    if (r.reason === 'missing' || r.reason === 'empty') {
      if (!state.items.length) location.hash = '#/closet';
    }
    return;
  }
  state.ui.result = { ...r, savedId: null };
  state.ui.screen = 'result';
  render({ newScreen: true });
}

function onReroll() {
  const r = state.ui.result;
  if (!r) return;
  const next = recommend(state.items, {
    temp: r.temp,
    scene: r.scene,
    requirement: state.ui.requirement ? r.requirement : undefined,
    excludeSignatures: [r.signature],
    recentItemIds: recentItemIdSet(),
  });
  if (!next.ok) {
    toast(next.message);
    return;
  }
  state.ui.result = { ...next, savedId: null };
  render();
}

async function saveResult() {
  const r = state.ui.result;
  if (!r) return;
  if (r.savedId) return r.savedId;
  const outfit = {
    id: newId(),
    itemIds: [...r.itemIds],
    temp: r.temp,
    scene: r.scene,
    createdAt: Date.now(),
    wornDates: [],
    signature: r.signature,
  };
  state.outfits.unshift(outfit);
  await putOne('outfits', outfit);
  r.savedId = outfit.id;
  render();
  toast('已存入图鉴');
  return outfit.id;
}

async function wearResult() {
  const id = await saveResult();
  if (!id) return;
  await markWorn(id);
}

async function markWorn(outfitId) {
  const outfit = state.outfits.find((o) => o.id === outfitId);
  if (!outfit) return;
  const d = dateKey();
  const next = wearLog().filter((x) => x.date !== d);
  next.push({ date: d, outfitId, itemIds: [...outfit.itemIds] });
  state.meta.wearLog = next;
  await setMeta('wearLog', next);
  outfit.wornDates = [...new Set([...(outfit.wornDates || []), d])];
  await putOne('outfits', outfit);
  state.ui.screen = null;
  state.ui.result = null;
  closeScreen();
  if (state.route !== 'today') location.hash = '#/today';
  render({ resetScroll: true });
  toast('今天就这么穿 ✨');
}

async function wearOutfitById(id) {
  if (!state.outfits.some((o) => o.id === id)) return;
  await markWorn(id);
}

function openOutfit(id) {
  if (!state.outfits.some((o) => o.id === id)) return;
  state.ui.outfitView = id;
  state.ui.screen = 'saved';
  render({ newScreen: true });
}

async function removeOutfit(id) {
  const o = state.outfits.find((x) => x.id === id);
  if (!o) return;
  if (!confirm('从图鉴里删除这套搭配？')) return;
  await delOne('outfits', id);
  state.outfits = state.outfits.filter((x) => x.id !== id);
  const filteredLog = wearLog().filter((x) => x.outfitId !== id);
  state.meta.wearLog = filteredLog;
  await setMeta('wearLog', filteredLog);
  state.ui.screen = null;
  state.ui.outfitView = null;
  render();
  toast('已删除');
}

function openSwap(itemId) {
  if (!state.ui.result || !state.ui.result.itemIds.includes(itemId)) return;
  state.ui.swap = itemId;
  state.ui.screen = 'swap';
  render({ newScreen: true });
}

function pickSwap(newId) {
  const r = state.ui.result;
  if (!r) return;
  const idx = r.itemIds.indexOf(state.ui.swap);
  if (idx < 0 || !state.items.some((x) => x.id === newId)) return;
  r.itemIds[idx] = newId;
  const items = itemsByIds(r.itemIds);
  r.explanation = describeOutfit(items, r.temp, r.scene || '');
  r.signature = outfitSignature(r.itemIds);
  r.requestNotes = [];
  r.savedId = null;
  state.ui.swap = null;
  state.ui.screen = 'result';
  render({ newScreen: true });
  toast('换好了');
}

/* ---------- 天气 / 备份 / 示例 ---------- */

async function refreshWeather(cityArg, { silent = false, apply = true } = {}) {
  const city = String(cityArg ?? state.ui.cityDraft ?? '').trim();
  if (!city) {
    if (!silent) toast('先填一个城市名');
    return;
  }
  if (!silent) {
    state.ui.loadingWeather = true;
    render();
  }
  try {
    const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`);
    if (!geoRes.ok) throw new Error('geocoding http ' + geoRes.status);
    const geo = await geoRes.json();
    const place = geo?.results?.[0];
    if (!place) {
      if (!silent) toast('没找到这个城市，换个写法试试');
      return;
    }
    const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,weather_code&timezone=auto`);
    if (!wRes.ok) throw new Error('forecast http ' + wRes.status);
    const w = await wRes.json();
    const cur = w?.current;
    if (!cur) throw new Error('no current weather');
    const weather = {
      city: place.name,
      admin: place.admin1 || '',
      latitude: place.latitude,
      longitude: place.longitude,
      temp: Math.round(Number(cur.temperature_2m)),
      apparent: Math.round(Number(cur.apparent_temperature)),
      code: Number(cur.weather_code),
      fetchedAt: Date.now(),
    };
    state.meta.weather = weather;
    await setMeta('weather', weather);
    state.ui.cityDraft = weather.city;
    if (apply) {
      state.ui.temp = weather.apparent;
      await setMeta('lastTemp', weather.apparent);
    }
    if (!silent) toast(`已用 ${weather.city} 的体感 ${weather.apparent}℃`);
    if (silent && state.ready) render();
  } catch (err) {
    console.warn('weather', err);
    if (!silent) toast('没取到天气，检查网络或稍后再试');
  } finally {
    if (!silent) {
      state.ui.loadingWeather = false;
      render();
    }
  }
}

async function addSample() {
  if (state.items.length && !confirm('把 26 件示例单品加进衣橱？之后可以逐个删。')) return;
  let maxCode = state.items.reduce((m, it) => Math.max(m, Number(it.code) || 0), 0);
  const items = makeSampleItems().map((it, i) => ({ ...it, code: maxCode + i + 1 }));
  for (const it of items) await putOne('items', it);
  state.items = [...state.items, ...items];
  state.ui.catFilter = 'all';
  render();
  toast(`已加入 ${items.length} 件示例单品`);
}

function exportBackup() {
  const payload = { app: 'yishen', version: 1, exportedAt: new Date().toISOString(), items: state.items, outfits: state.outfits, meta: state.meta };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `一身备份-${dateKey()}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  toast(`已导出 ${state.items.length} 件单品`);
}

async function importBackupFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    toast('这个文件看起来不是一份有效的备份');
    return;
  }
  if (!data || !Array.isArray(data.items) || !Array.isArray(data.outfits)) {
    toast('这个文件看起来不是一份有效的备份');
    return;
  }
  if (!confirm(`用备份替换现在的数据？（${data.items.length} 件单品 / ${data.outfits.length} 套图鉴）`)) return;

  await clearOne('items');
  await clearOne('outfits');
  await clearOne('meta');
  for (const it of data.items) await putOne('items', it);
  for (const o of data.outfits) await putOne('outfits', o);
  const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
  for (const [k, v] of Object.entries(meta)) await setMeta(k, v);

  state.items = data.items;
  state.outfits = data.outfits;
  state.meta = meta;
  state.ui.temp = state.meta.weather?.apparent ?? state.meta.lastTemp ?? DEFAULT_TEMP;
  state.ui.cityDraft = state.meta.weather?.city || '';
  state.ui.scene = state.meta.lastScene ?? '日常';
  state.ui.tipOffset = Number(state.meta.tipOffset) || 0;
  state.ui.search = '';
  state.ui.catFilter = 'all';
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  render({ resetScroll: true });
  toast('导入完成');
}

async function clearAllData() {
  if (!confirm('清空所有单品、图鉴和穿着记录？这一步不能恢复。')) return;
  await clearOne('items');
  await clearOne('outfits');
  await clearOne('meta');
  state.items = [];
  state.outfits = [];
  state.meta = {};
  state.ui.temp = DEFAULT_TEMP;
  state.ui.scene = '日常';
  state.ui.requirement = '';
  state.ui.search = '';
  state.ui.catFilter = 'all';
  state.ui.tipOffset = 0;
  state.ui.cityDraft = '';
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  render({ resetScroll: true });
  toast('清空了');
}

/* ---------- 启动 ---------- */

async function boot() {
  await openDb();
  const [items, outfits, meta] = await Promise.all([getAll('items'), getAll('outfits'), getMetaAll()]);
  state.items = items || [];
  state.outfits = outfits || [];
  state.meta = meta || {};

  const w = state.meta.weather;
  state.ui.temp = w && Number.isFinite(Number(w.apparent)) ? Math.round(w.apparent) : Number.isFinite(Number(state.meta.lastTemp)) ? Number(state.meta.lastTemp) : DEFAULT_TEMP;
  state.ui.scene = state.meta.lastScene ?? '日常';
  state.ui.tipOffset = Number(state.meta.tipOffset) || 0;
  state.ui.cityDraft = w?.city || '';

  if (!/^#\/(today|closet|looks|me)$/.test(location.hash)) history.replaceState(null, '', '#/today');
  state.route = routeFromHash();
  state.ready = true;
  render({ resetScroll: true });

  // 有城市的话，天气超过 1 小时就在后台刷新一次
  if (w?.city && Date.now() - (w.fetchedAt || 0) > 60 * 60 * 1000) {
    void refreshWeather(w.city, { silent: true, apply: true });
  }
}

boot().catch((err) => {
  console.error(err);
  app.innerHTML = `<main class="page"><div class="empty"><div class="empty-icon">${icon('hanger', 40)}</div><h3>打不开数据</h3><p>这个浏览器可能禁止了本地存储（IndexedDB）。<br>换一个浏览器，或在「设置」里确认没有开无痕/隐私模式。</p></div></main>`;
});

// PWA：只在 HTTPS / localhost 下注册。局域网 http:// 打开时不注册，但页面照常可用。
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('sw register failed', err));
  });
}
