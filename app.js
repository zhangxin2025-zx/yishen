// 一身 · 电子衣橱 PWA —— v0.2 账号版
// 数据在服务端按账号隔离，浏览器只保留当前登录态。

import {
  ApiError, setCsrfToken, onUnauthorized,
  getMe, login, register, logout,
  getState, saveItem, addSampleItems, deleteItem as deleteItemApi,
  saveOutfit, wearOutfit as wearOutfitApi, deleteOutfit as deleteOutfitApi,
  patchMeta, importData, clearData,
  updateProfile, changePassword, listSessions, revokeSession, revokeOtherSessions,
  deleteAccount, getSecurityAudit, getAdminOverview, setUserDisabled,
  getAiStatus, aiRecognize, aiCutout, aiTryon, getMyAiConfig, saveMyAiConfig, removeMyAiConfig, saveAdminAi,
} from './js/store.js';
import {
  CATS, CAT_LABEL, WARMTHS, WARMTH_LABEL, COLORS, SCENES, DEFAULT_TEMP,
  clamp, tempPlan, weatherLabel, recommend, outfitSignature, describeOutfit,
  LIFE_TIPS, tipForDay,
} from './js/logic.js';
import { makeSampleItems } from './js/sample.js';
import { icon } from './js/icons.js';
import { createAvatarView } from './js/avatar3d.js';

const app = document.getElementById('app');
const ROUTES = ['today', 'closet', 'avatar', 'looks', 'me', 'settings', 'admin'];

const state = {
  ready: false,
  auth: null,
  route: 'today',
  items: [],
  outfits: [],
  meta: {},
  ui: {
    authMode: 'login',
    authBusy: false,
    authLoginEmail: '',
    authError: '',
    bootError: '',
    settingsLoaded: false,
    sessions: [],
    audits: [],
    admin: null,
    adminLoading: false,
    aiStatus: null,
    myAiConfig: null,
    avatar: { selection: {}, slot: 'top', showBase: true, transforms: {} },
    aiBusy: '',
    aiFilled: false,
    tryon: null,
    temp: DEFAULT_TEMP,
    scene: '日常',
    requirement: '',
    search: '',
    catFilter: 'all',
    tipOffset: 0,
    screen: null, // result | item | saved | swap
    result: null,
    edit: null,
    savingEdit: false,
    outfitView: null,
    swap: null,
    cityDraft: '',
    loadingWeather: false,
  },
};
const aiEnriching = new Set();
let avatarView = null;
let avatarImportSeq = 0;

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

/* ---------- 账号状态 ---------- */

function dropAuth() {
  state.auth = null;
  state.items = [];
  state.outfits = [];
  state.meta = {};
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  state.ui.settingsLoaded = false;
  state.ui.sessions = [];
  state.ui.audits = [];
  state.ui.admin = null;
  state.ui.tryon = null;
  state.ui.aiBusy = '';
  state.ui.aiStatus = null;
  state.ui.avatar = { selection: {}, slot: 'top', showBase: true, transforms: {} };
  state.ui.authBusy = false;
  state.ui.authError = '';
  state.ui.bootError = '';
  aiEnriching.clear();
  setCsrfToken('');
}

function useServerState(st) {
  state.items = Array.isArray(st.items) ? st.items : [];
  state.outfits = Array.isArray(st.outfits) ? st.outfits : [];
  state.meta = st.meta && typeof st.meta === 'object' ? st.meta : {};
}

async function loadAccountState() {
  const [st, ai] = await Promise.all([getState(), getAiStatus().catch(() => null)]);
  useServerState(st);
  if (ai) state.ui.aiStatus = ai;
  const w = state.meta.weather;
  state.ui.temp = w && w.temp != null && Number.isFinite(Number(w.temp))
    ? Math.round(w.temp)
    : Number.isFinite(Number(state.meta.lastTemp))
      ? Number(state.meta.lastTemp)
      : DEFAULT_TEMP;
  state.ui.scene = state.meta.lastScene ?? '日常';
  state.ui.tipOffset = Number(state.meta.tipOffset) || 0;
  state.ui.cityDraft = w?.city || '';
  state.ui.search = '';
  state.ui.catFilter = 'all';
  state.ui.requirement = '';
  state.ui.screen = null;
  queuePendingAi();
}

function maybeRefreshWeather() {
  const w = state.meta.weather;
  if (w?.city && Date.now() - (w.fetchedAt || 0) > 60 * 60 * 1000) {
    void refreshWeather(w.city, { silent: true, apply: true });
  }
}

async function submitAuth() {
  if (state.ui.authBusy) return;
  const email = (document.getElementById('authEmail')?.value || '').trim();
  const password = document.getElementById('authPassword')?.value || '';
  const name = (document.getElementById('authName')?.value || '').trim();
  state.ui.authLoginEmail = email;
  if (!email || !password) {
    state.ui.authError = '请填邮箱和密码';
    render();
    return;
  }
  state.ui.authBusy = true;
  state.ui.authError = '';
  const btn = document.querySelector('#authForm button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '请稍等…'; }
  try {
    const result = state.ui.authMode === 'register'
      ? await register(email, password, name)
      : await login(email, password);
    setCsrfToken(result.csrfToken);
    state.auth = result.user;
    state.ui.authBusy = false;
    state.ui.authMode = 'login';
    state.ui.authLoginEmail = '';
    await loadAccountState();
    state.ui.settingsLoaded = false;
    state.route = routeFromHash();
    render({ resetScroll: true });
    toast(`欢迎，${state.auth.name}`);
    afterRouteEnter();
    maybeRefreshWeather();
  } catch (err) {
    state.ui.authBusy = false;
    state.ui.authError = err instanceof ApiError ? err.message : '出了点小问题，再试一次？';
    render();
  }
}

async function loadSettingsData() {
  if (!state.auth) return;
  try {
    const [audits, sessions, ai, myAi] = await Promise.all([getSecurityAudit(), listSessions(), getAiStatus().catch(() => null), getMyAiConfig().catch(() => null)]);
    if (!state.auth) return;
    state.ui.audits = audits;
    state.ui.sessions = sessions;
    if (ai) state.ui.aiStatus = ai;
    state.ui.myAiConfig = myAi;
    state.ui.settingsLoaded = true;
    if (state.route === 'settings') render();
  } catch (err) {
    console.warn('settings', err);
    if (err.status !== 401) toast(err.message || '安全信息加载失败');
  }
}

async function loadAdminData() {
  if (!state.auth || state.auth.role !== 'admin') return;
  state.ui.adminLoading = true;
  if (state.route === 'admin' && state.ui.admin === null) render();
  try {
    state.ui.admin = await getAdminOverview();
  } catch (err) {
    console.warn('admin', err);
    if (err.status !== 401) toast(err.message || '管理后台加载失败');
  } finally {
    state.ui.adminLoading = false;
    if (state.route === 'admin') render();
  }
}

function afterRouteEnter() {
  if (!state.auth) return;
  if (state.route === 'settings') void loadSettingsData();
  else if (state.route === 'admin') void loadAdminData();
}

/* ---------- 页面渲染 ---------- */

function render(opts = {}) {
  if (!state.ready) return;
  if (!state.auth) {
    document.documentElement.classList.remove('locked');
    app.innerHTML = state.ui.bootError ? renderBootError() : renderAuth();
    window.scrollTo(0, 0);
    return;
  }
  disposeAvatarView();
  const winY = window.scrollY;
  const oldScreen = document.querySelector('.screen');
  const oldScreenTop = oldScreen ? oldScreen.scrollTop : 0;

  document.documentElement.classList.toggle('locked', !!state.ui.screen);

  let html = '';
  if (state.route === 'today') html = renderToday();
  else if (state.route === 'closet') html = renderCloset();
  else if (state.route === 'avatar') html = renderAvatar();
  else if (state.route === 'looks') html = renderLooks();
  else if (state.route === 'settings') html = renderSettings();
  else if (state.route === 'admin') html = renderAdmin();
  else html = renderMe();

  const screenHtml = state.ui.screen ? renderScreen() : '';
  app.innerHTML = `<main class="page">${html}</main>${state.ui.screen ? '' : renderTabbar()}${screenHtml}`;

  window.scrollTo(0, opts.resetScroll ? 0 : winY);
  const newScreen = document.querySelector('.screen');
  if (newScreen) newScreen.scrollTop = opts.newScreen ? 0 : oldScreenTop;
  if (state.route === 'avatar') void mountAvatarView();
}

function renderTabbar() {
  const tabs = [
    ['today', '今天', 'sun'],
    ['closet', '衣橱', 'hanger'],
    ['avatar', '试衣', 'sparkle'],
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
  if (state.ui.screen === 'tryon') return renderTryon();
  return '';
}

/* ---------- 登录 / 启动 ---------- */

function renderAuth() {
  const mode = state.ui.authMode === 'register' ? 'register' : 'login';
  const busy = state.ui.authBusy;
  return `
    <main class="page auth-page">
      <header class="auth-hero">
        <span class="brand-mark"><span class="brand-glyph">${icon('hanger', 16)}</span>一身</span>
        <h1>今天<br><em>穿什么</em><span class="q">？</span></h1>
        <p class="hero-sub">你的衣橱，只有你的账号能看见。</p>
      </header>
      <section class="card auth-card">
        <div class="auth-tabs" role="tablist">
          <button type="button" class="auth-tab ${mode === 'login' ? 'is-active' : ''}" data-action="auth-mode" data-mode="login">登录</button>
          <button type="button" class="auth-tab ${mode === 'register' ? 'is-active' : ''}" data-action="auth-mode" data-mode="register">创建账号</button>
        </div>
        <form id="authForm" class="auth-form" novalidate>
          ${mode === 'register'
            ? `<label class="field-label">昵称（可选）<input id="authName" class="text-input" maxlength="30" autocomplete="nickname" placeholder="怎么称呼你"></label>`
            : ''}
          <label class="field-label">邮箱
            <input id="authEmail" class="text-input" type="email" inputmode="email" autocomplete="email" value="${esc(state.ui.authLoginEmail)}" placeholder="you@example.com">
          </label>
          <label class="field-label">密码
            <input id="authPassword" class="text-input" type="password" autocomplete="${mode === 'register' ? 'new-password' : 'current-password'}" placeholder="${mode === 'register' ? '至少 8 位' : '输入密码'}">
          </label>
          ${mode === 'register' ? '<p class="hint">第一个注册的账号会成为管理员。</p>' : ''}
          ${state.ui.authError ? `<p class="form-error" role="alert">${esc(state.ui.authError)}</p>` : ''}
          <button type="submit" class="btn btn-primary btn-block btn-lg" ${busy ? 'disabled' : ''}>${busy ? '请稍等…' : mode === 'register' ? '创建账号' : '登录'}</button>
        </form>
        <p class="hint auth-note">衣服和照片保存在你的账号里，别的账号看不到。退出后要重新登录。</p>
      </section>
    </main>`;
}

function renderBootError() {
  return `
    <main class="page auth-page">
      <div class="empty">
        <div class="empty-icon">${icon('hanger', 40)}</div>
        <h3>连不上服务器</h3>
        <p>${esc(state.ui.bootError)}<br>数据没有丢，网络好了再试一次。</p>
        <button type="button" class="btn btn-primary" data-action="retry-boot">重试</button>
      </div>
    </main>`;
}

const AUDIT_LABEL = {
  'auth.register': '注册账号',
  'auth.login': '登录',
  'auth.login_failed': '登录失败',
  'auth.logout': '退出登录',
  'auth.password_change': '修改密码',
  'auth.logout_others': '退出其他设备',
  'auth.session_revoke': '退出一个设备',
  'auth.account_delete': '删除账号',
  'account.profile_update': '修改昵称',
  'item.create': '添加单品',
  'item.update': '修改单品',
  'item.delete': '删除单品',
  'items.sample_add': '加入示例衣橱',
  'outfit.create': '保存搭配',
  'outfit.delete': '删除搭配',
  'outfit.wear': '记录今天穿什么',
  'data.import': '导入备份',
  'data.clear': '清空衣橱',
  'admin.user_disable': '管理员停用账号',
  'admin.user_enable': '管理员恢复账号',
  'admin.role_grant': '设置管理员角色',
  'ai.recognize': 'AI 识别衣物',
  'ai.cutout': 'AI 抠图',
  'ai.tryon': 'AI 试穿',
  'ai.config_update': '保存自己的 AI 模型',
  'ai.config_remove': '改回官方 AI 模型',
  'admin.ai_update': '管理员修改官方模型',
  'admin.superadmin_grant': '设置超级管理员',
  'item.dedupe': '合并重复单品',
};

function fmtDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function deviceLabel(ua = '') {
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android 设备';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return '未知设备';
}

function auditList(audits, { showEmail = false, limit = 30 } = {}) {
  if (!audits.length) return '<p class="hint">还没有操作记录。</p>';
  return `<ul class="audit-list">${audits.slice(0, limit).map((a) => `
    <li class="audit-row">
      <span class="audit-dot ${String(a.action).includes('delete') || String(a.action).includes('failed') ? 'is-warn' : ''}"></span>
      <div>
        <b>${esc(AUDIT_LABEL[a.action] || a.action)}</b>${a.detail ? `<span class="audit-detail">${esc(a.detail)}</span>` : ''}
        ${showEmail && a.email ? `<span class="audit-meta">${esc(a.email)}</span>` : ''}
        <span class="audit-meta">${fmtDateTime(a.createdAt)}${a.ip ? ` · ${esc(a.ip)}` : ''}</span>
      </div>
    </li>`).join('')}</ul>`;
}

/* ---------- 设置 / 安全中心 ---------- */

function renderSettings() {
  const u = state.auth;
  const sessions = state.ui.sessions || [];
  const audits = state.ui.audits || [];
  return `
    <header class="page-head">
      <a class="back-link" href="#/me">${icon('arrow-left', 16)} 我的</a>
      <p class="kicker block-kicker">SETTINGS</p>
    </header>
    <h1 class="page-title">设置</h1>
    <p class="page-sub">账号、安全与登录设备。</p>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('user', 15)} 账号</span><span class="role-pill">${u.isSuper ? '超级管理员' : u.role === 'admin' ? '管理员' : '普通用户'}</span></div>
      <label class="field-label">昵称
        <input id="settingsName" class="text-input" maxlength="30" value="${esc(u.name)}">
      </label>
      <p class="hint">${esc(u.email)}${state.auth.createdAt ? ` · ${shortDate(state.auth.createdAt)} 加入` : ''}</p>
      <button type="button" class="btn btn-outline btn-block" data-action="save-profile">保存昵称</button>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('sparkle', 15)} AI 模型</span><span class="role-pill">官方</span></div>
      ${state.ui.aiStatus
        ? (state.ui.aiStatus.ready
          ? `<p class="ai-name">${esc(state.ui.aiStatus.label)}</p><p class="hint">识别：${esc(state.ui.aiStatus.visionModel)}<br>抠图 / 试穿：${esc(state.ui.aiStatus.imageModel)}<br>今日还剩 <b>${state.ui.aiStatus.remaining}</b> / ${state.ui.aiStatus.limit} 次，所有账号都能用，不用自己填 Key。</p>`
          : '<p class="hint">官方模型还没配置。</p>')
        : '<p class="hint">正在加载…</p>'}
      ${state.ui.myAiConfig && state.ui.myAiConfig.configured
        ? `<p class="hint"><b>当前：我的模型</b>（Key …${esc(state.ui.myAiConfig.keyHint)}）</p>`
        : '<p class="hint">当前：官方模型（不消耗自己的 Key）</p>'}
      <details class="ai-config">
        <summary>${state.ui.myAiConfig && state.ui.myAiConfig.configured ? '修改自己的模型' : '添加自己的模型（千问 / 百炼 API Key）'}</summary>
        <label class="field-label">Base URL（百炼 workspace 根地址 / 完整 compatible-mode/v1，或任意 OpenAI 兼容 .../v1）
          <input id="aiBaseUrl" class="text-input" placeholder="https://ws-xxxx.cn-beijing.maas.aliyuncs.com" value="${esc(state.ui.myAiConfig?.baseUrl || '')}">
        </label>
        <label class="field-label">API Key
          <input id="aiApiKey" class="text-input" type="password" autocomplete="off" placeholder="${state.ui.myAiConfig?.configured ? '留空表示保持原来的 Key' : 'sk-...'}">
        </label>
        <label class="field-label">识别模型<input id="aiVisionModel" class="text-input" value="${esc(state.ui.myAiConfig?.visionModel || 'qwen3-vl-plus')}"></label>
        <label class="field-label">抠图 / 试穿模型<input id="aiImageModel" class="text-input" value="${esc(state.ui.myAiConfig?.imageModel || 'qwen-image-2.1-pro')}"></label>
        <button type="button" class="btn btn-outline btn-block" data-action="save-ai-config">保存我的模型</button>
        ${state.ui.myAiConfig?.configured ? '<button type="button" class="btn btn-ghost btn-block" data-action="remove-ai-config">不用自己的了，改回官方模型</button>' : ''}
      </details>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('lock', 15)} 修改密码</span></div>
      <label class="field-label">当前密码<input id="pwCurrent" class="text-input" type="password" autocomplete="current-password"></label>
      <label class="field-label">新密码<input id="pwNew" class="text-input" type="password" autocomplete="new-password" placeholder="至少 8 位"></label>
      <label class="field-label">再输一次<input id="pwConfirm" class="text-input" type="password" autocomplete="new-password"></label>
      <button type="button" class="btn btn-outline btn-block" data-action="change-password">更新密码</button>
      <p class="hint">改完会自动退出其他设备上的登录。</p>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('shield', 15)} 登录设备</span><span class="hint">${sessions.length} 个</span></div>
      ${state.ui.settingsLoaded
        ? (sessions.length
          ? sessions.map((s) => `<div class="session-row">
              <div><b>${s.current ? '这台设备' : deviceLabel(s.userAgent)}${s.current ? '<span class="mini-badge">当前</span>' : ''}</b>
                <span class="hint">${s.ip ? esc(s.ip) : '未知地址'} · ${timeAgo(s.lastSeenAt)}活动</span></div>
              <button type="button" class="btn btn-ghost btn-sm" data-action="revoke-session" data-id="${esc(s.id)}">退出</button>
            </div>`).join('')
          : '<p class="hint">没有其他登录设备。</p>')
        : '<p class="hint">正在加载…</p>'}
      <button type="button" class="btn btn-outline btn-block" data-action="revoke-others">退出其他设备</button>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('shield', 15)} 安全日志</span><span class="hint">最近 ${Math.min(audits.length, 12)} 条</span></div>
      ${state.ui.settingsLoaded ? auditList(audits, { limit: 12 }) : '<p class="hint">正在加载…</p>'}
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('compass', 15)} 更多</span></div>
      <div class="me-actions">
        ${u.role === 'admin' ? `<a class="menu-row" href="#/admin">${icon('shield', 18)}<span>管理后台</span>${icon('chevron-right', 16)}</a>` : ''}
        <button type="button" class="menu-row" data-action="export-data">${icon('download', 18)}<span>导出备份</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row" data-action="import-data">${icon('upload', 18)}<span>导入备份</span>${icon('chevron-right', 16)}</button>
      </div>
      <input id="importFile" type="file" accept=".json,application/json" hidden>
    </section>

    <section class="card me-card danger-zone">
      <div class="card-top"><span class="kicker">危险操作</span></div>
      <button type="button" class="btn btn-outline btn-block" data-action="logout">${icon('logout', 16)} 退出登录</button>
      <button type="button" class="btn btn-block btn-danger" data-action="delete-account">删除我的账号和全部数据</button>
    </section>

    <p class="page-foot">账号里的衣服，只属于你。</p>`;
}

/* ---------- 管理员后台 ---------- */

function renderAdmin() {
  if (state.auth.role !== 'admin') {
    return `<main class="page"><div class="empty"><div class="empty-icon">${icon('lock', 40)}</div><h3>没有权限</h3><p>这个页面只对管理员开放。</p><a class="btn btn-primary" href="#/me">回我的</a></div></main>`;
  }
  const d = state.ui.admin;
  if (!d) {
    return `<header class="page-head"><p class="kicker">ADMIN</p><h1>管理后台</h1><p class="page-sub">正在加载…</p></header>`;
  }
  const s = d.stats;
  const ai = d.ai || {};
  return `
    <header class="page-head">
      <p class="kicker">ADMIN</p>
      <h1>管理后台</h1>
      <p class="page-sub">只看该看的：账号、用量和审计记录。</p>
    </header>
    <div class="admin-stats">
      <div><strong>${s.users}</strong><span>用户</span></div>
      <div><strong>${s.items}</strong><span>件单品</span></div>
      <div><strong>${s.outfits}</strong><span>套图鉴</span></div>
      <div><strong>${s.audits}</strong><span>条审计</span></div>
    </div>
    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('sparkle', 15)} 官方模型</span><span class="hint">Key …${esc(ai.keyHint || '无')}</span></div>
      <details class="ai-config">
        <summary>官方模型设置（所有用户共用）</summary>
        <label class="field-label">Base URL（百炼 workspace 根地址或完整的 .../compatible-mode/v1；也支持 OpenAI 兼容 .../v1）<input id="adminAiBaseUrl" class="text-input" value="${esc(ai.baseUrl || '')}"></label>
        <label class="field-label">API Key<input id="adminAiKey" class="text-input" type="password" autocomplete="off" placeholder="留空表示保持原来的 Key"></label>
        <label class="field-label">识别模型<input id="adminAiVision" class="text-input" value="${esc(ai.visionModel || '')}"></label>
        <label class="field-label">抠图 / 试穿模型<input id="adminAiImage" class="text-input" value="${esc(ai.imageModel || '')}"></label>
        <label class="field-label">每人每日次数<input id="adminAiLimit" class="text-input" type="number" min="1" max="500" value="${Number(ai.dailyLimit) || 30}"></label>
        <button type="button" class="btn btn-outline btn-block" data-action="save-official-ai">保存官方模型</button>
      </details>
      <p class="hint">所有账号共用，每人每日 ${Number(ai.dailyLimit) || 30} 次。只有管理员能改。</p>
    </section>
    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('users', 15)} 用户</span><a class="link-btn" href="#/settings">设置</a></div>
      ${d.users.map((u) => `<div class="admin-user-row">
        <div>
          <b>${esc(u.email)}</b>${u.isSuper ? '<span class="mini-badge">超级管理员</span>' : u.role === 'admin' ? '<span class="mini-badge">管理员</span>' : ''}${u.disabled ? '<span class="mini-badge is-warn">已停用</span>' : ''}
          <span class="hint">${esc(u.name)} · ${u.itemCount} 件 · ${u.outfitCount} 套 · ${shortDate(u.createdAt)} 加入${u.lastLoginAt ? ` · 最近登录 ${timeAgo(u.lastLoginAt)}` : ''}</span>
        </div>
        ${u.id === state.auth.id ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-action="admin-toggle-user" data-id="${esc(u.id)}" data-disabled="${u.disabled ? '1' : '0'}">${u.disabled ? '恢复' : '停用'}</button>`}
      </div>`).join('')}
    </section>
    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('shield', 15)} 全站审计</span><button type="button" class="link-btn" data-action="admin-refresh">刷新</button></div>
      ${auditList(d.audits, { showEmail: true, limit: 40 })}
      <p class="hint">审计日志只能追加，不能在这里修改。共有 ${s.audits} 条记录。</p>
    </section>
    <p class="page-foot"><a class="back-link" href="#/settings">${icon('arrow-left', 14)} 返回设置</a></p>`;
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
    ? `<button type="button" class="weather-chip" data-action="use-weather" title="点一下用实际气温 · ${weatherLabel(w.code)}">${icon('cloud', 15)} ${esc(w.city)} 实际 ${Math.round(w.temp)}℃ · 体感 ${Math.round(w.apparent)}℃</button>`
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
      (it) => `<button type="button" class="item-card${it.aiPending ? ' is-ai-pending' : ''}" data-action="open-item" data-id="${esc(it.id)}">
        <div class="item-photo">
          ${it.photo ? `<img src="${esc(it.photo)}" alt="" loading="lazy">` : `<span class="photo-fallback">${icon('shirt', 34)}</span>`}
          <span class="item-code">${it.aiPending ? 'AI 处理中' : `No.${it.code}`}</span>
        </div>
        <div class="item-name">${esc(it.name || '识别中…')}</div>
        <div class="item-meta">${it.aiPending ? (it.aiPending === 'recognize' ? '后台识别分类、颜色中…' : '后台抠透明底中…') : `${CAT_LABEL[it.category] || '未分类'} · ${esc(it.color || '未设颜色')} · ${WARMTH_LABEL[it.warmth] || '未设厚薄'}`}</div>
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

        ${e.photo ? `<p class="hint ai-hint">${state.ui.aiBusy === 'cutout' ? '正在抠图，大约要等几十秒…' : state.ui.aiBusy === 'recognize' ? '正在识别这件衣服，自动选分类和颜色…' : (state.ui.aiStatus && state.ui.aiStatus.ready ? `点「放进衣橱」会立刻保存；AI 随后在后台识别并抠图 · 今日还剩 ${state.ui.aiStatus.remaining} 次` : '')}</p>
        <details class="ai-manual" ${state.ui.aiBusy ? 'open' : ''}>
          <summary>手动 AI 工具（一般不点，保存后会自动处理）</summary>
          <div class="ai-tools">
            <button type="button" class="btn btn-outline btn-sm" data-action="ai-recognize" ${(state.ui.aiBusy || state.ui.savingEdit) ? 'disabled' : ''}>${icon('sparkle', 16)} ${state.ui.aiBusy === 'recognize' ? 'AI 识别中…' : state.ui.aiFilled ? '重新识别' : 'AI 帮我填'}</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="ai-cutout" ${(state.ui.aiBusy || state.ui.savingEdit) ? 'disabled' : ''}>${icon('sparkle', 16)} ${state.ui.aiBusy === 'cutout' ? 'AI 抠图中…' : state.ui.aiFilled ? '重新抠图' : 'AI 抠透明底'}</button>
          </div>
        </details>
        ${(e.name || e.category) ? `<p class="tiny-note ai-search">在别处看到喜欢的？<a href="https://s.taobao.com/search?q=${encodeURIComponent((e.color && e.color !== '其他' ? e.color : '') + (e.name || CAT_LABEL[e.category] || '衣服'))}" target="_blank" rel="noopener">去淘宝搜同款</a></p>` : ''}` : ''}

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
          <button type="button" class="btn btn-primary btn-lg grow" data-action="save-edit" ${state.ui.savingEdit ? 'disabled' : ''}>${state.ui.savingEdit ? (e.id ? '保存中…' : '放进衣橱中…') : (e.id ? '保存修改' : '放进衣橱')}</button>
        </div>
      </div>
    </section>`;
}

/* ---------- 3D 试衣间 ---------- */

function seedAvatarFromResult() {
  const ids = state.ui.result?.itemIds || [];
  if (!ids.length) return;
  const sel = {};
  for (const it of itemsByIds(ids)) {
    if (!it || it.aiPending || !CAT_LABEL[it.category]) continue;
    if (it.category === 'accessory') { if (!sel.accessory) sel.accessory = it.id; continue; }
    if (!sel[it.category]) sel[it.category] = it.id;
  }
  if (sel.dress) { delete sel.top; delete sel.bottom; }
  state.ui.avatar.selection = sel;
  state.ui.avatar.slot = sel.top ? 'top' : sel.dress ? 'dress' : sel.outer ? 'outer' : sel.bottom ? 'bottom' : sel.shoes ? 'shoes' : 'accessory';
  state.ui.avatar.transforms = {};
  state.ui.avatar.showBase = true;
}

function openAvatarFromResult() {
  if (state.ui.result) seedAvatarFromResult();
  state.ui.screen = null;
  state.ui.result = null;
  state.route = 'avatar';
  if (location.hash === '#/avatar') render({ resetScroll: true });
  else location.hash = '#/avatar';
}

function avatarPicked(cat) {
  const id = state.ui.avatar.selection[cat];
  return state.items.find((it) => it.id === id && it.category === cat && !it.aiPending);
}

function wearAvatarItem(id) {
  const it = state.items.find((x) => x.id === id && !x.aiPending);
  if (!it || !CAT_LABEL[it.category]) return false;
  const sel = state.ui.avatar.selection;
  const transforms = state.ui.avatar.transforms || (state.ui.avatar.transforms = {});
  sel[it.category] = it.id;
  state.ui.avatar.slot = it.category;
  delete transforms[it.category];
  if (it.category === 'dress') {
    delete sel.top; delete sel.bottom;
    delete transforms.top; delete transforms.bottom;
  }
  if (it.category === 'top' || it.category === 'bottom') {
    delete sel.dress;
    delete transforms.dress;
  }
  render();
  return true;
}

function renderAvatar() {
  const av = state.ui.avatar;
  const ready = state.items.filter((it) => it.category && !it.aiPending);
  const head = `<header class="page-head">
    <p class="kicker">3D FITTING ROOM</p>
    <h1>3D 试衣台</h1>
    <p class="page-sub">把衣橱里的衣服拖到人台上（手机上点一下），会按上衣、裤装、外套自动对齐到肩、腰、腿。穿好后还能微调位置、大小和显示。</p>
  </header>`;
  if (!ready.length) {
    return `${head}<div class="empty"><div class="empty-icon">${icon('user', 40)}</div><h3>还没有可以试穿的衣服</h3><p>先去衣橱添加几件，再回来拖着试。</p><a class="btn btn-primary btn-lg" href="#/closet">${icon('hanger', 18)} 去衣橱加衣服</a></div>`;
  }

  const slot = CAT_LABEL[av.slot] ? av.slot : 'top';
  const slots = CATS.map((c) => {
    const it = avatarPicked(c.id);
    return `<button type="button" class="avatar-slot ${slot === c.id ? 'is-active' : ''} ${it ? 'is-filled' : ''}" data-action="avatar-slot" data-cat="${c.id}">
      <span class="avatar-slot-thumb">${it?.photo ? `<img src="${esc(it.photo)}" alt="">` : icon('shirt', 18)}</span>
      <span class="avatar-slot-text"><small>${c.label}</small><b>${it ? esc(it.name) : '未穿'}</b></span>
    </button>`;
  }).join('');

  const pool = state.items
    .filter((it) => it.category === slot && !it.aiPending)
    .sort((a, b) => (Number(a.code) || 0) - (Number(b.code) || 0));
  const selectedId = av.selection[slot] || '';
  const selected = selectedId ? avatarPicked(slot) : null;
  const adjust = selected
    ? `<section class="avatar-adjust" aria-label="微调当前图层">
        <div class="avatar-adjust-head">
          <b>微调${CAT_LABEL[slot]}</b>
          <span class="tiny-note">${esc(selected.name)}</span>
        </div>
        <div class="avatar-adjust-grid">
          <button type="button" class="avatar-adjust-btn" data-action="avatar-nudge" data-dx="0" data-dy="0.05">上移</button>
          <button type="button" class="avatar-adjust-btn" data-action="avatar-nudge" data-dx="0" data-dy="-0.05">下移</button>
          <button type="button" class="avatar-adjust-btn" data-action="avatar-nudge" data-dx="-0.05" data-dy="0">左移</button>
          <button type="button" class="avatar-adjust-btn" data-action="avatar-nudge" data-dx="0.05" data-dy="0">右移</button>
          <button type="button" class="avatar-adjust-btn" data-action="avatar-scale" data-delta="-0.07">缩小</button>
          <button type="button" class="avatar-adjust-btn" data-action="avatar-scale" data-delta="0.07">放大</button>
          <button type="button" class="avatar-adjust-btn is-wide" data-action="avatar-align">居中对齐</button>
        </div>
        <p class="tiny-note avatar-adjust-tip">用鼠标可以直接在人台上拖动这层；手机上用上面的按钮微调。</p>
      </section>`
    : `<p class="tiny-note avatar-adjust-empty">选中一件衣服后，可以在这里微调位置、大小，或把这一层隐藏。</p>`;
  const options = pool.length
    ? pool.map((it) => `<button type="button" class="avatar-option ${selectedId === it.id ? 'is-active' : ''}" draggable="true" data-avatar-option="${esc(it.id)}" data-action="avatar-item" data-id="${esc(it.id)}" title="拖到人台上，或点一下">
        <span class="avatar-option-thumb">${it.photo ? `<img src="${esc(it.photo)}" alt="">` : icon('shirt', 24)}</span>
        <b>${esc(it.name)}</b><small>${esc(it.color || '')}</small>
      </button>`).join('')
    : `<p class="hint avatar-empty">这一栏还没有单品。<a href="#/closet" class="link-btn">去衣橱添一件 →</a></p>`;

  return `${head}
    <section class="avatar-card">
      <div class="avatar-stage" id="avatarDrop">
        <canvas id="avatarCanvas" aria-label="放着打底背心和短裤的 3D 中性人台"></canvas>
        <div class="avatar-loading" id="avatarLoading">正在摆好人台…</div>
      </div>
      <div class="avatar-toolbar">
        <button type="button" class="avatar-chip ${av.showBase !== false ? 'is-on' : ''}" data-action="avatar-base-toggle" aria-pressed="${av.showBase !== false}">
          <span class="avatar-chip-dot"></span><span>打底</span><em>${av.showBase !== false ? '开' : '关'}</em>
        </button>
        <span class="avatar-layer-status">当前图层：${CAT_LABEL[slot]} · ${selected ? '已穿' : '未穿'}</span>
        <button type="button" class="avatar-chip" data-action="avatar-reset-all">全部对齐</button>
      </div>
      <p class="tiny-note center avatar-note">素色背心 + 平角短裤是独立打底层；「打底」可以单独隐藏，衣橱单品会替换到对应位置。</p>
    </section>
    <div class="avatar-slots">${slots}</div>
    ${adjust}
    <section class="avatar-picker">
      <div class="avatar-picker-head">
        <b>${CAT_LABEL[slot]}：拖到人台上</b>
        <button type="button" class="link-btn" data-action="avatar-remove" data-cat="${slot}" ${selectedId ? '' : 'disabled'}>隐藏这件</button>
      </div>
      <div class="avatar-options">${options}</div>
    </section>
    <p class="tiny-note center">人台固定正面视角；衣服是单品抠图叠放的 2D 图层，重点看版型和叠穿搭配。</p>`;
}

function disposeAvatarView() {
  avatarImportSeq++;
  if (avatarView) {
    try { avatarView.dispose(); } catch {}
    avatarView = null;
  }
}

async function mountAvatarView() {
  const canvas = document.getElementById('avatarCanvas');
  if (!canvas || (avatarView && avatarView.canvas === canvas)) return;
  const seq = ++avatarImportSeq;
  try {
    const THREE = await import('./vendor/three.module.min.js');
    if (seq !== avatarImportSeq || document.getElementById('avatarCanvas') !== canvas) return;
    const view = createAvatarView(THREE, canvas, {
      items: state.items,
      selection: state.ui.avatar.selection,
      avatarState: state.ui.avatar,
    });
    if (seq !== avatarImportSeq || document.getElementById('avatarCanvas') !== canvas) {
      try { view.dispose(); } catch {}
      return;
    }
    avatarView = view;
    document.getElementById('avatarLoading')?.remove();
    canvas.classList.add('is-ready');
  } catch (err) {
    console.warn('avatar 3d', err);
    if (seq === avatarImportSeq) {
      const el = document.getElementById('avatarLoading');
      if (el) el.textContent = '3D 人台没加载出来，刷新页面或换个浏览器试试';
    }
  }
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
        <button type="button" class="btn btn-outline btn-block" data-action="open-avatar">${icon('user', 18)} 3D 试衣台试穿这套</button>
        <button type="button" class="btn btn-outline btn-block" data-action="open-tryon">${icon('sparkle', 18)} AI 试穿这套</button>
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

/* ---------- AI 试穿 ---------- */

function renderTryon() {
  const t = state.ui.tryon;
  if (!t) return '';
  const items = itemsByIds(t.itemIds);
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="AI 试穿">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">AI 试穿</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <p class="hint">上传一张你的全身照，AI 会把这一套试到你身上。这是生成的示意图，不一定完全准确。</p>
        <div class="tryon-set">${items.map((it) => `<div class="tryon-item"><span>${it.photo ? `<img src="${esc(it.photo)}" alt="">` : icon('shirt', 22)}</span><b>${esc(it.name)}</b></div>`).join('')}</div>
        ${t.person
          ? `<div class="tryon-person"><img src="${esc(t.person)}" alt="你的人像"><label class="btn btn-outline btn-sm">换一张照片<input id="tryonPhoto" type="file" accept="image/*" hidden></label></div>`
          : `<label class="photo-empty tryon-upload">${icon('user', 30)}<span>点这里选一张你的全身照</span><input id="tryonPhoto" type="file" accept="image/*" hidden></label>`}
        ${t.result
          ? `<div class="tryon-result"><img src="${esc(t.result)}" alt="AI 试穿结果"></div>
             <a class="btn btn-primary btn-block" href="${esc(t.result)}" download="yishen-tryon.png">保存试穿图</a>
             <button type="button" class="btn btn-outline btn-block" data-action="tryon-run" ${t.busy ? 'disabled' : ''}>${t.busy ? 'AI 正在试穿…' : '再试一次'}</button>`
          : `<button type="button" class="btn btn-primary btn-lg btn-block" data-action="tryon-run" ${t.busy || !t.person ? 'disabled' : ''}>${t.busy ? 'AI 正在试穿，可能要几十秒…' : '开始 AI 试穿'}</button>`}
        ${t.busy ? '<p class="hint center">正在生成，别离开这个页面…</p>' : ''}
        <p class="tiny-note center">今日官方额度还剩 ${state.ui.aiStatus?.remaining ?? '—'} 次</p>
      </div>
    </section>`;
}

async function runAiRecognize() {
  if (state.ui.aiBusy) return;
  const e = state.ui.edit;
  if (!e) return;
  if (!e.photo) { toast('先选一张衣服照片'); return; }
  state.ui.aiBusy = 'recognize';
  render();
  try {
    const r = await aiRecognize(e.photo);
    state.ui.aiStatus = { ...(state.ui.aiStatus || {}), remaining: r.remaining };
    if (!state.ui.edit) return;
    state.ui.edit.name = r.name || state.ui.edit.name;
    state.ui.edit.category = r.category;
    state.ui.edit.color = r.color;
    state.ui.edit.warmth = r.warmth;
    state.ui.edit.occasions = r.occasions && r.occasions.length ? r.occasions : ['日常'];
    state.ui.aiFilled = true;
    toast('AI 识别好了，检查一下再保存');
  } finally {
    state.ui.aiBusy = '';
    if (state.ui.screen === 'item') render();
  }
}

function loadImageForCanvas(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

// 把 AI 给的透明底大图裁到内容边界 + 缩到最长边 900，并转成 WebP（带透明通道）。
async function trimTransparent(dataUrl, maxDim = 900) {
  const img = await loadImageForCanvas(dataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  let seeThrough = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = pixels[(y * w + x) * 4 + 3];
      if (a < 250) seeThrough++;
      if (a > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error('抠图没有留下内容，换一张照片试试');
  if (seeThrough < w * h * 0.05) throw new Error('AI 这次没抠出透明底，点「AI 抠透明底」再试一次，或换一张背景更简单的照片');
  const pad = Math.round(Math.max(w, h) * 0.01);
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const sw = maxX - minX + 1, sh = maxY - minY + 1;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  out.getContext('2d').drawImage(c, minX, minY, sw, sh, 0, 0, out.width, out.height);
  const webp = out.toDataURL('image/webp', 0.88);
  return webp.startsWith('data:image/webp') ? webp : out.toDataURL('image/png');
}

async function cutoutAndTrim(photo, name) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await aiCutout(photo, name);
    if (r.remaining != null) state.ui.aiStatus = { ...(state.ui.aiStatus || {}), remaining: r.remaining };
    try {
      return await trimTransparent(r.image);
    } catch (err) {
      lastErr = err;
      // AI 偶尔会返回带背景的图；自动再试一次，通常第二次就能拿到透明底。
      if (attempt === 0 && /没抠出透明底|没有留下内容/.test(String(err?.message || ''))) continue;
      throw err;
    }
  }
  throw lastErr;
}

async function runAiCutout() {
  if (state.ui.aiBusy) return;
  const e = state.ui.edit;
  if (!e) return;
  if (!e.photo) { toast('先选一张衣服照片'); return; }
  state.ui.aiBusy = 'cutout';
  render();
  try {
    const trimmed = await cutoutAndTrim(e.photo, e.name || '');
    if (!state.ui.edit) return;
    state.ui.edit.photo = trimmed;
    toast('抠好了，底已经变透明');
  } finally {
    state.ui.aiBusy = '';
    if (state.ui.screen === 'item') render();
  }
}

function openTryon() {
  const r = state.ui.result;
  if (!r) return;
  state.ui.tryon = { itemIds: [...r.itemIds], person: '', result: '', busy: false };
  state.ui.screen = 'tryon';
  render({ newScreen: true });
}

async function handleTryonPhoto(file) {
  if (!state.ui.tryon) return;
  toast('正在读照片…');
  const data = await shrinkImage(file, 1200, 0.85);
  if (!state.ui.tryon) return;
  state.ui.tryon.person = data;
  state.ui.tryon.result = '';
  render();
}

// 示例单品用 SVG 图，Qwen 图片接口不收 SVG；在浏览器里转成 PNG，鞋子等示例单品才能参与试穿。
async function toRasterPicture(photo) {
  if (/^data:image\/(jpeg|jpg|png|webp);base64,/.test(photo)) return photo;
  const img = await loadImageForCanvas(photo);
  const w = img.naturalWidth || img.width || 512;
  const h = img.naturalHeight || img.height || 512;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/png');
}

async function runTryon() {
  const t = state.ui.tryon;
  if (!t || t.busy) return;
  if (!t.person) { toast('先上传一张你的全身照'); return; }
  t.busy = true;
  render();
  try {
    // 把这一套里的所有单品图都转换/带上，包括鞋子和配饰，避免试穿时漏掉鞋子。
    const garments = [];
    for (const id of t.itemIds) {
      const it = state.items.find((x) => x.id === id);
      if (!it || !it.photo) continue;
      try { garments.push(await toRasterPicture(it.photo)); } catch (e) { console.warn('skip garment', e); }
      if (garments.length >= 8) break;
    }
    if (!garments.length) { toast('这套里没有可以试穿的单品照片'); t.busy = false; render(); return; }
    const r = await aiTryon(t.person, t.itemIds, garments);
    if (state.ui.tryon !== t) return;
    state.ui.aiStatus = { ...(state.ui.aiStatus || {}), remaining: r.remaining };
    t.result = r.image;
    toast('试穿图好了');
  } finally {
    t.busy = false;
    if (state.ui.screen === 'tryon') render();
  }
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
      <p class="page-sub">只属于你的小衣橱。</p>
    </header>

    <section class="card me-card account-card">
      <div class="card-top"><span class="kicker">${icon('user', 15)} 已登录</span><a class="link-btn" href="#/settings">设置 →</a></div>
      <p class="account-name">${esc(state.auth.name)}</p>
      <p class="account-email">${esc(state.auth.email)}${state.auth.isSuper ? ' · 超级管理员' : state.auth.role === 'admin' ? ' · 管理员' : ''}</p>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('cloud', 15)} 天气</span></div>
      <div class="inline-field">
        <input id="cityInput" class="text-input" placeholder="城市，比如：上海" value="${esc(state.ui.cityDraft)}" autocomplete="off">
        <button type="button" class="btn btn-primary btn-sm" data-action="fetch-weather" ${state.ui.loadingWeather ? 'disabled' : ''}>${state.ui.loadingWeather ? '获取中…' : '获取天气'}</button>
      </div>
      <p class="hint">${w
        ? `实际 ${esc(w.city)}：${Math.round(w.temp)}℃，体感 ${Math.round(w.apparent)}℃ · ${weatherLabel(w.code)} · ${timeAgo(w.fetchedAt)}更新`
        : '设置城市后，可以把今天的实际气温一键带进「今天穿什么」，体感温度会单独显示。'}</p>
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
      <p class="about-title">一身 <span>v0.5</span></p>
      <p class="hint">现在这版是规则搭配：按温度、厚薄、场合，从你的衣橱里挑一套。还没接大模型，所以录入要手动选一下类别。<br><br>照片和数据保存在你的账号里，换手机登录同一个账号也能看到；别的账号看不到你的衣橱。记得保管好密码，偶尔「导出备份」。</p>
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
    toast(err instanceof ApiError ? err.message : '出了点小问题，再试一次？');
  });
});

document.addEventListener('dragstart', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-avatar-option]') : null;
  if (!el || state.route !== 'avatar') return;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', el.dataset.avatarOption || '');
  e.dataTransfer.setData('application/x-yishen-avatar-item', el.dataset.avatarOption || '');
});

document.addEventListener('dragend', () => {
  document.querySelector('#avatarDrop.is-dragover')?.classList.remove('is-dragover');
});

document.addEventListener('dragover', (e) => {
  const zone = e.target instanceof Element ? e.target.closest('#avatarDrop') : null;
  if (!zone) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  zone.classList.add('is-dragover');
});

document.addEventListener('dragleave', (e) => {
  const zone = e.target instanceof Element ? e.target.closest('#avatarDrop') : null;
  if (zone && !(e.relatedTarget instanceof Element && zone.contains(e.relatedTarget))) zone.classList.remove('is-dragover');
});

document.addEventListener('drop', (e) => {
  const zone = e.target instanceof Element ? e.target.closest('#avatarDrop') : null;
  if (!zone) return;
  e.preventDefault();
  zone.classList.remove('is-dragover');
  const id = e.dataTransfer?.getData('application/x-yishen-avatar-item') || e.dataTransfer?.getData('text/plain') || '';
  if (id && wearAvatarItem(id)) toast('已经穿到人台上了');
});

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'authForm') return;
  e.preventDefault();
  submitAuth().catch((err) => {
    console.error(err);
    state.ui.authBusy = false;
    state.ui.authError = err instanceof ApiError ? err.message : '出了点小问题，再试一次？';
    render();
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
    void patchMeta('lastTemp', state.ui.temp).catch(() => {});
  } else if (t.id === 'photoCamera' || t.id === 'photoLibrary') {
    const file = t.files && t.files[0];
    t.value = '';
    if (file) handlePhotoFile(file).catch((err) => { console.error(err); toast('这张图片读不出来，换一张试试'); });
  } else if (t.id === 'tryonPhoto') {
    const file = t.files && t.files[0];
    t.value = '';
    if (file) handleTryonPhoto(file).catch((err) => { console.error(err); toast('这张照片读不出来，换一张试试'); });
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
  state.ui.tryon = null;
  state.ui.aiBusy = '';
  render({ resetScroll: true });
  if (state.auth) afterRouteEnter();
});

async function handleAction(action, el) {
  switch (action) {
    case 'auth-mode': {
      const emailEl = document.getElementById('authEmail');
      if (emailEl) state.ui.authLoginEmail = emailEl.value.trim();
      state.ui.authMode = el.dataset.mode === 'register' ? 'register' : 'login';
      state.ui.authError = '';
      render();
      break;
    }
    case 'retry-boot':
      await boot();
      break;
    case 'save-profile': {
      const name = (document.getElementById('settingsName')?.value || '').trim();
      if (!name) { toast('昵称不能为空'); break; }
      const user = await updateProfile(name);
      state.auth = { ...state.auth, ...user };
      toast('昵称已更新');
      await loadSettingsData();
      break;
    }
    case 'change-password': {
      const cur = document.getElementById('pwCurrent')?.value || '';
      const next = document.getElementById('pwNew')?.value || '';
      const again = document.getElementById('pwConfirm')?.value || '';
      if (next.length < 8) { toast('新密码至少 8 位'); break; }
      if (next !== again) { toast('两次输入的新密码不一样'); break; }
      const r = await changePassword(cur, next);
      toast(r.revokedSessions ? `密码已更新，已退出其他 ${r.revokedSessions} 个设备` : '密码已更新');
      await loadSettingsData();
      break;
    }
    case 'revoke-session': {
      const r = await revokeSession(el.dataset.id || '');
      if (r.self) {
        dropAuth();
        toast('已退出当前账号');
        location.hash = '#/today';
        state.route = 'today';
        render({ resetScroll: true });
      } else {
        toast('已退出这个设备');
        await loadSettingsData();
      }
      break;
    }
    case 'revoke-others': {
      const r = await revokeOtherSessions();
      toast(r.revokedSessions ? `已退出其他 ${r.revokedSessions} 个设备` : '没有其他登录设备');
      await loadSettingsData();
      break;
    }
    case 'logout':
      await logout();
      dropAuth();
      toast('已退出登录');
      location.hash = '#/today';
      state.route = 'today';
      render({ resetScroll: true });
      break;
    case 'delete-account': {
      const pw = prompt('删除账号会清掉所有衣服、图鉴和登录记录。输入密码确认：');
      if (!pw) break;
      if (!confirm('最后确认：删除后不能恢复。')) break;
      await deleteAccount(pw);
      dropAuth();
      toast('账号已删除');
      location.hash = '#/today';
      state.route = 'today';
      render({ resetScroll: true });
      break;
    }
    case 'admin-refresh':
      await loadAdminData();
      break;
    case 'save-official-ai': {
      const baseUrl = (document.getElementById('adminAiBaseUrl')?.value || '').trim();
      const apiKey = (document.getElementById('adminAiKey')?.value || '').trim();
      const visionModel = (document.getElementById('adminAiVision')?.value || '').trim();
      const imageModel = (document.getElementById('adminAiImage')?.value || '').trim();
      const dailyLimit = Number(document.getElementById('adminAiLimit')?.value || 30);
      if (!baseUrl) { toast('先填 Base URL'); break; }
      const body = { baseUrl, visionModel, imageModel, dailyLimit };
      if (apiKey) body.apiKey = apiKey;
      await saveAdminAi(body);
      toast('官方模型设置已保存');
      await loadAdminData();
      break;
    }
    case 'admin-toggle-user': {
      const id = el.dataset.id || '';
      const wasDisabled = el.dataset.disabled === '1';
      const u = state.ui.admin?.users.find((x) => x.id === id);
      if (!u) break;
      if (!confirm(`${wasDisabled ? '恢复' : '停用'} ${u.email} 的账号？`)) break;
      await setUserDisabled(id, !wasDisabled);
      toast(wasDisabled ? '已恢复这个账号' : '已停用这个账号');
      await loadAdminData();
      break;
    }
    case 'scene':
      state.ui.scene = el.dataset.scene || '';
      void patchMeta('lastScene', state.ui.scene).catch(() => {});
      render();
      break;
    case 'temp-step':
      state.ui.temp = clamp(state.ui.temp + Number(el.dataset.step || 0), -10, 38);
      updateTempDisplay();
      void patchMeta('lastTemp', state.ui.temp).catch(() => {});
      break;
    case 'use-weather': {
      const w = state.meta.weather;
      if (!w) break;
      state.ui.temp = Math.round(w.temp);
      updateTempDisplay();
      void patchMeta('lastTemp', state.ui.temp).catch(() => {});
      toast(`已用 ${w.city} 的实际气温 ${state.ui.temp}℃（体感 ${Math.round(w.apparent)}℃）`);
      break;
    }
    case 'recommend':
      onRecommend();
      break;
    case 'next-tip':
      state.ui.tipOffset = (state.ui.tipOffset + 1) % LIFE_TIPS.length;
      void patchMeta('tipOffset', state.ui.tipOffset).catch(() => {});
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
    case 'save-ai-config': {
      const baseUrl = (document.getElementById('aiBaseUrl')?.value || '').trim();
      const apiKey = (document.getElementById('aiApiKey')?.value || '').trim();
      const visionModel = (document.getElementById('aiVisionModel')?.value || '').trim();
      const imageModel = (document.getElementById('aiImageModel')?.value || '').trim();
      if (!baseUrl) { toast('先填 Base URL'); break; }
      if (!apiKey && !state.ui.myAiConfig?.configured) { toast('先填 API Key'); break; }
      const body = { baseUrl, visionModel, imageModel };
      if (apiKey) body.apiKey = apiKey;
      await saveMyAiConfig(body);
      toast('自己的模型已保存；新的 AI 调用优先使用它');
      await loadSettingsData();
      const fresh = await getAiStatus().catch(() => null);
      if (fresh) state.ui.aiStatus = fresh;
      render();
      break;
    }
    case 'remove-ai-config':
      await removeMyAiConfig();
      toast('已改回官方模型');
      await loadSettingsData();
      break;
    case 'ai-recognize':
      await runAiRecognize();
      break;
    case 'ai-cutout':
      await runAiCutout();
      break;
    case 'open-avatar':
      openAvatarFromResult();
      break;
    case 'avatar-slot':
      state.ui.avatar.slot = el.dataset.cat || 'top';
      render();
      break;
    case 'avatar-item':
      wearAvatarItem(el.dataset.id || '');
      break;
    case 'avatar-remove':
      {
        const cat = el.dataset.cat || state.ui.avatar.slot;
        delete state.ui.avatar.selection[cat];
        if (state.ui.avatar.transforms) delete state.ui.avatar.transforms[cat];
      }
      render();
      break;
    case 'avatar-base-toggle': {
      const on = state.ui.avatar.showBase === false;
      state.ui.avatar.showBase = on;
      document.querySelectorAll('[data-action="avatar-base-toggle"]').forEach((btn) => {
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', String(on));
        const stateLabel = btn.querySelector('em');
        if (stateLabel) stateLabel.textContent = on ? '开' : '关';
      });
      break;
    }
    case 'avatar-nudge': {
      const av = state.ui.avatar;
      if (!avatarPicked(av.slot)) break;
      av.transforms = av.transforms || {};
      const t = av.transforms[av.slot] || (av.transforms[av.slot] = { dx: 0, dy: 0, scale: 1 });
      t.dx = Math.max(-0.6, Math.min(0.6, (Number(t.dx) || 0) + Number(el.dataset.dx || 0)));
      t.dy = Math.max(-0.9, Math.min(0.9, (Number(t.dy) || 0) + Number(el.dataset.dy || 0)));
      break;
    }
    case 'avatar-scale': {
      const av = state.ui.avatar;
      if (!avatarPicked(av.slot)) break;
      av.transforms = av.transforms || {};
      const t = av.transforms[av.slot] || (av.transforms[av.slot] = { dx: 0, dy: 0, scale: 1 });
      t.scale = Math.max(0.55, Math.min(1.8, (Number(t.scale) || 1) + Number(el.dataset.delta || 0)));
      break;
    }
    case 'avatar-align':
      if (state.ui.avatar.transforms) delete state.ui.avatar.transforms[state.ui.avatar.slot];
      break;
    case 'avatar-reset-all':
      state.ui.avatar.transforms = {};
      break;
    case 'open-tryon':
      openTryon();
      break;
    case 'tryon-run':
      await runTryon();
      break;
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
  state.ui.tryon = null;
  state.ui.aiBusy = '';
  render();
}

/* ---------- 添加 / 编辑 ---------- */

function openEditor(item) {
  state.ui.edit = item
    ? { ...item, occasions: [...(item.occasions || [])] }
    : { id: null, code: null, name: '', category: '', color: '', warmth: 0, occasions: ['日常'], note: '', photo: '', createdAt: null };
  state.ui.screen = 'item';
  state.ui.savingEdit = false;
  state.ui.aiBusy = '';
  state.ui.aiFilled = false;
  render({ newScreen: true });
}

async function handlePhotoFile(file) {
  if (!state.ui.edit) return;
  toast('正在处理图片…');
  const data = await shrinkImage(file);
  if (!state.ui.edit) return;
  state.ui.edit.photo = data;
  state.ui.aiFilled = false;
  render();
  // 不再让用户等识别/抠图：点「放进衣橱」后先保存，AI 在后台继续补齐。
}

function replaceItem(saved) {
  const i = state.items.findIndex((x) => x.id === saved.id);
  if (i >= 0) state.items[i] = saved;
  else state.items.push(saved);
}

function queuePendingAi() {
  for (const it of state.items) if (it.aiPending) kickAiEnrichment(it.id);
}

// 保存后立刻显示在衣橱；这里不阻塞界面，一步步把识别结果、透明底写回。
function kickAiEnrichment(itemId) {
  if (!itemId || aiEnriching.has(itemId)) return;
  if (!state.items.some((x) => x.id === itemId && x.aiPending)) return;
  aiEnriching.add(itemId);
  void (async () => {
    try {
      let cur = state.items.find((x) => x.id === itemId);
      if (!cur || !cur.aiPending) return;
      if (cur.aiPending === 'recognize') {
        const r = await aiRecognize(cur.photo);
        const target = state.items.find((x) => x.id === itemId);
        if (!target || !target.aiPending) return;
        Object.assign(target, {
          name: r.name,
          category: r.category,
          color: r.color,
          warmth: r.warmth,
          occasions: Array.isArray(r.occasions) && r.occasions.length ? r.occasions : target.occasions,
          aiPending: 'cutout',
        });
        state.ui.aiStatus = state.ui.aiStatus ? { ...state.ui.aiStatus, remaining: r.remaining } : state.ui.aiStatus;
        const saved = await saveItem(target);
        replaceItem(saved);
        render();
        toast(`已识别为「${saved.name}」，正在自动抠图…`);
        cur = saved;
      }
      if (cur.aiPending !== 'cutout') return;
      const trimmed = await cutoutAndTrim(cur.photo, cur.name || '');
      const target = state.items.find((x) => x.id === itemId);
      if (!target || !target.aiPending) return;
      target.photo = trimmed;
      target.aiPending = '';
      const saved = await saveItem(target);
      replaceItem(saved);
      render();
      toast(`「${saved.name}」识别并抠好了`);
    } catch (err) {
      console.warn('background ai', err);
      const target = state.items.find((x) => x.id === itemId);
      if (target && target.aiPending) {
        // 该次后台处理失败：先停止「处理中」，保留已经识别出来的字段，之后可手动重试。
        target.aiPending = '';
        if (!target.category) target.name = '待识别';
        try {
          const saved = await saveItem(target);
          replaceItem(saved);
          render();
        } catch {}
      }
      toast(err instanceof ApiError ? err.message : 'AI 后台处理失败，点开单品可以手动填');
    } finally {
      aiEnriching.delete(itemId);
    }
  })();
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
  if (state.ui.savingEdit) return;
  const isNew = !e.id;
  const hasPhoto = !!e.photo;
  // 新单品有照片就可以先存：字段不全也没关系，后台 AI 会补齐。
  const quickAdd = isNew && hasPhoto;
  if (!e.category && !quickAdd) {
    toast('先选一个类别');
    return;
  }
  if (!e.warmth && !quickAdd) {
    toast('选一下厚薄');
    return;
  }
  const needsRecognition = quickAdd && (!e.category || !e.warmth || !e.name || !e.color);
  const alreadyCutout = /^data:image\/(png|webp);base64,/i.test(e.photo || '');
  const aiPending = isNew
    ? (needsRecognition ? 'recognize' : (quickAdd && !alreadyCutout ? 'cutout' : ''))
    : (e.aiPending || '');
  const name = (e.name || '').trim() || (needsRecognition ? '识别中…' : `${e.color || ''}${CAT_LABEL[e.category] || '单品'}`);
  const item = {
    // 先固定 id 和编号：网络慢时重复点「保存」也只会 upsert 同一条，不会多出几件。
    id: e.id || (e._draftId ||= newId()),
    code: e.code || (e._draftCode ||= nextCode()),
    name,
    category: e.category || '',
    color: e.color || '其他',
    warmth: Number(e.warmth) || 3,
    occasions: e.occasions && e.occasions.length ? e.occasions : ['日常'],
    note: e.note || '',
    photo: e.photo || '',
    createdAt: e.createdAt || Date.now(),
    updatedAt: Date.now(),
    aiPending,
  };
  state.ui.savingEdit = true;
  const btn = document.querySelector('[data-action="save-edit"]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = isNew ? '放进衣橱中…' : '保存中…';
  }
  try {
    const saved = await saveItem(item);
    replaceItem(saved);
    state.ui.savingEdit = false;
    state.ui.screen = null;
    state.ui.edit = null;
    render();
    toast(isNew ? (saved.aiPending ? '已放进衣橱，AI 正在后台处理…' : '已放进衣橱') : '改好了');
    if (saved.aiPending) kickAiEnrichment(saved.id);
  } catch (err) {
    state.ui.savingEdit = false;
    const b = document.querySelector('[data-action="save-edit"]');
    if (b) {
      b.disabled = false;
      b.textContent = isNew ? '放进衣橱' : '保存修改';
    }
    throw err;
  }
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
  const st = await deleteItemApi(id);
  useServerState(st);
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
  if (r.saving) return null; // 防连点：同一套搭配只能保存一次
  r.saving = true;
  try {
    const outfit = {
      id: newId(),
      itemIds: [...r.itemIds],
      temp: r.temp,
      scene: r.scene,
      createdAt: Date.now(),
      wornDates: [],
      signature: r.signature,
    };
    const saved = await saveOutfit(outfit);
    state.outfits.unshift(saved);
    r.savedId = outfit.id;
    render();
    toast('已存入图鉴');
    return outfit.id;
  } finally {
    r.saving = false;
  }
}

async function wearResult() {
  const id = await saveResult();
  if (!id) return;
  await markWorn(id);
}

async function markWorn(outfitId) {
  const outfit = state.outfits.find((o) => o.id === outfitId);
  if (!outfit) return;
  const r = await wearOutfitApi(outfitId, dateKey());
  const i = state.outfits.findIndex((o) => o.id === outfitId);
  if (i >= 0) state.outfits[i] = r.outfit;
  if (r.meta) state.meta = r.meta;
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
  const st = await deleteOutfitApi(id);
  useServerState(st);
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
    const actualTemp = Number(cur.temperature_2m);
    const apparentTemp = Number(cur.apparent_temperature);
    if (!Number.isFinite(actualTemp) || !Number.isFinite(apparentTemp)) throw new Error('bad current temperature');
    const weather = {
      city: place.name,
      admin: place.admin1 || '',
      latitude: place.latitude,
      longitude: place.longitude,
      temp: Math.round(actualTemp),
      apparent: Math.round(apparentTemp),
      code: Number(cur.weather_code),
      fetchedAt: Date.now(),
    };
    await patchMeta('weather', weather);
    state.meta.weather = weather;
    state.ui.cityDraft = weather.city;
    if (apply) {
      state.ui.temp = weather.temp;
      await patchMeta('lastTemp', weather.temp);
    }
    if (!silent) toast(`已用 ${weather.city} 的实际气温 ${weather.temp}℃（体感 ${weather.apparent}℃）`);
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
  const r = await addSampleItems(items);
  useServerState(r.state);
  state.ui.catFilter = 'all';
  render();
  toast(r.added ? `已加入 ${r.added} 件示例单品` : '这 26 件示例已经在衣橱里了');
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
  const st = await importData(data);
  useServerState(st);
  state.ui.temp = state.meta.weather?.temp ?? state.meta.lastTemp ?? DEFAULT_TEMP;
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
  const st = await clearData();
  useServerState(st);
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
  state.ready = false;
  state.ui.bootError = '';
  app.innerHTML = `<main class="page"><div class="empty"><div class="empty-icon">${icon('hanger', 40)}</div><h3>正在打开你的衣橱…</h3></div></main>`;
  try {
    const me = await getMe();
    if (me) {
      setCsrfToken(me.csrfToken);
      state.auth = me.user;
      await loadAccountState();
    } else {
      state.auth = null;
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      state.auth = null;
      setCsrfToken('');
    } else {
      state.ui.bootError = err.message || '请检查网络后再试';
    }
  }

  if (!/^#\/(today|closet|looks|me|settings|admin)$/.test(location.hash)) history.replaceState(null, '', '#/today');
  state.route = routeFromHash();
  state.ready = true;
  render({ resetScroll: true });
  if (state.auth) {
    afterRouteEnter();
    maybeRefreshWeather();
  }
}

boot().catch((err) => {
  console.error(err);
  state.ready = true;
  state.ui.bootError = err.message || '启动失败，请稍后再试';
  render();
});

onUnauthorized(() => {
  if (!state.auth) return;
  dropAuth();
  state.route = routeFromHash();
  render({ resetScroll: true });
  toast('登录已过期，请重新登录');
});

// PWA：只在 HTTPS / localhost 下注册。局域网 http:// 打开时不注册，但页面照常可用。
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadingForUpdate) return;
    reloadingForUpdate = true;
    if (state.ui.edit) { toast('有新版本，保存后刷新页面即可用上新版'); return; }
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
    }).catch((err) => console.warn('sw register failed', err));
  });
}
