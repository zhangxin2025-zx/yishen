// 固定的 AI 虚拟模特：仅用于穿搭效果参考，不是真人用户，也不代表真实身材标准。
// 服务端和浏览器共用这份清单；模特照片由 AI 生成后随站点离线分发。
export const VIRTUAL_MODELS = [
  {
    id: 'xiaohe',
    name: '小禾',
    note: '自然匀称 · 163cm',
    tagline: 'H 型 · 亲切日常',
    asset: './assets/models/xiaohe.webp',
  },
  {
    id: 'alan',
    name: '阿岚',
    note: '高挑修长 · 170cm',
    tagline: '利落通勤',
    asset: './assets/models/alan.webp',
  },
  {
    id: 'nannan',
    name: '南南',
    note: '柔和丰润 · 160cm',
    tagline: '温柔约会',
    asset: './assets/models/nannan.webp',
  },
];

export const DEFAULT_VIRTUAL_MODEL = VIRTUAL_MODELS[0].id;

export function getVirtualModel(id) {
  return VIRTUAL_MODELS.find((m) => m.id === id) || VIRTUAL_MODELS[0];
}

// 身材档案：完全可选、用户自己描述，只用来给一个更接近的视觉参考。
// 不收体重，也不做身材评分；身高/体型不会改变推荐结果，版型偏好只作为推荐里的小权重。
export const BODY_SHAPES = [
  { id: 'H', label: '直筒 H 型', hint: '肩、腰、胯差不多宽' },
  { id: 'pear', label: '梨形', hint: '下半身更丰富一些' },
  { id: 'apple', label: '苹果形', hint: '腰腹更丰富一些' },
  { id: 'hourglass', label: '沙漏 X 型', hint: '腰线比较明显' },
  { id: 'unsure', label: '还不确定', hint: '先空着也完全可以' },
];

export const BODY_FITS = [
  { id: 'relaxed', label: '宽松一点', hint: '喜欢有余量、松弛一点' },
  { id: 'regular', label: '合身', hint: '不松不紧刚刚好' },
  { id: 'tailored', label: '利落修身', hint: '更收一点、更利落' },
];

export const BODY_SHAPE_IDS = new Set(BODY_SHAPES.map((s) => s.id));
export const BODY_FIT_IDS = new Set(BODY_FITS.map((f) => f.id));

/**
 * 根据档案给一个更接近的虚拟模特 id。
 * 只是选一张固定参考立绘，不代表真实身材，也不做任何评价；没填档案时返回空字符串。
 */
export function recommendedModelForProfile(profile) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const height = Number(p.height);
  const shape = BODY_SHAPE_IDS.has(String(p.shape || '')) ? String(p.shape) : '';
  const fit = BODY_FIT_IDS.has(String(p.fit || '')) ? String(p.fit) : '';
  const hasHeight = Number.isFinite(height) && height >= 120 && height <= 220;
  if (!hasHeight && !shape && !fit) return '';
  if (hasHeight && height >= 168) return 'alan';
  if (['pear', 'apple', 'hourglass'].includes(shape)) return 'nannan';
  if (hasHeight && height <= 160) return 'nannan';
  if (fit === 'tailored') return 'alan';
  return 'xiaohe';
}
