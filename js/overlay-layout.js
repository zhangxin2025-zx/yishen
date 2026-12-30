// 试衣舞台的纯布局逻辑：不碰 DOM，可在 Node 里直接单测。
// 舞台坐标：x ∈ [0, 1] 从左到右，y ∈ [0, 1] 从上到下；舞台视口固定 3:4。
// 人台底图为精修插画，肩线 ~0.20、裤腰 ~0.425、脚底 ~0.956、中轴 0.5。

export const STAGE_ASPECT = 3 / 4;

// 服装层从下到上。连衣裙和上装/下装互斥，不会同时出现。
export const LAYER_ORDER = ['bottom', 'dress', 'top', 'shoes', 'outer', 'accessory'];
export const LAYER_Z = { bottom: 10, dress: 20, top: 20, shoes: 25, outer: 30, accessory: 35 };

const CENTER_X = 0.5;
const SHOULDER_Y = 0.185;
const WAIST_Y = 0.425;
const GROUND_Y = 0.956;

// box 是“自然比例下的最大框”；squash 只把平铺衣片水平收窄一点，
// 让较宽的服装插画贴合这套细长人台（高度不变，不拉伸变形）。
const FITS = {
  top: { anchor: [CENTER_X, SHOULDER_Y], box: [0.45, 0.35], align: 'top', squash: 0.84 },
  bottom: { anchor: [CENTER_X, WAIST_Y], box: [0.44, 0.49], align: 'top', squash: 0.74 },
  dress: { anchor: [CENTER_X, SHOULDER_Y], box: [0.55, 0.64], align: 'top', squash: 0.56 },
  outer: { anchor: [CENTER_X, 0.195], box: [0.46, 0.4], align: 'top', squash: 0.78 },
  shoes: { anchor: [CENTER_X, GROUND_Y], box: [0.22, 0.1], align: 'bottom', squash: 0.9 },
  accessory: { anchor: [0.69, 0.56], box: [0.22, 0.22], align: 'center', squash: 0.78 },
};

export function fitSpec(category, item = {}) {
  const name = String(item.name || '');
  if (category === 'outer') {
    // 长外套、风衣下摆到小腿，不能和短外套共用同样的高度。
    if (/长款|风衣|大衣|trench|overcoat/i.test(name)) {
      return { anchor: [CENTER_X, 0.195], box: [0.52, 0.66], align: 'top', squash: 0.68 };
    }
    if (/羽绒|棉服|puffer/i.test(name)) {
      return { anchor: [CENTER_X, 0.195], box: [0.5, 0.44], align: 'top', squash: 0.72 };
    }
    if (/牛仔|denim/i.test(name)) {
      return { anchor: [CENTER_X, 0.195], box: [0.46, 0.38], align: 'top', squash: 0.76 };
    }
  }
  if (category === 'bottom') {
    if (/半裙|裙|skirt/i.test(name)) {
      return { anchor: [CENTER_X, 0.43], box: [0.38, 0.36], align: 'top', squash: 0.9 };
    }
    if (/阔腿|wide/i.test(name)) {
      return { anchor: [CENTER_X, WAIST_Y], box: [0.51, 0.49], align: 'top', squash: 0.66 };
    }
  }
  if (category === 'top') {
    if (/t恤|T恤|tee/i.test(name)) {
      return { anchor: [CENTER_X, SHOULDER_Y], box: [0.38, 0.3], align: 'top', squash: 0.88 };
    }
    if (/高领|打底|turtleneck|mock/i.test(name)) {
      return { anchor: [CENTER_X, 0.19], box: [0.3, 0.32], align: 'top', squash: 1 };
    }
    if (/衬衫|shirt/i.test(name)) {
      return { anchor: [CENTER_X, SHOULDER_Y], box: [0.4, 0.34], align: 'top', squash: 0.8 };
    }
    if (/连帽|卫衣|hoodie|sweatshirt/i.test(name)) {
      return { anchor: [CENTER_X, SHOULDER_Y], box: [0.44, 0.34], align: 'top', squash: 0.8 };
    }
  }
  if (category === 'shoes' && /靴|boot/i.test(name)) {
    // 短靴要高过脚踝，比小白鞋/乐福鞋多一截靴筒。
    return { anchor: [CENTER_X, GROUND_Y], box: [0.24, 0.13], align: 'bottom', squash: 0.84 };
  }
  return FITS[category] || FITS.accessory;
}

/**
 * 计算单品的默认展示框（紧裁后的实际图像包围盒，映射到舞台比例）。
 * info: { width, height }，单位任意，只要比例正确。
 * 先按真实像素宽高比塞进 box，再用 squash 微调水平宽度。
 * 返回 { left, top, width, height }，均为舞台比例。
 */
export function fitLayer(category, item, info) {
  const iw = Number(info?.width) || 1;
  const ih = Number(info?.height) || 1;
  const aspect = Math.max(0.05, iw / ih);
  const spec = fitSpec(category, item);
  const [boxW, boxH] = spec.box;
  const [ax, ay] = spec.anchor;
  // 舞台不是正方形：宽用舞台宽、高用舞台高。先把像素宽高比换算成
  // “每单位舞台高度对应的舞台宽度”，否则 3:4 舞台上的衣服会被压窄 25%。
  const widthPerHeight = aspect / STAGE_ASPECT;
  const height = Math.min(boxH, boxW / widthPerHeight);
  const width = height * widthPerHeight * (Number(spec.squash) || 1);
  let left = ax - width / 2;
  let top = ay;
  if (spec.align === 'bottom') top = ay - height;
  else if (spec.align === 'center') top = ay - height / 2;
  return { left, top, width, height };
}

/** 哪些基础装要显示：连衣裙收起两件；选了上装就不再露出白 T 恤；下装收起长裤。 */
export function baseVisibility(selection = {}, isValid = () => true) {
  const hasDress = Boolean(selection.dress && isValid(selection.dress));
  const hasTop = Boolean(selection.top && isValid(selection.top));
  const hasBottom = Boolean(selection.bottom && isValid(selection.bottom));
  return { tee: !hasDress && !hasTop, trousers: !hasBottom && !hasDress };
}

export function normalizeTransform(t = {}) {
  return {
    dx: clamp(Number(t.dx) || 0, -0.45, 0.45),
    dy: clamp(Number(t.dy) || 0, -0.7, 0.7),
    scale: clamp(Number(t.scale) || 1, 0.55, 2),
  };
}

/** 以展示框中心为轴应用位移和缩放。 */
export function applyTransform(base, t = {}) {
  const { dx, dy, scale } = normalizeTransform(t);
  const width = base.width * scale;
  const height = base.height * scale;
  const cx = base.left + base.width / 2 + dx;
  const cy = base.top + base.height / 2 + dy;
  return { left: cx - width / 2, top: cy - height / 2, width, height };
}

/** 松手时靠近锚点就吸附；缩放接近 1 也一起归位。 */
export function snapTransform(t = {}, { position = 0.028, scale = 0.05 } = {}) {
  const n = normalizeTransform(t);
  if (Math.abs(n.dx) <= position) n.dx = 0;
  if (Math.abs(n.dy) <= position) n.dy = 0;
  if (Math.abs(n.scale - 1) <= scale) n.scale = 1;
  return n;
}

export function isAdjusted(t = {}) {
  const n = normalizeTransform(t);
  return Math.abs(n.dx) > 0.0001 || Math.abs(n.dy) > 0.0001 || Math.abs(n.scale - 1) > 0.0001;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/* ---------- 外套遮挡内层上装 ---------- */

function isGeo(g) {
  return Boolean(
    g
    && Number.isFinite(g.left) && Number.isFinite(g.top)
    && Number.isFinite(g.width) && Number.isFinite(g.height)
    && g.width > 0 && g.height > 0,
  );
}

/**
 * 选了外套时，内层上装只应保留“外套盖得住”的部分：
 * 内层上装的肩袖伸到外套轮廓外的部分要裁掉，否则大衣两边会整条露出米色袖子。
 *
 * topGeo / outerGeo：已应用位移/缩放的舞台展示框 { left, top, width, height }（舞台比例）。
 * outerProfile：从外套图片 alpha 逐行量出的水平轮廓，归一化到外套紧裁框：
 *   [{ y0, y1, min, max, empty? }]；y0/y1 自上而下 0..1，min/max 是不透明像素最左/最右 x（0..1）。
 * 返回：上装图层在舞台坐标里“应保留区域”的多边形顶点 [{ x, y }]；null 表示不做裁剪。
 *
 * 规则：
 * - 外套每一行只保留其不透明轮廓（左右各内缩 inset），轮廓外的上装全部裁掉；
 * - 外套领口附近（顶部 neckFrac 高度内）给内层上装留一条与外套领口同宽（左右可再加 neckPad）的“领口窗”，
 *   让毛衣领口/卫衣帽兜还能从领口上方露出来，但只限领口宽度，不会把肩膀整段露出来；
 * - 肩部那一段（外套轮廓还窄于 neckMinWidth 时）至少保留以领口为中心、宽 neckMinWidth 的上装，
 *   用来盖住底模人台的裸肩；外套轮廓一旦宽过 neckMinWidth（进入袖子/身体区），又回到严格按外套轮廓裁剪；
 * - 外套下摆以下的部分保留（内层下摆比外套长、或被用户拖到外套下方时仍能看见）；
 * - 外套被拖动/缩放时轮廓跟着走，上装被拖动/缩放时只裁“露在外套轮廓外”的部分；
 * - 没有轮廓数据（图片读不到 alpha）或两者不重叠时返回 null，退回整图叠放。
 */
export function topClipForOuter(topGeo, outerGeo, outerProfile, { inset = 0.0025, neckPad = 0, neckFrac = 0.35, neckMinWidth = 0 } = {}) {
  if (!isGeo(topGeo) || !isGeo(outerGeo) || !Array.isArray(outerProfile) || !outerProfile.length) return null;
  const topL = topGeo.left;
  const topR = topGeo.left + topGeo.width;
  const topT = topGeo.top;
  const topB = topGeo.top + topGeo.height;
  const outT = outerGeo.top;
  const outB = outerGeo.top + outerGeo.height;
  const clipB = Math.min(topB, outB);
  if (!(clipB > Math.max(topT, outT))) return null;
  // 裁剪从内层上装顶部开始：外套领口窄条向上延伸盖住上装顶部，
  // 这样上装肩袖不会从领口两侧露出，也不会在外套上沿出现一条横向切口。
  const clipT = topT;
  const pad = Math.max(0, Number(inset) || 0);

  // 只收集落在重叠纵向范围内的行；每行取外套轮廓并做内缩。
  const rows = [];
  for (const row of outerProfile) {
    if (!row || row.empty) continue;
    const y0 = clamp(Number(row.y0) || 0, 0, 1);
    const y1 = clamp(Number(row.y1) || 0, 0, 1);
    if (!(y1 > y0)) continue;
    const s0 = Math.max(clipT, outT + y0 * outerGeo.height);
    const s1 = Math.min(clipB, outT + y1 * outerGeo.height);
    if (!(s1 > s0)) continue;
    const lo = Number(row.min);
    const hi = Number(row.max);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) continue;
    const rawLo = clamp(lo, 0, 1);
    const rawHi = clamp(hi, 0, 1);
    let left = outerGeo.left + rawLo * outerGeo.width + pad;
    let right = outerGeo.left + rawHi * outerGeo.width - pad;
    if (right < left) {
      const mid = (left + right) / 2;
      left = mid;
      right = mid;
    }
    // rawWidth 是未内缩的外套轮廓宽度：用来判断“这一行外套是否已宽过人台肩宽”。
    rows.push({ y0: s0, y1: s1, left, right, rawWidth: (rawHi - rawLo) * outerGeo.width });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.y0 - b.y0);

  // 领口窗：按外套最上面一行的宽度（左右各加 neckPad），只在外套顶部一小段高度内生效；
  // 肩部再按 neckMinWidth（舞台绝对宽度）至少保留以领口为中心的一整段上装，盖住人台裸肩。
  const firstRow = rows[0];
  const neckL = firstRow.left - pad - Math.max(0, Number(neckPad) || 0);
  const neckR = firstRow.right + pad + Math.max(0, Number(neckPad) || 0);
  const neckCenter = (firstRow.left + firstRow.right) / 2;
  const minW = Math.max(0, Number(neckMinWidth) || 0);
  const minL = neckCenter - minW / 2;
  const minR = neckCenter + minW / 2;
  const neckBottom = outT + clamp(Number(neckFrac) || 0, 0, 1) * outerGeo.height;

  // 轮廓行之间若有空隙（图片中间整行透明），沿用上一行的宽度，避免把可见上装挖出空洞。
  const bands = [];
  for (const row of rows) {
    const prev = bands[bands.length - 1];
    if (!prev) {
      bands.push({ ...row, y0: clipT });
      continue;
    }
    if (row.y0 > prev.y1 + 1e-9) {
      // 空隙：先按上一行宽度补到本行起点，再进入本行。
      if (row.left === prev.left && row.right === prev.right) {
        prev.y1 = row.y1;
        continue;
      }
      prev.y1 = row.y0;
    } else if (row.y0 < prev.y1) {
      row.y0 = prev.y1;
      if (!(row.y1 > row.y0)) continue;
    }
    bands.push(row);
  }
  if (!bands.length) return null;
  bands[bands.length - 1].y1 = clipB;
  bands[0].y0 = clipT;

  // 领口窗只作用在外套顶部 neckFrac 高度内：按行带切一刀，避免把整条行带都放宽。
  const finalBands = [];
  for (const b of bands) {
    if (b.y0 < neckBottom - 1e-9) {
      const cut = Math.min(b.y1, neckBottom);
      let left = Math.min(b.left, neckL);
      let right = Math.max(b.right, neckR);
      // 外套这一行还窄于人台肩宽：保留至少 neckMinWidth 宽的上装（盖住裸肩）。
      // 一旦外套轮廓宽过 neckMinWidth，就不再放宽，严格按外套轮廓裁剪（不会整条袖子外露）。
      if (minW > 0 && b.rawWidth < minW - 1e-9) {
        left = Math.min(left, minL);
        right = Math.max(right, minR);
      }
      finalBands.push({ y0: b.y0, y1: cut, left, right });
      if (b.y1 > cut + 1e-9) finalBands.push({ y0: cut, y1: b.y1, left: b.left, right: b.right });
    } else {
      finalBands.push(b);
    }
  }

  const pts = [];
  for (const b of finalBands) {
    pts.push({ x: b.right, y: b.y0 });
    pts.push({ x: b.right, y: b.y1 });
  }
  if (clipB < topB) {
    pts.push({ x: topR, y: clipB });
    pts.push({ x: topR, y: topB });
    pts.push({ x: topL, y: topB });
    pts.push({ x: topL, y: clipB });
  }
  for (let i = finalBands.length - 1; i >= 0; i--) {
    const b = finalBands[i];
    pts.push({ x: b.left, y: b.y1 });
    pts.push({ x: b.left, y: b.y0 });
  }
  return pts;
}

/**
 * 与 topClipForOuter 配套的“底模人台肩部遮罩”。
 * 外套 + 上装同时选中时，人台底模是 base-trousers（不穿上衣），肩/上臂是裸露的；
 * 有些上装（如连帽卫衣）本身比人台肩窄，即使按 neckMinWidth 保留也盖不住裸肩。
 * 这里把外套顶部到“外套轮廓宽度达到 neckMinWidth”为止这一段的人台肩膀裁到外套轮廓内：
 * 轮廓内的底模本来就被外套盖住，轮廓外的裸肩直接不显示（露出舞台底色），
 * 外套领口以上的脖子/头不动，外套下方的手/腿也不动。
 *
 * 返回：底模图层（整个舞台）应保留区域的多边形顶点 [{ x, y }]（舞台坐标）；null 表示不遮。
 */
export function baseClipForOuter(outerGeo, outerProfile, { inset = 0.0025, neckMinWidth = 0, neckFrac = 0.35 } = {}) {
  if (!isGeo(outerGeo) || !Array.isArray(outerProfile) || !outerProfile.length) return null;
  const minW = Math.max(0, Number(neckMinWidth) || 0);
  if (!(minW > 0)) return null;
  const outT = outerGeo.top;
  const outB = outerGeo.top + outerGeo.height;
  const zoneLimit = Math.min(outB, outT + clamp(Number(neckFrac) || 0, 0, 1) * outerGeo.height);
  if (!(zoneLimit > outT)) return null;
  const pad = Math.max(0, Number(inset) || 0);

  // 收集肩部区间内、还被外套“窄过肩宽”的行；第一行宽过 neckMinWidth 的行起交给外套自己盖。
  const rows = [];
  for (const row of outerProfile) {
    if (!row || row.empty) continue;
    const y0 = clamp(Number(row.y0) || 0, 0, 1);
    const y1 = clamp(Number(row.y1) || 0, 0, 1);
    if (!(y1 > y0)) continue;
    const s0 = Math.max(outT, outT + y0 * outerGeo.height);
    const s1 = Math.min(zoneLimit, outT + y1 * outerGeo.height);
    if (!(s1 > s0)) continue;
    const lo = Number(row.min);
    const hi = Number(row.max);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) continue;
    const rawLo = clamp(lo, 0, 1);
    const rawHi = clamp(hi, 0, 1);
    let left = outerGeo.left + rawLo * outerGeo.width + pad;
    let right = outerGeo.left + rawHi * outerGeo.width - pad;
    if (right < left) {
      const mid = (left + right) / 2;
      left = mid;
      right = mid;
    }
    rows.push({ y0: s0, y1: s1, left, right, rawWidth: (rawHi - rawLo) * outerGeo.width });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a.y0 - b.y0);
  const wideAt = rows.findIndex((r) => r.rawWidth >= minW - 1e-9);
  const zoneRows = wideAt >= 0 ? rows.slice(0, wideAt) : rows;
  if (!zoneRows.length) return null;
  const zoneBottom = wideAt >= 0 ? rows[wideAt].y0 : zoneLimit;

  // 行间空隙沿用上一行宽度，避免把底模肩膀挖空。
  const bands = [];
  for (const row of zoneRows) {
    const prev = bands[bands.length - 1];
    if (!prev) {
      bands.push({ ...row, y0: outT });
      continue;
    }
    if (row.y0 > prev.y1 + 1e-9) {
      prev.y1 = row.y0;
    } else if (row.y0 < prev.y1) {
      row.y0 = prev.y1;
      if (!(row.y1 > row.y0)) continue;
    }
    bands.push(row);
  }
  if (!bands.length) return null;
  bands[bands.length - 1].y1 = zoneBottom;
  if (!(zoneBottom > outT)) return null;

  // 舞台全幅保留，只在外套肩部区间把左右两侧收进外套轮廓内。
  const pts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: outT }];
  for (const b of bands) {
    pts.push({ x: b.right, y: b.y0 });
    pts.push({ x: b.right, y: b.y1 });
  }
  pts.push({ x: 1, y: zoneBottom });
  pts.push({ x: 1, y: 1 });
  pts.push({ x: 0, y: 1 });
  pts.push({ x: 0, y: zoneBottom });
  for (let i = bands.length - 1; i >= 0; i--) {
    const b = bands[i];
    pts.push({ x: b.left, y: b.y1 });
    pts.push({ x: b.left, y: b.y0 });
  }
  pts.push({ x: 0, y: outT });
  return pts;
}
