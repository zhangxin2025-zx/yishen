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
