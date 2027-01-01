// 一身 · 电子衣橱 PWA —— v0.13 账号版（否定词修复 · 叠穿遮挡 · 成图缩略图 · 构建号与新版提示）
// 数据在服务端按账号隔离，浏览器只保留当前登录态。

import {
  ApiError, setCsrfToken, getCsrfToken, onUnauthorized,
  getMe, login, register, logout, resetPassword, getRecoveryInfo, createRecoveryCode,
  getState, saveItem, addSampleItems, removeSampleItems, deleteItem as deleteItemApi,
  saveOutfit, wearOutfit as wearOutfitApi, setCalendarPlan, deleteOutfit as deleteOutfitApi,
  patchMeta, importData, clearData,
  updateProfile, changePassword, listSessions, revokeSession, revokeOtherSessions,
  deleteAccount, getSecurityAudit, getAdminOverview, setUserDisabled,
  getAiStatus, aiRecognize, aiCutout, startAiTryon, getAiJob, listAiJobs,
  getMyAiConfig, saveMyAiConfig, removeMyAiConfig, saveAdminAi,
} from './js/store.js';
import {
  CATS, CAT_LABEL, WARMTHS, WARMTH_LABEL, COLORS, SCENES, DEFAULT_TEMP,
  clamp, tempPlan, weatherLabel, recommend, outfitSignature, describeOutfit,
} from './js/logic.js';
import { makeSampleItems } from './js/sample.js';
import { icon } from './js/icons.js';
import { createAvatarView } from './js/avatar3d.js';
import {
  VIRTUAL_MODELS, DEFAULT_VIRTUAL_MODEL, getVirtualModel,
  BODY_SHAPES, BODY_FITS, BODY_SHAPE_IDS, BODY_FIT_IDS, recommendedModelForProfile,
} from './js/virtual-models.js';

const app = document.getElementById('app');
const ROUTES = ['today', 'calendar', 'closet', 'avatar', 'looks', 'me', 'settings', 'admin'];
const metaContent = (name) => {
  const value = document.querySelector(`meta[name="${name}"]`)?.content || '';
  return value && !value.startsWith('__') ? value : '';
};
const APP_VERSION = metaContent('app-version') || 'v0.12.0';
const APP_BUILD = metaContent('build');

const state = {
  ready: false,
  auth: null,
  cacheVersion: '',
  route: 'today',
  items: [],
  outfits: [],
  meta: {},
  ui: {
    authMode: 'login',
    authBusy: false,
    authLoginEmail: '',
    // 登录/注册/重置报错后保留已填的昵称、恢复码和密码；只放在内存里，不写 localStorage。
    authDraft: { name: '', code: '', password: '', confirm: '' },
    authError: '',
    authNotice: '',
    bootError: '',
    updateAvailable: '',
    offline: false,
    syncing: false,
    settingsLoaded: false,
    recovery: null,
    recoveryCode: '',
    sessions: [],
    audits: [],
    admin: null,
    adminLoading: false,
    aiStatus: null,
    myAiConfig: null,
    avatar: { selection: {}, slot: 'top', transforms: {} },
    renderModel: DEFAULT_VIRTUAL_MODEL,
    calendarWeek: '',
    calendarPickDate: '',
    batch: null,
    bodyDraft: null,
    aiBusy: '',
    aiFilled: false,
    tryon: null,
    aiServerJobs: [],
    aiLocalJobs: [],
    aiDoneUnseen: 0,
    temp: DEFAULT_TEMP,
    scene: '日常',
    requirement: '',
    search: '',
    catFilter: 'all',
    screen: null, // result | item | saved | swap
    result: null,
    edit: null,
    savingEdit: false,
    outfitView: null,
    swap: null,
    cityDraft: '',
    loadingWeather: false,
    modal: null,
  },
};
const aiEnriching = new Set();
let sampleBusy = false;
let avatarView = null;
let avatarImportSeq = 0;
let modalReturnFocus = null;
// AI 上身后台任务：内存里跟踪正在进行的请求，localStorage 只存任务元数据（不存照片/结果）。
const AI_PENDING_KEY = 'yishen.ai.pending.v1';
const aiJobRunners = new Map();
const aiRecentBlobUrls = new Map();
let aiJobsAuthId = '';
const aiWait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 小工具 ---------- */

const pad2 = (n) => String(n).padStart(2, '0');
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dateLabel(d = new Date()) {
  return `${d.getMonth() + 1}月${d.getDate()}日 · 周${'日一二三四五六'[d.getDay()]}`;
}

function dateFromKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** 周一作为一周的开始。 */
function weekStartDate(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return addDays(d, -((d.getDay() + 6) % 7));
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

function sampleCounts() {
  const sample = state.items.filter((it) => it.isSample).length;
  return { sample, real: state.items.length - sample };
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

async function copyText(text) {
  const value = String(text || '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}
  // 非安全上下文/旧浏览器：退回选中文本 + execCommand。
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ---------- 站内确认弹层 ---------- */

function rememberModalFocus() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !el.dataset) return null;
  return { action: el.dataset.action || '', id: el.dataset.id || '', cat: el.dataset.cat || '' };
}

function restoreModalFocus() {
  const saved = modalReturnFocus;
  modalReturnFocus = null;
  if (!saved?.action) return;
  const escAttr = (v) => String(v).replace(/["\\]/g, '\\$&');
  const sel = `[data-action="${escAttr(saved.action)}"]${saved.id ? `[data-id="${escAttr(saved.id)}"]` : ''}${saved.cat ? `[data-cat="${escAttr(saved.cat)}"]` : ''}`;
  const el = document.querySelector(sel);
  if (el instanceof HTMLElement && !el.disabled) el.focus({ preventScroll: true });
}

/* ---------- 全屏 .screen 的焦点管理（与弹层一致：移入、Tab 循环、Esc 退出） ---------- */

function screenFocusables(box) {
  if (!box) return [];
  const sel = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
  return [...box.querySelectorAll(sel)].filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0);
}

function rememberScreenFocus() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !el.closest || !el.closest('.screen')) return null;
  return {
    id: el.id || '',
    action: el.dataset?.action || '',
    dataId: el.dataset?.id || '',
    cat: el.dataset?.cat || '',
  };
}

function restoreScreenFocus(snap) {
  if (!snap) return false;
  const escAttr = (v) => String(v).replace(/["\\]/g, '\\$&');
  let el = snap.id ? document.getElementById(snap.id) : null;
  if (!el && snap.action) {
    el = document.querySelector(`.screen [data-action="${escAttr(snap.action)}"]${snap.dataId ? `[data-id="${escAttr(snap.dataId)}"]` : ''}${snap.cat ? `[data-cat="${escAttr(snap.cat)}"]` : ''}`);
  }
  if (el instanceof HTMLElement && !el.disabled && el.getClientRects().length > 0) {
    el.focus({ preventScroll: true });
    return true;
  }
  return false;
}

function focusScreenFirst() {
  requestAnimationFrame(() => {
    if (state.ui.modal) return;
    const scr = document.querySelector('.screen');
    if (!scr) return;
    if (scr.contains(document.activeElement)) return;
    const first = screenFocusables(scr)[0];
    if (first) first.focus({ preventScroll: true });
    else {
      if (!scr.hasAttribute('tabindex')) scr.setAttribute('tabindex', '-1');
      scr.focus({ preventScroll: true });
    }
  });
}

function focusModal() {
  requestAnimationFrame(() => {
    const input = document.getElementById('modalPassword');
    if (input instanceof HTMLElement && !input.disabled) { input.focus(); return; }
    const confirmBtn = document.querySelector('.modal [data-action="modal-confirm"]');
    if (confirmBtn instanceof HTMLElement && !confirmBtn.disabled) confirmBtn.focus();
  });
}

function openModal({ title, body, confirmLabel = '确认', cancelLabel = '取消', danger = false, password = false, passwordLabel = '当前密码', passwordPlaceholder = '', onSubmit }) {
  modalReturnFocus = rememberModalFocus();
  state.ui.modal = {
    title,
    body,
    confirmLabel,
    cancelLabel,
    danger,
    password,
    passwordLabel,
    passwordPlaceholder,
    onSubmit,
    value: '',
    error: '',
    busy: false,
  };
  render();
  focusModal();
}

function closeModal({ restoreFocus = true } = {}) {
  if (!state.ui.modal) return;
  state.ui.modal = null;
  render();
  if (restoreFocus) restoreModalFocus();
}

async function confirmModal() {
  const m = state.ui.modal;
  if (!m || m.busy) return;
  if (m.password) {
    const input = document.getElementById('modalPassword');
    if (input instanceof HTMLInputElement) m.value = input.value;
    if (!m.value) {
      m.error = '请输入当前密码';
      render();
      focusModal();
      return;
    }
  }
  m.busy = true;
  m.error = '';
  render();
  focusModal();
  try {
    const result = await m.onSubmit?.(m.value);
    if (result === false) {
      m.busy = false;
      render();
      focusModal();
      return;
    }
    state.ui.modal = null;
    render();
    restoreModalFocus();
  } catch (err) {
    console.error(err);
    m.busy = false;
    m.error = err instanceof ApiError ? err.message : (err?.message || '操作没成功，再试一次');
    render();
    focusModal();
  }
}

function renderModal() {
  const m = state.ui.modal;
  if (!m) return '';
  return `<div class="modal-backdrop" data-action="modal-backdrop">
    <section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modalTitle" aria-describedby="modalBody">
      <h3 id="modalTitle">${esc(m.title)}</h3>
      <p class="modal-body" id="modalBody">${esc(m.body)}</p>
      ${m.password ? `<label class="field-label" for="modalPassword">${esc(m.passwordLabel)}
        <input id="modalPassword" class="text-input" type="password" autocomplete="current-password" placeholder="${esc(m.passwordPlaceholder)}" value="${esc(m.value)}" ${m.busy ? 'disabled' : ''}>
      </label>` : ''}
      ${m.error ? `<p class="form-error" role="alert">${esc(m.error)}</p>` : ''}
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="modal-cancel" ${m.busy ? 'disabled' : ''}>${esc(m.cancelLabel)}</button>
        <button type="button" class="btn ${m.danger ? 'btn-danger' : 'btn-primary'}" data-action="modal-confirm" ${m.busy ? 'disabled' : ''}>${m.busy ? '处理中…' : esc(m.confirmLabel)}</button>
      </div>
    </section>
  </div>`;
}

function looksIdFromHash() {
  const m = /^#\/looks\/([^/?#]+)\/?$/.exec(location.hash || '');
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}

function routeFromHash() {
  const h = (location.hash || '').replace(/^#\/?/, '') || 'today';
  if (h === 'looks' || h.startsWith('looks/')) return 'looks';
  return ROUTES.includes(h) ? h : 'today';
}

/* ---------- 账号状态 ---------- */

const STATE_CACHE_KEY = 'yishen.state.v1';

function readStateCache() {
  try {
    const raw = localStorage.getItem(STATE_CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c || !c.user || !c.user.id || !c.state) return null;
    if (!Array.isArray(c.state.items) || !Array.isArray(c.state.outfits) || !c.state.meta || typeof c.state.meta !== 'object') return null;
    return c;
  } catch {
    return null;
  }
}

function saveStateCache(version = state.cacheVersion) {
  if (!state.auth) return;
  try {
    const v = version == null ? '' : String(version);
    localStorage.setItem(STATE_CACHE_KEY, JSON.stringify({
      v: 1,
      user: state.auth,
      csrfToken: getCsrfToken(),
      state: { items: state.items, outfits: state.outfits, meta: state.meta },
      version: v,
      savedAt: Date.now(),
    }));
    state.cacheVersion = v;
  } catch {
    // 本地存储满了或不可用：不影响在线使用。
  }
}

function clearStateCache() {
  state.cacheVersion = '';
  try { localStorage.removeItem(STATE_CACHE_KEY); } catch {}
}

// 把服务端 state 里的展示相关设置同步到界面；silent 时不重置用户正在看的页面。
function hydrateUiFromState({ reset = false } = {}) {
  const w = state.meta.weather;
  const feel = feelsLikeTemp(w);
  state.ui.temp = feel != null
    ? feel
    : Number.isFinite(Number(state.meta.lastTemp))
      ? Number(state.meta.lastTemp)
      : DEFAULT_TEMP;
  state.ui.scene = state.meta.lastScene ?? '日常';
  state.ui.cityDraft = w?.city || '';
  state.ui.renderModel = recommendedModelForProfile(state.meta.bodyProfile) || DEFAULT_VIRTUAL_MODEL;
  if (reset) {
    state.ui.search = '';
    state.ui.catFilter = 'all';
    state.ui.requirement = '';
    state.ui.screen = null;
    state.ui.batch = null;
    state.ui.bodyDraft = null;
    state.ui.calendarWeek = dateKey(weekStartDate());
    state.ui.calendarPickDate = '';
  }
}

// 穿衣服更看重“体感”。有风/湿冷时取实际与体感里较低的那个，并向下取整到滑杆的整数档。
function feelsLikeTemp(w) {
  const actual = Number(w?.temp);
  const apparent = Number(w?.apparent);
  if (Number.isFinite(actual) && Number.isFinite(apparent)) return Math.round(Math.min(actual, apparent));
  if (Number.isFinite(apparent)) return Math.round(apparent);
  if (Number.isFinite(actual)) return Math.round(actual);
  return null;
}

function dropAuth() {
  const droppedUserId = state.auth?.id || '';
  clearStateCache();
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
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = null;
  if (state.ui.batch) state.ui.batch.cancelled = true;
  state.ui.batch = null;
  state.ui.bodyDraft = null;
  state.ui.calendarWeek = '';
  state.ui.calendarPickDate = '';
  state.ui.aiBusy = '';
  state.ui.aiStatus = null;
  state.ui.modal = null;
  state.ui.avatar = { selection: {}, slot: 'top', transforms: {} };
  state.ui.renderModel = DEFAULT_VIRTUAL_MODEL;
  state.ui.authBusy = false;
  state.ui.authError = '';
  state.ui.authMode = 'login';
  state.ui.authDraft = { name: '', code: '', password: '', confirm: '' };
  state.ui.authNotice = '';
  state.ui.recovery = null;
  state.ui.recoveryCode = '';
  state.ui.bootError = '';
  state.ui.offline = false;
  state.ui.syncing = false;
  // 退出/会话失效时把该账号的后台任务元数据也清掉，避免残留到 localStorage 里。
  resetAiJobsUi({ userId: droppedUserId, dropPending: true });
  aiJobsAuthId = '';
  aiEnriching.clear();
  setCsrfToken('');
}

function useServerState(st, { version } = {}) {
  state.items = Array.isArray(st.items) ? st.items : [];
  state.outfits = Array.isArray(st.outfits) ? st.outfits : [];
  state.meta = st.meta && typeof st.meta === 'object' ? st.meta : {};
  // 只有拿到服务端 version 时才允许用它做条件请求；本地改过数据后先失效，
  // 避免下次启动拿旧 version 换回 304 而看不到新数据。
  state.cacheVersion = version == null ? '' : String(version);
  saveStateCache();
}

async function loadAccountState({ version = '', silent = false } = {}) {
  const [st, ai] = await Promise.all([getState(version), getAiStatus().catch(() => null)]);
  if (ai) state.ui.aiStatus = ai;
  if (st && st.__notModified) return { notModified: true };
  useServerState(st, { version: st.version });
  hydrateUiFromState({ reset: !silent });
  if (!silent) queuePendingAi();
  return { notModified: false };
}

function maybeRefreshWeather() {
  const w = state.meta.weather;
  if (w?.city && Date.now() - (w.fetchedAt || 0) > 60 * 60 * 1000) {
    void refreshWeather(w.city, { silent: true, apply: true });
  }
}

async function submitAuth() {
  if (state.ui.authBusy) return;
  const mode = state.ui.authMode;
  const reset = mode === 'reset';
  const email = (document.getElementById('authEmail')?.value || '').trim();
  const password = document.getElementById('authPassword')?.value || '';
  const code = (document.getElementById('authRecoveryCode')?.value || '').trim();
  const again = document.getElementById('authPassword2')?.value || '';
  const name = (document.getElementById('authName')?.value || '').trim();
  // 先把输入框里的值收进内存草稿：校验/接口失败后 render() 会重建表单，
  // 没有草稿的话密码、恢复码、确认密码和昵称都会被清空。草稿不落 localStorage。
  state.ui.authDraft = { name, code, password, confirm: again };
  state.ui.authLoginEmail = email;
  state.ui.authNotice = '';
  if (!email || !password || (reset && !code)) {
    state.ui.authError = reset ? '请填邮箱、恢复码和新密码' : '请填邮箱和密码';
    render();
    return;
  }
  if (reset && password !== again) {
    state.ui.authError = '两次输入的新密码不一样';
    render();
    return;
  }
  state.ui.authBusy = true;
  state.ui.authError = '';
  const btn = document.querySelector('#authForm button[type="submit"]');
  if (btn) { btn.disabled = true; btn.textContent = '请稍等…'; }
  try {
    if (reset) {
      await resetPassword(email, code, password);
      state.ui.authBusy = false;
      state.ui.authMode = 'login';
      state.ui.authLoginEmail = email;
      state.ui.authDraft = { name: '', code: '', password: '', confirm: '' };
      state.ui.authNotice = '密码已重置，请用新密码登录。原恢复码已使用，登录后请到「设置 → 账号恢复码」重新生成。';
      state.ui.authError = '';
      render({ resetScroll: true });
      toast('密码已重置，请用新密码登录；登录后记得重新生成恢复码');
      return;
    }
    const result = mode === 'register'
      ? await register(email, password, name)
      : await login(email, password);
    setCsrfToken(result.csrfToken);
    state.auth = result.user;
    state.ui.authBusy = false;
    state.ui.authMode = 'login';
    state.ui.authLoginEmail = '';
    state.ui.authDraft = { name: '', code: '', password: '', confirm: '' };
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
    const [audits, sessions, ai, myAi, recovery] = await Promise.all([
      getSecurityAudit(), listSessions(), getAiStatus().catch(() => null), getMyAiConfig().catch(() => null),
      getRecoveryInfo().catch(() => null),
    ]);
    if (!state.auth) return;
    state.ui.audits = audits;
    state.ui.sessions = sessions;
    if (ai) state.ui.aiStatus = ai;
    state.ui.myAiConfig = myAi;
    if (recovery) state.ui.recovery = recovery;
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
  // 恢复码明文只在设置页本次停留期间显示；离开设置页就不再留在界面上。
  if (state.route !== 'settings') state.ui.recoveryCode = '';
  ensureAiJobsStarted();
  if (state.route === 'settings') void loadSettingsData();
  else if (state.route === 'admin') void loadAdminData();
}

/* ---------- 页面渲染 ---------- */

function updateBannerHtml() {
  if (!state.ui.updateAvailable) return '';
  return `<div class="net-banner update-banner" role="status"><span>有新版本可用</span><button type="button" class="net-retry" data-action="reload-app">点击刷新</button></div>`;
}

function render(opts = {}) {
  if (!state.ready) return;
  if (!state.auth) {
    document.documentElement.classList.remove('locked');
    app.innerHTML = state.ui.bootError ? renderBootError() : renderAuth();
    window.scrollTo(0, 0);
    return;
  }
  // 试衣页（含快速叠穿）直接可见「最近生成」；看到列表就清掉未读红点。
  if (state.route === 'avatar' && !state.ui.screen) state.ui.aiDoneUnseen = 0;
  disposeAvatarView();
  const winY = window.scrollY;
  const oldScreen = document.querySelector('.screen');
  const oldScreenTop = oldScreen ? oldScreen.scrollTop : 0;
  const focusSnapshot = rememberScreenFocus();

  const hasModal = !!state.ui.modal;
  document.documentElement.classList.toggle('locked', !!(state.ui.screen || hasModal));

  // 图鉴详情用独立地址 #/looks/<id>，刷新或直接打开都能回到同一套。
  if (state.route === 'looks') {
    const id = looksIdFromHash();
    if (id && state.outfits.some((o) => o.id === id)) {
      state.ui.outfitView = id;
      state.ui.screen = 'saved';
    } else if (id || state.ui.screen === 'saved') {
      state.ui.outfitView = null;
      state.ui.screen = null;
    }
    document.documentElement.classList.toggle('locked', !!(state.ui.screen || hasModal));
  }

  let html = '';
  if (state.route === 'today') html = renderToday();
  else if (state.route === 'calendar') html = renderCalendar();
  else if (state.route === 'closet') html = renderCloset();
  else if (state.route === 'avatar') html = renderAvatar();
  else if (state.route === 'looks') html = renderLooks();
  else if (state.route === 'settings') html = renderSettings();
  else if (state.route === 'admin') html = renderAdmin();
  else html = renderMe();

  const screenHtml = state.ui.screen ? renderScreen() : '';
  const netBanner = state.ui.offline
    ? `<div class="net-banner" role="status"><span>${state.ui.syncing ? '正在重新连接…' : '网络较慢，当前显示上次同步的数据'}</span><button type="button" class="net-retry" data-action="retry-sync" ${state.ui.syncing ? 'disabled' : ''}>${state.ui.syncing ? '稍等' : '重试'}</button></div>`
    : '';
  // 衣橱页有悬浮「添加单品」按钮，给 main 留出底部安全空间（样式见 .page.has-fab）。
  app.innerHTML = `<main class="page${state.route === 'closet' ? ' has-fab' : ''}">${updateBannerHtml()}${netBanner}${html}</main>${state.ui.screen ? '' : renderTabbar()}${screenHtml}${hasModal ? renderModal() : ''}`;

  window.scrollTo(0, opts.resetScroll ? 0 : winY);
  const newScreen = document.querySelector('.screen');
  if (newScreen) newScreen.scrollTop = opts.newScreen ? 0 : oldScreenTop;
  // 全屏 .screen 打开时，背景页面（main / tabbar）不可交互、对读屏隐藏；
  // 弹层盖在 .screen 上时，.screen 也一并让位给弹层。
  const modalEl = app.querySelector('.modal');
  if (newScreen || hasModal) {
    for (const el of [app.querySelector('main.page'), app.querySelector('.tabbar')]) {
      if (!el) continue;
      el.inert = true;
      el.setAttribute('aria-hidden', 'true');
    }
  }
  if (newScreen && modalEl) {
    newScreen.inert = true;
    newScreen.setAttribute('aria-hidden', 'true');
  }
  if (newScreen && !hasModal && !restoreScreenFocus(focusSnapshot)) focusScreenFirst();
  if (state.route === 'avatar') void mountAvatarView();
}

function renderTabbar() {
  const tabs = [
    ['today', '今天', 'sun'],
    ['calendar', '日历', 'calendar'],
    ['closet', '衣橱', 'hanger'],
    ['avatar', '试衣', 'sparkle'],
    ['looks', '图鉴', 'book'],
    ['me', '我的', 'user'],
  ];
  return `<nav class="tabbar" aria-label="主导航">${tabs
    .map(
      ([id, label, ic]) =>
        `<a href="#/${id}" class="tab ${state.route === id ? 'is-active' : ''}">${icon(ic, 22)}<span>${label}</span>${id === 'avatar' && state.ui.aiDoneUnseen ? `<span class="tab-badge" aria-label="有新的 AI 生成结果">${state.ui.aiDoneUnseen > 9 ? '9+' : state.ui.aiDoneUnseen}</span>` : ''}</a>`,
    )
    .join('')}</nav>`;
}

function renderScreen() {
  if (state.ui.screen === 'item') return renderEditor();
  if (state.ui.screen === 'batch') return renderBatch();
  if (state.ui.screen === 'body') return renderBodyProfile();
  if (state.ui.screen === 'calendar-pick') return renderCalendarPicker();
  if (state.ui.screen === 'result') return renderResult();
  if (state.ui.screen === 'saved') return renderSavedOutfit();
  if (state.ui.screen === 'swap') return renderSwap();
  if (state.ui.screen === 'tryon') return renderTryon();
  return '';
}

/* ---------- 登录 / 启动 ---------- */

function renderAuth() {
  const mode = state.ui.authMode === 'register' ? 'register' : state.ui.authMode === 'reset' ? 'reset' : 'login';
  const busy = state.ui.authBusy;
  const reset = mode === 'reset';
  return `
    <main class="page auth-page">
      ${updateBannerHtml()}
      <header class="auth-hero">
        <span class="brand-mark"><span class="brand-glyph">${icon('hanger', 16)}</span>一身</span>
        <h1>今天<br><em>穿什么</em><span class="q">？</span></h1>
        <p class="hero-sub">你的衣橱，只有你的账号能看见。</p>
      </header>
      <section class="card auth-card">
        ${reset
          ? `<button type="button" class="back-link auth-back" data-action="auth-mode" data-mode="login">${icon('arrow-left', 16)} 返回登录</button>`
          : `<div class="auth-tabs" role="tablist">
              <button type="button" class="auth-tab ${mode === 'login' ? 'is-active' : ''}" data-action="auth-mode" data-mode="login">登录</button>
              <button type="button" class="auth-tab ${mode === 'register' ? 'is-active' : ''}" data-action="auth-mode" data-mode="register">创建账号</button>
            </div>`}
        ${state.ui.authNotice ? `<p class="form-notice" role="status">${esc(state.ui.authNotice)}</p>` : ''}
        <form id="authForm" class="auth-form" novalidate>
          ${mode === 'register'
            ? `<label class="field-label">昵称（可选）<input id="authName" class="text-input" maxlength="30" autocomplete="nickname" placeholder="怎么称呼你" value="${esc(state.ui.authDraft?.name || '')}"></label>`
            : ''}
          <label class="field-label">邮箱
            <input id="authEmail" class="text-input" type="email" inputmode="email" autocomplete="email" value="${esc(state.ui.authLoginEmail)}" placeholder="you@example.com">
          </label>
          ${reset
            ? `<label class="field-label">恢复码
                <input id="authRecoveryCode" class="text-input recovery-input" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" value="${esc(state.ui.authDraft?.code || '')}">
              </label>`
            : ''}
          <label class="field-label">${reset ? '新密码' : '密码'}
            <input id="authPassword" class="text-input" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" placeholder="${mode === 'login' ? '输入密码' : '至少 8 位，含字母和数字'}" value="${esc(state.ui.authDraft?.password || '')}">
          </label>
          ${reset
            ? `<label class="field-label">再输一次新密码
                <input id="authPassword2" class="text-input" type="password" autocomplete="new-password" placeholder="确认新密码" value="${esc(state.ui.authDraft?.confirm || '')}">
              </label>`
            : ''}
          ${state.ui.authError ? `<p class="form-error" role="alert">${esc(state.ui.authError)}</p>` : ''}
          <button type="submit" class="btn btn-primary btn-block btn-lg" ${busy ? 'disabled' : ''}>${busy ? '请稍等…' : reset ? '重置密码' : mode === 'register' ? '创建账号' : '登录'}</button>
        </form>
        ${reset
          ? `<p class="hint auth-note">恢复码在「设置 → 账号恢复码」生成，只能使用一次；重置后所有设备都需要用新密码重新登录。原恢复码使用后即失效，登录后请到「设置 → 账号恢复码」重新生成。</p>`
          : mode === 'login'
            ? `<div class="auth-forgot-row"><button type="button" class="link-btn" data-action="auth-mode" data-mode="reset">忘记密码？用恢复码重置</button></div>
               <p class="hint auth-note">衣服和照片保存在你的账号里，别的账号看不到。记得在设置里提前生成恢复码。</p>`
            : `<p class="hint auth-note">衣服和照片保存在你的账号里，别的账号看不到。注册后可以在设置里生成恢复码，忘记密码时用来重置。</p>`}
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
  'auth.password_reset': '用恢复码重置密码',
  'auth.password_reset_failed': '恢复码重置失败',
  'account.recovery_create': '生成账号恢复码',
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
  'ai.tryon': 'AI 上身',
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
      <div class="card-top"><span class="kicker">${icon('sparkle', 15)} AI 模型</span><span class="role-pill">${state.ui.aiStatus && !state.ui.aiStatus.official && state.ui.aiStatus.ready ? '我的' : state.ui.aiStatus?.tokenPlan ? '套餐' : '官方'}</span></div>
      ${state.ui.aiStatus
        ? (state.ui.aiStatus.ready
          ? `<p class="ai-name">${esc(state.ui.aiStatus.label)}</p><p class="hint">识别：${esc(state.ui.aiStatus.visionModel)}<br>抠图 / 上身：${esc(state.ui.aiStatus.imageModel)}<br>${aiSettingsQuotaHtml(state.ui.aiStatus)}</p>`
          : '<p class="hint">AI 模型还没有配置。添加单品时手动选类别、颜色和厚薄就能保存；也可以展开下方，填自己的模型。</p>')
        : '<p class="hint">正在加载…</p>'}
      ${state.ui.myAiConfig && state.ui.myAiConfig.configured
        ? `<p class="hint"><b>当前：我的模型</b>（Key …${esc(state.ui.myAiConfig.keyHint)}）</p>`
        : `<p class="hint">${state.ui.aiStatus && state.ui.aiStatus.ready ? (state.ui.aiStatus.tokenPlan ? '当前：Token Plan 套餐（走套餐额度，不消耗按量余额）' : '当前：官方模型（不消耗自己的 Key）') : '当前：还没有可用模型'}</p>`}
      <details class="ai-config">
        <summary>${state.ui.myAiConfig && state.ui.myAiConfig.configured ? '修改自己的模型' : '添加自己的模型（千问 / 百炼 API Key）'}</summary>
        <label class="field-label">Base URL（百炼 workspace / Token Plan 根地址、完整 compatible-mode/v1，或任意 OpenAI 兼容 .../v1）
          <input id="aiBaseUrl" class="text-input" placeholder="https://ws-xxxx.cn-beijing.maas.aliyuncs.com" value="${esc(state.ui.myAiConfig?.baseUrl || '')}">
        </label>
        <label class="field-label">API Key
          <input id="aiApiKey" class="text-input" type="password" autocomplete="off" placeholder="${state.ui.myAiConfig?.configured ? '留空表示保持原来的 Key' : 'sk-...'}">
        </label>
        <label class="field-label">识别模型<input id="aiVisionModel" class="text-input" value="${esc(state.ui.myAiConfig?.visionModel || 'qwen3-vl-plus')}"></label>
        <label class="field-label">抠图 / 上身模型<input id="aiImageModel" class="text-input" value="${esc(state.ui.myAiConfig?.imageModel || 'qwen-image-2.1-pro')}"></label>
        <button type="button" class="btn btn-outline btn-block" data-action="save-ai-config">保存我的模型</button>
        ${state.ui.myAiConfig?.configured ? '<button type="button" class="btn btn-ghost btn-block" data-action="remove-ai-config">不用自己的了，改回官方模型</button>' : ''}
      </details>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('lock', 15)} 修改密码</span></div>
      <label class="field-label">当前密码<input id="pwCurrent" class="text-input" type="password" autocomplete="current-password"></label>
      <label class="field-label">新密码<input id="pwNew" class="text-input" type="password" autocomplete="new-password" placeholder="至少 8 位，含字母和数字"></label>
      <label class="field-label">再输一次<input id="pwConfirm" class="text-input" type="password" autocomplete="new-password"></label>
      <button type="button" class="btn btn-outline btn-block" data-action="change-password">更新密码</button>
      <p class="hint">改完会自动退出其他设备上的登录。</p>
    </section>

    <section class="card me-card" id="recoveryCard">
      <div class="card-top"><span class="kicker">${icon('shield', 15)} 账号恢复码</span><span class="role-pill">${state.ui.recovery?.exists ? '已生成' : (state.ui.settingsLoaded ? '未生成' : '…')}</span></div>
      <p class="hint">忘记密码时，用邮箱 + 恢复码重置密码，衣服和图鉴不会丢。恢复码只显示一次、只能使用一次；重新生成后旧码立即失效。</p>
      ${state.ui.recovery?.exists && state.ui.recovery.createdAt ? `<p class="hint">当前恢复码生成于 ${esc(fmtDateTime(state.ui.recovery.createdAt))}。</p>` : ''}
      ${state.ui.recoveryCode
        ? `<div class="recovery-code-box" role="status">
            <span class="recovery-code-label">请立即抄下或保存，关闭后不再显示</span>
            <code id="recoveryCode" class="recovery-code">${esc(state.ui.recoveryCode)}</code>
            <div class="recovery-code-actions">
              <button type="button" class="btn btn-outline btn-sm" data-action="copy-recovery-code">复制恢复码</button>
              <button type="button" class="btn btn-outline btn-sm" data-action="download-recovery-code">下载 TXT</button>
            </div>
            <p class="hint">不要发给别人；客服或管理员不会向你索要恢复码。</p>
          </div>`
        : ''}
      <label class="field-label">当前密码
        <input id="recoveryPassword" class="text-input" type="password" autocomplete="current-password" placeholder="生成或重新生成前确认本人">
      </label>
      <button type="button" class="btn btn-outline btn-block" data-action="generate-recovery">${state.ui.recovery?.exists ? '重新生成恢复码' : '生成恢复码'}</button>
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
  const aiDailyLimit = Number(ai.dailyLimit) || 30;
  const aiUserLimit = Number(ai.userDailyLimit);
  const aiNewUserLimit = Number(ai.newUserDailyLimit);
  const aiGlobalUsed = Number.isFinite(Number(ai.globalUsed)) ? Math.max(0, Number(ai.globalUsed)) : 0;
  const aiUserLimitText = aiUserLimit > 0
    ? `普通账号每日最多 ${aiUserLimit} 次`
    : '普通账号默认不单独限制（仍受全站总量约束）';
  const aiNewUserLimitText = aiNewUserLimit > 0
    ? `新注册 24 小时内最多 ${aiNewUserLimit} 次`
    : '新注册 24 小时内默认不单独限制（仍受全站总量约束）';
  const isSuperAdmin = Boolean(state.auth.isSuper);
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
      ${isSuperAdmin ? '' : '<p class="hint">官方模型设置只有超级管理员可以修改；这里展示当前配置和用量，输入框已锁定。</p>'}
      <details class="ai-config">
        <summary>官方模型设置（所有用户共用）</summary>
        <label class="field-label">Base URL（百炼 workspace / Token Plan 根地址、完整的 .../compatible-mode/v1；也支持 OpenAI 兼容 .../v1）<input id="adminAiBaseUrl" class="text-input" value="${esc(ai.baseUrl || '')}" ${isSuperAdmin ? '' : 'disabled'}></label>
        <label class="field-label">API Key<input id="adminAiKey" class="text-input" type="password" autocomplete="off" placeholder="留空表示保持原来的 Key" ${isSuperAdmin ? '' : 'disabled'}></label>
        <label class="field-label">识别模型<input id="adminAiVision" class="text-input" value="${esc(ai.visionModel || '')}" ${isSuperAdmin ? '' : 'disabled'}></label>
        <label class="field-label">抠图 / 上身模型<input id="adminAiImage" class="text-input" value="${esc(ai.imageModel || '')}" ${isSuperAdmin ? '' : 'disabled'}></label>
        <label class="field-label">全站每日总次数<input id="adminAiLimit" class="text-input" type="number" min="1" max="500" value="${aiDailyLimit}" ${isSuperAdmin ? '' : 'disabled'}></label>
        <button type="button" class="btn btn-outline btn-block" data-action="save-official-ai" ${isSuperAdmin ? '' : 'disabled'}>保存官方模型</button>
      </details>
      <p class="hint admin-ai-usage">全站今日已用 <b>${aiGlobalUsed}</b> / ${aiDailyLimit} 次。</p>
      <p class="hint">全站每日总次数（全站每日共 ${aiDailyLimit} 次）；${aiUserLimitText}；${aiNewUserLimitText}。管理员不单独收紧，但仍计入全站总量。只有超级管理员能改。</p>
    </section>
    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('users', 15)} 用户</span><a class="link-btn" href="#/settings">设置</a></div>
      ${d.users.map((u) => `<div class="admin-user-row">
        <div>
          <b>${esc(u.email)}</b>${u.isSuper ? '<span class="mini-badge">超级管理员</span>' : u.role === 'admin' ? '<span class="mini-badge">管理员</span>' : ''}${u.disabled ? '<span class="mini-badge is-warn">已停用</span>' : ''}
          <span class="hint">${esc(u.name)} · ${u.itemCount} 件 · ${u.outfitCount} 套 · ${shortDate(u.createdAt)} 加入${u.lastLoginAt ? ` · 最近登录 ${timeAgo(u.lastLoginAt)}` : ''}</span>
        </div>
        ${u.id === state.auth.id || (u.role === 'admin' && (!isSuperAdmin || u.isSuper)) ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-action="admin-toggle-user" data-id="${esc(u.id)}" data-disabled="${u.disabled ? '1' : '0'}">${u.disabled ? '恢复' : '停用'}</button>`}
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
    ? `<button type="button" class="weather-chip" data-action="use-weather" title="点一下按体感温度 · ${weatherLabel(w.code)}">${icon('cloud', 15)} ${esc(w.city)} 体感 ${Math.round(w.apparent)}℃ · 实际 ${Math.round(w.temp)}℃</button>`
    : `<a class="weather-chip plain" href="#/me">去「我的」设城市 →</a>`;
  return `
    <section class="card temp-card">
      <div class="card-top">
        <span class="kicker">${icon('thermometer', 15)} 温度</span>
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
      <h2>先把最常穿的<br>5 件衣服录进来</h2>
      <ol class="starter-steps">
        <li><b>1</b><span>拍一张，或从相册选</span></li>
        <li><b>2</b><span>AI 自动填好，确认或微调</span></li>
        <li><b>3</b><span>回到这里，滑温度 → 搭一套</span></li>
      </ol>
      <a class="btn btn-primary btn-lg btn-block" href="#/closet">去衣橱，添加第一件</a>
      <button type="button" class="btn btn-outline btn-block" data-action="load-sample">没有照片？先载入 26 件示例试试</button>
    </section>`;
}

// 要求输入框里的「@ 选单品」联想：插成「12号」，复用现有 parseRequirement 的编号识别。
function requirementMentionInfo() {
  const ta = document.getElementById('requirement');
  if (!ta) return null;
  const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
  const before = ta.value.slice(0, pos);
  const m = /@([^\s@]*)$/.exec(before);
  if (!m) return null;
  return { ta, start: pos - m[0].length, end: pos, query: m[1], pos };
}

function requirementMentionItems(query) {
  const q = String(query || '').trim().toLowerCase();
  return state.items
    .filter((it) => !it.aiPending && Number(it.code) > 0)
    .filter((it) => {
      if (!q) return true;
      return String(it.code).includes(q)
        || String(it.name || '').toLowerCase().includes(q)
        || String(it.color || '').toLowerCase().includes(q)
        || String(CAT_LABEL[it.category] || '').includes(q);
    })
    .slice(0, 6);
}

function hideRequirementMentions() {
  const box = document.getElementById('reqMentions');
  if (!box) return;
  box.hidden = true;
  box.innerHTML = '';
}

function updateRequirementMentions() {
  const box = document.getElementById('reqMentions');
  if (!box) return;
  const info = requirementMentionInfo();
  if (!info) { hideRequirementMentions(); return; }
  const list = requirementMentionItems(info.query);
  box.hidden = false;
  if (!list.length) {
    box.innerHTML = '<p class="req-mention-empty">没有匹配的单品，可以直接写名称或编号。</p>';
    box.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  box.innerHTML = `<span class="req-mention-tip">选一件写进要求</span>${list.map((it) => `<button type="button" class="req-mention-item" data-action="req-mention" data-id="${esc(it.id)}"><span class="req-mention-code">No.${esc(it.code)}</span><span class="req-mention-name">${esc(it.name || CAT_LABEL[it.category] || '单品')}</span></button>`).join('')}`;
  // @ 联想出现在输入框下方，可能落在首屏外；把候选滚进视口（320/390 小屏也能直接点）。
  box.scrollIntoView?.({ block: 'nearest' });
}

function openRequirementMentions() {
  const ta = document.getElementById('requirement');
  if (!ta) return;
  if (document.activeElement !== ta) ta.focus();
  const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
  const before = ta.value.slice(0, pos);
  if (!/@[^\s@]*$/.test(before)) {
    ta.value = before + '@' + ta.value.slice(pos);
    const next = pos + 1;
    ta.setSelectionRange(next, next);
    state.ui.requirement = ta.value;
  }
  updateRequirementMentions();
}

function insertRequirementMention(id) {
  const info = requirementMentionInfo();
  const ta = info?.ta || document.getElementById('requirement');
  const it = state.items.find((x) => x.id === id);
  if (!ta || !it) return;
  const start = info ? info.start : ta.selectionStart;
  const end = info ? info.end : ta.selectionStart;
  const insert = it.code ? `${it.code}号 ` : `${it.name || ''} `;
  const next = (ta.value.slice(0, start) + insert + ta.value.slice(end)).slice(0, 60);
  ta.value = next;
  state.ui.requirement = next;
  const caret = Math.min(60, start + insert.length);
  ta.focus();
  ta.setSelectionRange(caret, caret);
  hideRequirementMentions();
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
      <div class="req-mention-wrap">
        <textarea id="requirement" class="req-input" rows="2" maxlength="60" placeholder="想穿哪件？比如：12号；不要裙子（输入 @ 选单品）">${esc(state.ui.requirement)}</textarea>
        <div id="reqMentions" class="req-mentions" role="group" aria-label="选择单品" hidden></div>
      </div>
      <div class="req-mention-row">
        <button type="button" class="req-mention-btn" data-action="req-mention-open">@ 选单品</button>
        <span class="hint">也可以直接写「12号」或「不要裙子」</span>
      </div>
      <button type="button" class="btn btn-primary btn-lg btn-block" data-action="recommend">${icon('sparkle', 18)} 直接给我搭一套</button>
    </section>`;
}

function renderQuickStats() {
  const days = new Set(wearLog().map((x) => x.date)).size;
  return `
    <div class="quick-stats">
      <a href="#/closet" class="stat"><strong>${state.items.length}</strong><span>件单品</span></a>
      <a href="#/looks" class="stat"><strong>${state.outfits.length}</strong><span>套图鉴</span></a>
      <a href="#/calendar" class="stat"><strong>${days}</strong><span>天穿过</span></a>
    </div>`;
}

/* ---------- 穿搭日历 ---------- */

function calendarPlan() {
  return Array.isArray(state.meta.calendarPlan) ? state.meta.calendarPlan : [];
}

function calendarWeekStart() {
  const base = state.ui.calendarWeek ? dateFromKey(state.ui.calendarWeek) : new Date();
  return weekStartDate(base);
}

function calendarWeekRangeText(start) {
  const end = addDays(start, 6);
  const left = `${start.getFullYear()}年${start.getMonth() + 1}月${start.getDate()}日`;
  const right = end.getFullYear() === start.getFullYear()
    ? `${end.getMonth() + 1}月${end.getDate()}日`
    : `${end.getFullYear()}年${end.getMonth() + 1}月${end.getDate()}日`;
  return `${left} – ${right}`;
}

function calendarEntryForDate(date) {
  const worn = wearLog().find((x) => x.date === date);
  if (worn) {
    const outfit = worn.outfitId ? state.outfits.find((o) => o.id === worn.outfitId) : null;
    if (outfit) return { kind: 'worn', outfit };
    const items = itemsByIds(worn.itemIds);
    if (items.length) return { kind: 'worn', items };
  }
  const plan = calendarPlan().find((x) => x.date === date);
  const outfit = plan ? state.outfits.find((o) => o.id === plan.outfitId) : null;
  if (outfit) return { kind: 'plan', outfit };
  return null;
}

function calendarCoverHtml(outfit, itemsOverride = null) {
  const items = itemsOverride || itemsByIds(outfit?.itemIds || []);
  const renderUrl = outfit ? tryonRenderUrl(outfit, { thumb: true }) : '';
  if (renderUrl) {
    return `<div class="cal-cover is-render"><img src="${esc(renderUrl)}" alt="" loading="lazy"></div>`;
  }
  if (!items.length) return `<div class="cal-cover cal-cover-empty">${icon('shirt', 22)}</div>`;
  const covers = items.slice(0, 4);
  return `<div class="cal-cover c${Math.min(covers.length, 4)}">${covers
    .map((it) => `<span class="cal-cover-cell">${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="" loading="lazy">` : icon('shirt', 18)}</span>`)
    .join('')}</div>`;
}

function calendarOutfitName(items, fallback = '一套搭配') {
  const names = items.slice(0, 3).map((i) => i.name).filter(Boolean);
  return names.length ? `${names.join('、')}${items.length > 3 ? '…' : ''}` : fallback;
}

function renderCalendar() {
  const start = calendarWeekStart();
  const startKey = dateKey(start);
  const todayKey = dateKey();
  const currentWeek = dateKey(weekStartDate()) === startKey;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const entries = days.map((d) => calendarEntryForDate(dateKey(d)));
  const plannedDays = entries.filter((e, i) => e?.kind === 'plan' && dateKey(days[i]) >= todayKey).length;
  const wornDays = entries.filter((e) => e?.kind === 'worn').length;
  return `
    <header class="page-head">
      <div class="page-head-top">
        <p class="kicker">OUTFIT CALENDAR</p>
        <a class="link-btn" href="#/looks">图鉴 →</a>
      </div>
      <h1>穿搭日历</h1>
      <p class="page-sub">把图鉴里的套装排到某一天；到那天点「今天就穿」，才会留下穿着记录。</p>
    </header>
    <section class="card calendar-card" aria-label="本周穿搭日历">
      <div class="cal-week-nav">
        <button type="button" class="icon-btn" data-action="cal-prev-week" aria-label="上一周">${icon('arrow-left', 20)}</button>
        <button type="button" class="cal-week-title" data-action="cal-this-week" title="回到本周">
          <b>${calendarWeekRangeText(start)}</b>
          <small>${currentWeek ? '本周' : '点一下回到本周'}${plannedDays ? ` · ${plannedDays} 天待穿` : ''}${wornDays ? ` · 已穿 ${wornDays} 天` : ''}</small>
        </button>
        <button type="button" class="icon-btn" data-action="cal-next-week" aria-label="下一周">${icon('arrow-right', 20)}</button>
      </div>
      <div class="calendar-days">${days.map((d) => renderCalendarDay(d, todayKey)).join('')}</div>
    </section>
    ${renderCalendarShelf()}
    ${!state.outfits.length
      ? `<div class="empty small"><p>图鉴里还没有套装，先去搭一套再来排日历。</p><a class="btn btn-outline btn-sm" href="#/today">去搭一套</a></div>`
      : `<p class="tiny-note center cal-footnote">排期只是计划，不会计入「穿过」；真正在那天点了「今天就穿」，才会记进穿着记录和统计。${aiAvailable() ? '没有 AI 上身封面时，可以点那天的「AI 上身封面」按需生成；同一套同一模特会复用缓存。' : '当前没有配置 AI，日历用单品抠图封面展示。'}</p>`}`;
}

function renderCalendarDay(date, todayKey) {
  const key = dateKey(date);
  const isToday = key === todayKey;
  const entry = calendarEntryForDate(key);
  const dow = '一二三四五六日'[(date.getDay() + 6) % 7];
  const items = entry?.outfit ? itemsByIds(entry.outfit.itemIds) : (entry?.items || []);
  const renderUrl = entry?.outfit ? tryonRenderUrl(entry.outfit, { thumb: true }) : '';
  let body;
  if (!entry) {
    body = `<button type="button" class="cal-empty-btn" data-action="cal-open-pick" data-date="${key}">${icon('plus', 18)}<span>排一套</span></button>`;
  } else {
    const names = calendarOutfitName(items);
    const isWorn = entry.kind === 'worn';
    const outfitId = entry.outfit?.id || '';
    body = `
      <div class="cal-entry">
        ${outfitId
          ? `<button type="button" class="cal-cover-btn" data-action="view-outfit" data-id="${esc(outfitId)}" aria-label="查看这套搭配">${calendarCoverHtml(entry.outfit)}</button>`
          : `<span class="cal-cover-btn">${calendarCoverHtml(null, items)}</span>`}
        <div class="cal-info">
          <div class="cal-info-top">
            <span class="cal-kind ${isWorn ? 'is-worn' : 'is-plan'}">${isWorn ? '已穿' : '计划'}</span>
            ${renderUrl ? `<span class="cal-ai-tag">${icon('sparkle', 10)} AI 上身</span>` : ''}
            ${entry.outfit?.scene ? `<span class="cal-scene">${esc(entry.outfit.scene)}</span>` : ''}
          </div>
          ${outfitId
            ? `<button type="button" class="cal-outfit-name" data-action="view-outfit" data-id="${esc(outfitId)}">${esc(names)}</button>`
            : `<div class="cal-outfit-name">${esc(names)}</div>`}
          <div class="cal-actions">
            ${!isWorn && isToday && outfitId ? `<button type="button" class="btn btn-primary btn-sm" data-action="wear-outfit" data-id="${esc(outfitId)}">今天就穿</button>` : ''}
            ${!isWorn ? `<button type="button" class="btn btn-outline btn-sm" data-action="cal-open-pick" data-date="${key}">换一套</button>
              <button type="button" class="btn btn-ghost btn-sm" data-action="cal-clear-day" data-date="${key}">取消</button>` : ''}
            ${aiAvailable() && !renderUrl && outfitId ? `<button type="button" class="btn btn-outline btn-sm" data-action="cal-generate" data-id="${esc(outfitId)}">${icon('sparkle', 14)} AI 上身封面</button>` : ''}
          </div>
        </div>
      </div>`;
  }
  return `<div class="cal-day ${isToday ? 'is-today' : ''} ${entry ? `has-${entry.kind}` : 'is-empty'}" data-cal-date="${key}">
    <div class="cal-date">
      <span class="cal-dow">周${dow}</span>
      <b class="cal-num">${date.getDate()}</b>
      <small>${date.getMonth() + 1}月</small>
      ${isToday ? '<span class="cal-today-tag">今天</span>' : ''}
    </div>
    <div class="cal-body">${body}</div>
  </div>`;
}

function renderCalendarShelf() {
  if (!state.outfits.length) return '';
  const looks = [...state.outfits].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return `<section class="cal-shelf" aria-label="图鉴套装">
    <div class="cal-shelf-head"><span class="kicker">图鉴套装</span><span class="hint">拖到日期；手机点日期里的「排一套」</span></div>
    <div class="cal-shelf-rail">${looks.map((o) => {
      const items = itemsByIds(o.itemIds);
      return `<button type="button" class="cal-shelf-card" draggable="true" data-calendar-look="${esc(o.id)}" data-action="view-outfit" data-id="${esc(o.id)}">
        ${calendarCoverHtml(o)}
        <span class="cal-shelf-name">${esc(calendarOutfitName(items))}</span>
        <small>${o.temp}℃${o.scene ? ` · ${esc(o.scene)}` : ''}</small>
      </button>`;
    }).join('')}</div>
  </section>`;
}

function renderCalendarPicker() {
  const date = state.ui.calendarPickDate || dateKey();
  const d = dateFromKey(date);
  const looks = [...state.outfits].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="给这一天排一套">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">给 ${d.getMonth() + 1}月${d.getDate()}日排一套</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <p class="hint">点一套放进去；如果那天已经排了别的，会换成这套。</p>
        ${looks.length
          ? `<div class="cal-pick-list">${looks.map(renderCalendarPickCard).join('')}</div>`
          : `<div class="empty small"><p>图鉴里还没有套装。</p><a class="btn btn-outline btn-sm" href="#/today">去搭一套</a></div>`}
      </div>
    </section>`;
}

function renderCalendarPickCard(o) {
  const items = itemsByIds(o.itemIds);
  const renderUrl = tryonRenderUrl(o, { thumb: true });
  return `<button type="button" class="cal-pick-row" data-action="cal-pick-outfit" data-id="${esc(o.id)}">
    ${calendarCoverHtml(o)}
    <span class="cal-pick-info">
      <b>${esc(calendarOutfitName(items))}</b>
      <small>${o.temp}℃${o.scene ? ` · ${esc(o.scene)}` : ''} · ${items.length} 件${renderUrl ? ' · 有 AI 上身' : ''}</small>
    </span>
    ${icon('chevron-right', 16)}
  </button>`;
}

function shiftCalendarWeek(delta) {
  const start = calendarWeekStart();
  state.ui.calendarWeek = dateKey(addDays(start, delta * 7));
  render();
}

function openCalendarPick(date) {
  state.ui.calendarPickDate = date;
  state.ui.screen = 'calendar-pick';
  state.ui.batch = null;
  render({ newScreen: true });
}

async function scheduleOutfit(date, outfitId) {
  if (!state.outfits.some((o) => o.id === outfitId)) return;
  const r = await setCalendarPlan(date, outfitId);
  if (r?.meta) state.meta = r.meta;
  if (state.ui.screen === 'calendar-pick') state.ui.screen = null;
  state.ui.calendarPickDate = '';
  render();
  const d = dateFromKey(date);
  toast(`已排到 ${d.getMonth() + 1}月${d.getDate()}日`);
}

async function clearCalendarDay(date) {
  const r = await setCalendarPlan(date, '');
  if (r?.meta) state.meta = r.meta;
  render();
  toast('已取消这一天的排期');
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
        <p>先录 5 件最常穿的，就够搭出第一套了。<br>系统知道你有些什么，才搭得出来。</p>
        <button type="button" class="btn btn-primary btn-lg" data-action="add-item">${icon('plus', 18)} 添加第一件</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="batch-add">${icon('image', 16)} 批量添加（一次最多 9 张）</button>
        <button type="button" class="btn btn-outline btn-block" data-action="load-sample">先载入示例衣橱试试</button>
      </div>`;
  }

  const counts = { all: state.items.length };
  for (const c of CATS) counts[c.id] = state.items.filter((i) => i.category === c.id).length;
  const sc = sampleCounts();
  const chip = (id, label) =>
    `<button type="button" class="chip ${state.ui.catFilter === id ? 'is-active' : ''}" data-action="cat-filter" data-cat="${id}">${label} <span class="chip-count">${counts[id]}</span></button>`;

  return `
    <header class="page-head">
      <div class="page-head-top">
        <p class="kicker">MY WARDROBE</p>
        <div class="page-head-actions">
          <button type="button" class="text-btn" data-action="batch-add">${icon('image', 17)} 批量</button>
          <button type="button" class="text-btn" data-action="add-item">${icon('plus', 17)} 添加</button>
        </div>
      </div>
      <h1>我的衣橱</h1>
      <p class="page-sub">已录入 <b>${state.items.length}</b> 件${sc.sample ? `（其中示例 ${sc.sample} 件、你自己的 ${sc.real} 件）` : ''}，想到一件加一件。</p>
    </header>
    ${sc.sample ? `<div class="sample-banner" role="status">
      ${icon('sparkle', 16)}<span>这 ${sc.sample} 件是示例单品${sc.real ? `，另有 ${sc.real} 件是你自己的实物` : ''}，会一起参与推荐和统计。</span>
      <button type="button" class="text-btn danger" data-action="remove-samples">移除全部示例</button>
    </div>` : ''}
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
          ${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="" loading="lazy">` : `<span class="photo-fallback">${icon('shirt', 34)}</span>`}
          <span class="item-code">${it.aiPending ? 'AI 处理中' : `No.${it.code}`}</span>
        </div>
        <div class="item-name">${esc(it.name || '识别中…')}</div>
        <div class="item-meta">${it.aiPending ? (it.aiPending === 'recognize' ? '后台识别分类、颜色中…' : '后台抠透明底中…') : `${CAT_LABEL[it.category] || '未分类'} · ${esc(it.color || '未设颜色')} · ${WARMTH_LABEL[it.warmth] || '未设厚薄'}`}</div>
      </button>`,
    )
    .join('')}</div>`;
}

/* ---------- 添加 / 编辑单品 ---------- */

function aiAvailable() {
  return Boolean(state.ui.aiStatus && state.ui.aiStatus.ready);
}

function aiLimitPhrase(ai) {
  const limit = Number(ai?.limit);
  return limit > 0 ? `每账号每天最多 ${limit} 次` : '';
}

// 用户侧只说明「我的剩余」和「每账号每日上限」，不暴露全站池。
function aiSettingsQuotaHtml(ai) {
  if (!ai) return '';
  if (ai.official === false && ai.ownConfigured) return '使用你自己的 Key，不占官方每日额度。';
  const limitText = aiLimitPhrase(ai);
  const notes = ['识别、抠图、AI 上身共用', ai.tokenPlan ? '套餐总量以百炼控制台为准' : '不用自己填 Key'];
  const detail = limitText ? `${limitText}；${notes.join('；')}` : notes.join('；');
  return `今天还能用 <b>${ai.remaining ?? '—'}</b> 次（${detail}）。`;
}

function aiTryonQuotaText(ai) {
  if (ai && ai.official === false && ai.ownConfigured) return '当前使用我的模型，不占官方额度';
  const limitText = aiLimitPhrase(ai);
  return `今天还能用 ${ai?.remaining ?? '—'} 次${limitText ? `（${limitText}）` : ''}`;
}

// 自配 Key：没有官方每日次数，不要显示「还剩 0 次 / 上限 0 次」。
function aiOwnKeyQuotaText(ai) {
  if (ai && ai.official === false && ai.ownConfigured) return '使用自己的模型，不占官方额度';
  return '';
}

// 名称里已经带颜色时，不再把颜色拼一遍（避免「米色米色单排三扣羊毛大衣」）。
function taobaoSearchQuery(e) {
  const name = String(e?.name || '').trim();
  const color = String(e?.color || '').trim();
  if (!name) return color && color !== '其他' ? color : (CAT_LABEL[e?.category] || '衣服');
  if (!color || color === '其他') return name;
  const base = color.replace(/色$/, '');
  if (name.startsWith(color) || (base && name.startsWith(base))) return name;
  return color + name;
}

function renderEditor() {
  const e = state.ui.edit;
  if (!e) return '';
  const aiReady = aiAvailable();
  const quotaLimit = aiLimitPhrase(state.ui.aiStatus);
  const quotaSuffix = aiReady && state.ui.aiStatus?.official
    ? ` · 今天还能用 ${state.ui.aiStatus.remaining} 次${quotaLimit ? `（${quotaLimit}）` : ''}`
    : '';
  let aiHint = '';
  if (e.photo) {
    if (state.ui.aiBusy === 'cutout') aiHint = '正在抠图，大约要等几十秒…';
    else if (state.ui.aiBusy === 'recognize') aiHint = 'AI 正在识别这件衣服，几秒后自动填好名称、类别、颜色和厚薄…';
    else if (!aiReady) aiHint = 'AI 未配置：填好类别和厚薄再保存，衣服照样能进推荐和试衣。';
    else if (state.ui.aiFilled) aiHint = `AI 已帮你填好，确认或微调后点「放进衣橱」；保存后会自动抠透明底${quotaSuffix}`;
    else aiHint = `选好照片后 AI 会自动填写名称、类别、颜色和厚薄，也可以自己改${quotaSuffix}`;
  }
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

        ${e.photo ? `<p class="hint ai-hint">${esc(aiHint)}</p>` : ''}
        <details class="ai-manual" ${state.ui.aiBusy ? 'open' : ''} ${aiReady ? '' : 'hidden'}>
          <summary>识别不准？手动重新识别 / 抠图</summary>
          <div class="ai-tools">
            <button type="button" class="btn btn-outline btn-sm" data-action="ai-recognize" ${(!aiReady || state.ui.aiBusy || state.ui.savingEdit) ? 'disabled' : ''}>${icon('sparkle', 16)} ${state.ui.aiBusy === 'recognize' ? 'AI 识别中…' : state.ui.aiFilled ? '重新识别' : 'AI 帮我填'}</button>
            <button type="button" class="btn btn-outline btn-sm" data-action="ai-cutout" ${(!aiReady || state.ui.aiBusy || state.ui.savingEdit) ? 'disabled' : ''}>${icon('sparkle', 16)} ${state.ui.aiBusy === 'cutout' ? 'AI 抠图中…' : state.ui.aiFilled ? '重新抠图' : 'AI 抠透明底'}</button>
          </div>
        </details>
        ${(e.name || e.category) ? `<p class="tiny-note ai-search">在别处看到喜欢的？<a href="https://s.taobao.com/search?q=${encodeURIComponent(taobaoSearchQuery(e))}" target="_blank" rel="noopener">去淘宝搜同款</a></p>` : ''}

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
          <button type="button" class="btn btn-primary btn-lg grow" data-action="save-edit" ${(state.ui.savingEdit || state.ui.aiBusy === 'recognize') ? 'disabled' : ''}>${state.ui.savingEdit ? (e.id ? '保存中…' : '放进衣橱中…') : state.ui.aiBusy === 'recognize' ? 'AI 识别中…' : (e.id ? '保存修改' : '放进衣橱')}</button>
        </div>
      </div>
    </section>`;
}

/* ---------- 批量添加 1–9 张 ---------- */

function batchStatusText(entry, ai) {
  switch (entry.status) {
    case 'recognizing': return 'AI 正在识别名称、类别和颜色…';
    case 'cutout': return '正在抠透明底…';
    case 'saving': return '正在保存…';
    case 'done': return entry.warning ? '已加入衣橱 · 抠图没成功，暂时保留原图' : '已加入衣橱';
    case 'error': return '这张没处理成功';
    case 'queued': return '排队中';
    default: return ai ? '等待开始' : (entry.category && entry.warmth ? '已填好，可以加入' : '请选类别和厚薄');
  }
}

function renderBatchEntry(entry, index, ai, b) {
  const canRemove = !b.started && entry.status === 'ready' && !b.busy;
  const locked = b.busy || b.started;
  return `<div class="batch-row ${entry.status === 'done' ? 'is-done' : ''} ${entry.status === 'error' ? 'is-error' : ''}">
    <div class="batch-thumb">
      ${(entry.thumb || entry.photo) ? `<img src="${esc(entry.thumb || entry.photo)}" alt="">` : icon('image', 24)}
      <span class="batch-index">${index + 1}</span>
    </div>
    <div class="batch-main">
      <div class="batch-row-top">
        <b>${esc(entry.name || (ai ? '等待识别' : `新单品 ${index + 1}`))}</b>
        ${entry.status === 'done' ? `<span class="batch-badge">${icon('check', 12)} 已加入</span>` : ''}
        ${canRemove ? `<button type="button" class="batch-remove" data-action="batch-remove" data-key="${esc(entry.key)}" aria-label="移除这张照片">${icon('x', 16)}</button>` : ''}
      </div>
      <div class="batch-status">${batchStatusText(entry, ai)}</div>
      ${!ai && entry.status !== 'done' ? `<div class="batch-fields">
        <select class="batch-select" data-batch-field="category" data-key="${esc(entry.key)}" aria-label="类别" ${locked ? 'disabled' : ''}>
          <option value="">选类别</option>
          ${CATS.map((c) => `<option value="${c.id}" ${entry.category === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}
        </select>
        <select class="batch-select" data-batch-field="warmth" data-key="${esc(entry.key)}" aria-label="厚薄" ${locked ? 'disabled' : ''}>
          <option value="">选厚薄</option>
          ${WARMTHS.map((w) => `<option value="${w.v}" ${Number(entry.warmth) === w.v ? 'selected' : ''}>${w.label}</option>`).join('')}
        </select>
      </div>` : ''}
      ${entry.status === 'error' ? `<div class="batch-error">
        <span>${esc(entry.error || '处理失败')}</span>
        <button type="button" class="btn btn-outline btn-sm" data-action="batch-retry" data-key="${esc(entry.key)}" ${b.busy ? 'disabled' : ''}>${icon('refresh', 14)} 重试这张</button>
      </div>` : ''}
      ${entry.status === 'done' && entry.warning ? `<div class="batch-error batch-warning">
        <span>${esc(entry.warning)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-action="batch-retry" data-key="${esc(entry.key)}" ${b.busy ? 'disabled' : ''}>${icon('refresh', 14)} 重试抠图</button>
      </div>` : ''}
    </div>
  </div>`;
}

function renderBatch() {
  const b = state.ui.batch;
  if (!b) return '';
  const ai = aiAvailable();
  const ownKeyText = aiOwnKeyQuotaText(state.ui.aiStatus);
  const entries = b.entries;
  const done = entries.filter((e) => e.status === 'done').length;
  const remaining = entries.length - done;
  const failed = entries.filter((e) => e.status === 'error').length;
  const started = done > 0;
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="批量添加单品">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">批量添加</span>
        <span class="screen-code">${entries.length}/9</span>
      </header>
      <div class="screen-body">
        <p class="hint">一次最多 9 张，每张照片当作一件单品。${ai ? 'AI 会逐张识别并抠图，失败的那张可以单独重试。' : '当前没有配置 AI：给每张选好类别和厚薄，再一起放进衣橱。'}</p>
        ${ai ? `<p class="batch-quota">${icon('sparkle', 14)} ${ownKeyText ? `识别和抠图${ownKeyText}。` : `识别和抠图会消耗今日额度${state.ui.aiStatus?.remaining != null ? `，还剩 ${state.ui.aiStatus.remaining} 次` : ''}${aiLimitPhrase(state.ui.aiStatus) ? `（${aiLimitPhrase(state.ui.aiStatus)}）` : ''}${state.ui.aiStatus?.tokenPlan ? '（应用内上限，套餐用量以百炼控制台为准）' : ''}。`}</p>` : ''}
        ${!entries.length
          ? `<label class="photo-empty batch-upload">${icon('image', 30)}<span>选 1–9 张衣物照片</span><small>可以一次多选，之后还能再加</small><input id="batchPhotos" type="file" accept="image/*" multiple hidden></label>`
          : `<div class="batch-list">${entries.map((e, i) => renderBatchEntry(e, i, ai, b)).join('')}</div>`}
        ${entries.length && entries.length < 9 && !b.busy
          ? `<label class="btn btn-outline btn-block batch-more">${icon('plus', 16)} 再加几张<input id="batchPhotos" type="file" accept="image/*" multiple hidden></label>`
          : ''}
        ${entries.length && remaining > 0
          ? `<button type="button" class="btn btn-primary btn-lg btn-block" data-action="batch-start" ${b.busy ? 'disabled' : ''}>${b.busy ? `${icon('refresh', 16)} 正在逐张处理…` : (failed ? `继续处理失败项（${remaining} 件）` : (ai ? `开始识别并加入（${remaining} 件）` : `全部放进衣橱（${remaining} 件）`))}</button>`
          : ''}
        ${failed ? `<p class="hint center batch-summary">${done} 件已加入，${failed} 张失败；点失败那张的「重试这张」就好，已加入的不会重复。</p>` : ''}
        ${started && remaining === 0 ? `<button type="button" class="btn btn-outline btn-block" data-action="close-screen">完成，回衣橱</button>` : ''}
        ${b.busy ? `<p class="hint center">正在逐张处理，先别关页面；也可以离开，处理会在后台继续。</p>` : ''}
        ${!b.busy && !entries.length ? `<p class="tiny-note center">照片会压缩后存进你的衣橱，别的账号看不到。</p>` : ''}
        ${!ai && entries.length && !b.busy && remaining > 0 ? `<p class="tiny-note center">名称会先用「颜色 + 类别」自动起，加入后可以点开单品改名称、颜色和场合。</p>` : ''}
      </div>
    </section>`;
}

function rerenderBatch() {
  if (state.ui.screen === 'batch') render();
}

function openBatch() {
  if (state.ui.savingEdit) return;
  const existing = state.ui.batch;
  if (existing && (existing.busy || existing.entries.some((e) => e.status === 'error'))) {
    state.ui.screen = 'batch';
    state.ui.edit = null;
    render({ newScreen: true });
    return;
  }
  state.ui.batch = { entries: [], busy: false, started: false };
  state.ui.screen = 'batch';
  state.ui.edit = null;
  state.ui.bodyDraft = null;
  state.ui.calendarPickDate = '';
  render({ newScreen: true });
}

async function addBatchPhotos(files) {
  const b = state.ui.batch;
  if (!b || b.busy) return;
  const list = [...files];
  if (!list.length) return;
  const room = 9 - b.entries.length;
  if (room <= 0) { toast('一批最多 9 张，先处理完这一批'); return; }
  if (list.length > room) toast(`一批最多 9 张，先读取前 ${room} 张`);
  const selected = list.slice(0, room);
  b.started = false;
  let failed = 0;
  for (const file of selected) {
    try {
      const data = await shrinkImage(file);
      let thumb = '';
      try { thumb = await makeThumbDataUri(data); } catch {}
      b.entries.push({
        key: newId(), id: newId(), photo: data, thumb,
        name: '', category: '', color: '其他', warmth: 0, occasions: ['日常'], note: '',
        status: 'ready', error: '', stage: '', createdAt: Date.now(),
      });
    } catch (err) {
      failed += 1;
      console.warn('batch photo', err);
    }
    rerenderBatch();
  }
  if (failed) toast(`${failed} 张图片读不出来，已跳过`);
}

async function processBatchEntry(entry) {
  const b = state.ui.batch;
  if (b?.cancelled) return { ok: false };
  if (!aiAvailable()) {
    entry.status = 'saving';
    entry.error = '';
    rerenderBatch();
    try {
      let item = state.items.find((x) => x.id === entry.id);
      if (!item) {
        entry.code ||= nextCode();
        item = {
          id: entry.id,
          code: entry.code,
          name: `${entry.color || ''}${CAT_LABEL[entry.category] || '单品'}`,
          category: entry.category,
          color: entry.color || '其他',
          warmth: Number(entry.warmth) || 3,
          occasions: [...(entry.occasions || ['日常'])],
          note: entry.note || '',
          photo: entry.photo,
          thumb: entry.thumb || '',
          createdAt: entry.createdAt || Date.now(),
          updatedAt: Date.now(),
          aiPending: '',
        };
      }
      const saved = await saveItem(item);
      replaceItem(saved);
      entry.name = saved.name;
      entry.code = saved.code;
      entry.savedId = saved.id;
      entry.status = 'done';
      rerenderBatch();
      return { ok: true };
    } catch (err) {
      entry.status = 'error';
      entry.error = err instanceof ApiError ? err.message : '保存失败，再试一次';
      rerenderBatch();
      return { ok: false, error: err };
    }
  }

  // AI 模式：先把这件以「识别中」存下来，再逐张识别、抠图；失败时保留已识别字段，单独重试。
  let item = state.items.find((x) => x.id === entry.id);
  if (!item) {
    entry.status = 'saving';
    entry.error = '';
    rerenderBatch();
    entry.code ||= nextCode();
    item = {
      id: entry.id,
      code: entry.code,
      name: '识别中…',
      category: '',
      color: '其他',
      warmth: 3,
      occasions: ['日常'],
      note: '',
      photo: entry.photo,
      thumb: entry.thumb || '',
      createdAt: entry.createdAt || Date.now(),
      updatedAt: Date.now(),
      aiPending: 'recognize',
    };
    try {
      const saved = await saveItem(item);
      replaceItem(saved);
      item = saved;
      entry.savedId = saved.id;
    } catch (err) {
      entry.status = 'error';
      entry.error = err instanceof ApiError ? err.message : '保存失败，再试一次';
      rerenderBatch();
      return { ok: false, error: err };
    }
  }

  if (!item.aiPending) {
    // 上次失败时后台流程把 aiPending 清掉了；重试要接着失败的阶段继续。
    const stage = entry.stage === 'cutout' ? 'cutout' : 'recognize';
    entry.status = stage === 'cutout' ? 'cutout' : 'recognizing';
    entry.error = '';
    rerenderBatch();
    try {
      const saved = await saveItem({ ...item, aiPending: stage });
      replaceItem(saved);
      item = saved;
    } catch (err) {
      entry.status = 'error';
      entry.error = err instanceof ApiError ? err.message : '保存失败，再试一次';
      rerenderBatch();
      return { ok: false, error: err };
    }
  }

  entry.status = item.aiPending === 'cutout' ? 'cutout' : 'recognizing';
  entry.error = '';
  rerenderBatch();
  let res = await kickAiEnrichment(item.id, { silent: true });
  if (!res && aiEnriching.has(item.id)) {
    // 极少数情况下已有后台任务在跑，等它结束再读结果。
    for (let i = 0; i < 120 && aiEnriching.has(item.id); i++) await new Promise((r) => setTimeout(r, 500));
    const final = state.items.find((x) => x.id === entry.id);
    res = final && !final.aiPending ? { ok: true, item: final } : { ok: false, stage: 'cutout', error: new Error('AI 处理中断') };
  }
  if (res?.ok) {
    const final = state.items.find((x) => x.id === entry.id);
    entry.name = final?.name || entry.name;
    entry.code = final?.code || entry.code;
    entry.savedId = entry.id;
    entry.stage = '';
    entry.warning = '';
    entry.status = 'done';
    rerenderBatch();
    return { ok: true };
  }
  // 识别已经成功、只是透明底没抠出来：这件已经可用，先按原图加入衣橱，
  // 不让一次抠图失败把整件单品说成「失败」；行内仍保留「重试抠图」。
  const final = state.items.find((x) => x.id === entry.id);
  if (res?.stage === 'cutout' && final && !final.aiPending && final.category
    && final.name && !['待识别', '识别中…'].includes(final.name)) {
    entry.name = final.name;
    entry.category = final.category;
    entry.code = final.code;
    entry.savedId = entry.id;
    entry.stage = 'cutout';
    entry.warning = '识别好了，但透明底没抠出来，暂时保留原图；可以点「重试抠图」。';
    entry.status = 'done';
    entry.error = '';
    rerenderBatch();
    return { ok: true, warning: true };
  }
  entry.status = 'error';
  entry.stage = res?.stage || entry.stage || 'recognize';
  entry.error = res?.error instanceof Error ? res.error.message : (res?.error || 'AI 处理失败');
  rerenderBatch();
  return { ok: false, error: res?.error };
}

async function startBatch() {
  const b = state.ui.batch;
  if (!b || b.busy || !b.entries.length) return;
  const pending = b.entries.filter((e) => e.status !== 'done');
  if (!pending.length) return;
  if (!aiAvailable()) {
    const incomplete = pending.find((e) => !CAT_LABEL[e.category] || !Number(e.warmth));
    if (incomplete) { toast('先给每张照片选好类别和厚薄'); return; }
  }
  b.busy = true;
  b.started = true;
  b.cancelled = false;
  rerenderBatch();
  let added = 0;
  let failed = 0;
  try {
    for (const entry of b.entries) {
      if (b.cancelled) break;
      if (entry.status === 'done') continue;
      const res = await processBatchEntry(entry);
      if (res.ok) added += 1;
      else failed += 1;
    }
  } finally {
    b.busy = false;
    rerenderBatch();
    if (!state.ui.screen) render();
    if (failed) toast(`已加入 ${added} 件，${failed} 张失败；可以点失败那张重试`);
    else if (added) toast(`已加入 ${added} 件，衣橱准备好了`);
  }
}

async function retryBatchEntry(key) {
  const b = state.ui.batch;
  const entry = b?.entries.find((e) => e.key === key);
  if (!b || !entry || b.busy || (entry.status === 'done' && !entry.warning)) return;
  b.busy = true;
  b.started = true;
  entry.warning = '';
  rerenderBatch();
  try {
    const res = await processBatchEntry(entry);
    if (res.ok) toast(`「${entry.name || '单品'}」已加入衣橱`);
  } finally {
    b.busy = false;
    rerenderBatch();
  }
}

function removeBatchEntry(key) {
  const b = state.ui.batch;
  if (!b || b.busy || b.started) return;
  b.entries = b.entries.filter((e) => e.key !== key);
  render();
}

function setBatchField(key, field, value) {
  const b = state.ui.batch;
  const entry = b?.entries.find((e) => e.key === key);
  if (!b || !entry || b.busy || b.started) return;
  if (field === 'category') entry.category = CAT_LABEL[value] ? value : '';
  else if (field === 'warmth') entry.warmth = Number(value) || 0;
  render();
}

/* ---------- 试衣间 ---------- */

function seedAvatarFromResult() {
  const ids = state.ui.result?.itemIds || [];
  if (!ids.length) return;
  const sel = {};
  for (const it of itemsByIds(ids)) {
    if (!it || it.aiPending || !it.photo || !CAT_LABEL[it.category]) continue;
    if (it.category === 'accessory') { if (!sel.accessory) sel.accessory = it.id; continue; }
    if (!sel[it.category]) sel[it.category] = it.id;
  }
  if (sel.dress) { delete sel.top; delete sel.bottom; }
  state.ui.avatar.selection = sel;
  state.ui.avatar.slot = sel.top ? 'top' : sel.dress ? 'dress' : sel.outer ? 'outer' : sel.bottom ? 'bottom' : sel.shoes ? 'shoes' : 'accessory';
  state.ui.avatar.transforms = {};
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
  return state.items.find((it) => it.id === id && it.category === cat && !it.aiPending && it.photo);
}

function avatarReadyItems() {
  return state.items.filter((it) => it.category && !it.aiPending && it.photo);
}

function avatarCurrentSlot() {
  return CAT_LABEL[state.ui.avatar.slot] ? state.ui.avatar.slot : 'top';
}

function avatarPool(cat) {
  return avatarReadyItems()
    .filter((it) => it.category === cat)
    .sort((a, b) => (Number(a.code) || 0) - (Number(b.code) || 0));
}

function avatarTabsHtml(slot) {
  return `<div class="avatar-tabs" role="tablist" aria-label="服装分类">${CATS.map((c) => `<button type="button" class="avatar-tab ${c.id === slot ? 'is-active' : ''}" role="tab" aria-selected="${c.id === slot}" data-action="avatar-slot" data-cat="${c.id}">${c.label}</button>`).join('')}</div>`;
}

function avatarRailHtml(slot) {
  const pool = avatarPool(slot);
  if (!pool.length) {
    return `<div class="avatar-rail" id="avatarRail" role="tabpanel" aria-label="${CAT_LABEL[slot]}"><p class="avatar-empty">这个分类还没有带照片的单品。<a href="#/closet" class="link-btn">去衣橱添加</a></p></div>`;
  }
  const selectedId = state.ui.avatar.selection[slot] || '';
  const none = `<button type="button" class="avatar-none ${selectedId ? '' : 'is-active'}" data-action="avatar-clear" data-cat="${slot}" aria-pressed="${!selectedId}">
    <span class="avatar-none-icon">${icon('x', 16)}</span><span>不穿</span>
  </button>`;
  const options = pool.map((it) => {
    const active = selectedId === it.id;
    return `<button type="button" class="avatar-option ${active ? 'is-active' : ''}" draggable="true" data-avatar-option="${esc(it.id)}" data-action="avatar-item" data-id="${esc(it.id)}" aria-pressed="${active}" title="拖入人台，或点一下">
      <span class="avatar-option-thumb"><img src="${esc(itemThumb(it))}" alt="" loading="lazy"></span>
      <span class="avatar-option-name">${esc(it.name || CAT_LABEL[slot] || '单品')}</span>
    </button>`;
  }).join('');
  return `<div class="avatar-rail" id="avatarRail" role="tabpanel" aria-label="${CAT_LABEL[slot]}">${none}${options}</div>`;
}

function avatarPickerHtml() {
  const slot = avatarCurrentSlot();
  return `<section class="avatar-picker" id="avatarPicker" aria-label="选择单品">
    ${avatarTabsHtml(slot)}
    ${avatarRailHtml(slot)}
  </section>`;
}

function avatarHasLayer() {
  return Object.keys(state.ui.avatar.selection).some((cat) => avatarPicked(cat));
}

function avatarAiRowHtml() {
  if (avatarMode() === 'quick') {
    if (!aiAvailable()) return '<p class="avatar-ai-note">当前是快速叠穿版型预览；配置 AI 后可生成 AI 上身图。</p>';
    if (!avatarHasLayer()) return '<p class="avatar-ai-note">先在下面选一件单品看版型；想要 AI 上身，切回上面的「AI 上身」。</p>';
    return `<div class="avatar-ai-row">
      <button type="button" class="btn btn-primary btn-block" data-action="open-tryon-avatar">${icon('sparkle', 18)} 生成 AI 上身图</button>
      <p class="avatar-ai-note">当前是快速叠穿版型预览；点这里才会用 AI 生成上身图。</p>
    </div>`;
  }
  if (!aiAvailable()) return '<p class="avatar-ai-note">配置 AI 后，可把当前搭配生成 AI 上身图。</p>';
  if (!avatarHasLayer()) return '<p class="avatar-ai-note">选至少一件单品，就能生成 AI 上身图。</p>';
  return `<div class="avatar-ai-row">
    <button type="button" class="btn btn-primary btn-block" data-action="open-tryon-avatar">${icon('sparkle', 18)} 生成 AI 上身图</button>
    <p class="avatar-ai-note">AI 会重新生成真人上身效果，不是把下面的人台贴图截下来</p>
  </div>`;
}

// 「试衣」优先展示 AI 上身；快速叠穿只作为选衣/看版型的辅助预览。
// 旧预览里的「3D 写实试衣」只是把透明图层贴在 3D 人台上，并不是真的穿上。
function avatarMode() {
  const want = state.ui.avatar?.mode;
  if (want === 'quick') return 'quick';
  return aiAvailable() ? 'ai' : 'quick';
}

function avatarModeSwitchHtml() {
  if (!aiAvailable()) return '';
  const mode = avatarMode();
  return `<div class="avatar-mode-switch" role="tablist" aria-label="试衣方式">
    <button type="button" class="avatar-mode-btn ${mode === 'ai' ? 'is-active' : ''}" role="tab" aria-selected="${mode === 'ai'}" data-action="avatar-mode" data-mode="ai">${icon('sparkle', 15)} AI 上身</button>
    <button type="button" class="avatar-mode-btn ${mode === 'quick' ? 'is-active' : ''}" role="tab" aria-selected="${mode === 'quick'}" data-action="avatar-mode" data-mode="quick">快速叠穿</button>
  </div>`;
}

function avatarAiHeroHtml() {
  const picked = avatarSelectionItemIds()
    .map((id) => state.items.find((it) => it.id === id))
    .filter(Boolean);
  const model = getVirtualModel(state.ui.renderModel || recommendedModelForProfile(state.meta.bodyProfile) || DEFAULT_VIRTUAL_MODEL);
  const chips = picked.map((it) => `<span class="avatar-ai-chip">${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="">` : ''}<span>${esc(it.name || CAT_LABEL[it.category] || '单品')}</span></span>`).join('');
  const outfit = picked.length
    ? `<div class="avatar-ai-outfit"><span class="avatar-ai-outfit-label">这套要穿</span><div class="avatar-ai-chips">${chips}</div></div>`
    : '<div class="avatar-ai-outfit"><span class="avatar-ai-outfit-label">这套要穿</span><p class="avatar-ai-empty">先从下面挑单品：上装、下装、连衣裙、外套、鞋或配饰都可以。</p></div>';
  return `<section class="avatar-ai-hero" id="avatarAiHero" aria-label="AI 上身">
    <div class="avatar-ai-hero-top">
      <div class="avatar-ai-hero-copy">
        <span class="kicker">AI 上身</span>
        <h2>让真人模特<br>真正穿上这套</h2>
        <p>不是把衣服图片贴到人台上：AI 会按你选的清单重新生成真人上身效果。</p>
      </div>
      <div class="avatar-ai-hero-model"><img src="${esc(model.asset)}" alt="AI 虚拟模特 ${esc(model.name)}"><span>AI 模特 · ${esc(model.name)}</span></div>
    </div>
    ${outfit}
    <button type="button" class="btn btn-primary btn-lg btn-block" data-action="open-tryon-avatar" ${picked.length ? '' : 'disabled'}>${icon('sparkle', 18)} ${picked.length ? '生成 AI 上身图' : '先在下面选至少一件单品'}</button>
    <p class="avatar-ai-note">下一步可选虚拟模特或换成你的全身照；同一套同一模特会复用缓存。</p>
  </section>`;
}

function refreshAvatarAiHero() {
  const el = document.getElementById('avatarAiHero');
  if (el) el.outerHTML = avatarAiHeroHtml();
}

function refreshAvatarHint() {
  const hint = document.getElementById('avatarHint');
  if (hint) hint.hidden = !avatarHasLayer();
  const aiRow = document.getElementById('avatarAiRow');
  if (aiRow) aiRow.innerHTML = avatarAiRowHtml();
  refreshAvatarAiHero();
}

function refreshAvatarPicker({ focus = false } = {}) {
  const picker = document.getElementById('avatarPicker');
  if (!picker) return;
  picker.outerHTML = avatarPickerHtml();
  refreshAvatarHint();
  if (!focus) return;
  requestAnimationFrame(() => {
    const rail = document.getElementById('avatarRail');
    const active = rail?.querySelector('.avatar-option.is-active');
    if (!rail || !active) return;
    rail.scrollLeft = Math.max(0, active.offsetLeft - (rail.clientWidth - active.offsetWidth) / 2);
  });
}

function syncAvatarView() {
  refreshAvatarHint();
  if (!avatarView) return;
  avatarView.setSelection(state.ui.avatar.selection);
  avatarView.setActive(state.ui.avatar.slot);
}

function wearAvatarItem(id) {
  const it = state.items.find((x) => x.id === id && !x.aiPending && x.photo);
  if (!it || !CAT_LABEL[it.category]) return false;
  const av = state.ui.avatar;
  const sel = av.selection;
  const transforms = av.transforms || (av.transforms = {});
  sel[it.category] = it.id;
  av.slot = it.category;
  delete transforms[it.category];
  if (it.category === 'dress') {
    delete sel.top; delete sel.bottom;
    delete transforms.top; delete transforms.bottom;
  }
  if (it.category === 'top' || it.category === 'bottom') {
    delete sel.dress;
    delete transforms.dress;
  }
  syncAvatarView();
  refreshAvatarPicker({ focus: true });
  return true;
}

function clearAvatarSlot(cat) {
  if (!CAT_LABEL[cat]) return;
  const av = state.ui.avatar;
  delete av.selection[cat];
  if (av.transforms) delete av.transforms[cat];
  syncAvatarView();
  refreshAvatarPicker();
}

function setAvatarSlot(cat) {
  if (!CAT_LABEL[cat]) return;
  state.ui.avatar.slot = cat;
  refreshAvatarPicker();
  avatarView?.setActive(cat);
}

function resetAvatarAll() {
  const av = state.ui.avatar;
  av.selection = {};
  av.transforms = {};
  syncAvatarView();
  refreshAvatarPicker();
}

function renderAvatar() {
  const mode = avatarMode();
  const sub = mode === 'ai' ? 'AI 上身 · 衣服穿在模特身上，不是贴图' : '快速叠穿 · 只是版型预览，不会真的上身';
  const head = `<header class="avatar-head">
    <div>
      <h1>试衣间</h1>
      <p class="avatar-head-sub">${sub}</p>
    </div>
    <button type="button" class="avatar-reset-all" data-action="avatar-reset-all" aria-label="重置整套试衣" title="重置整套">${icon('refresh', 19)}</button>
  </header>`;
  const recent = renderRecentAiJobsHtml();
  if (!avatarReadyItems().length) {
    return `${head}<div class="empty avatar-empty-state"><div class="empty-icon">${icon('hanger', 36)}</div><h3>还没有可以试穿的单品</h3><p>先到衣橱里添加带照片的衣服。</p><a class="btn btn-primary btn-lg" href="#/closet">${icon('hanger', 18)} 去衣橱添加</a></div>${recent}`;
  }
  const av = state.ui.avatar;
  const hasLayer = avatarHasLayer();
  const switchHtml = avatarModeSwitchHtml();
  if (mode === 'ai') {
    return `${head}
      ${switchHtml}
      ${avatarAiHeroHtml()}
      ${avatarPickerHtml()}
      ${recent}
      <p class="avatar-ai-foot">想要边选边拖位置？可切到“快速叠穿”看人台预览。真正出片请用上面的 AI 上身。</p>`;
  }
  return `${head}
    ${switchHtml}
    <section class="avatar-card" aria-label="快速叠穿预览">
      <div class="avatar-stage" id="avatarDrop">
        <div id="avatarCanvas" class="avatar-mannequin" role="img" aria-label="风格化虚拟人台，穿着暖白色圆领短袖 T 恤和深色直筒长裤"></div>
        <div class="avatar-layers"></div>
        <button type="button" class="avatar-realign" data-avatar-realign hidden aria-label="恢复当前服装图层对齐">回正</button>
        <div class="avatar-loading" id="avatarLoading">正在准备试衣台…</div>
      </div>
      <p class="avatar-hint" id="avatarHint" ${hasLayer ? '' : 'hidden'}>拖动衣服微调 · 双击回正</p>
      <div id="avatarAiRow">${avatarAiRowHtml()}</div>
    </section>
    ${avatarPickerHtml()}
    ${recent}`;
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
    const view = await createAvatarView(canvas, {
      items: state.items,
      selection: state.ui.avatar.selection,
      avatarState: state.ui.avatar,
    });
    if (seq !== avatarImportSeq || document.getElementById('avatarCanvas') !== canvas) {
      try { view.dispose(); } catch {}
      return;
    }
    avatarView = view;
    view.setSelection(state.ui.avatar.selection);
    view.setActive(state.ui.avatar.slot);
    document.getElementById('avatarLoading')?.remove();
    canvas.classList.add('is-ready');
    refreshAvatarHint();
  } catch (err) {
    console.warn('avatar stage', err);
    if (seq === avatarImportSeq) {
      const el = document.getElementById('avatarLoading');
      if (el) el.textContent = '试衣台暂时没加载出来，刷新页面再试';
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
      ${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="">` : `<span class="photo-fallback">${icon('shirt', 30)}</span>`}
    </div>
    <div class="look-info">
      <div class="look-info-text">
        <div class="look-name">${esc(it.name)}</div>
        <div class="look-meta">${CAT_LABEL[it.category] || ''} · ${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''}</div>
      </div>
      <button type="button" class="swap-dot" data-action="swap" data-id="${esc(it.id)}">${icon('swap', 13)} 换</button>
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
        <button type="button" class="btn btn-outline btn-block" data-action="open-avatar">${icon('user', 18)} 去试衣间试穿这套</button>
        ${aiAvailable() ? `<button type="button" class="btn btn-primary btn-block" data-action="open-tryon">${icon('sparkle', 18)} AI 上身</button>` : ''}
        <p class="tiny-note center">不喜欢某一件？点它旁边的「换」。</p>
      </div>
    </section>`;
}

function tryonRenderUrl(o, { thumb = false } = {}) {
  const key = String(o?.renderKey || '');
  if (!/^[a-f0-9]{32,64}$/.test(key)) return '';
  const url = `/api/ai/renders/${key}?v=${Number(o.renderAt) || 0}`;
  return thumb ? `${url}&w=360` : url;
}

function renderSavedOutfit() {
  const o = state.outfits.find((x) => x.id === state.ui.outfitView);
  if (!o) return '';
  const items = itemsByIds(o.itemIds);
  const worn = (o.wornDates || []).length;
  const isToday = wearLog().some((x) => x.date === dateKey() && x.outfitId === o.id);
  const renderUrl = tryonRenderUrl(o);
  const renderModel = o.renderModel ? getVirtualModel(o.renderModel) : null;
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
        ${renderUrl ? `<div class="saved-render">
          <img src="${esc(renderUrl)}" alt="这套搭配的 AI 上身图">
          <span class="look-ai-badge">${icon('sparkle', 12)} AI 上身${renderModel ? ` · ${esc(renderModel.name)}` : ''}</span>
        </div>
        <button type="button" class="btn btn-outline btn-block" data-action="download-image">保存 AI 上身图</button>` : ''}
        <div class="outfit-grid">${items.map((it) => `<div class="look-item"><div class="look-photo">${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="">` : `<span class="photo-fallback">${icon('shirt', 30)}</span>`}</div><div class="look-info"><div class="look-name">${esc(it.name)}</div><div class="look-meta">${CAT_LABEL[it.category] || ''} · ${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''}</div></div></div>`).join('')}</div>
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
  const plan = tempPlan(r.temp);
  const minWarmth = (cat) => {
    if (cat === 'outer') return plan.outer - 0.8;
    if (cat === 'top' || cat === 'bottom' || cat === 'dress') return plan.core - 0.8;
    return 0;
  };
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
                (it) => {
                  const thin = Number(it.warmth || 3) < minWarmth(it.category);
                  return `<button type="button" class="swap-row ${thin ? 'is-thin' : ''}" data-action="swap-pick" data-id="${esc(it.id)}">
                  <span class="swap-thumb">${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="">` : icon('shirt', 24)}</span>
                  <span class="swap-main"><b>${esc(it.name)}</b><small>${esc(it.color || '')} · ${WARMTH_LABEL[it.warmth] || ''} · ${esc((it.occasions || []).join(' / '))}${thin ? ` · ${r.temp}℃ 偏薄` : ''}</small></span>
                  <span class="swap-go">${icon('chevron-right', 18)}</span>
                </button>`;
                },
              )
              .join('')}</div>`
          : `<div class="empty small"><p>这个类别还没有别的单品，去衣橱再加一件吧。</p></div>`}
      </div>
    </section>`;
}

/* ---------- AI 上身 ---------- */

function renderTryon() {
  const t = state.ui.tryon;
  if (!t) return '';
  const items = itemsByIds(t.itemIds);
  const model = getVirtualModel(t.modelId || state.ui.renderModel);
  const own = !!t.useOwnPhoto;
  const ai = state.ui.aiStatus;
  const recommended = recommendedModelForProfile(state.meta.bodyProfile);
  const quotaText = aiTryonQuotaText(ai);
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="AI 上身">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">AI 上身</span>
        <span class="icon-btn invisible"></span>
      </header>
      <div class="screen-body">
        <p class="hint">选一个 AI 虚拟模特，或换成你自己的全身照，把这一套生成 AI 上身图。这是穿搭示意，不一定完全准确。</p>
        <div class="tryon-set">${items.map((it) => `<div class="tryon-item"><span>${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="">` : icon('shirt', 22)}</span><b>${esc(it.name)}</b></div>`).join('')}</div>
        <div class="tryon-model-grid" role="group" aria-label="选择人物">
          ${VIRTUAL_MODELS.map((m) => `<button type="button" class="tryon-model ${!own && model.id === m.id ? 'is-active' : ''}" data-action="tryon-model" data-model="${esc(m.id)}" aria-pressed="${!own && model.id === m.id}">
            <span class="tryon-model-photo"><img src="${esc(m.asset)}" alt="${esc(m.name)}"></span>
            <b>${esc(m.name)}</b><small>${esc(m.note)}</small>${recommended === m.id ? '<span class="tryon-model-rec">档案推荐</span>' : ''}
          </button>`).join('')}
          <button type="button" class="tryon-model tryon-model-own ${own ? 'is-active' : ''}" data-action="tryon-model" data-model="own" aria-pressed="${own}">
            <span class="tryon-model-photo">${t.person ? `<img src="${esc(t.person)}" alt="我的照片">` : icon('user', 30)}</span>
            <b>用我的照片</b><small>${t.person ? '已选择 · 人物会重绘' : '人物会重绘，不保证像本人'}</small>
          </button>
        </div>
        <p class="hint tryon-identity-note">「用我的照片」会按照片重新生成一个人物，衣服是示意，脸和细节可能和本人有差异；目前还做不到保留原脸。</p>
        ${own
          ? (t.person
            ? `<div class="tryon-person"><img src="${esc(t.person)}" alt="你的人像"><label class="btn btn-outline btn-sm">换一张照片<input id="tryonPhoto" type="file" accept="image/*" hidden></label></div>`
            : `<label class="photo-empty tryon-upload">${icon('user', 30)}<span>点这里选一张你的全身照</span><input id="tryonPhoto" type="file" accept="image/*" hidden></label>`)
          : `<div class="tryon-model-preview"><img src="${esc(model.asset)}" alt="${esc(model.name)}"><div><b>${esc(model.name)}</b><p>${esc(model.note)} · ${esc(model.tagline)}</p><small>AI 虚拟模特，仅作穿搭参考</small></div></div>`}
        ${t.error && !t.busy ? `<p class="tryon-error" role="alert">${esc(t.error)}</p>` : ''}
        ${t.result
          ? `<div class="tryon-result"><img src="${esc(t.result)}" alt="AI 上身图"></div>
             <div class="tryon-result-actions">
               ${t.renderKey ? `<button type="button" class="btn btn-primary btn-block" data-action="tryon-save" ${t.saving || t.savedId ? 'disabled' : ''}>${t.savedId ? '已存进图鉴' : '存进图鉴'}</button>` : ''}
               <button type="button" class="btn btn-outline btn-block" data-action="download-image">保存图片</button>
               <button type="button" class="btn btn-outline btn-block" data-action="tryon-run" data-force="1" ${t.busy ? 'disabled' : ''}>${t.busy ? '后台生成中…' : '换一张'}</button>
             </div>`
          : `<button type="button" class="btn btn-primary btn-lg btn-block" data-action="tryon-run" ${t.busy || (own && !t.person) ? 'disabled' : ''}>${t.busy ? '已转到后台，正在生成…' : '生成 AI 上身图'}</button>`}
        ${own && t.result ? '<p class="tiny-note center tryon-identity-note">这张是按你的照片重绘的示意，人物可能和本人有差异。</p>' : ''}
        ${t.busy ? '<p class="hint center tryon-bg-hint">已转到后台生成，可以离开这个页面；好了会在底部「试衣」提示。</p>' : ''}
        <p class="tryon-privacy">${own ? '你的照片只用于本次生成，不会保存在衣橱数据或历史里；成图仅保留到本次刷新前，生成时会发送给 AI 模型服务。' : '虚拟模特由 AI 生成，仅作穿搭参考；有当前搭配时会自动挂成图鉴封面。同一套搭配同一个模特会复用缓存，不重复扣额度。'}</p>
        <p class="tiny-note center">${quotaText}</p>
      </div>
    </section>`;
}

async function runAiRecognize({ auto = false } = {}) {
  if (state.ui.aiBusy) return;
  if (!aiAvailable()) { toast('AI 模型还没有配置，可以手动填写'); return; }
  const e = state.ui.edit;
  if (!e) return;
  if (!e.photo) { toast('先选一张衣服照片'); return; }
  const photo = e.photo;
  state.ui.aiBusy = 'recognize';
  render();
  try {
    const r = await aiRecognize(await photoDataUri(photo));
    state.ui.aiStatus = { ...(state.ui.aiStatus || {}), remaining: r.remaining };
    // 识别期间换了照片或关掉了编辑页：不要用旧结果覆盖新内容。
    if (!state.ui.edit || state.ui.edit.photo !== photo) return;
    state.ui.edit.name = r.name || state.ui.edit.name;
    state.ui.edit.category = r.category;
    state.ui.edit.color = r.color;
    state.ui.edit.warmth = r.warmth;
    state.ui.edit.occasions = r.occasions && r.occasions.length ? r.occasions : ['日常'];
    state.ui.aiFilled = true;
    toast(auto ? 'AI 已填好，确认或微调后点「放进衣橱」' : 'AI 识别好了，检查一下再保存');
  } catch (err) {
    if (state.ui.edit && state.ui.edit.photo === photo) {
      toast(err instanceof ApiError ? err.message : 'AI 没识别成功，手动填一下也能保存');
    }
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

// 下载默认转成 JPEG：AI 生成的是 1024×1536 PNG，单张 2–5MB，手机上存图太浪费。
async function downloadCurrentLookImage() {
  const src = state.ui.tryon?.result
    || document.querySelector('.saved-render img')?.getAttribute('src')
    || document.querySelector('.tryon-result img')?.getAttribute('src')
    || '';
  if (!src) { toast('现在没有可保存的图片'); return; }
  try {
    const img = await loadImageForCanvas(src);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('toBlob failed');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'yishen-look.jpg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`已保存为 JPEG（约 ${Math.round(blob.size / 1024)}KB）`);
  } catch {
    toast('保存失败，长按图片试试');
  }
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
  const input = await photoDataUri(photo);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await aiCutout(input, name);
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
  if (!aiAvailable()) { toast('AI 模型还没有配置，先手动填好再保存'); return; }
  const e = state.ui.edit;
  if (!e) return;
  if (!e.photo) { toast('先选一张衣服照片'); return; }
  state.ui.aiBusy = 'cutout';
  render();
  try {
    const trimmed = await cutoutAndTrim(e.photo, e.name || '');
    if (!state.ui.edit) return;
    state.ui.edit.photo = trimmed;
    state.ui.edit.thumb = '';
    try { state.ui.edit.thumb = await makeThumbDataUri(trimmed); } catch {}
    toast('抠好了，底已经变透明');
  } finally {
    state.ui.aiBusy = '';
    if (state.ui.screen === 'item') render();
  }
}

function openTryon() {
  const r = state.ui.result;
  if (!r) return;
  if (!aiAvailable()) { toast('AI 模型还没有配置，先用试衣间试穿'); return; }
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = {
    itemIds: [...r.itemIds], person: '', result: '', busy: false,
    modelId: state.ui.renderModel || DEFAULT_VIRTUAL_MODEL, useOwnPhoto: false,
    renderKey: '', outfitId: r.savedId || '', savedId: '', saving: false, jobId: '', error: '',
  };
  state.ui.screen = 'tryon';
  render({ newScreen: true });
}

function avatarSelectionItemIds() {
  const sel = state.ui.avatar.selection || {};
  const out = [];
  for (const cat of ['dress', 'top', 'bottom', 'outer', 'shoes', 'accessory']) {
    if (sel[cat] && avatarPicked(cat)) out.push(sel[cat]);
  }
  return out;
}

function openTryonFromAvatar() {
  if (!aiAvailable()) { toast('AI 模型还没有配置'); return; }
  const ids = avatarSelectionItemIds();
  if (!ids.length) { toast('先在试衣间选至少一件单品'); return; }
  const r = state.ui.result;
  const sameSet = r && [...r.itemIds].sort().join('|') === [...ids].sort().join('|');
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = {
    itemIds: ids, person: '', result: '', busy: false,
    modelId: state.ui.renderModel || DEFAULT_VIRTUAL_MODEL, useOwnPhoto: false,
    renderKey: '', outfitId: sameSet && r.savedId ? r.savedId : '', savedId: '', saving: false, jobId: '', error: '',
  };
  state.ui.screen = 'tryon';
  render({ newScreen: true });
}

function openTryonForOutfit(outfitId) {
  const o = state.outfits.find((x) => x.id === outfitId);
  if (!o) return;
  if (!aiAvailable()) { toast('AI 模型还没有配置，先用试衣间试穿'); return; }
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = {
    itemIds: [...o.itemIds], person: '', result: '', busy: false,
    modelId: o.renderModel || state.ui.renderModel || recommendedModelForProfile(state.meta.bodyProfile) || DEFAULT_VIRTUAL_MODEL,
    useOwnPhoto: false,
    renderKey: '', outfitId: o.id, savedId: '', saving: false, jobId: '', error: '',
  };
  state.ui.screen = 'tryon';
  render({ newScreen: true });
}

function setTryonModel(id) {
  const t = state.ui.tryon;
  if (!t) return;
  if (t.busy) { toast('这张还在后台生成，等好了再换模特'); return; }
  if (id === 'own') {
    t.useOwnPhoto = true;
  } else {
    const m = VIRTUAL_MODELS.find((x) => x.id === id);
    if (!m) return;
    t.useOwnPhoto = false;
    t.modelId = m.id;
    state.ui.renderModel = m.id;
  }
  releaseTryonResult(t);
  t.result = '';
  t.renderKey = '';
  t.savedId = '';
  render();
}

async function handleTryonPhoto(file) {
  if (!state.ui.tryon) return;
  if (state.ui.tryon.busy) { toast('这张还在后台生成，等好了再换照片'); return; }
  toast('正在读照片…');
  const data = await shrinkImage(file, 1200, 0.85);
  if (!state.ui.tryon) return;
  state.ui.tryon.person = data;
  state.ui.tryon.useOwnPhoto = true;
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon.result = '';
  state.ui.tryon.renderKey = '';
  state.ui.tryon.savedId = '';
  render();
}

// 示例单品用 SVG 图，Qwen 图片接口不收 SVG；在浏览器里转成 PNG，鞋子等示例单品才能参与试穿。
async function toRasterPicture(photo, { minSide = 0 } = {}) {
  const img = await loadImageForCanvas(photo);
  const w = img.naturalWidth || img.width || 512;
  const h = img.naturalHeight || img.height || 512;
  const raster = /^data:image\/(jpeg|jpg|png|webp);base64,/.test(photo);
  // Token Plan 的 Wan 图像模型要求输入图宽高都至少 240px；示例衣橱的 SVG
  // 商品图有些只有 189px，直接发会被网关以 "Error validating image" 拒绝。
  if (raster && (!minSide || Math.min(w, h) >= minSide)) return photo;
  let outW = w;
  let outH = h;
  if (minSide && Math.min(outW, outH) < minSide) {
    const scale = minSide / Math.min(outW, outH);
    outW = Math.max(1, Math.round(outW * scale));
    outH = Math.max(1, Math.round(outH * scale));
  }
  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, outW, outH);
  return c.toDataURL('image/png');
}

// 衣橱里的原图从 v0.8 起是独立的 /api/photos/... 地址。AI 识别、抠图和试穿接口
// 仍然收 data URI，所以在发出去之前按需取回图片再转成 data URI；原图不会回到 state 里。
async function photoDataUri(photo) {
  if (!photo) return '';
  if (/^data:image\//i.test(photo)) return photo;
  const res = await fetch(photo, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('图片读取失败，请重新选择照片');
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('图片读取失败，请重新选择照片'));
    reader.readAsDataURL(blob);
  });
}

// 用户自己照片生成的试穿图不落盘，只用浏览器临时地址展示，避免把几 MB 的 data URI 塞进 DOM。
function dataUriToBlobUrl(dataUri) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUri || ''));
  if (!m) throw new Error('图片格式不对');
  let bytes;
  if (m[2]) {
    const bin = atob(m[3].replace(/\s+/g, ''));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
  }
  return URL.createObjectURL(new Blob([bytes], { type: m[1] || 'image/png' }));
}

function releaseTryonResult(t) {
  if (t && typeof t.result === 'string' && t.result.startsWith('blob:')) {
    try { URL.revokeObjectURL(t.result); } catch {}
  }
}

// 列表/图鉴封面优先用约 240px 的缩略图；原图只在编辑、试穿和抠图时按需加载。
function itemThumb(it) {
  return it?.thumb || it?.photo || '';
}

async function makeThumbDataUri(photo, maxDim = 240, quality = 0.72) {
  if (!photo) return '';
  // 示例 SVG 本身已经很小，服务端会直接把它当缩略图用。
  if (/^data:image\/svg\+xml/i.test(photo)) return photo;
  const img = await loadImageForCanvas(photo);
  const w = img.naturalWidth || img.width || 1;
  const h = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  // 不铺底色，保留抠图后的透明通道。
  canvas.getContext('2d').drawImage(img, 0, 0, outW, outH);
  const webp = canvas.toDataURL('image/webp', quality);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
}

/* ---------- AI 上身后台任务（v0.10） ---------- */

// 只在本地存任务元数据（id、单品、时间的；不存本人照片和成图），用来刷新后找回正在跑的任务。
function readAiPending() {
  try {
    const raw = localStorage.getItem(AI_PENDING_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x) => x && x.jobId && x.userId) : [];
  } catch {
    return [];
  }
}

function writeAiPending(list) {
  const next = list.slice(-40);
  try {
    if (next.length) localStorage.setItem(AI_PENDING_KEY, JSON.stringify(next));
    else localStorage.removeItem(AI_PENDING_KEY);
  } catch {}
}

function rememberAiPending(entry) {
  const list = readAiPending().filter((x) => x.jobId !== entry.jobId);
  list.push(entry);
  writeAiPending(list);
}

function forgetAiPending(jobId) {
  const list = readAiPending();
  const next = list.filter((x) => x.jobId !== jobId);
  if (next.length !== list.length) writeAiPending(next);
}

function normalizeAiJob(job) {
  if (!job || typeof job !== 'object' || !job.id) return null;
  const status = job.status === 'done' || job.status === 'error' ? job.status : 'running';
  return {
    id: String(job.id),
    status,
    itemIds: Array.isArray(job.itemIds) ? job.itemIds.map(String) : [],
    modelId: String(job.modelId || ''),
    outfitId: String(job.outfitId || ''),
    attachedOutfitId: String(job.attachedOutfitId || ''),
    cached: !!job.cached,
    error: String(job.error || job.message || ''),
    statusCode: Number(job.statusCode) || 0,
    createdAt: Number(job.createdAt) || 0,
    updatedAt: Number(job.updatedAt) || 0,
    renderKey: typeof job.renderKey === 'string' ? job.renderKey : '',
    own: !!job.own,
    local: !!job.local,
    image: typeof job.image === 'string' && (job.own || job.local) ? job.image : '',
  };
}

function upsertAiLocalJob(entry) {
  const job = normalizeAiJob(entry);
  if (!job) return;
  const i = state.ui.aiLocalJobs.findIndex((x) => x.id === job.id);
  if (i >= 0) state.ui.aiLocalJobs[i] = { ...state.ui.aiLocalJobs[i], ...job };
  else state.ui.aiLocalJobs.push(job);
  if (state.ui.aiLocalJobs.length > 30) state.ui.aiLocalJobs = state.ui.aiLocalJobs.slice(-30);
}

// 服务端历史（虚拟模特，跨刷新/设备）+ 本地任务（用我的照片、正在进行的任务）合并成最近 12 条。
function recentAiJobs() {
  const byId = new Map();
  for (const raw of state.ui.aiServerJobs) {
    const job = normalizeAiJob(raw);
    if (job) byId.set(job.id, job);
  }
  for (const raw of state.ui.aiLocalJobs) {
    const local = normalizeAiJob(raw);
    if (!local) continue;
    const server = byId.get(local.id);
    if (!server) { byId.set(local.id, local); continue; }
    // 合并优先级：done > error > 本地未知（running）。本地先记了 error（例如传输中断），
    // 之后服务端已经 done 时必须以 done 为准，不能被本地 error 永久压住。
    let pick;
    if (server.status === 'done') pick = { ...local, ...server };
    else if (local.status === 'done') pick = { ...server, ...local };
    else if (server.status === 'error') pick = { ...local, ...server };
    else if (local.status === 'error') pick = { ...server, ...local };
    else pick = { ...local, ...server };
    for (const key of ['attachedOutfitId', 'renderKey', 'outfitId', 'modelId']) {
      if (!pick[key] && server[key]) pick[key] = server[key];
    }
    if (pick.status === 'error') {
      if (!pick.error && server.error) pick.error = server.error;
      if (!pick.statusCode && server.statusCode) pick.statusCode = server.statusCode;
    } else if (pick.status === 'done') {
      pick.error = '';
      pick.statusCode = 0;
    }
    pick.own = local.own || server.own;
    pick.image = local.image || server.image;
    pick.local = local.local || server.local;
    byId.set(local.id, pick);
  }
  return [...byId.values()]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(b.id).localeCompare(String(a.id)))
    .slice(0, 12);
}

function releaseAiRecentBlob(jobId) {
  const url = aiRecentBlobUrls.get(jobId);
  if (!url) return;
  try { URL.revokeObjectURL(url); } catch {}
  aiRecentBlobUrls.delete(jobId);
}

// 用我的照片的结果只在当前页面内存里，不写服务端数据库，也不把 data URI 塞进 DOM。
function aiRecentImageSrc(job, { thumb = false } = {}) {
  if (job.renderKey) {
    const url = `/api/ai/renders/${encodeURIComponent(job.renderKey)}?v=${job.updatedAt || job.createdAt || 0}`;
    return thumb ? `${url}&w=360` : url;
  }
  if (!job.image) return '';
  let url = aiRecentBlobUrls.get(job.id);
  if (!url) {
    try {
      url = dataUriToBlobUrl(job.image);
      aiRecentBlobUrls.set(job.id, url);
    } catch {
      return '';
    }
  }
  return url;
}

function resetAiJobsUi({ userId = '', dropPending = false } = {}) {
  aiJobRunners.clear();
  for (const url of aiRecentBlobUrls.values()) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  aiRecentBlobUrls.clear();
  state.ui.aiServerJobs = [];
  state.ui.aiLocalJobs = [];
  state.ui.aiDoneUnseen = 0;
  if (dropPending && userId) {
    writeAiPending(readAiPending().filter((x) => x.userId !== userId));
  }
}

function updateAiBadgeDom() {
  const link = document.querySelector('.tabbar a[href="#/avatar"]');
  if (!link) return;
  let badge = link.querySelector('.tab-badge');
  const n = state.ui.aiDoneUnseen || 0;
  if (!n) {
    if (badge) badge.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'tab-badge';
    badge.setAttribute('aria-label', '有新的 AI 生成结果');
    link.appendChild(badge);
  }
  badge.textContent = n > 9 ? '9+' : String(n);
}

async function refreshAiJobs({ renderIfChanged = true } = {}) {
  if (!state.auth) return;
  const uid = state.auth.id;
  try {
    const jobs = await listAiJobs();
    if (!state.auth || state.auth.id !== uid) return;
    const before = JSON.stringify(state.ui.aiServerJobs || []);
    const next = jobs.map(normalizeAiJob).filter(Boolean).map((j) => ({ ...j, own: false, local: false }));
    state.ui.aiServerJobs = next;
    const changed = before !== JSON.stringify(next);
    if (!changed) return;
    if (renderIfChanged && state.route === 'avatar' && !state.ui.screen) render();
    else updateAiBadgeDom();
  } catch (err) {
    // 旧版服务端或离线时不影响页面；正在跑的任务仍由本页的请求/轮询负责。
    // 会话切换/过期窗口里的 401 和旧版服务端的 404 都静默，避免控制台噪声。
    if (!(err instanceof ApiError) || (err.status !== 401 && err.status !== 404)) console.warn('load ai jobs', err);
  }
}

function refreshAiUiAfterChange({ inPlace = false } = {}) {
  const visibleTryon = inPlace && state.ui.screen === 'tryon' && !state.ui.modal;
  const visibleAvatar = state.route === 'avatar' && !state.ui.screen && !state.ui.modal;
  if (visibleTryon || visibleAvatar) {
    render();
    return;
  }
  if (!state.ui.screen && !state.ui.modal && ['today', 'calendar', 'looks'].includes(state.route)) {
    render({ resetScroll: false });
    return;
  }
  updateAiBadgeDom();
}

function markAiResultAttached(outfitId, outfit = null) {
  const r = state.ui.result;
  if (!r || !outfitId) return;
  if (r.autoSaveId !== outfitId && r.savedId !== outfitId) return;
  r.savedId = outfitId;
  if (outfit) {
    if (outfit.renderKey) r.renderKey = outfit.renderKey;
    if (outfit.renderModel) r.renderModel = outfit.renderModel;
    r.renderAt = outfit.renderAt || Date.now();
  }
}

function applyAttachedOutfit(outfit) {
  if (!outfit || !outfit.id) return;
  const i = state.outfits.findIndex((o) => o.id === outfit.id);
  if (i >= 0) state.outfits[i] = outfit;
  else state.outfits.unshift(outfit);
  markAiResultAttached(outfit.id, outfit);
  saveStateCache();
}

async function reloadAiAttachedOutfit(outfitId) {
  if (!state.auth || !outfitId) return;
  try {
    const uid = state.auth.id;
    const st = await getState();
    if (!state.auth || state.auth.id !== uid || !st || st.__notModified) return;
    useServerState(st, { version: st.version });
    const outfit = state.outfits.find((o) => o.id === outfitId);
    if (outfit) markAiResultAttached(outfitId, outfit);
    if (state.route === 'avatar' || state.ui.screen === 'tryon') render();
  } catch (err) {
    console.warn('reload attached outfit', err);
  }
}

function finishAiJob(runner, res) {
  if (!runner || aiJobRunners.get(runner.jobId) !== runner) return;
  aiJobRunners.delete(runner.jobId);
  forgetAiPending(runner.jobId);
  if (!state.auth || state.auth.id !== runner.userId) return;

  const own = !!runner.own;
  const renderKey = String(res?.renderKey || '');
  const image = own ? String(res?.image || '') : '';
  const outfit = res?.outfit && res.outfit.id ? res.outfit : null;
  const attachedId = String(res?.attachedOutfitId || outfit?.id || '');
  const now = Date.now();
  const localJob = {
    id: runner.jobId,
    status: 'done',
    itemIds: [...(runner.itemIds || [])],
    modelId: String(res?.modelId || runner.modelId || ''),
    outfitId: String(res?.outfitId || runner.outfitId || outfit?.id || ''),
    attachedOutfitId: attachedId,
    cached: !!res?.cached,
    error: '',
    statusCode: 0,
    createdAt: runner.createdAt || now,
    updatedAt: Number(res?.updatedAt) || now,
    renderKey,
    own,
    local: own,
    image,
  };
  upsertAiLocalJob(localJob);
  if (res?.remaining != null) state.ui.aiStatus = { ...(state.ui.aiStatus || {}), remaining: res.remaining };

  if (outfit) applyAttachedOutfit(outfit);
  if (attachedId) markAiResultAttached(attachedId, outfit);
  if (attachedId && !outfit) void reloadAiAttachedOutfit(attachedId);

  const t = state.ui.tryon;
  let inPlace = false;
  if (t && t.jobId === runner.jobId) {
    let nextResult = '';
    if (renderKey) nextResult = `/api/ai/renders/${renderKey}?v=${now}`;
    else if (image) nextResult = dataUriToBlobUrl(image);
    else if (res?.image) nextResult = dataUriToBlobUrl(res.image);
    releaseTryonResult(t);
    t.result = nextResult;
    t.renderKey = renderKey;
    t.busy = false;
    t.jobId = '';
    t.error = '';
    if (!own && (res?.modelId || runner.modelId)) t.modelId = res.modelId || runner.modelId;
    if (attachedId) {
      t.outfitId = attachedId;
      t.savedId = attachedId;
    }
    inPlace = state.ui.tryon === t;
  }

  const avatarVisible = state.route === 'avatar' && !state.ui.screen;
  if (!inPlace && !avatarVisible) {
    state.ui.aiDoneUnseen = (state.ui.aiDoneUnseen || 0) + 1;
    toast('AI 上身图好了，去「试衣」查看');
  } else if (inPlace) {
    toast(res?.cached ? '这套已经生成过，直接用了上次的上身图' : (attachedId ? 'AI 上身图好了，已挂到搭配封面' : 'AI 上身图好了'));
  } else {
    toast('AI 上身图好了');
  }
  refreshAiUiAfterChange({ inPlace });
  void refreshAiJobs({ renderIfChanged: false });
}

function finishAiJobError(runner, err) {
  if (!runner || aiJobRunners.get(runner.jobId) !== runner) return;
  aiJobRunners.delete(runner.jobId);
  forgetAiPending(runner.jobId);
  if (!state.auth || state.auth.id !== runner.userId) return;

  const status = err instanceof ApiError ? Number(err.status) || 0 : 0;
  const raw = err instanceof ApiError && err.message ? err.message : 'AI 生成失败，稍后再试';
  // 只有连不上/超时这类传输失败（status 0）才提示“可能还在后台生成”。
  // 服务端明确返回 500/502/503 是终态错误，应原样展示服务端文案。
  const network = status === 0;
  const message = network
    ? '网络不太稳定，结果可能还在后台生成；稍后到「试衣」里的最近生成看看'
    : raw;
  const now = Date.now();
  upsertAiLocalJob({
    id: runner.jobId,
    status: 'error',
    itemIds: [...(runner.itemIds || [])],
    modelId: runner.modelId || '',
    outfitId: runner.outfitId || '',
    attachedOutfitId: '',
    cached: false,
    error: message,
    statusCode: status,
    createdAt: runner.createdAt || now,
    updatedAt: now,
    renderKey: '',
    own: !!runner.own,
    local: true,
    image: '',
  });

  const t = state.ui.tryon;
  let inPlace = false;
  if (t && t.jobId === runner.jobId) {
    t.busy = false;
    t.jobId = '';
    t.error = message;
    inPlace = state.ui.tryon === t;
  }
  const avatarVisible = state.route === 'avatar' && !state.ui.screen;
  if (!inPlace && !avatarVisible) {
    state.ui.aiDoneUnseen = (state.ui.aiDoneUnseen || 0) + 1;
    toast('AI 生成没有成功，去「试衣」看看');
  } else {
    toast(`生成失败：${message}`);
  }
  refreshAiUiAfterChange({ inPlace });
  void refreshAiJobs({ renderIfChanged: false });
}

function trackAiJob({ jobId, promise, own, itemIds, modelId, outfitId, t, createdAt }) {
  const userId = state.auth?.id || '';
  const runner = {
    jobId,
    userId,
    t,
    own: !!own,
    itemIds: [...(itemIds || [])],
    modelId: modelId || '',
    outfitId: outfitId || '',
    createdAt: createdAt || Date.now(),
  };
  aiJobRunners.set(jobId, runner);
  rememberAiPending({
    jobId,
    userId,
    own: runner.own,
    itemIds: runner.itemIds,
    modelId: runner.modelId,
    outfitId: runner.outfitId,
    createdAt: runner.createdAt,
  });
  upsertAiLocalJob({
    id: jobId,
    status: 'running',
    itemIds: runner.itemIds,
    modelId: runner.modelId,
    outfitId: runner.outfitId,
    attachedOutfitId: '',
    cached: false,
    error: '',
    statusCode: 0,
    createdAt: runner.createdAt,
    updatedAt: runner.createdAt,
    renderKey: '',
    own: runner.own,
    local: true,
    image: '',
  });
  // 用户可能在图片转换期间已经离开试衣页；让试衣间的“最近生成”立刻出现进行中任务。
  if (state.route === 'avatar' && !state.ui.screen && !state.ui.modal) render();
  promise.then((outcome) => {
    if (aiJobRunners.get(jobId) !== runner) return;
    if (outcome?.ok) finishAiJob(runner, outcome.res || {});
    else finishAiJobError(runner, outcome?.err || new ApiError(0, 'AI 生成失败'));
  });
}

async function pollAiJobForRunner(runner) {
  const started = Date.now();
  let missingSince = 0;
  while (aiJobRunners.get(runner.jobId) === runner) {
    if (Date.now() - started > 6 * 60 * 1000) {
      finishAiJobError(runner, new ApiError(504, '生成时间有点久，稍后到「试衣」里的最近生成看看'));
      return;
    }
    await aiWait(1500);
    if (aiJobRunners.get(runner.jobId) !== runner) return;
    let job;
    try {
      job = await getAiJob(runner.jobId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        if (!missingSince) missingSince = Date.now();
        if (Date.now() - missingSince > 20000) {
          finishAiJobError(runner, new ApiError(404, '找不到这次生成任务，可能服务刚重启过'));
          return;
        }
        continue;
      }
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) continue;
      finishAiJobError(runner, err);
      return;
    }
    if (aiJobRunners.get(runner.jobId) !== runner) return;
    if (job.status === 'done') {
      finishAiJob(runner, job);
      return;
    }
    if (job.status === 'error') {
      finishAiJobError(runner, new ApiError(job.statusCode || 502, job.message || job.error || 'AI 生成失败'));
      return;
    }
  }
}

async function resumePendingAiJobs() {
  const uid = state.auth?.id;
  if (!uid) return;
  const now = Date.now();
  const pending = readAiPending().filter((p) => p.userId === uid && (p.createdAt || 0) > now - 24 * 3600 * 1000);
  let added = false;
  for (const p of pending) {
    if (aiJobRunners.has(p.jobId)) continue;
    const runner = {
      jobId: p.jobId,
      userId: uid,
      t: null,
      own: !!p.own,
      itemIds: Array.isArray(p.itemIds) ? p.itemIds : [],
      modelId: p.modelId || '',
      outfitId: p.outfitId || '',
      createdAt: p.createdAt || now,
      resumed: true,
    };
    aiJobRunners.set(p.jobId, runner);
    upsertAiLocalJob({
      id: p.jobId,
      status: 'running',
      itemIds: runner.itemIds,
      modelId: runner.modelId,
      outfitId: runner.outfitId,
      attachedOutfitId: '',
      cached: false,
      error: '',
      statusCode: 0,
      createdAt: runner.createdAt,
      updatedAt: now,
      renderKey: '',
      own: runner.own,
      local: true,
      image: '',
    });
    added = true;
    void pollAiJobForRunner(runner);
  }
  if (added) {
    if (state.route === 'avatar' && !state.ui.screen) render();
    else updateAiBadgeDom();
  }
}

function ensureAiJobsStarted() {
  if (!state.auth) return;
  const uid = state.auth.id;
  if (aiJobsAuthId === uid) return;
  aiJobsAuthId = uid;
  state.ui.aiServerJobs = [];
  state.ui.aiLocalJobs = [];
  state.ui.aiDoneUnseen = 0;
  void resumePendingAiJobs().then(() => refreshAiJobs());
}

function openRecentAiJob(id) {
  const job = recentAiJobs().find((x) => x.id === id);
  if (!job) return;
  if (job.status === 'running') {
    toast('还在后台生成，好了会在「试衣」提示');
    return;
  }
  if (job.status === 'error') {
    toast(job.error || '这次生成失败了');
    return;
  }
  if (!job.renderKey && !job.image) {
    toast('这张图已经找不到了');
    return;
  }
  releaseTryonResult(state.ui.tryon);
  let result = '';
  if (job.renderKey) {
    result = `/api/ai/renders/${encodeURIComponent(job.renderKey)}?v=${job.updatedAt || Date.now()}`;
  } else {
    try { result = dataUriToBlobUrl(job.image); } catch { toast('这张图已经找不到了'); return; }
  }
  state.ui.tryon = {
    itemIds: [...job.itemIds],
    person: '',
    result,
    busy: false,
    modelId: job.modelId || state.ui.renderModel || DEFAULT_VIRTUAL_MODEL,
    useOwnPhoto: !!job.own || !job.modelId,
    renderKey: job.renderKey || '',
    outfitId: job.attachedOutfitId || job.outfitId || '',
    savedId: job.attachedOutfitId || '',
    saving: false,
    jobId: '',
    error: '',
    fromHistory: true,
  };
  state.ui.result = null;
  state.ui.screen = 'tryon';
  render({ newScreen: true });
}

// 失败卡片重试：把上次的单品和模特带回试衣页，由用户确认后再点「生成 AI 上身图」。
// 用我的照片的任务不保存人物照片，无法完整恢复时明确提示，不静默失败。
function retryRecentAiJob(id) {
  const job = recentAiJobs().find((x) => x.id === id);
  if (!job) return;
  if (job.status !== 'error') { openRecentAiJob(id); return; }
  if (!aiAvailable()) { toast('AI 模型还没有配置'); return; }
  const itemIds = Array.isArray(job.itemIds) ? job.itemIds : [];
  const known = new Set(state.items.map((it) => it.id));
  if (!itemIds.length || itemIds.some((x) => !known.has(x))) {
    toast('这次任务没有留下可用的单品，回试衣间重新选一套吧');
    return;
  }
  const own = !!job.own && !job.modelId;
  const modelId = job.modelId || '';
  if (!own && !VIRTUAL_MODELS.some((m) => m.id === modelId)) {
    toast('这次任务没有记录可用的模特，回试衣间重新选一个吧');
    return;
  }
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = {
    itemIds: [...itemIds],
    person: '',
    result: '',
    busy: false,
    modelId: own ? '' : modelId,
    useOwnPhoto: own,
    renderKey: '',
    outfitId: job.outfitId && state.outfits.some((o) => o.id === job.outfitId) ? job.outfitId : '',
    savedId: '',
    saving: false,
    jobId: '',
    error: '',
    retryOf: job.id,
  };
  state.ui.screen = 'tryon';
  render({ newScreen: true });
  toast(own ? '已带入上次的单品，重新选择照片后再生成' : '已带入上次的单品和模特，点「生成 AI 上身图」重试');
}

function aiJobItemNames(job) {
  return itemsByIds(job.itemIds).map((it) => it.name).filter(Boolean).slice(0, 3).join('、') || '这套搭配';
}

function aiJobTime(job) {
  const ts = job.updatedAt || job.createdAt;
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function renderRecentAiJobsHtml() {
  const jobs = recentAiJobs();
  const cards = jobs.map((job) => {
    const names = aiJobItemNames(job);
    const time = aiJobTime(job);
    const image = job.status === 'done' ? aiRecentImageSrc(job, { thumb: true }) : '';
    if (job.status === 'done' && image) {
      const tags = [
        job.attachedOutfitId ? '已挂到图鉴封面' : '',
        job.own ? '仅本次，不归档' : '',
        job.cached ? '命中缓存' : '',
      ].filter(Boolean);
      return `<button type="button" class="recent-ai-card" data-action="open-ai-job" data-id="${esc(job.id)}">
        <span class="recent-ai-thumb"><img src="${esc(image)}" alt="" loading="lazy"></span>
        <span class="recent-ai-body">
          <span class="recent-ai-names">${esc(names)}</span>
          <span class="recent-ai-meta">${esc(time)}${tags.length ? ` · ${esc(tags.join(' · '))}` : ''}</span>
        </span>
      </button>`;
    }
    if (job.status === 'running') {
      return `<div class="recent-ai-card is-static is-running" role="status">
        <span class="recent-ai-thumb recent-ai-thumb-state"><span class="recent-ai-spinner" aria-hidden="true"></span></span>
        <span class="recent-ai-body">
          <span class="recent-ai-names">${esc(names)}</span>
          <span class="recent-ai-meta">后台生成中… ${esc(time)}</span>
        </span>
      </div>`;
    }
    const errTags = [job.own ? '仅本次，不归档' : ''].filter(Boolean);
    return `<button type="button" class="recent-ai-card is-error" data-action="retry-ai-job" data-id="${esc(job.id)}">
      <span class="recent-ai-thumb recent-ai-thumb-state">${icon('image', 24)}</span>
      <span class="recent-ai-body">
        <span class="recent-ai-names">${esc(names)}</span>
        <span class="recent-ai-meta">生成失败：${esc((job.error || '稍后再试').slice(0, 70))}${errTags.length ? ` · ${esc(errTags.join(' · '))}` : ''} · 点一下重试</span>
      </span>
    </button>`;
  }).join('');
  return `<section class="recent-ai" aria-label="最近生成">
    <div class="recent-ai-head">
      <div>
        <h2>最近生成</h2>
        <p>生成转到后台，可以离开；虚拟模特会留在历史里，用我的照片只保留到刷新前。</p>
      </div>
      ${jobs.length ? `<span class="recent-ai-count">${jobs.length}</span>` : ''}
    </div>
    ${jobs.length ? `<div class="recent-ai-list">${cards}</div>` : '<p class="recent-ai-empty">还没有生成记录。选好单品生成 AI 上身图，好了会在这里和底部「试衣」提示。</p>'}
  </section>`;
}

async function runTryon(force = false) {
  const t = state.ui.tryon;
  if (!t || t.busy) return;
  if (!aiAvailable()) { toast('AI 模型还没有配置'); t.busy = false; render(); return; }
  if (t.useOwnPhoto && !t.person) { toast('先上传一张你的全身照'); return; }
  if (!t.useOwnPhoto && !t.modelId) t.modelId = state.ui.renderModel || DEFAULT_VIRTUAL_MODEL;
  const itemIds = [...t.itemIds];
  const own = !!t.useOwnPhoto;
  const modelId = own ? '' : (t.modelId || state.ui.renderModel || DEFAULT_VIRTUAL_MODEL);
  // 在开始转换图片前就把搭配上下文拍下来：用户点完生成立刻离开时，
  // state.ui.result 可能已被清掉，但任务仍应知道该给哪套搭配挂封面。
  const resultSnapshot = state.ui.result;
  const sameSet = !!resultSnapshot && Array.isArray(resultSnapshot.itemIds)
    && [...resultSnapshot.itemIds].sort().join('|') === [...itemIds].sort().join('|');
  let outfitId = t.outfitId || '';
  if (!outfitId && sameSet && resultSnapshot.savedId) outfitId = resultSnapshot.savedId;
  let autoSave = false;
  let outfitDraft = null;
  if (!own && modelId && !outfitId && sameSet && !resultSnapshot.savedId) {
    if (!resultSnapshot.autoSaveId) resultSnapshot.autoSaveId = newId();
    outfitDraft = {
      id: resultSnapshot.autoSaveId,
      itemIds: [...itemIds],
      temp: resultSnapshot.temp ?? state.ui.temp ?? DEFAULT_TEMP,
      scene: resultSnapshot.scene ?? state.ui.scene ?? '',
      createdAt: Date.now(),
      wornDates: [],
      signature: resultSnapshot.signature || '',
    };
    autoSave = true;
  }
  t.busy = true;
  t.error = '';
  render();
  try {
    // 把这一套里的所有单品图都转换/带上，包括鞋子和配饰，避免试穿时漏掉鞋子。
    const garments = [];
    for (const id of itemIds) {
      const it = state.items.find((x) => x.id === id);
      if (!it || !it.photo) continue;
      try { garments.push(await toRasterPicture(it.photo, { minSide: 384 })); } catch (e) { console.warn('skip garment', e); }
      if (garments.length >= 8) break;
    }
    if (!garments.length) {
      toast('这套里没有可以试穿的单品照片');
      t.busy = false;
      if (state.ui.tryon === t && state.ui.screen === 'tryon') render();
      return;
    }
    const person = own ? await toRasterPicture(t.person, { minSide: 384 }) : '';

    const startedAt = Date.now();
    const { jobId, promise } = startAiTryon(person, itemIds, garments, {
      modelId,
      force: !!force,
      outfitId,
      autoSave,
      outfitDraft,
    });
    t.jobId = jobId;
    trackAiJob({
      jobId,
      promise,
      own,
      itemIds,
      modelId,
      outfitId,
      t,
      createdAt: startedAt,
    });
    // 提交后立刻返回：后续结果由 trackAiJob 在后台处理，用户可切去别的页面。
    if (state.ui.tryon === t && state.ui.screen === 'tryon') render();
  } catch (err) {
    console.warn('tryon submit', err);
    const message = err instanceof ApiError ? err.message : '生成前准备图片失败了，再试一次？';
    toast(message);
    t.busy = false;
    t.jobId = '';
    t.error = message;
    if (state.ui.tryon === t && state.ui.screen === 'tryon') render();
  }
}

async function saveTryonToLooks() {
  const t = state.ui.tryon;
  if (!t || t.saving || !t.result) return;
  if (!t.renderKey) { toast('用自己的照片生成的图不存档，可以直接保存图片'); return; }
  t.saving = true;
  render();
  try {
    let outfitId = t.outfitId || state.ui.result?.savedId || '';
    let outfit = outfitId ? state.outfits.find((o) => o.id === outfitId) : null;
    if (!outfit && state.ui.result) {
      state.ui.result.renderKey = t.renderKey;
      state.ui.result.renderModel = t.modelId || '';
      state.ui.result.renderAt = Date.now();
      outfitId = await saveResult();
      outfit = outfitId ? state.outfits.find((o) => o.id === outfitId) : null;
    } else if (outfit) {
      const updated = await saveOutfit({
        ...outfit,
        renderKey: t.renderKey,
        renderModel: t.modelId || '',
        renderAt: Date.now(),
      });
      const i = state.outfits.findIndex((o) => o.id === outfitId);
      if (i >= 0) state.outfits[i] = updated;
      if (state.ui.result?.savedId === outfitId) {
        state.ui.result.renderKey = updated.renderKey;
        state.ui.result.renderModel = updated.renderModel;
        state.ui.result.renderAt = updated.renderAt;
      }
    } else {
      const temp = state.ui.result?.temp ?? state.ui.temp ?? DEFAULT_TEMP;
      const scene = state.ui.result?.scene ?? state.ui.scene ?? '';
      const saved = await saveOutfit({
        id: newId(),
        itemIds: [...t.itemIds],
        temp,
        scene,
        createdAt: Date.now(),
        wornDates: [],
        signature: '',
        renderKey: t.renderKey,
        renderModel: t.modelId || '',
        renderAt: Date.now(),
      });
      state.outfits.unshift(saved);
      outfitId = saved.id;
    }
    if (!outfitId) return;
    t.outfitId = outfitId;
    t.savedId = true;
    toast('已存进图鉴，封面用了这张 AI 上身图');
  } finally {
    t.saving = false;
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
  const renderUrl = tryonRenderUrl(o, { thumb: true });
  return `<button type="button" class="look-card" data-action="view-outfit" data-id="${esc(o.id)}">
    <div class="look-cover ${renderUrl ? 'is-render' : `c${Math.min(covers.length, 4)}`}">
      ${renderUrl
        ? `<img src="${esc(renderUrl)}" alt="${esc(items.slice(0, 3).map((i) => i.name).join('、'))} 的 AI 上身图" loading="lazy">
           <span class="look-ai-badge">${icon('sparkle', 12)} AI 上身${o.renderModel ? ` · ${esc(getVirtualModel(o.renderModel).name)}` : ''}</span>`
        : `${covers.map((it) => `<span class="cover-cell">${itemThumb(it) ? `<img src="${esc(itemThumb(it))}" alt="" loading="lazy">` : icon('shirt', 24)}</span>`).join('')}
           ${items.length > 4 ? `<span class="cover-more">+${items.length - 4}</span>` : ''}`}
    </div>
    <div class="look-card-body">
      <div class="look-card-top"><span class="look-temp">${o.temp}℃</span>${o.scene ? `<span class="look-scene">${esc(o.scene)}</span>` : ''}<span class="look-date">${shortDate(o.createdAt)}</span></div>
      <div class="look-card-names">${esc(items.slice(0, 3).map((i) => i.name).join('、'))}${items.length > 3 ? '…' : ''}</div>
      <div class="look-card-foot">${items.length} 件 · 穿过 ${(o.wornDates || []).length} 次 <span class="look-arrow">${icon('chevron-right', 16)}</span></div>
    </div>
  </button>`;
}

/* ---------- 身材档案（可选、私有） ---------- */

function hasBodyProfile(p = state.meta.bodyProfile) {
  return !!(p && (p.height || p.shape || p.fit));
}

function bodyProfileSummary(p = state.meta.bodyProfile) {
  const parts = [];
  if (p?.height) parts.push(`${p.height}cm`);
  const shape = BODY_SHAPES.find((s) => s.id === p?.shape);
  if (shape) parts.push(shape.label);
  const fit = BODY_FITS.find((f) => f.id === p?.fit);
  if (fit) parts.push(fit.label);
  return parts.join(' · ') || '还没填写';
}

function bodyModelHintHtml(draft) {
  const modelId = recommendedModelForProfile(draft);
  if (!modelId) return '<p class="hint">填一点身高或选一个体型，就会给你一个更接近的虚拟模特参考。</p>';
  const model = getVirtualModel(modelId);
  return `<div class="body-preview-inner">
    <img src="${esc(model.asset)}" alt="${esc(model.name)}">
    <div><span class="kicker">更接近的参考</span><b>${esc(model.name)}</b><p>${esc(model.note)} · ${esc(model.tagline)}</p></div>
  </div>
  <p class="tiny-note">只是选一个固定参考立绘，不代表真实身材，也不做评价。</p>`;
}

function renderBodyProfile() {
  const d = state.ui.bodyDraft || {};
  const shape = BODY_SHAPES.find((s) => s.id === d.shape);
  const fit = BODY_FITS.find((f) => f.id === d.fit);
  const saved = hasBodyProfile();
  return `
    <section class="screen" role="dialog" aria-modal="true" aria-label="身材档案">
      <header class="screen-top">
        <button type="button" class="icon-btn" data-action="close-screen" aria-label="返回">${icon('arrow-left', 24)}</button>
        <span class="screen-title">身材档案</span>
        <span class="screen-code">可选</span>
      </header>
      <div class="screen-body">
        <p class="hint">完全可选。只用来推荐一个更接近的虚拟模特，以及推荐里一点点版型偏好；不做身材评分，不公开，也不收体重。</p>
        <label class="form-label" for="bodyHeight">身高 <em>cm · 可不填</em></label>
        <input id="bodyHeight" class="text-input" type="number" inputmode="numeric" min="120" max="220" step="1" placeholder="比如 163" value="${esc(d.height ?? '')}">

        <div class="form-block">
          <span class="form-label">体型自述 <em>选一个最接近的，也可以不选</em></span>
          <div class="chips wrap">
            ${BODY_SHAPES.map((s) => `<button type="button" class="chip ${d.shape === s.id ? 'is-active' : ''}" data-action="body-shape" data-value="${s.id}">${s.label}</button>`).join('')}
          </div>
          <p class="hint">${shape ? shape.hint : '这只是你自己选的参考，不是测量或评判。'}</p>
        </div>

        <div class="form-block">
          <span class="form-label">版型偏好 <em>只影响推荐里的小权重</em></span>
          <div class="chips wrap">
            ${BODY_FITS.map((f) => `<button type="button" class="chip ${d.fit === f.id ? 'is-active' : ''}" data-action="body-fit" data-value="${f.id}">${f.label}</button>`).join('')}
          </div>
          <p class="hint">${fit ? fit.hint : '温度仍然优先，不会因为体型限制穿什么。'}</p>
        </div>

        <div class="body-preview" id="bodyModelHint">${bodyModelHintHtml(d)}</div>
        <p class="tiny-note">只存在你的账号里，管理员后台不展示。导出备份会包含它；清除档案、清空数据或删除账号时会一起删掉。</p>
        <div class="edit-actions">
          ${saved ? `<button type="button" class="btn btn-ghost danger" data-action="clear-body-profile">清除档案</button>` : ''}
          <button type="button" class="btn btn-primary btn-lg grow" data-action="save-body-profile">保存档案</button>
        </div>
      </div>
    </section>`;
}

function openBodyProfile() {
  const p = state.meta.bodyProfile || {};
  state.ui.bodyDraft = { height: p.height ?? '', shape: p.shape || '', fit: p.fit || '' };
  state.ui.screen = 'body';
  state.ui.batch = null;
  state.ui.calendarPickDate = '';
  render({ newScreen: true });
}

function updateBodyProfilePreview() {
  const hint = document.getElementById('bodyModelHint');
  if (hint) hint.innerHTML = bodyModelHintHtml(state.ui.bodyDraft || {});
}

async function saveBodyProfile() {
  const d = state.ui.bodyDraft || {};
  const raw = String(d.height ?? '').trim();
  const payload = {};
  if (raw) {
    const height = Number(raw);
    if (!Number.isFinite(height) || height < 120 || height > 220) {
      toast('身高请填 120–220cm 之间的数字');
      return;
    }
    payload.height = Math.round(height);
  }
  if (BODY_SHAPE_IDS.has(d.shape)) payload.shape = d.shape;
  if (BODY_FIT_IDS.has(d.fit)) payload.fit = d.fit;
  const r = await patchMeta('bodyProfile', payload);
  state.meta.bodyProfile = r?.bodyProfile || {};
  state.ui.renderModel = recommendedModelForProfile(state.meta.bodyProfile) || DEFAULT_VIRTUAL_MODEL;
  state.ui.bodyDraft = null;
  state.ui.screen = null;
  render();
  const rec = recommendedModelForProfile(state.meta.bodyProfile);
  if (!Object.keys(payload).length) toast('身材档案已清空');
  else toast(rec ? `已保存；更接近的参考是${getVirtualModel(rec).name}` : '已保存');
}

function clearBodyProfile() {
  openModal({
    title: '清除身材档案？',
    body: '虚拟模特会回到默认，已保存的身高、体型和版型偏好会删掉；衣橱和图鉴不受影响。',
    confirmLabel: '清除档案',
    danger: true,
    onSubmit: async () => {
      const r = await patchMeta('bodyProfile', {});
      state.meta.bodyProfile = r?.bodyProfile || {};
      state.ui.renderModel = DEFAULT_VIRTUAL_MODEL;
      state.ui.bodyDraft = null;
      state.ui.screen = null;
      toast('身材档案已清除');
      return true;
    },
  });
}

/* ---------- 我的 ---------- */

function renderMe() {
  const w = state.meta.weather;
  const days = new Set(wearLog().map((x) => x.date)).size;
  const bp = state.meta.bodyProfile || {};
  const hasBp = hasBodyProfile(bp);
  const recModel = recommendedModelForProfile(bp) ? getVirtualModel(recommendedModelForProfile(bp)) : null;
  const fitLabel = BODY_FITS.find((f) => f.id === bp.fit)?.label || '';
  const sc = sampleCounts();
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

    <section class="card me-card body-card">
      <div class="card-top"><span class="kicker">${icon('sliders', 15)} 身材档案 <span class="soft-tag">可选</span></span><button type="button" class="link-btn" data-action="open-body-profile">${hasBp ? '编辑' : '填写'} →</button></div>
      ${hasBp
        ? `<div class="body-card-row">
            ${recModel ? `<img class="body-model-thumb" src="${esc(recModel.asset)}" alt="${esc(recModel.name)}">` : ''}
            <div>
              <b>${esc(bodyProfileSummary(bp))}</b>
              <p>${recModel ? `更接近的参考：${esc(recModel.name)} · ${esc(recModel.note)}` : '还没有可推荐的虚拟模特'}</p>
              ${fitLabel ? `<small>推荐时的版型偏好：${esc(fitLabel)}</small>` : ''}
            </div>
          </div>`
        : '<p class="hint">可选填写。用来选一个更接近的虚拟模特，也给推荐加一点版型偏好；不做身材评分，不收体重。</p>'}
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">${icon('cloud', 15)} 天气</span></div>
      <div class="inline-field">
        <input id="cityInput" class="text-input" placeholder="城市，比如：上海" value="${esc(state.ui.cityDraft)}" autocomplete="off">
        <button type="button" class="btn btn-primary btn-sm" data-action="fetch-weather" ${state.ui.loadingWeather ? 'disabled' : ''}>${state.ui.loadingWeather ? '获取中…' : '获取天气'}</button>
      </div>
      <p class="hint">${w
        ? `实际 ${esc(w.city)}：${Math.round(w.temp)}℃，体感 ${Math.round(w.apparent)}℃ · ${weatherLabel(w.code)} · ${timeAgo(w.fetchedAt)}更新。推荐默认按体感（取实际与体感里较低的值）。`
        : '设置城市后，可以把今天的体感温度一键带进「今天穿什么」；实际气温会单独说明。'}</p>
    </section>

    <section class="card me-card">
      <div class="card-top"><span class="kicker">我的数据</span></div>
      <div class="me-stats">
        <div><strong>${state.items.length}</strong><span>件单品</span></div>
        <div><strong>${state.outfits.length}</strong><span>套图鉴</span></div>
        <div><strong>${days}</strong><span>天穿过</span></div>
      </div>
      ${sc.sample ? `<p class="tiny-note me-sample-note">其中示例单品 <b>${sc.sample}</b> 件，你自己的实物 <b>${sc.real}</b> 件；示例会参与推荐和统计。</p>` : ''}
      <div class="me-actions">
        <button type="button" class="menu-row" data-action="export-data">${icon('download', 18)}<span>导出备份</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row" data-action="import-data">${icon('upload', 18)}<span>导入备份</span>${icon('chevron-right', 16)}</button>
        <button type="button" class="menu-row" data-action="load-sample">${icon('sparkle', 18)}<span>${sc.sample ? '更新示例插画' : '加入示例衣橱'}</span>${icon('chevron-right', 16)}</button>
        ${sc.sample ? `<button type="button" class="menu-row danger" data-action="remove-samples">${icon('trash', 18)}<span>移除全部示例（${sc.sample} 件）</span>${icon('chevron-right', 16)}</button>` : ''}
        <button type="button" class="menu-row danger" data-action="clear-data">${icon('trash', 18)}<span>清空所有数据</span>${icon('chevron-right', 16)}</button>
      </div>
      <input id="importFile" type="file" accept=".json,application/json" hidden>
    </section>

    <section class="card me-card about">
      <p class="about-title">一身 <span>${esc(APP_VERSION)}</span></p>
      <p class="hint">按温度、厚薄、场合从你的衣橱里挑一套；可以批量录入、生成 AI 上身图，也可以把图鉴套装排进穿搭日历。没有配置 AI 时，手动填类别和厚薄也能正常用。<br><br>照片和数据保存在你的账号里，换手机登录同一个账号也能看到；别的账号看不到你的衣橱。身材档案完全可选、不做评分，也可以随时清除。记得保管好密码，偶尔「导出备份」。</p>
    </section>

    <p class="page-foot">衣服是穿给自己的。</p>`;
}

/* ---------- 事件 ---------- */

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (action === 'modal-backdrop') {
    if (e.target === el && !state.ui.modal?.busy) closeModal();
    return;
  }
  if (action === 'swap-back' || action === 'close-screen') e.preventDefault();
  Promise.resolve(handleAction(action, el)).catch((err) => {
    console.error(err);
    toast(err instanceof ApiError ? err.message : '出了点小问题，再试一次？');
  });
});

// 点要求输入框以外的地方收起「@ 选单品」联想。
document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  if (target.closest('.req-mention-wrap') || target.closest('.req-mention-row')) return;
  hideRequirementMentions();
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
  if (id) wearAvatarItem(id);
});

// 穿搭日历：桌面端可以把图鉴套装拖到日期；手机端点日期里的「排一套」。
document.addEventListener('dragstart', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-calendar-look]') : null;
  if (!el || state.route !== 'calendar') return;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('application/x-yishen-outfit', el.dataset.calendarLook || '');
  e.dataTransfer.setData('text/plain', el.dataset.calendarLook || '');
});

document.addEventListener('dragover', (e) => {
  const day = e.target instanceof Element ? e.target.closest('.cal-day[data-cal-date]') : null;
  if (!day || state.route !== 'calendar') return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  day.classList.add('is-dragover');
});

document.addEventListener('dragleave', (e) => {
  const day = e.target instanceof Element ? e.target.closest('.cal-day[data-cal-date]') : null;
  if (day && !(e.relatedTarget instanceof Element && day.contains(e.relatedTarget))) day.classList.remove('is-dragover');
});

document.addEventListener('drop', (e) => {
  const day = e.target instanceof Element ? e.target.closest('.cal-day[data-cal-date]') : null;
  if (!day || state.route !== 'calendar') return;
  e.preventDefault();
  day.classList.remove('is-dragover');
  const id = e.dataTransfer?.getData('application/x-yishen-outfit') || '';
  if (!id) return;
  scheduleOutfit(day.dataset.calDate || '', id).catch((err) => {
    console.error(err);
    toast(err instanceof ApiError ? err.message : '排期失败，再试一次');
  });
});

document.addEventListener('dragend', () => {
  document.querySelectorAll('.cal-day.is-dragover').forEach((el) => el.classList.remove('is-dragover'));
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
    updateRequirementMentions();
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
  } else if (t.id === 'bodyHeight' && state.ui.bodyDraft) {
    state.ui.bodyDraft.height = t.value;
    updateBodyProfilePreview();
  } else if (t.id === 'modalPassword' && state.ui.modal) {
    state.ui.modal.value = t.value;
  }
});

document.addEventListener('keydown', (e) => {
  if (state.ui.modal) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!state.ui.modal.busy) closeModal();
      return;
    }
    if (e.key === 'Enter' && e.target?.id === 'modalPassword') {
      e.preventDefault();
      void confirmModal();
      return;
    }
    if (e.key !== 'Tab') return;
    const box = document.querySelector('.modal');
    if (!box) return;
    const focusable = [...box.querySelectorAll('button:not([disabled]), input:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
    return;
  }
  // 全屏 .screen 复用弹层的键盘约定：Esc 关闭，Tab / Shift+Tab 在屏内循环。
  if (!state.ui.screen) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeScreen();
    return;
  }
  if (e.key !== 'Tab') return;
  const screenEl = document.querySelector('.screen');
  if (!screenEl) return;
  const focusable = screenFocusables(screenEl);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (!screenEl.contains(active)) {
    e.preventDefault();
    first.focus();
    return;
  }
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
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
  } else if (t.id === 'batchPhotos') {
    const files = t.files ? [...t.files] : [];
    t.value = '';
    if (files.length) addBatchPhotos(files).catch((err) => { console.error(err); toast('这些照片读不出来，换几张试试'); });
  } else if (t.dataset && t.dataset.batchField) {
    setBatchField(t.dataset.key || '', t.dataset.batchField, t.value);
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
  state.ui.modal = null;
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = null;
  if (!state.ui.batch?.busy) state.ui.batch = null;
  state.ui.bodyDraft = null;
  state.ui.calendarPickDate = '';
  state.ui.aiBusy = '';
  render({ resetScroll: true });
  if (state.auth) afterRouteEnter();
});

// 切回页面时补一次服务端任务列表；刷新/断网后还没找回的任务也在这里继续等。
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.auth) return;
  ensureAiJobsStarted();
  void refreshAiJobs();
  void resumePendingAiJobs();
});

async function handleAction(action, el) {
  switch (action) {
    case 'modal-cancel':
      if (!state.ui.modal?.busy) closeModal();
      break;
    case 'modal-confirm':
      await confirmModal();
      break;
    case 'auth-mode': {
      const emailEl = document.getElementById('authEmail');
      if (emailEl) state.ui.authLoginEmail = emailEl.value.trim();
      state.ui.authMode = ['register', 'reset'].includes(el.dataset.mode) ? el.dataset.mode : 'login';
      // 切换登录/注册/重置模式时清空敏感草稿，只保留邮箱。
      state.ui.authDraft = { name: '', code: '', password: '', confirm: '' };
      state.ui.authError = '';
      state.ui.authNotice = '';
      render();
      break;
    }
    case 'retry-boot':
      await boot();
      break;
    case 'reload-app':
      location.reload();
      break;
    case 'retry-sync':
      await refreshSession();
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
      if (next.length < 8 || !/[A-Za-z]/.test(next) || !/\d/.test(next)) { toast('新密码至少 8 位，且要同时有字母和数字'); break; }
      if (next !== again) { toast('两次输入的新密码不一样'); break; }
      const r = await changePassword(cur, next);
      toast(r.revokedSessions ? `密码已更新，已退出其他 ${r.revokedSessions} 个设备` : '密码已更新');
      await loadSettingsData();
      break;
    }
    case 'generate-recovery': {
      const current = document.getElementById('recoveryPassword')?.value || '';
      if (!current) { toast('先输入当前密码，确认是本人'); break; }
      const r = await createRecoveryCode(current);
      state.ui.recovery = { exists: true, createdAt: r.createdAt };
      state.ui.recoveryCode = r.code || '';
      render();
      toast('恢复码已生成，请立即保存');
      requestAnimationFrame(() => document.getElementById('recoveryCode')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      break;
    }
    case 'copy-recovery-code': {
      const code = state.ui.recoveryCode || document.getElementById('recoveryCode')?.textContent || '';
      if (!code) { toast('没有可复制的恢复码'); break; }
      const copied = await copyText(code);
      toast(copied ? '恢复码已复制，请保存到安全的地方' : '浏览器不允许自动复制，请长按或手动选中复制');
      break;
    }
    case 'download-recovery-code': {
      const code = state.ui.recoveryCode || document.getElementById('recoveryCode')?.textContent || '';
      if (!code) { toast('没有可下载的恢复码'); break; }
      const text = [
        '一身 · 账号恢复码',
        `邮箱：${state.auth?.email || ''}`,
        `生成时间：${fmtDateTime(state.ui.recovery?.createdAt)}`,
        '',
        code,
        '',
        '用法：打开登录页 →「忘记密码？用恢复码重置」→ 输入邮箱、这串恢复码和新密码。',
        '注意：恢复码只能使用一次；重新生成后旧码立即失效。请保存在只有你能看到的地方，不要发给别人。',
        '',
      ].join('\n');
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `一身恢复码-${dateKey()}.txt`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
      toast('已下载恢复码，请保存到安全的地方');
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
      openModal({
        title: '删除账号和全部数据？',
        body: '会清掉你的衣服、图鉴、穿着记录、AI 上身图和登录设备，且不可恢复。请输入当前密码确认。',
        confirmLabel: '删除账号',
        danger: true,
        password: true,
        passwordLabel: '当前密码',
        passwordPlaceholder: '输入密码确认删除',
        onSubmit: async (pw) => {
          await deleteAccount(pw);
          dropAuth();
          toast('账号已删除');
          location.hash = '#/today';
          state.route = 'today';
          return true;
        },
      });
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
      openModal({
        title: `${wasDisabled ? '恢复' : '停用'}这个账号？`,
        body: `${u.email}${wasDisabled ? ' 可以重新登录并使用衣橱。' : ' 会立刻退出登录，之后无法登录，直到你恢复它。'}`,
        confirmLabel: wasDisabled ? '恢复账号' : '停用账号',
        danger: !wasDisabled,
        onSubmit: async () => {
          await setUserDisabled(id, !wasDisabled);
          toast(wasDisabled ? '已恢复这个账号' : '已停用这个账号');
          await loadAdminData();
          return true;
        },
      });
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
      state.ui.temp = feelsLikeTemp(w) ?? Math.round(w.temp);
      updateTempDisplay();
      void patchMeta('lastTemp', state.ui.temp).catch(() => {});
      toast(`已按 ${w.city} 的体感 ${state.ui.temp}℃ 来搭（实际 ${Math.round(w.temp)}℃）`);
      break;
    }
    case 'recommend':
      onRecommend();
      break;
    case 'req-mention-open':
      openRequirementMentions();
      break;
    case 'req-mention':
      insertRequirementMention(el.dataset.id || '');
      break;
    case 'load-sample':
      await addSample();
      break;
    case 'remove-samples':
      removeSamples();
      break;
    case 'add-item':
      openEditor(null);
      break;
    case 'batch-add':
      openBatch();
      break;
    case 'batch-start':
      await startBatch();
      break;
    case 'batch-remove':
      removeBatchEntry(el.dataset.key || '');
      break;
    case 'batch-retry':
      await retryBatchEntry(el.dataset.key || '');
      break;
    case 'open-body-profile':
      openBodyProfile();
      break;
    case 'save-body-profile':
      await saveBodyProfile();
      break;
    case 'clear-body-profile':
      await clearBodyProfile();
      break;
    case 'body-shape':
      if (state.ui.bodyDraft) {
        state.ui.bodyDraft.shape = state.ui.bodyDraft.shape === (el.dataset.value || '') ? '' : (el.dataset.value || '');
        render();
      }
      break;
    case 'body-fit':
      if (state.ui.bodyDraft) {
        state.ui.bodyDraft.fit = state.ui.bodyDraft.fit === (el.dataset.value || '') ? '' : (el.dataset.value || '');
        render();
      }
      break;
    case 'cal-prev-week':
      shiftCalendarWeek(-1);
      break;
    case 'cal-next-week':
      shiftCalendarWeek(1);
      break;
    case 'cal-this-week':
      state.ui.calendarWeek = dateKey(weekStartDate());
      render();
      break;
    case 'cal-open-pick':
      openCalendarPick(el.dataset.date || dateKey());
      break;
    case 'cal-pick-outfit':
      await scheduleOutfit(state.ui.calendarPickDate || dateKey(), el.dataset.id || '');
      break;
    case 'cal-clear-day':
      await clearCalendarDay(el.dataset.date || '');
      break;
    case 'cal-generate':
      openTryonForOutfit(el.dataset.id || '');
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
      setAvatarSlot(el.dataset.cat || 'top');
      break;
    case 'avatar-item':
      wearAvatarItem(el.dataset.id || '');
      break;
    case 'avatar-clear':
      clearAvatarSlot(el.dataset.cat || state.ui.avatar.slot);
      break;
    case 'avatar-reset-all':
      resetAvatarAll();
      break;
    case 'avatar-mode':
      state.ui.avatar.mode = el.dataset.mode === 'quick' ? 'quick' : 'ai';
      render();
      break;
    case 'open-tryon':
      openTryon();
      break;
    case 'open-tryon-avatar':
      openTryonFromAvatar();
      break;
    case 'open-ai-job':
      openRecentAiJob(el.dataset.id || '');
      break;
    case 'retry-ai-job':
      retryRecentAiJob(el.dataset.id || '');
      break;
    case 'tryon-model':
      setTryonModel(el.dataset.model || '');
      break;
    case 'tryon-run':
      await runTryon(el.dataset.force === '1');
      break;
    case 'tryon-save':
      await saveTryonToLooks();
      break;
    case 'download-image':
      await downloadCurrentLookImage();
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
        state.ui.edit.thumb = '';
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
      await exportBackup();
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
  const b = state.ui.batch;
  if (state.ui.screen === 'batch') {
    // 批量处理还在跑时保留队列，方便回来继续看进度；空闲时关掉就清空。
    if (!b?.busy) state.ui.batch = null;
  }
  if (state.ui.screen === 'body') state.ui.bodyDraft = null;
  if (state.ui.screen === 'calendar-pick') state.ui.calendarPickDate = '';
  // 从独立链接打开的图鉴详情，关闭时把地址收回列表，刷新后不再弹回详情。
  if (state.ui.screen === 'saved' && state.route === 'looks' && looksIdFromHash()) {
    history.replaceState(null, '', '#/looks');
  }
  state.ui.screen = null;
  state.ui.result = null;
  state.ui.edit = null;
  state.ui.outfitView = null;
  state.ui.swap = null;
  releaseTryonResult(state.ui.tryon);
  state.ui.tryon = null;
  state.ui.aiBusy = '';
  render();
}

/* ---------- 添加 / 编辑 ---------- */

function openEditor(item) {
  if (!state.ui.batch?.busy) state.ui.batch = null;
  state.ui.bodyDraft = null;
  state.ui.calendarPickDate = '';
  state.ui.edit = item
    ? { ...item, occasions: [...(item.occasions || [])] }
    : { id: null, code: null, name: '', category: '', color: '', warmth: 0, occasions: ['日常'], note: '', photo: '', thumb: '', createdAt: null };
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
  state.ui.edit.thumb = '';
  state.ui.aiFilled = false;
  render();
  // 小图在后台生成；若用户很快保存，saveEdit 会再兜底生成一次。
  void (async () => {
    try {
      const thumb = await makeThumbDataUri(data);
      if (state.ui.edit && state.ui.edit.photo === data) {
        state.ui.edit.thumb = thumb;
        if (state.ui.screen === 'item') render();
      }
    } catch {}
  })();
  // 选图后默认让 AI 先识别并填好；用户确认后再保存，保存后继续后台抠图。
  const e = state.ui.edit;
  if (!e.id && aiAvailable() && !state.ui.aiBusy && !e.name && !e.category && !e.warmth) {
    void runAiRecognize({ auto: true });
  }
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
function renderAfterAiJob() {
  // 用户正在编辑别的单品时，不要用整页重绘把输入中的表单清掉。
  if (state.ui.screen === 'item') return;
  // 批量添加在后台跑时，不打断用户正在看的其他页面；批量页可见时才刷新进度。
  if (state.ui.batch?.busy) {
    if (state.ui.screen === 'batch') render();
    return;
  }
  render();
}

function kickAiEnrichment(itemId, { silent = false } = {}) {
  if (!itemId || aiEnriching.has(itemId)) return null;
  if (!state.items.some((x) => x.id === itemId && x.aiPending)) return null;
  aiEnriching.add(itemId);
  return (async () => {
    let stage = '';
    try {
      let cur = state.items.find((x) => x.id === itemId);
      if (!cur || !cur.aiPending) return { ok: true, item: cur };
      if (cur.aiPending === 'recognize') {
        stage = 'recognize';
        const r = await aiRecognize(await photoDataUri(cur.photo));
        const target = state.items.find((x) => x.id === itemId);
        if (!target || !target.aiPending) return { ok: true, item: target };
        // 只补空字段，别覆盖用户已经手动填好的内容。
        Object.assign(target, {
          name: target.name && !['识别中…', '待识别'].includes(target.name) ? target.name : r.name,
          category: target.category || r.category,
          color: target.color && target.color !== '其他' ? target.color : r.color,
          warmth: target.category ? target.warmth : r.warmth,
          occasions: Array.isArray(r.occasions) && r.occasions.length ? r.occasions : target.occasions,
          aiPending: 'cutout',
        });
        state.ui.aiStatus = state.ui.aiStatus ? { ...state.ui.aiStatus, remaining: r.remaining } : state.ui.aiStatus;
        const saved = await saveItem(target);
        replaceItem(saved);
        renderAfterAiJob();
        if (!silent) toast(`已识别为「${saved.name}」，正在自动抠图…`);
        cur = saved;
      }
      if (cur.aiPending !== 'cutout') return { ok: true, item: cur };
      stage = 'cutout';
      const trimmed = await cutoutAndTrim(cur.photo, cur.name || '');
      const target = state.items.find((x) => x.id === itemId);
      if (!target || !target.aiPending) return { ok: true, item: target };
      target.photo = trimmed;
      target.thumb = '';
      try { target.thumb = await makeThumbDataUri(trimmed); } catch {}
      target.aiPending = '';
      const saved = await saveItem(target);
      replaceItem(saved);
      renderAfterAiJob();
      if (!silent) toast(`「${saved.name}」识别并抠好了`);
      return { ok: true, item: saved };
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
          renderAfterAiJob();
        } catch {}
      }
      if (!silent) toast(err instanceof ApiError ? err.message : 'AI 后台处理失败，点开单品可以手动填');
      return { ok: false, stage: stage || 'recognize', error: err };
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
  if (state.ui.aiBusy === 'recognize') {
    toast('AI 正在识别，稍等一下再保存');
    return;
  }
  const isNew = !e.id;
  const hasPhoto = !!e.photo;
  // 只有 AI 真的可用时才“先存后补”；否则必须手动填类别和厚薄，
  // 避免未配置模型时生成一批“未分类 / 待识别”的废单品。
  const quickAdd = isNew && hasPhoto && aiAvailable();
  if (!e.category && !quickAdd) {
    toast('先选一个类别');
    return;
  }
  if (!e.warmth && !quickAdd) {
    toast('选一下厚薄');
    return;
  }
  const needsRecognition = quickAdd && (!e.category || !e.warmth || !e.name || !e.color);
  // 已经存到服务端的照片是独立 URL，不再重复走一遍后台抠图；新选的 jpeg/png 才需要。
  const alreadyCutout = /^\/api\/photos\/[a-f0-9]{64}$/.test(e.photo || '')
    || /^data:image\/(png|webp);base64,/i.test(e.photo || '');
  const aiPending = isNew
    ? (needsRecognition ? 'recognize' : (quickAdd && !alreadyCutout ? 'cutout' : ''))
    : (e.aiPending || '');
  const name = (e.name || '').trim() || (needsRecognition ? '识别中…' : `${e.color || ''}${CAT_LABEL[e.category] || '单品'}`);
  let thumb = e.thumb || '';
  if (e.photo && !thumb) {
    try { thumb = await makeThumbDataUri(e.photo); } catch {}
  }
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
    thumb,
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

function deleteEditing() {
  const e = state.ui.edit;
  if (!e || !e.id) return;
  openModal({
    title: `删除「${e.name}」？`,
    body: '这件单品会从衣橱移除，含它的图鉴搭配、日历排期和穿着记录也会一起清理。',
    confirmLabel: '删除单品',
    danger: true,
    onSubmit: async () => {
      await deleteItem(e.id);
      state.ui.screen = null;
      state.ui.edit = null;
      toast('删掉了');
      return true;
    },
  });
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
    fit: state.meta.bodyProfile?.fit || '',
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
    requirement: state.ui.requirement || undefined,
    excludeSignatures: [r.signature],
    recentItemIds: recentItemIdSet(),
    fit: state.meta.bodyProfile?.fit || '',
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
    // 这次结果可能正由后台任务自动存进图鉴；用同一个 id，手动保存和自动保存不会各建一套。
    const id = r.autoSaveId || newId();
    const outfit = {
      id,
      itemIds: [...r.itemIds],
      temp: r.temp,
      scene: r.scene,
      createdAt: Date.now(),
      wornDates: [],
      signature: r.signature,
      renderKey: r.renderKey || '',
      renderModel: r.renderModel || '',
      renderAt: r.renderAt || 0,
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
  const target = `#/looks/${encodeURIComponent(id)}`;
  if (location.hash === target) {
    state.ui.outfitView = id;
    state.ui.screen = 'saved';
    render({ newScreen: true });
    return;
  }
  location.hash = target;
}

function removeOutfit(id) {
  const o = state.outfits.find((x) => x.id === id);
  if (!o) return;
  openModal({
    title: '从图鉴里删除这套搭配？',
    body: '搭配本身、日历里对它的排期和穿着记录会一起移除；衣橱里的单品不受影响。',
    confirmLabel: '删除搭配',
    danger: true,
    onSubmit: async () => {
      const st = await deleteOutfitApi(id);
      useServerState(st);
      if (location.hash.startsWith('#/looks/')) history.replaceState(null, '', '#/looks');
      state.ui.screen = null;
      state.ui.outfitView = null;
      state.ui.modal = null;
      toast('已删除');
      return true;
    },
  });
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
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined;
    const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`, signal ? { signal } : undefined);
    if (!geoRes.ok) throw new Error('geocoding http ' + geoRes.status);
    const geo = await geoRes.json();
    const place = geo?.results?.[0];
    if (!place) {
      if (!silent) toast('没找到这个城市，换个写法试试');
      return;
    }
    const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,weather_code&timezone=auto`, signal ? { signal } : undefined);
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
      const feel = feelsLikeTemp(weather) ?? weather.temp;
      state.ui.temp = feel;
      await patchMeta('lastTemp', feel);
    }
    if (!silent) toast(`已按 ${weather.city} 的体感 ${feelsLikeTemp(weather) ?? weather.temp}℃ 来搭（实际 ${weather.temp}℃）`);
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
  if (sampleBusy) return;
  const updateMode = state.items.some((it) => it.isSample);
  const run = async () => {
    sampleBusy = true;
    document.querySelectorAll('[data-action="load-sample"]').forEach((b) => {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
    });
    try {
      let items;
      if (updateMode) {
        // 按 isSample + code 幂等 upsert：把已有示例的 code/id 带回去，旧版示例编号被顺延过也不会变成 52 件；
        // 缺失的示例保留规范 code，由服务端补齐（与非示例编号冲突时服务端会顺延）。
        const remaining = state.items.filter((it) => it.isSample);
        items = makeSampleItems().map((it) => {
          let match = remaining.find((x) => (Number(x.code) || 0) === it.code);
          if (!match) match = remaining.find((x) => x.name === it.name);
          if (!match) return it;
          const idx = remaining.indexOf(match);
          if (idx >= 0) remaining.splice(idx, 1);
          return { ...it, id: match.id, code: Number(match.code) || it.code };
        });
      } else {
        let maxCode = state.items.reduce((m, it) => Math.max(m, Number(it.code) || 0), 0);
        items = makeSampleItems().map((it, i) => ({ ...it, code: maxCode + i + 1 }));
      }
      const r = await addSampleItems(items);
      useServerState(r.state);
      state.ui.catFilter = 'all';
      render();
      if (updateMode) {
        const added = Number(r.added) || 0;
        const updated = Number(r.updated) || 0;
        const sampleAfter = state.items.filter((it) => it.isSample).length;
        const summary = `更新 ${updated} 件、补齐 ${added} 件`;
        toast(added || updated
          ? `示例插画已刷新：${summary}（共 ${sampleAfter} 件示例）`
          : `示例插画已是最新：${summary}（共 ${sampleAfter} 件示例）`);
      } else {
        toast(r.added ? `已加入 ${r.added} 件示例单品，随时可一键移除` : '这 26 件示例已经在衣橱里了');
      }
    } finally {
      sampleBusy = false;
      document.querySelectorAll('[data-action="load-sample"]').forEach((b) => {
        b.disabled = false;
        b.removeAttribute('aria-busy');
      });
    }
  };
  if (updateMode || !state.items.length) { await run(); return; }
  openModal({
    title: '把 26 件示例加进衣橱？',
    body: `现在衣橱里有 ${state.items.length} 件单品。示例会和它们放在一起参与推荐与统计，但我们给示例打了标记，之后可以在衣橱或「我的」里一键移除，不会动你自己的实物。`,
    confirmLabel: '加入示例',
    onSubmit: async () => { await run(); return true; },
  });
}

function removeSamples() {
  const sampleCount = state.items.filter((it) => it.isSample).length;
  if (!sampleCount) { toast('衣橱里没有示例单品'); return; }
  openModal({
    title: `移除 ${sampleCount} 件示例单品？`,
    body: '只会删掉带示例标记的单品，以及用到它们的图鉴、日历排期和穿着记录；你自己添加的实物会保留。',
    confirmLabel: '移除全部示例',
    danger: true,
    onSubmit: async () => {
      const r = await removeSampleItems();
      useServerState(r.state);
      state.ui.catFilter = 'all';
      state.ui.search = '';
      state.ui.outfitView = null;
      state.ui.screen = null;
      if (location.hash.startsWith('#/looks/')) history.replaceState(null, '', '#/looks');
      toast(`已移除 ${r.removed ?? sampleCount} 件示例单品`);
      return true;
    },
  });
}

async function exportBackup() {
  // 照片现在存成独立地址；备份时按需取回 data URI，导出的文件才能换账号或清空后恢复。
  toast('正在整理备份…');
  let missing = 0;
  const items = [];
  for (const it of state.items) {
    let photo = it.photo || '';
    if (photo && !photo.startsWith('data:')) {
      try { photo = await photoDataUri(photo); } catch { missing += 1; }
    }
    let thumb = it.thumb || '';
    if (thumb && !thumb.startsWith('data:')) {
      try { thumb = await photoDataUri(thumb); } catch { thumb = ''; }
    }
    // 旧备份可能没有 thumb；导出时顺手补一份小图，导入后列表能直接用小图。
    if (!thumb && photo) {
      try { thumb = await makeThumbDataUri(photo); } catch {}
    }
    items.push({ ...it, photo, thumb });
  }
  const payload = { app: 'yishen', version: 1, exportedAt: new Date().toISOString(), items, outfits: state.outfits, meta: state.meta };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `一身备份-${dateKey()}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  toast(missing ? `已导出 ${items.length} 件单品，其中 ${missing} 张照片读取失败，备份里保留了原地址` : `已导出 ${items.length} 件单品（照片已一起打包）`);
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
  openModal({
    title: '用备份替换现在的数据？',
    body: `备份里有 ${data.items.length} 件单品 / ${data.outfits.length} 套图鉴。现在账号里的衣橱、图鉴、排期和穿着记录会被整体替换，不能撤销。`,
    confirmLabel: '替换数据',
    danger: true,
    onSubmit: async () => {
      const st = await importData(data);
      useServerState(st);
      state.ui.temp = state.meta.weather?.temp ?? state.meta.lastTemp ?? DEFAULT_TEMP;
      state.ui.cityDraft = state.meta.weather?.city || '';
      state.ui.scene = state.meta.lastScene ?? '日常';
      state.ui.search = '';
      state.ui.catFilter = 'all';
      state.ui.screen = null;
      state.ui.result = null;
      state.ui.edit = null;
      state.ui.outfitView = null;
      state.ui.swap = null;
      if (location.hash.startsWith('#/looks/')) history.replaceState(null, '', '#/looks');
      toast('导入完成');
      return true;
    },
  });
}

function clearAllData() {
  openModal({
    title: '清空所有数据？',
    body: '所有单品、图鉴、日历排期和穿着记录都会被删除，这一步不能恢复。账号和登录状态会保留。',
    confirmLabel: '清空全部',
    danger: true,
    onSubmit: async () => {
      const st = await clearData();
      useServerState(st);
      state.ui.temp = DEFAULT_TEMP;
      state.ui.scene = '日常';
      state.ui.requirement = '';
      state.ui.search = '';
      state.ui.catFilter = 'all';
      state.ui.cityDraft = '';
      state.ui.screen = null;
      state.ui.result = null;
      state.ui.edit = null;
      state.ui.outfitView = null;
      state.ui.swap = null;
      resetAiJobsUi({ userId: state.auth?.id || '', dropPending: true });
      aiJobsAuthId = state.auth?.id || '';
      if (location.hash.startsWith('#/looks/')) history.replaceState(null, '', '#/looks');
      toast('清空了');
      return true;
    },
  });
}

/* ---------- 启动 ---------- */

async function refreshSession() {
  if (state.ui.syncing) return;
  state.ui.syncing = true;
  if (state.ui.offline && state.ready) render();
  try {
    const me = await getMe({ timeoutMs: 10000 });
    if (!me) {
      if (state.auth) {
        clearStateCache();
        dropAuth();
        state.route = routeFromHash();
        render({ resetScroll: true });
        toast('登录已过期，请重新登录');
      }
      return;
    }
    const sameUser = state.auth && state.auth.id === me.user.id;
    const version = sameUser ? state.cacheVersion : '';
    if (!sameUser) {
      clearStateCache();
      state.ui.screen = null;
      state.ui.edit = null;
      state.ui.result = null;
    }
    setCsrfToken(me.csrfToken);
    state.auth = me.user;
    ensureAiJobsStarted();
    const wasOffline = state.ui.offline;
    const res = await loadAccountState({ version, silent: true });
    state.ui.offline = false;
    saveStateCache();
    if (state.ready && (wasOffline || (!res.notModified && !state.ui.screen))) {
      render({ resetScroll: false });
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      if (state.auth) {
        clearStateCache();
        dropAuth();
        state.route = routeFromHash();
        render({ resetScroll: true });
        toast('登录已过期，请重新登录');
      }
      return;
    }
    if (state.ready) {
      const changed = !state.ui.offline;
      state.ui.offline = true;
      state.ui.syncing = false;
      render({ resetScroll: false });
      if (changed) {
        toast('网络较慢，先显示上次同步的数据');
      }
    }
  } finally {
    state.ui.syncing = false;
  }
}

async function boot() {
  state.ready = false;
  state.ui.bootError = '';
  state.ui.offline = false;
  state.ui.syncing = false;

  // 先用上次成功同步的数据把界面打开，再在后台核对账号和最新数据。
  // 这样隧道慢或短暂断网时不会一直停在“正在打开你的衣橱…”。
  const cached = readStateCache();
  if (cached) {
    setCsrfToken(cached.csrfToken || '');
    state.auth = cached.user;
    useServerState(cached.state, { version: cached.version });
    hydrateUiFromState({ reset: true });
    if (!/^#\/(today|calendar|closet|avatar|looks(?:\/[^/?#]+)?|me|settings|admin)$/.test(location.hash)) history.replaceState(null, '', '#/today');
    state.route = routeFromHash();
    state.ready = true;
    render({ resetScroll: true });
    if (state.auth) {
      afterRouteEnter();
      maybeRefreshWeather();
    }
    void refreshSession();
    return;
  }

  const loading = `<main class="page"><div class="empty"><div class="empty-icon">${icon('hanger', 40)}</div><h3>正在打开你的衣橱…</h3></div></main>`;
  app.innerHTML = loading;
  const slowTimer = setTimeout(() => {
    if (state.ready) return;
    app.innerHTML = `<main class="page"><div class="empty"><div class="empty-icon">${icon('hanger', 40)}</div><h3>网络有点慢</h3><p>还在加载你的衣橱。可以再等等，或点下面重试。</p><button type="button" class="btn btn-primary" data-action="retry-boot">重试</button></div></main>`;
  }, 7000);
  try {
    const me = await getMe({ timeoutMs: 10000 });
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
      clearStateCache();
    } else {
      state.ui.bootError = err.message || '请检查网络后再试';
    }
  } finally {
    clearTimeout(slowTimer);
  }

  if (!/^#\/(today|calendar|closet|avatar|looks(?:\/[^/?#]+)?|me|settings|admin)$/.test(location.hash)) history.replaceState(null, '', '#/today');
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

// 页面、SW 缓存和 /api/health 共用同一个构建号；检测到服务端发布新版就提示刷新，
// 不自动 reload，避免正在填写的单品或 AI 任务被打断。
async function checkForBuildUpdate() {
  if (!APP_BUILD) return;
  try {
    const res = await fetch('./api/health', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.build || data.build === APP_BUILD || state.ui.updateAvailable === data.build) return;
    state.ui.updateAvailable = data.build;
    if (state.ready) render();
    toast('有新版本，点顶部「点击刷新」使用新版');
  } catch {}
}

// 轻量会话核对：只问 /api/auth/me，发现会话已失效（例如密码被重置）就清屏回登录页。
// 不重拉衣橱状态，避免定时刷新把用户正在拖的温度/正在输入的城市等界面状态覆盖掉。
async function validateSession() {
  if (!state.auth || state.ui.syncing) return;
  const uid = state.auth.id;
  try {
    const me = await getMe({ timeoutMs: 10000 });
    if (!state.auth || state.auth.id !== uid) return;
    if (!me) return;
    setCsrfToken(me.csrfToken);
    state.auth = me.user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && state.auth) {
      clearStateCache();
      dropAuth();
      state.route = routeFromHash();
      render({ resetScroll: true });
      toast('登录已过期，请重新登录');
    }
  }
}

// 页面被切走/关闭前把当前数据落一份到本地，下次启动可以先用它打开。
window.addEventListener('pagehide', () => {
  if (state.auth) saveStateCache();
});
// 回到前台时核对登录态（密码重置会撤销所有会话），天气仍按原来的 1 小时节流，
// 并在会话核对结束后再触发，避免两个请求同时改界面；构建号检查保持原有 5 分钟周期。
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (state.auth) saveStateCache();
    return;
  }
  if (state.auth) {
    // 回到前台时照旧同步一次最新衣橱/额度；同时这条路径会核对会话（401 清屏）。
    void refreshSession().finally(() => {
      if (!document.hidden && state.auth) maybeRefreshWeather();
    });
  }
  void checkForBuildUpdate();
});
// 每 60 秒核对一次登录态：只在前台、已登录、非 syncing 时发请求，让被重置密码的旧标签页尽快清屏。
setInterval(() => {
  if (document.hidden) return;
  void validateSession();
}, 60 * 1000);
window.addEventListener('online', () => {
  if (state.auth && state.ui.offline) void refreshSession();
});

// PWA：只在 HTTPS / localhost 下注册。局域网 http:// 打开时不注册，但页面照常可用。
if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let updateNotified = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || updateNotified) return;
    updateNotified = true;
    state.ui.updateAvailable = 'service-worker';
    if (state.ui.edit) { toast('有新版本，保存后刷新页面即可用上新版'); return; }
    if (state.ready) render();
    toast('有新版本，点顶部「点击刷新」使用新版');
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
window.addEventListener('load', () => {
  void checkForBuildUpdate();
  setInterval(checkForBuildUpdate, 5 * 60 * 1000);
});
