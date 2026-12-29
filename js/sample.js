// 示例衣橱：26 件按名称区分版型的商品插画，方便第一次打开就试「今天穿什么」。
import { svgPhoto as garmentSvgPhoto } from './garments.js';

const HEX = {
  米色: '#D7C3A4',
  白色: '#F3EEE4',
  黑色: '#3B3833',
  灰色: '#9C9A93',
  棕色: '#8B5E3C',
  蓝色: '#6F86A4',
  绿色: '#74896B',
  红色: '#A6504A',
  粉色: '#D5A0A0',
  黄色: '#D9B95F',
  紫色: '#8D7CA9',
  花色: '#B9AA96',
  其他: '#B6A892',
};

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

function shapeFor(cat, fill) {
  const stroke = 'rgba(255,255,255,.42)';
  const dark = 'rgba(0,0,0,.22)';
  switch (cat) {
    case 'top':
      return `
        <path d="M112 62 L74 80 L40 132 L78 158 L96 132 L96 300 Q150 312 204 300 L204 132 L222 158 L260 132 L226 80 L188 62 Q150 96 112 62 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M112 62 Q150 96 188 62" fill="none" stroke="${dark}" stroke-width="3" stroke-linecap="round"/>
      `;
    case 'bottom':
      return `
        <path d="M95 48 L205 48 L222 316 L168 316 L150 136 L132 316 L78 316 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M95 70 H205" fill="none" stroke="${dark}" stroke-width="3"/>
        <path d="M150 70 V136" fill="none" stroke="${dark}" stroke-width="2"/>
      `;
    case 'dress':
      return `
        <path d="M114 46 L186 46 L204 128 Q250 236 244 312 Q150 340 56 312 Q50 236 96 128 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M114 46 Q150 82 186 46" fill="none" stroke="${dark}" stroke-width="3" stroke-linecap="round"/>
        <path d="M118 124 H182" fill="none" stroke="${dark}" stroke-width="2" opacity=".7"/>
      `;
    case 'outer':
      return `
        <path d="M101 50 L55 76 L34 148 L70 166 L88 134 L88 318 L139 318 L134 108 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M199 50 L245 76 L266 148 L230 166 L212 134 L212 318 L161 318 L166 108 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M101 50 Q150 98 199 50" fill="none" stroke="${dark}" stroke-width="3" stroke-linecap="round"/>
        <path d="M101 214 H128 M172 214 H199" fill="none" stroke="${dark}" stroke-width="3" stroke-linecap="round" opacity=".55"/>
      `;
    case 'shoes':
      {
        const one = `<path d="M45 182 Q96 160 139 170 L207 214 Q244 230 252 254 Q252 276 226 277 L55 277 Q40 250 43 222 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M45 258 H248" fill="none" stroke="${dark}" stroke-width="8" stroke-linecap="round" opacity=".55"/>
        <path d="M120 177 L96 222" fill="none" stroke="${stroke}" stroke-width="3"/>`;
        return `<g transform="translate(105 235) scale(0.62) translate(-150 -220)">${one}</g>
        <g transform="translate(195 235) scale(0.62) translate(-150 -220)">${one}</g>`;
      }
    default: // accessory：包
      return `
        <path d="M96 150 H204 L222 294 Q150 318 78 294 Z" fill="${fill}" stroke="#3b3328" stroke-opacity=".28" stroke-width="4" stroke-linejoin="round"/>
        <path d="M116 152 Q116 86 150 86 Q184 86 184 152" fill="none" stroke="${fill}" stroke-width="10"/>
        <path d="M96 190 H204" fill="none" stroke="${dark}" stroke-width="2" opacity=".6"/>
      `;
  }
}

export function svgPhoto(category, color) {
  const fill = HEX[color] || HEX['其他'];
  // 透明底，并把图形裁紧到画面里，这样它既适合当缩略图，也适合直接按肩 / 腰 / 腿对齐到人台上。
  const boxes = {
    top: [40, 62, 220, 250],
    bottom: [78, 48, 144, 268],
    dress: [56, 46, 188, 294],
    outer: [34, 50, 232, 268],
    shoes: [38, 196, 222, 80],
    accessory: [78, 86, 144, 232],
  };
  const [bx, by, bw, bh] = boxes[category] || boxes.accessory;
  const aspect = 300 / 360;
  let vw = bw * 1.12;
  let vh = bh * 1.12;
  if (vw / vh < aspect) vw = vh * aspect;
  else vh = vw / aspect;
  const vx = bx + bw / 2 - vw / 2;
  const vy = by + bh / 2 - vh / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" width="300" height="360">
  ${shapeFor(category, fill)}
</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const BASE = [
  { code: 1, name: '燕麦色圆领毛衣', category: 'top', color: '米色', warmth: 3, occasions: ['日常', '通勤', '约会'] },
  { code: 2, name: '白色棉质T恤', category: 'top', color: '白色', warmth: 1, occasions: ['日常', '运动'] },
  { code: 3, name: '雾霾蓝衬衫', category: 'top', color: '蓝色', warmth: 2, occasions: ['通勤', '面试'] },
  { code: 4, name: '黑色高领打底', category: 'top', color: '黑色', warmth: 3, occasions: ['通勤', '约会'] },
  { code: 5, name: '灰色连帽卫衣', category: 'top', color: '灰色', warmth: 3, occasions: ['日常', '运动'] },
  { code: 6, name: '白色翻领衬衫', category: 'top', color: '白色', warmth: 2, occasions: ['通勤', '面试'] },
  { code: 7, name: '米色针织开衫', category: 'top', color: '米色', warmth: 2, occasions: ['日常', '约会'] },
  { code: 8, name: '深灰直筒裤', category: 'bottom', color: '灰色', warmth: 3, occasions: ['日常', '通勤'] },
  { code: 9, name: '蓝色直筒牛仔裤', category: 'bottom', color: '蓝色', warmth: 2, occasions: ['日常', '约会'] },
  { code: 10, name: '黑色阔腿裤', category: 'bottom', color: '黑色', warmth: 3, occasions: ['通勤', '面试'] },
  { code: 11, name: '浅灰束脚卫裤', category: 'bottom', color: '灰色', warmth: 3, occasions: ['日常', '运动'] },
  { code: 12, name: '卡其色工装裤', category: 'bottom', color: '米色', warmth: 3, occasions: ['日常'] },
  { code: 13, name: '酒红色针织半裙', category: 'bottom', color: '红色', warmth: 3, occasions: ['约会'] },
  { code: 14, name: '黑色针织连衣裙', category: 'dress', color: '黑色', warmth: 2, occasions: ['约会'] },
  { code: 15, name: '米白色羽绒服', category: 'outer', color: '米色', warmth: 5, occasions: ['日常', '通勤'] },
  { code: 16, name: '卡其色风衣', category: 'outer', color: '棕色', warmth: 3, occasions: ['通勤', '约会'] },
  { code: 17, name: '深蓝色牛仔外套', category: 'outer', color: '蓝色', warmth: 3, occasions: ['日常'] },
  { code: 18, name: '黑色长款大衣', category: 'outer', color: '黑色', warmth: 4, occasions: ['通勤', '约会', '面试'] },
  { code: 19, name: '藏青色西装外套', category: 'outer', color: '蓝色', warmth: 3, occasions: ['通勤', '面试'] },
  { code: 20, name: '浅灰薄款针织开衫', category: 'outer', color: '灰色', warmth: 2, occasions: ['日常', '通勤'] },
  { code: 21, name: '白色小白鞋', category: 'shoes', color: '白色', warmth: 2, occasions: ['日常', '通勤'] },
  { code: 22, name: '棕色乐福鞋', category: 'shoes', color: '棕色', warmth: 2, occasions: ['通勤', '面试'] },
  { code: 23, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['约会', '通勤'] },
  { code: 24, name: '灰色托特包', category: 'accessory', color: '灰色', warmth: 4, occasions: ['日常', '通勤'] },
  { code: 25, name: '棕色斜挎包', category: 'accessory', color: '棕色', warmth: 2, occasions: ['通勤', '面试'] },
  { code: 26, name: '蓝色手提包', category: 'accessory', color: '蓝色', warmth: 1, occasions: ['日常', '运动'] },
];

export function makeSampleItems(prefix = 'smp') {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  return BASE.map((b, i) => ({
    id: `${prefix}-${stamp}-${b.code}`,
    code: b.code,
    name: b.name,
    category: b.category,
    color: b.color,
    warmth: b.warmth,
    occasions: b.occasions,
    note: '',
    photo: garmentSvgPhoto({ category: b.category, color: b.color, name: b.name, code: b.code }),
    isSample: true,
    createdAt: Date.now() - (BASE.length - i) * 1000,
  }));
}
