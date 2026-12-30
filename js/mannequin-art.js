// 精修风格化全身人台插画：三张同一姿势、同一棚拍光线的底图，只负责“人 + 基础装”。
// 素材均为 3:4（1152×1536）、人台中轴对齐，服装图层由 overlay-layout.js 负责落位。
// full = 暖白 T 恤 + 炭黑直筒长裤；tee = 只留 T 恤（选下装）；
// base-trousers = 不穿上衣 + 直筒长裤（选上装时用，避免毛衣下露出白 T 恤）；
// base = 素体打底（选连衣裙）。

const ASSETS = {
  full: './assets/mannequin-tee-trousers.webp',
  tee: './assets/mannequin-tee.webp',
  'base-trousers': './assets/mannequin-base-trousers.webp',
  base: './assets/mannequin-base.webp',
};

const ORDER = ['full', 'tee', 'base-trousers', 'base'];

function waitImage(img) {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve();
  return new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  });
}

export function mountMannequin(el) {
  if (!el) return null;
  el.innerHTML = '';
  const images = {};
  const jobs = [];
  for (const kind of ORDER) {
    const img = document.createElement('img');
    img.className = 'mannequin-img';
    img.dataset.kind = kind;
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.src = ASSETS[kind];
    el.appendChild(img);
    images[kind] = img;
    jobs.push(waitImage(img));
  }

  // 图像加载完成后再让 decode 收尾，避免切换时闪一下空白。
  const ready = Promise.all(jobs)
    .then(() => Promise.all(ORDER.map((kind) => images[kind].decode?.().catch(() => {}) || Promise.resolve())))
    .catch(() => {});

  function applyBase(vis = {}) {
    const kind = vis.tee ? (vis.trousers ? 'full' : 'tee') : (vis.trousers ? 'base-trousers' : 'base');
    for (const k of ORDER) images[k].classList.toggle('is-active', k === kind);
    el.dataset.base = kind;
  }

  applyBase({ tee: true, trousers: true });

  return {
    ready,
    applyBase,
    dispose() {
      el.innerHTML = '';
      delete el.dataset.base;
    },
  };
}
