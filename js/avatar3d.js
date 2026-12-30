// 试衣舞台：精修风格化人台插画负责“人”和基础装，服装以 2D 透明图层叠在固定舞台上。
// 图层用舞台比例定位，分辨率无关；选中单品不会重建人台，也不做任何换装动画。

import { mountMannequin } from './mannequin-art.js';
import {
  LAYER_ORDER, LAYER_Z, baseVisibility, fitLayer, applyTransform,
  normalizeTransform, snapTransform, isAdjusted, clamp, topClipForOuter, baseClipForOuter,
} from './overlay-layout.js';

const validCats = new Set(LAYER_ORDER);
// 人台肩宽（底模素材实测：1152 宽图里约 282px，约 0.245 舞台宽，最宽 0.249）。
// 肩部至少保留 0.26 宽的上装，保证盖住人台肩（约 0.382..0.628）；进入外套袖子后仍按外套轮廓裁。
const SHOULDER_MIN_WIDTH = 0.26;

async function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = url;
  });
}

// 量出透明边界：2D 衣片按真实图形范围对齐，而不是按带留白的整张图片。
// 顺带逐行量出水平轮廓（profile），供 topClipForOuter 裁掉内层上装露在外套外的肩袖。
async function measureImage(url) {
  const img = await loadImage(url);
  const natW = img.naturalWidth || img.width || 300;
  const natH = img.naturalHeight || img.height || 360;
  let box = { x: 0, y: 0, w: natW, h: natH };
  let profile = null;
  try {
    const scale = Math.min(1, 1200 / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    const threshold = 10;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      box = {
        x: minX / scale,
        y: minY / scale,
        w: (maxX - minX + 1) / scale,
        h: (maxY - minY + 1) / scale,
      };
      // 64 条横带：每条带记录不透明像素的最左/最右位置（归一化到紧裁框）。
      // 阈值略高于 bbox 的 10，避开半透明描边，裁剪线更贴着外套实色边缘。
      const BANDS = 64;
      const boxW = maxX - minX + 1;
      const boxH = maxY - minY + 1;
      profile = [];
      for (let b = 0; b < BANDS; b++) {
        const y0 = minY + Math.floor((boxH * b) / BANDS);
        const y1 = minY + Math.floor((boxH * (b + 1)) / BANDS);
        let lo = w;
        let hi = -1;
        for (let y = y0; y < y1; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (data[(y * w + x) * 4 + 3] > 32) {
              if (x < lo) lo = x;
              if (x > hi) hi = x;
            }
          }
        }
        profile.push({
          y0: (y0 - minY) / boxH,
          y1: Math.min(1, (y1 - minY) / boxH),
          min: hi >= 0 ? (lo - minX) / boxW : 0,
          max: hi >= 0 ? (hi + 1 - minX) / boxW : 0,
          empty: hi < 0,
        });
      }
    }
  } catch {
    // 读像素失败时退回整张图，自动对齐仍可用，只是会包含透明留白。
  }
  return { natW, natH, ...box, profile };
}

export async function createAvatarView(canvas, {
  items = [], selection = {}, avatarState = {}, onTransform = null,
} = {}) {
  const stageEl = canvas.parentElement;
  const layerRoot = stageEl?.querySelector('.avatar-layers');
  const realignBtn = stageEl?.querySelector('[data-avatar-realign]');
  if (!stageEl || !layerRoot) throw new Error('试衣舞台结构不完整');

  const stage = mountMannequin(canvas);
  if (!stage) throw new Error('人台插画没有加载出来');
  await stage.ready;

  const itemMap = new Map(items.map((it) => [it.id, it]));
  const infoCache = new Map();
  const layers = new Map();
  let currentSelection = { ...selection };
  let dragging = null;

  function imageInfo(url) {
    if (!infoCache.has(url)) infoCache.set(url, measureImage(url));
    return infoCache.get(url);
  }

  function renderableItem(cat) {
    const id = currentSelection[cat];
    if (!id || !validCats.has(cat)) return null;
    const it = itemMap.get(id);
    if (!it || it.aiPending || !it.photo) return null;
    return it;
  }

  function transformsFor(cat) {
    return avatarState.transforms?.[cat] || {};
  }

  function setTransform(cat, value) {
    avatarState.transforms = avatarState.transforms || {};
    avatarState.transforms[cat] = value;
  }

  function activeLayer() {
    return layers.get(avatarState.slot) || null;
  }

  function updateRealign() {
    if (!realignBtn) return;
    const layer = activeLayer();
    const show = Boolean(layer && layer.loaded && !layer.failed && isAdjusted(transformsFor(layer.cat)));
    realignBtn.hidden = !show;
  }

  function updateActive() {
    for (const layer of layers.values()) {
      layer.el.classList.toggle('is-active', layer.cat === avatarState.slot && layer.loaded && !layer.failed);
    }
    updateRealign();
  }

  function syncBase() {
    const valid = {};
    for (const cat of ['top', 'bottom', 'dress']) {
      const layer = layers.get(cat);
      if (layer && !layer.failed) valid[cat] = currentSelection[cat];
    }
    // 正在加载的层也立刻收起基础装；加载失败会移除层并恢复基础装。
    for (const cat of ['top', 'bottom', 'dress']) {
      const it = renderableItem(cat);
      if (it && layers.has(cat)) valid[cat] = currentSelection[cat];
    }
    const vis = baseVisibility(valid, () => true);
    stage.applyBase(vis);
    stageEl.dataset.baseTee = vis.tee ? '1' : '0';
    stageEl.dataset.baseTrousers = vis.trousers ? '1' : '0';
  }

  // 选了外套时，内层上装的肩袖只保留在外套轮廓以内：
  // clip-path 加在图层的可视容器上，图层元素本身的尺寸和命中区域不变，
  // 所以拖拽 / 滚轮缩放 / 回正仍按原来的整张衣片操作。
  function applyTopClip() {
    const top = layers.get('top');
    const outer = layers.get('outer');
    const active = top && outer && outer.loaded && !outer.failed && outer.geo
      && top.loaded && !top.failed && top.geo && outer.info?.profile;
    const pct = (n) => `${Math.round(n * 1e4) / 1e2}%`;
    if (top) {
      const poly = active ? topClipForOuter(top.geo, outer.geo, outer.info.profile, { neckMinWidth: SHOULDER_MIN_WIDTH }) : null;
      const { el, clipEl, geo } = top;
      if (!poly || !clipEl || !geo) {
        if (clipEl) clipEl.style.clipPath = '';
        el.dataset.sleeveClip = '0';
        delete el.dataset.clipOuter;
      } else {
        const parts = poly.map(({ x, y }) => `${pct((x - geo.left) / geo.width)} ${pct((y - geo.top) / geo.height)}`);
        clipEl.style.clipPath = `polygon(${parts.join(', ')})`;
        el.dataset.sleeveClip = '1';
        el.dataset.clipOuter = outer.item?.name || outer.cat;
      }
    }
    // 底模人台：上装本身比人台肩窄时（如卫衣），靠裁剪也盖不住裸肩；
    // 把外套肩部区间内、外套轮廓外的人台肩膀遮掉（领口以上、外套以下不动）。
    const basePoly = active ? baseClipForOuter(outer.geo, outer.info.profile, { neckMinWidth: SHOULDER_MIN_WIDTH }) : null;
    if (basePoly) {
      const parts = basePoly.map(({ x, y }) => `${pct(x)} ${pct(y)}`);
      canvas.style.clipPath = `polygon(${parts.join(', ')})`;
      stageEl.dataset.shoulderMask = '1';
    } else {
      canvas.style.clipPath = '';
      stageEl.dataset.shoulderMask = '0';
    }
  }

  function layoutLayer(layer) {
    if (!layer.info || layer.failed) return;
    const base = fitLayer(layer.cat, layer.item, { width: layer.info.w, height: layer.info.h });
    layer.base = base;
    const t = normalizeTransform(transformsFor(layer.cat));
    const geo = applyTransform(base, t);
    layer.geo = geo;
    const { el, img, info } = layer;
    el.style.left = `${geo.left * 100}%`;
    el.style.top = `${geo.top * 100}%`;
    el.style.width = `${geo.width * 100}%`;
    el.style.height = `${geo.height * 100}%`;
    el.classList.toggle('is-adjusted', isAdjusted(t));

    // 原图只露出 alpha 裁边后的范围，不重新编码，颜色保持原样。
    img.style.width = `${(info.natW / info.w) * 100}%`;
    img.style.height = `${(info.natH / info.h) * 100}%`;
    img.style.left = `${(-info.x / info.w) * 100}%`;
    img.style.top = `${(-info.y / info.h) * 100}%`;
    applyTopClip();
  }

  function makeLayer(cat, item) {
    const el = document.createElement('div');
    el.className = 'avatar-layer';
    el.dataset.cat = cat;
    el.style.zIndex = String(LAYER_Z[cat] || 10);
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', item.name || '服装图层');
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = item.photo;
    // 可视容器：外层裁剪只动它，图层本身的盒子保持完整，拖拽热区不受影响。
    const clipEl = document.createElement('div');
    clipEl.className = 'avatar-layer-clip';
    clipEl.style.position = 'absolute';
    clipEl.style.inset = '0';
    clipEl.style.overflow = 'hidden';
    clipEl.style.pointerEvents = 'none';
    clipEl.appendChild(img);
    el.appendChild(clipEl);
    layerRoot.appendChild(el);
    const layer = { cat, item, el, img, clipEl, info: null, loaded: false, failed: false, geo: null };
    layers.set(cat, layer);
    bindLayer(layer);
    return layer;
  }

  function dropLayer(layer) {
    layer.el.remove();
    if (layers.get(layer.cat) === layer) layers.delete(layer.cat);
    applyTopClip();
  }

  async function loadLayer(layer) {
    try {
      const info = await imageInfo(layer.item.photo);
      if (layers.get(layer.cat) !== layer) return;
      layer.info = info;
      layer.loaded = true;
      layer.el.classList.add('is-ready');
      layoutLayer(layer);
      updateActive();
    } catch (err) {
      console.warn('garment image', err);
      if (layers.get(layer.cat) !== layer) return;
      layer.failed = true;
      dropLayer(layer);
      syncBase();
      updateActive();
    }
  }

  function syncLayers() {
    const desired = new Map();
    for (const cat of LAYER_ORDER) {
      const item = renderableItem(cat);
      if (item) desired.set(cat, item);
    }
    for (const [cat, layer] of [...layers]) {
      const want = desired.get(cat);
      if (!want || want.id !== layer.item.id || want.photo !== layer.item.photo) dropLayer(layer);
    }
    for (const cat of LAYER_ORDER) {
      const item = desired.get(cat);
      if (!item || layers.has(cat)) continue;
      const layer = makeLayer(cat, item);
      void loadLayer(layer);
    }
    syncBase();
    updateActive();
  }

  // ---------- 拖拽 / 缩放 / 回正 ----------
  function stageRect() {
    return stageEl.getBoundingClientRect();
  }

  function onPointerDown(layer, e) {
    if (e.button != null && e.button !== 0) return;
    if (!layer.loaded || layer.failed || layer.cat !== avatarState.slot) return;
    const rect = stageRect();
    dragging = {
      layer, pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY,
      width: Math.max(1, rect.width), height: Math.max(1, rect.height),
    };
    try { layer.el.setPointerCapture(e.pointerId); } catch {}
    layer.el.classList.add('is-dragging');
    e.preventDefault();
  }

  function onPointerMove(layer, e) {
    if (!dragging || dragging.layer !== layer || e.pointerId !== dragging.pointerId) return;
    const t = normalizeTransform(transformsFor(layer.cat));
    t.dx = clamp(t.dx + (e.clientX - dragging.lastX) / dragging.width, -0.45, 0.45);
    t.dy = clamp(t.dy + (e.clientY - dragging.lastY) / dragging.height, -0.7, 0.7);
    dragging.lastX = e.clientX;
    dragging.lastY = e.clientY;
    setTransform(layer.cat, t);
    layoutLayer(layer);
    updateRealign();
    if (onTransform) onTransform(layer.cat, t);
    e.preventDefault();
  }

  function endDrag(layer, e, cancelled = false) {
    if (!dragging || dragging.layer !== layer || (e && e.pointerId !== dragging.pointerId)) return;
    const t = normalizeTransform(transformsFor(layer.cat));
    const snapped = cancelled ? t : snapTransform(t);
    setTransform(layer.cat, snapped);
    layer.el.classList.remove('is-dragging');
    try { if (e && e.pointerId != null) layer.el.releasePointerCapture(e.pointerId); } catch {}
    dragging = null;
    layoutLayer(layer);
    updateRealign();
    if (onTransform) onTransform(layer.cat, snapped);
  }

  function onWheel(layer, e) {
    if (layer.cat !== avatarState.slot || !layer.loaded) return;
    e.preventDefault();
    const t = normalizeTransform(transformsFor(layer.cat));
    t.scale = clamp(t.scale * Math.exp(-e.deltaY * 0.0012), 0.55, 2);
    setTransform(layer.cat, t);
    layoutLayer(layer);
    updateRealign();
    if (onTransform) onTransform(layer.cat, t);
  }

  function bindLayer(layer) {
    const { el, cat } = layer;
    el.addEventListener('pointerdown', (e) => onPointerDown(layer, e));
    el.addEventListener('pointermove', (e) => onPointerMove(layer, e));
    el.addEventListener('pointerup', (e) => endDrag(layer, e, false));
    el.addEventListener('pointercancel', (e) => endDrag(layer, e, true));
    el.addEventListener('lostpointercapture', () => {
      if (dragging && dragging.layer === layer) endDrag(layer, null, true);
    });
    el.addEventListener('wheel', (e) => onWheel(layer, e), { passive: false });
    el.addEventListener('dblclick', () => resetLayer(cat));
  }

  function resetLayer(cat) {
    if (!avatarState.transforms) return;
    delete avatarState.transforms[cat];
    const layer = layers.get(cat);
    if (layer) layoutLayer(layer);
    updateRealign();
    if (onTransform) onTransform(cat, { dx: 0, dy: 0, scale: 1 });
  }

  function onRealign(e) {
    e.preventDefault();
    const layer = activeLayer();
    if (layer) resetLayer(layer.cat);
  }
  realignBtn?.addEventListener('click', onRealign);

  function setSelection(next = {}) {
    currentSelection = { ...next };
    // 清掉不再存在的图层变换，避免下次选中时残留奇怪位移。
    if (avatarState.transforms) {
      for (const cat of Object.keys(avatarState.transforms)) {
        if (!currentSelection[cat]) delete avatarState.transforms[cat];
      }
    }
    syncLayers();
  }

  function setActive(slot) {
    avatarState.slot = slot;
    updateActive();
  }

  function resetAllTransforms() {
    avatarState.transforms = {};
    for (const layer of layers.values()) layoutLayer(layer);
    updateRealign();
  }

  function dispose() {
    realignBtn?.removeEventListener('click', onRealign);
    for (const layer of layers.values()) layer.el.remove();
    layers.clear();
    canvas.style.clipPath = '';
    delete stageEl.dataset.shoulderMask;
    stage.dispose();
  }

  syncLayers();

  return {
    canvas,
    setSelection,
    setActive,
    resetLayer,
    resetAllTransforms,
    dispose,
  };
}
