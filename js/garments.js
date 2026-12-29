// js/garments.js · 「一身」示例单品商品插画
// 按单品名匹配版型，输出透明底、紧裁切、纯离线的 SVG data URL；不依赖字体、图片或构建步骤。
// 主色严格取自 color 对应的 HEX，只用同色系明暗做体积与细节，整体贴合暖纸色 / 陶土色界面。

export const HEX = {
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

/* ---------- 颜色与笔触基础 ---------- */

const CREAM = '#FFF8EC';
const SHADOW = '#2A2118';
const BRASS = '#B08A5A';
const BRASS_HI = '#E4C690';
const BRASS_LO = '#775734';
const PAD = 3;

const round1 = (n) => Math.round(n * 10) / 10;

function parseHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  let v = m[1];
  if (v.length === 3) v = v.split('').map((ch) => ch + ch).join('');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

function toHex(rgb) {
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function mix(a, b, t) {
  const A = parseHex(a);
  const B = parseHex(b);
  return toHex(A.map((v, i) => v + (B[i] - v) * t));
}

function luminance(hex) {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// 同一底色派生出的 高光 / 暗部 / 描边 / 缝线。深色衣物的缝线改用低对比提亮，避免糊成一片。
function tones(base) {
  const L = luminance(base);
  const deep = L < 0.2;
  const black = L < 0.08;
  const pale = L > 0.82;
  return {
    base,
    hi: mix(base, CREAM, black ? 0.12 : pale ? 0.46 : deep ? 0.13 : 0.11),
    lo: mix(base, SHADOW, black ? 0.3 : deep ? 0.24 : pale ? 0.13 : 0.15),
    band: mix(base, deep ? CREAM : SHADOW, black ? 0.065 : deep ? 0.075 : 0.06),
    panel: mix(base, deep ? CREAM : SHADOW, black ? 0.105 : deep ? 0.12 : 0.075),
    line: mix(base, pale ? '#4A3C2C' : '#211A13', pale ? 0.43 : deep ? 0.32 : 0.4),
    seam: deep ? mix(base, CREAM, 0.37) : mix(base, SHADOW, pale ? 0.3 : 0.36),
    thread: deep ? mix(base, CREAM, 0.52) : mix(base, SHADOW, pale ? 0.4 : 0.46),
  };
}

/* ---------- 共享绘图上下文 ---------- */

function makeCtx(id, base, box) {
  const [bx, by, bw, bh] = box;
  const tone = tones(base);
  const defs = [];
  const clips = new Set();
  const f = round1;

  // 大身渐变：顶光、底色占主、底缘收暗；userSpaceOnUse 让衣身和袖子共用同一束光。
  defs.push(
    `<linearGradient id="${id}f" gradientUnits="userSpaceOnUse" x1="${f(bx + bw * 0.32)}" y1="${f(by)}" x2="${f(bx + bw * 0.58)}" y2="${f(by + bh)}">` +
      `<stop offset="0" stop-color="${tone.hi}"/><stop offset=".34" stop-color="${mix(base, tone.hi, 0.36)}"/><stop offset=".56" stop-color="${base}"/><stop offset=".84" stop-color="${mix(base, tone.lo, 0.5)}"/><stop offset="1" stop-color="${tone.lo}"/></linearGradient>`,
    `<linearGradient id="${id}s" gradientUnits="userSpaceOnUse" x1="0" y1="${f(by + bh * 0.5)}" x2="0" y2="${f(by + bh)}"><stop offset="0" stop-color="${tone.lo}" stop-opacity="0"/><stop offset="1" stop-color="${tone.lo}"/></linearGradient>`,
    `<radialGradient id="${id}g" gradientUnits="userSpaceOnUse" cx="${f(bx + bw * 0.36)}" cy="${f(by + bh * 0.3)}" r="${f(Math.max(bw, bh) * 0.62)}"><stop offset="0" stop-color="${tone.hi}"/><stop offset=".5" stop-color="${tone.hi}" stop-opacity=".35"/><stop offset="1" stop-color="${tone.hi}" stop-opacity="0"/></radialGradient>`,
  );

  const ctx = {
    id,
    box,
    base,
    ...tone,
    seamC: tone.seam,
    lw: 2.4,
    fill: `url(#${id}f)`,
    attrs: `fill="url(#${id}f)" stroke="${tone.line}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"`,
    paint(d, extra = '') {
      return `<path d="${d}" ${ctx.attrs}${extra ? ' ' + extra : ''}/>`;
    },
    flat(d, color, extra = '', sw = 0) {
      return `<path d="${d}" fill="${color}"${sw ? ` stroke="${tone.line}" stroke-width="${sw}" stroke-linejoin="round"` : ''}${extra ? ' ' + extra : ''}/>`;
    },
    seam(d, o = 0.62, w = 1.6) {
      return `<path d="${d}" fill="none" stroke="${tone.seam}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" opacity="${o}"/>`;
    },
    stitch(d, o = 0.7, w = 1.2, dash = '4 3.2') {
      return `<path d="${d}" fill="none" stroke="${tone.thread}" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="${dash}" opacity="${o}"/>`;
    },
    fold(d, o = 0.3, w = 1.8) {
      return `<path d="${d}" fill="none" stroke="${tone.seam}" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`;
    },
    shade(d, o = 0.14) {
      return `<path d="${d}" fill="${tone.lo}" opacity="${o}"/>`;
    },
    glow(d, o = 0.22) {
      return `<path d="${d}" fill="${tone.hi}" opacity="${o}"/>`;
    },
    outline(d, w = 2.4, o = 1) {
      return `<path d="${d}" fill="none" stroke="${tone.line}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"${o === 1 ? '' : ` opacity="${o}"`}/>`;
    },
    clip(name, d) {
      const cid = `${id}c${name}`;
      if (!clips.has(cid)) {
        clips.add(cid);
        defs.push(`<clipPath id="${cid}"><path d="${d}"/></clipPath>`);
      }
      return `url(#${cid})`;
    },
    // 紧贴轮廓的柔和体积：左上高光 + 底部收暗。
    volume(d, name = 'v', { shade = 0.22, glow = 0.16 } = {}) {
      const cp = ctx.clip(name, d);
      return `<g clip-path="${cp}"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="url(#${id}g)" opacity="${glow}"/><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="url(#${id}s)" opacity="${shade}"/></g>`;
    },
    // 两条平行边之间均匀排布的短线（罗纹、松紧腰、裤脚等）。
    ticks(a0, a1, b0, b1, n, sw = 1.3, o = 0.55) {
      let out = '';
      for (let i = 1; i < n; i++) {
        const k = i / n;
        const x1 = a0[0] + (a1[0] - a0[0]) * k;
        const y1 = a0[1] + (a1[1] - a0[1]) * k;
        const x2 = b0[0] + (b1[0] - b0[0]) * k;
        const y2 = b0[1] + (b1[1] - b0[1]) * k;
        out += `<path d="M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}" fill="none" stroke="${tone.seam}" stroke-width="${sw}" stroke-linecap="round" opacity="${o}"/>`;
      }
      return out;
    },
    // 沿二次贝塞尔排布的放射短线，用于罗纹领口 / 圆领包边。
    arcTicks(p0, p1, p2, n, half, o = 0.5, w = 1.3, t0 = 0.1, t1 = 0.9) {
      let out = '';
      for (let i = 0; i < n; i++) {
        const u = t0 + (t1 - t0) * ((i + 0.5) / n);
        const m = 1 - u;
        const x = m * m * p0[0] + 2 * m * u * p1[0] + u * u * p2[0];
        const y = m * m * p0[1] + 2 * m * u * p1[1] + u * u * p2[1];
        const dx = 2 * m * (p1[0] - p0[0]) + 2 * u * (p2[0] - p1[0]);
        const dy = 2 * m * (p1[1] - p0[1]) + 2 * u * (p2[1] - p1[1]);
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        out += `<path d="M${f(x - nx * half)} ${f(y - ny * half)}L${f(x + nx * half)} ${f(y + ny * half)}" fill="none" stroke="${tone.seam}" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`;
      }
      return out;
    },
    defs,
  };
  return ctx;
}

/* ---------- 通用小部件 ---------- */

function mirror(cx, svg) {
  return `<g transform="translate(${round1(cx * 2)} 0) scale(-1 1)">${svg}</g>`;
}

// 同色系纽扣：亮面 + 两颗扣眼。
function button(c, x, y, r = 3.2) {
  return (
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${c.hi}" stroke="${c.line}" stroke-width="1.3"/>` +
    `<circle cx="${round1(x - r * 0.3)}" cy="${round1(y - r * 0.28)}" r="${round1(r * 0.22)}" fill="${c.line}" opacity=".5"/>` +
    `<circle cx="${round1(x + r * 0.3)}" cy="${round1(y + r * 0.28)}" r="${round1(r * 0.22)}" fill="${c.line}" opacity=".5"/>`
  );
}

// 黄铜五金：拉链头、搭扣、铆钉、包扣。
function snap(x, y, r = 3.2) {
  return (
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.1"/>` +
    `<circle cx="${round1(x - r * 0.28)}" cy="${round1(y - r * 0.3)}" r="${round1(r * 0.34)}" fill="${BRASS_HI}"/>`
  );
}

/* ---------- 上装 ---------- */

// 01 燕麦色圆领毛衣：落肩、罗纹圆领 / 袖口 / 下摆、宽松针织感。
function sweater(c) {
  const slv = 'M 136 88 C 104 94 86 122 77 160 C 68 204 58 270 47 326 Q 45 336 57 343 L 94 361 Q 107 367 111 354 C 118 304 127 246 137 190 L 172 122 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.2, glow: 0.14 })}
    ${c.fold('M 122 140 C 108 180 100 226 94 272', 0.24)}
    ${c.fold('M 72 250 Q 86 262 100 254', 0.28)}
    ${c.fold('M 59 304 Q 74 316 90 308', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 50 298 L 124 322 L 112 372 L 44 346 Z" fill="${c.band}"/></g>
    ${c.ticks([55, 306], [117, 323], [58, 341], [95, 359], 8)}
    ${c.seam('M 51 300 Q 85 316 121 322', 0.7, 1.8)}
    ${c.outline('M 47 326 Q 45 336 57 343 L 94 361 Q 107 367 111 354', 2.4)}
  `;
  const body = 'M 160 82 Q 215 120 270 82 L 312 98 C 322 172 322 280 317 380 Q 316 404 300 404 L 130 404 Q 114 404 113 380 C 108 280 108 172 118 98 Z';
  return `
    ${left}${mirror(215, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 140 292 C 152 324 170 340 192 342', 0.22)}
    ${c.fold('M 292 278 C 282 314 266 334 246 338', 0.22)}
    <g clip-path="${c.clip('body', body)}"><path d="M 100 378 L 330 378 L 330 410 L 100 410 Z" fill="${c.band}"/></g>
    ${c.seam('M 113 381 Q 215 389 317 381', 0.72, 1.9)}
    ${c.ticks([120, 390], [310, 390], [120, 401], [310, 401], 17)}
    ${c.outline('M 113 380 Q 114 404 130 404 L 300 404 Q 316 404 317 380', 2.4)}
    <path d="M 160 82 Q 215 120 270 82" fill="none" stroke="${c.band}" stroke-width="17" stroke-linecap="round"/>
    ${c.arcTicks([160, 82], [215, 120], [270, 82], 13, 7.2, 0.5, 1.3, 0.1, 0.9)}
    ${c.seam('M 160 82 Q 215 137 270 82', 0.8, 1.8)}
    ${c.outline('M 160 82 Q 215 103 270 82', 2.2)}
    ${c.seam('M 156 86 Q 140 92 128 104', 0.42, 1.6)}
    ${mirror(215, c.seam('M 156 86 Q 140 92 128 104', 0.42, 1.6))}
  `;
}

// 02 棉质圆领 T 恤：短袖、宽肩、薄棉的松弛折线。
function tee(c) {
  const slv = 'M 146 86 C 116 88 96 102 82 118 L 48 154 Q 40 162 47 170 L 84 204 Q 93 212 102 204 C 116 188 128 172 134 160 L 152 100 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.16, glow: 0.14 })}
    ${c.fold('M 78 146 Q 96 158 112 148', 0.26)}
    ${c.stitch('M 55 162 L 91 194', 0.6, 1.2)}
  `;
  const body = 'M 170 64 Q 220 104 270 64 L 306 84 C 312 110 314 140 312 170 C 310 240 306 302 302 346 Q 301 358 288 358 L 152 358 Q 139 358 138 346 C 134 302 130 240 128 170 C 126 140 128 110 134 84 Z';
  return `
    ${left}${mirror(220, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.18, glow: 0.18 })}
    ${c.fold('M 148 214 C 142 256 146 300 152 332', 0.2)}
    ${c.fold('M 292 214 C 298 256 294 300 288 332', 0.2)}
    ${c.fold('M 132 176 Q 144 186 150 202', 0.24)}
    ${mirror(220, c.fold('M 132 176 Q 144 186 150 202', 0.24))}
    ${c.stitch('M 140 344 Q 220 350 300 344', 0.62, 1.2)}
    <path d="M 170 64 Q 220 104 270 64" fill="none" stroke="${c.band}" stroke-width="15" stroke-linecap="round"/>
    ${c.arcTicks([170, 64], [220, 104], [270, 64], 12, 6.4, 0.5, 1.25, 0.1, 0.9)}
    ${c.seam('M 170 64 Q 220 119 270 64', 0.78, 1.8)}
    ${c.outline('M 170 64 Q 220 89 270 64', 2.2)}
    ${c.seam('M 166 72 Q 152 80 140 92', 0.4, 1.6)}
    ${mirror(220, c.seam('M 166 72 Q 152 80 140 92', 0.4, 1.6))}
  `;
}

// 07 米色针织开衫：V 领、门襟排扣、贴袋、罗纹收边。
function cardigan(c) {
  const slv = 'M 138 90 C 106 96 88 124 79 162 C 70 206 60 270 49 326 Q 46 337 58 343 L 95 361 Q 108 367 112 354 C 119 306 128 248 138 192 L 174 124 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.18, glow: 0.14 })}
    ${c.fold('M 122 142 C 108 182 100 228 94 274', 0.22)}
    ${c.fold('M 74 250 Q 88 262 102 254', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 52 300 L 124 324 L 112 370 L 46 344 Z" fill="${c.band}"/></g>
    ${c.ticks([57, 307], [119, 325], [60, 341], [97, 359], 8)}
    ${c.seam('M 53 301 Q 87 317 123 323', 0.7, 1.8)}
    ${c.outline('M 49 326 Q 46 337 58 343 L 95 361 Q 108 367 112 354', 2.4)}
  `;
  const body = 'M 170 86 L 215 152 L 260 86 L 308 102 C 318 176 316 282 311 386 Q 310 412 294 412 L 136 412 Q 120 412 119 386 C 114 282 112 176 122 102 Z';
  return `
    ${left}${mirror(215, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 144 298 C 154 328 172 346 194 350', 0.2)}
    ${c.fold('M 288 286 C 278 320 262 340 242 344', 0.2)}
    <g clip-path="${c.clip('body', body)}"><path d="M 104 384 L 326 384 L 326 418 L 104 418 Z" fill="${c.band}"/></g>
    ${c.seam('M 119 386 Q 215 394 311 386', 0.72, 1.9)}
    ${c.ticks([126, 394], [304, 394], [126, 406], [304, 406], 17)}
    ${c.outline('M 119 386 Q 120 412 136 412 L 294 412 Q 310 412 311 386', 2.4)}
    <path d="M 168 86 Q 215 66 262 86 L 258 93 Q 215 76 172 93 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.arcTicks([168, 86], [215, 66], [262, 86], 9, 4.2, 0.45, 1.2, 0.12, 0.88)}
    <path d="M 170 86 L 211 158 Q 215 167 219 158 L 260 86 L 247 86 L 218 143 Q 215 150 212 143 L 183 86 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.ticks([183, 92], [213, 144], [171, 90], [209, 152], 8, 1.2, 0.45)}
    ${mirror(215, c.ticks([183, 92], [213, 144], [171, 90], [209, 152], 8, 1.2, 0.45))}
    <rect x="204" y="152" width="22" height="250" fill="${c.band}"/>
    ${c.outline('M 204 152 L 204 402', 1.6, 0.75)}
    ${c.outline('M 226 152 L 226 402', 1.6, 0.75)}
    ${c.stitch('M 209 162 L 209 398', 0.5, 1.1)}
    ${c.stitch('M 221 162 L 221 398', 0.5, 1.1)}
    ${button(c, 215, 178)}${button(c, 215, 218)}${button(c, 215, 258)}${button(c, 215, 298)}${button(c, 215, 338)}${button(c, 215, 378)}
    ${c.flat('M 136 300 L 184 300 L 184 350 Q 184 356 178 356 L 142 356 Q 136 356 136 350 Z', c.panel, '', 0)}
    ${c.outline('M 136 300 L 184 300 L 184 350 Q 184 356 178 356 L 142 356 Q 136 356 136 350 Z', 1.8, 0.75)}
    ${c.stitch('M 141 306 L 179 306', 0.55, 1.1)}
    ${c.flat('M 246 300 L 294 300 L 294 350 Q 294 356 288 356 L 252 356 Q 246 356 246 350 Z', c.panel, '', 0)}
    ${c.outline('M 246 300 L 294 300 L 294 350 Q 294 356 288 356 L 252 356 Q 246 356 246 350 Z', 1.8, 0.75)}
    ${c.stitch('M 251 306 L 289 306', 0.55, 1.1)}
    ${c.seam('M 162 100 Q 146 106 134 118', 0.42, 1.6)}
    ${mirror(215, c.seam('M 162 100 Q 146 106 134 118', 0.42, 1.6))}
  `;
}

// 03 雾霾蓝衬衫：落肩休闲衬衫，直下摆 + 侧开衩、单胸袋、长袖扣袢。
function shirt(c) {
  const slv = 'M 142 86 C 116 90 100 108 92 136 C 82 176 70 246 54 346 Q 50 362 62 368 L 96 383 Q 109 388 113 375 C 122 318 132 250 142 192 L 172 126 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.2, glow: 0.14 })}
    ${c.fold('M 124 140 C 110 180 102 226 96 270', 0.22)}
    ${c.fold('M 74 250 Q 88 262 102 254', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 56 316 L 132 336 L 116 396 L 44 370 Z" fill="${c.band}"/></g>
    ${c.ticks([64, 332], [122, 348], [66, 371], [101, 387], 6)}
    ${c.seam('M 60 328 Q 92 340 126 344', 0.7, 1.8)}
    ${c.outline('M 54 346 Q 50 362 62 368 L 96 383 Q 109 388 113 375', 2.4)}
    ${button(c, 88, 358, 2.7)}
  `;
  const body = 'M 176 68 Q 210 86 244 68 L 282 84 C 292 130 296 200 296 262 L 296 420 Q 296 434 282 434 L 138 434 Q 124 434 124 420 L 124 262 C 124 200 128 130 138 84 Z';
  const pocket = 'M 246 152 L 284 152 L 284 214 Q 284 220 278 220 L 252 220 Q 246 220 246 214 Z';
  const leaf = 'M 172 68 L 146 80 L 154 116 L 190 88 Z';
  return `
    ${left}${mirror(210, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 160 300 C 170 330 188 348 210 352', 0.2)}
    ${c.fold('M 262 290 C 252 322 236 342 216 348', 0.2)}
    ${c.fold('M 146 200 C 138 240 138 280 144 310', 0.22)}
    ${mirror(210, c.fold('M 146 200 C 138 240 138 280 144 310', 0.22))}
    ${c.stitch('M 138 414 L 282 414', 0.5, 1.1)}
    ${c.seam('M 124 420 L 124 408', 0.5, 1.5)}${mirror(210, c.seam('M 124 420 L 124 408', 0.5, 1.5))}
    <rect x="199" y="92" width="22" height="342" fill="${c.band}"/>
    ${c.outline('M 199 92 L 199 434', 1.6, 0.8)}
    ${c.outline('M 221 92 L 221 434', 1.6, 0.8)}
    ${c.stitch('M 204 100 L 204 428', 0.5, 1.1)}
    ${c.stitch('M 216 100 L 216 428', 0.5, 1.1)}
    ${button(c, 210, 126)}${button(c, 210, 172)}${button(c, 210, 218)}${button(c, 210, 264)}${button(c, 210, 310)}${button(c, 210, 356)}${button(c, 210, 402)}
    ${c.flat(pocket, c.panel, '', 0)}
    ${c.outline(pocket, 1.8, 0.8)}
    ${c.stitch('M 251 158 L 279 158', 0.6, 1.1)}
    ${c.seam('M 265 162 L 265 214', 0.25, 1.2)}
    <path d="M 172 66 Q 210 86 248 66 L 252 80 Q 210 100 168 80 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.flat(leaf, c.fill, '', 2.2)}${mirror(210, c.flat(leaf, c.fill, '', 2.2))}
    ${c.seam('M 188 86 L 214 100', 0.4, 1.5)}
    ${mirror(210, c.seam('M 188 86 L 214 100', 0.4, 1.5))}
    ${c.seam('M 182 80 Q 160 84 144 94', 0.42, 1.6)}
    ${mirror(210, c.seam('M 182 80 Q 160 84 144 94', 0.42, 1.6))}
  `;
}

// 06 白色翻领衬衫：修身弧摆、双扣袖口、左胸贴袋，与蓝色休闲衬衫拉开差异。
function shirtWhite(c) {
  const slv = 'M 140 84 C 114 88 98 106 90 134 C 80 174 70 242 56 340 Q 52 356 64 362 L 96 376 Q 109 381 113 368 C 122 312 132 246 142 190 L 170 122 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.16, glow: 0.16 })}
    ${c.fold('M 122 138 C 108 178 100 224 94 268', 0.2)}
    ${c.fold('M 76 248 Q 90 260 104 252', 0.24)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 58 314 L 130 334 L 114 394 L 46 366 Z" fill="${c.band}"/></g>
    ${c.ticks([66, 330], [120, 346], [68, 366], [100, 380], 6)}
    ${c.seam('M 62 326 Q 92 338 124 342', 0.7, 1.8)}
    ${c.outline('M 56 340 Q 52 356 64 362 L 96 376 Q 109 381 113 368', 2.4)}
    ${button(c, 82, 349, 2.6)}${button(c, 93, 360, 2.6)}
  `;
  const body = 'M 174 66 Q 205 82 236 66 L 274 82 C 284 124 290 180 288 236 C 286 300 280 360 272 404 Q 240 434 205 434 Q 170 434 138 404 C 130 360 124 300 122 236 C 120 180 126 124 136 82 Z';
  const pocket = 'M 146 150 L 184 150 L 184 212 Q 184 218 178 218 L 152 218 Q 146 218 146 212 Z';
  const leaf = 'M 170 66 L 144 77 L 150 109 L 186 86 Z';
  return `
    ${left}${mirror(205, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.16, glow: 0.2 })}
    ${c.fold('M 158 300 C 170 328 188 344 208 348', 0.2)}
    ${c.fold('M 252 290 C 242 322 226 342 206 348', 0.2)}
    ${c.fold('M 142 196 C 134 236 134 276 140 306', 0.22)}
    ${mirror(205, c.fold('M 142 196 C 134 236 134 276 140 306', 0.22))}
    ${c.stitch('M 142 406 Q 172 430 205 430 Q 238 430 268 406', 0.58, 1.15)}
    <rect x="196" y="88" width="18" height="340" fill="${c.band}"/>
    ${c.outline('M 196 88 L 196 430', 1.6, 0.8)}
    ${c.outline('M 214 88 L 214 430', 1.6, 0.8)}
    ${c.stitch('M 200 96 L 200 420', 0.5, 1.1)}
    ${c.stitch('M 210 96 L 210 420', 0.5, 1.1)}
    ${button(c, 205, 122)}${button(c, 205, 168)}${button(c, 205, 214)}${button(c, 205, 260)}${button(c, 205, 306)}${button(c, 205, 352)}${button(c, 205, 398)}
    ${c.flat(pocket, c.panel, '', 0)}
    ${c.outline(pocket, 1.8, 0.8)}
    ${c.stitch('M 151 156 L 179 156', 0.6, 1.1)}
    ${c.seam('M 165 160 L 165 212', 0.25, 1.2)}
    <path d="M 170 64 Q 205 82 240 64 L 244 78 Q 205 96 166 78 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.flat(leaf, c.fill, '', 2.2)}${mirror(205, c.flat(leaf, c.fill, '', 2.2))}
    ${c.seam('M 184 84 L 208 98', 0.4, 1.5)}
    ${mirror(205, c.seam('M 184 84 L 208 98', 0.4, 1.5))}
    ${c.seam('M 176 78 Q 156 82 140 92', 0.42, 1.6)}
    ${mirror(205, c.seam('M 176 78 Q 156 82 140 92', 0.42, 1.6))}
  `;
}

// 04 黑色高领打底：修身、翻折高领、罗纹袖口 / 下摆，利落的基础内搭。
function turtleneck(c) {
  const slv = 'M 122 102 C 100 106 90 126 85 154 C 78 198 74 270 63 394 Q 60 408 71 414 L 95 425 Q 107 430 110 418 C 114 342 121 252 132 182 L 156 126 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.26, glow: 0.18 })}
    ${c.fold('M 114 142 C 104 184 100 230 96 276', 0.24)}
    ${c.fold('M 82 276 Q 92 288 104 280', 0.24)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 58 360 L 120 384 L 112 434 L 50 408 Z" fill="${c.band}"/></g>
    ${c.ticks([70, 374], [113, 390], [73, 407], [100, 426], 8)}
    ${c.seam('M 64 369 Q 88 383 121 393', 0.62, 1.8)}
    ${c.outline('M 63 394 Q 60 408 71 414 L 95 425 Q 107 430 110 418', 2.4)}
  `;
  const body = 'M 140 92 Q 170 102 200 92 L 226 110 C 234 150 236 210 232 252 C 230 300 238 370 236 424 Q 236 438 222 438 L 118 438 Q 104 438 104 424 C 102 370 110 300 108 252 C 104 210 106 150 114 110 Z';
  const collar = 'M 134 94 L 134 58 Q 132 40 150 38 Q 170 34 190 38 Q 208 40 206 58 L 206 94 Q 188 106 170 106 Q 152 106 134 94 Z';
  return `
    ${left}${mirror(170, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.28, glow: 0.2 })}
    ${c.fold('M 128 150 C 122 190 122 230 126 262', 0.26)}
    ${mirror(170, c.fold('M 128 150 C 122 190 122 230 126 262', 0.26))}
    ${c.fold('M 132 264 Q 148 274 166 270', 0.22)}
    ${mirror(170, c.fold('M 132 264 Q 148 274 166 270', 0.22))}
    ${c.fold('M 130 388 Q 146 398 162 396', 0.2)}
    ${mirror(170, c.fold('M 130 388 Q 146 398 162 396', 0.2))}
    <g clip-path="${c.clip('body', body)}"><path d="M 96 416 L 244 416 L 244 446 L 96 446 Z" fill="${c.band}"/></g>
    ${c.seam('M 104 419 Q 170 425 236 419', 0.6, 1.8)}
    ${c.ticks([112, 426], [230, 426], [112, 435], [230, 435], 17, 1.2, 0.5)}
    ${c.outline('M 104 424 Q 104 438 118 438 L 222 438 Q 236 438 236 424', 2.4)}
    <path d="${collar}" ${c.attrs}/>
    ${c.volume(collar, 'collar', { shade: 0.22, glow: 0.14 })}
    <g clip-path="${c.clip('collar', collar)}"><path d="M 130 63 Q 170 72 210 63 L 210 100 Q 190 112 170 112 Q 150 112 130 100 Z" fill="${c.lo}" opacity=".2"/></g>
    ${c.ticks([142, 44], [198, 44], [142, 60], [198, 60], 9, 1.2, 0.42)}
    ${c.ticks([140, 70], [200, 70], [138, 93], [202, 93], 9, 1.2, 0.42)}
    ${c.fold('M 136 62 Q 170 70 204 62', 0.55, 1.8)}
    ${c.outline(collar, 2.4)}
    ${c.seam('M 142 102 Q 128 108 120 118', 0.5, 1.6)}
    ${mirror(170, c.seam('M 142 102 Q 128 108 120 118', 0.5, 1.6))}
  `;
}

// 05 灰色连帽卫衣：兜帽 + 抽绳、袋鼠袋、罗纹袖口 / 下摆。
function hoodie(c) {
  const slv = 'M 138 96 C 106 102 88 130 79 168 C 70 212 60 276 49 332 Q 46 344 58 350 L 95 367 Q 108 373 112 360 C 119 310 128 252 138 196 L 174 128 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.2, glow: 0.14 })}
    ${c.fold('M 124 146 C 110 186 102 232 96 278', 0.22)}
    ${c.fold('M 74 258 Q 88 270 102 262', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 51 304 L 128 330 L 114 378 L 44 350 Z" fill="${c.band}"/></g>
    ${c.ticks([58, 313], [121, 331], [61, 345], [99, 364], 8)}
    ${c.seam('M 54 307 Q 88 324 125 330', 0.7, 1.8)}
    ${c.outline('M 49 332 Q 46 344 58 350 L 95 367 Q 108 373 112 360', 2.4)}
  `;
  const body = 'M 158 96 L 122 112 C 112 180 110 290 114 388 Q 116 414 134 414 L 306 414 Q 324 414 326 388 C 330 290 328 180 318 112 L 282 96 Z';
  const hood = 'M 144 112 C 124 86 130 54 156 40 C 184 26 256 26 284 40 C 310 54 316 86 296 112 C 280 128 252 134 220 134 C 188 134 160 128 144 112 Z';
  const inner = 'M 164 106 C 148 86 152 62 174 52 C 196 42 244 42 266 52 C 288 62 292 86 276 106 C 262 120 244 124 220 124 C 196 124 178 120 164 106 Z';
  const pocket = 'M 152 286 L 288 286 Q 300 286 296 300 L 284 350 Q 280 362 266 362 L 174 362 Q 160 362 156 350 L 144 300 Q 140 286 152 286 Z';
  const cordL = 'M 196 118 C 192 140 190 160 192 178';
  const cordR = 'M 246 118 C 250 138 252 158 250 176';
  const cord = mix(c.base, CREAM, 0.72);
  const cordArt = (d, x, y) => `
    ${c.outline(d, 5.8, 0.65)}
    <path d="${d}" fill="none" stroke="${cord}" stroke-width="3.4" stroke-linecap="round"/>
    <rect x="${x}" y="${y}" width="9" height="14" rx="3" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.2"/>
    <path d="M ${x + 2.4} ${y + 2.4} L ${x + 2.4} ${y + 7}" stroke="${BRASS_HI}" stroke-width="1.4" stroke-linecap="round"/>
  `;
  return `
    ${left}${mirror(220, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 142 304 C 152 334 170 350 192 352', 0.2)}
    ${c.fold('M 298 290 C 288 324 270 344 250 348', 0.2)}
    <g clip-path="${c.clip('body', body)}"><path d="M 98 388 L 342 388 L 342 420 L 98 420 Z" fill="${c.band}"/></g>
    ${c.seam('M 114 390 Q 220 397 326 390', 0.7, 1.9)}
    ${c.ticks([122, 398], [318, 398], [122, 410], [318, 410], 17)}
    ${c.outline('M 114 388 Q 116 414 134 414 L 306 414 Q 324 414 326 388', 2.4)}
    <path d="${hood}" ${c.attrs}/>
    ${c.volume(hood, 'hood', { shade: 0.22, glow: 0.16 })}
    ${c.fold('M 150 66 Q 160 88 152 108', 0.28)}
    ${mirror(220, c.fold('M 150 66 Q 160 88 152 108', 0.28))}
    <path d="${inner}" fill="${c.panel}" stroke="${c.line}" stroke-width="2.3" stroke-linejoin="round"/>
    <g clip-path="${c.clip('inner', inner)}"><path d="M 172 54 C 198 44 242 44 268 54 L 274 74 C 242 62 198 62 166 74 Z" fill="${c.lo}" opacity=".28"/><path d="M 174 98 C 188 112 202 117 220 117 C 238 117 252 112 266 98 L 274 108 C 262 122 244 126 220 126 C 196 126 178 122 166 108 Z" fill="${c.lo}" opacity=".16"/></g>
    ${c.seam('M 220 30 L 220 45', 0.5, 1.7)}
    ${c.fold('M 220 47 C 220 58 220 68 220 76', 0.25, 1.6)}
    ${c.outline(inner, 2.3)}
    ${cordArt(cordL, 186, 176)}${cordArt(cordR, 246, 174)}
    ${c.flat(pocket, c.panel, '', 0)}
    <g clip-path="${c.clip('pocket', pocket)}"><path d="M 146 286 L 296 286 L 292 300 L 150 300 Z" fill="${c.hi}" opacity=".3"/><path d="M 146 330 L 296 330 L 296 366 L 146 366 Z" fill="${c.lo}" opacity=".1"/></g>
    ${c.outline(pocket, 2.1)}
    ${c.seam('M 160 296 C 158 316 164 338 172 354', 0.58, 1.8)}
    ${mirror(220, c.seam('M 160 296 C 158 316 164 338 172 354', 0.58, 1.8))}
    ${c.stitch('M 156 294 Q 220 298 284 294', 0.55, 1.15)}
    ${c.seam('M 150 108 Q 134 114 124 132', 0.42, 1.6)}
    ${mirror(220, c.seam('M 150 108 Q 134 114 124 132', 0.42, 1.6))}
  `;
}

/* ---------- 下装 ---------- */

// 08 深灰直筒裤：中腰直筒、腰头 / 皮带袢、门襟 J 线、烫线、斜插袋。
function trousers(c) {
  const body = 'M 88 48 Q 175 42 262 48 L 266 52 L 270 70 C 278 96 282 126 282 164 C 282 260 278 360 274 444 Q 274 458 260 458 L 194 458 Q 180 458 180 446 L 179 206 Q 178 184 175 176 Q 172 184 171 206 L 170 446 Q 170 458 156 458 L 90 458 Q 76 458 76 444 C 72 360 68 260 68 164 C 68 126 72 96 80 70 L 84 52 Z';
  const pocket = c.seam('M 88 78 Q 104 96 116 124', 0.6, 1.7) + c.stitch('M 94 82 Q 108 98 118 120', 0.45, 1.1);
  return `
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 126 180 C 122 260 122 360 122 448', 0.42, 1.8)}
    ${c.fold('M 224 180 C 228 260 228 360 228 448', 0.42, 1.8)}
    ${c.fold('M 150 186 Q 160 196 174 192', 0.24)}
    ${mirror(175, c.fold('M 150 186 Q 160 196 174 192', 0.24))}
    ${c.flat('M 86 50 Q 175 44 264 50 L 267 72 Q 175 78 83 72 Z', c.band, '', 0)}
    ${c.outline('M 86 50 Q 175 44 264 50 L 267 72 Q 175 78 83 72 Z', 1.8, 0.85)}
    ${c.stitch('M 88 57 Q 175 51 262 57', 0.5, 1.1)}
    <rect x="94" y="44" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="133" y="44" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="209" y="44" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="248" y="44" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    ${button(c, 175, 62, 4)}
    ${pocket}${mirror(175, pocket)}
    ${c.seam('M 175 78 L 175 162 Q 176 170 182 170', 0.6, 1.6)}
    ${c.stitch('M 183 86 L 183 156 Q 184 166 194 168', 0.55, 1.15)}
    ${c.stitch('M 88 448 L 162 448', 0.5, 1.1)}
    ${c.stitch('M 188 448 L 262 448', 0.5, 1.1)}
  `;
}

// 09 蓝色直筒牛仔裤：五袋裤细节、铜扣铆钉、暖色明线、猫须水洗。
function jeans(c) {
  const body = 'M 86 50 Q 175 44 264 50 L 268 54 L 272 74 C 280 100 284 132 284 168 C 284 264 280 364 276 448 Q 276 461 262 461 L 196 461 Q 182 461 182 449 L 180 208 Q 179 186 175 178 Q 171 186 170 208 L 168 449 Q 168 461 154 461 L 88 461 Q 74 461 74 448 C 70 364 66 264 66 168 C 66 132 70 100 78 74 L 82 54 Z';
  const top = (d, o = 0.78, w = 1.25) => `<path d="${d}" fill="none" stroke="#D8B889" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="4.2 3.2" opacity="${o}"/>`;
  const topLine = (d, o = 0.7, w = 1.2) => `<path d="${d}" fill="none" stroke="#D8B889" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`;
  const rivet = (x, y) => snap(x, y, 2.3);
  const scoop = 'M 86 76 C 94 104 110 120 132 126';
  return `
    <path d="${body}" ${c.attrs}/>
    <g clip-path="${c.clip('body', body)}">
      <path d="M 98 150 C 108 240 112 324 108 434 L 144 434 C 140 330 136 240 132 158 Z" fill="${c.hi}" opacity=".3"/>
      <path d="M 212 158 C 206 240 202 330 206 434 L 240 434 C 244 330 248 240 254 150 Z" fill="${c.hi}" opacity=".2"/>
      <path d="M 78 180 C 90 168 100 178 104 200 L 80 232 Z" fill="${c.lo}" opacity=".12"/>
      <path d="M 272 180 C 260 168 250 178 246 200 L 270 232 Z" fill="${c.lo}" opacity=".12"/>
    </g>
    ${c.volume(body, 'body')}
    ${c.fold('M 152 190 Q 130 196 112 214', 0.2, 1.6)}
    ${mirror(175, c.fold('M 152 190 Q 130 196 112 214', 0.2, 1.6))}
    ${c.fold('M 100 320 Q 110 340 124 348', 0.25)}
    ${mirror(175, c.fold('M 100 320 Q 110 340 124 348', 0.25))}
    ${c.seam('M 84 180 C 80 270 78 370 82 448', 0.34, 1.6)}${mirror(175, c.seam('M 84 180 C 80 270 78 370 82 448', 0.34, 1.6))}
    ${c.flat('M 84 52 Q 175 46 266 52 L 268 73 Q 175 79 82 73 Z', c.band, '', 0)}
    ${c.outline('M 84 52 Q 175 46 266 52 L 268 73 Q 175 79 82 73 Z', 1.9, 0.9)}
    ${top('M 88 58 Q 175 52 262 58', 0.85)}
    ${top('M 86 68 Q 175 74 264 68', 0.8)}
    <rect x="94" y="46" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="133" y="46" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="209" y="46" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="248" y="46" width="8" height="36" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    ${snap(175, 64, 4.2)}
    ${c.seam('M 175 79 L 175 160 Q 176 170 182 170', 0.6, 1.6)}
    ${top('M 184 86 L 184 156 Q 185 168 197 169', 0.82)}
    ${top('M 188 88 L 188 154 Q 189 164 198 165', 0.55)}
    ${c.seam(scoop, 0.62, 1.8)}${mirror(175, c.seam(scoop, 0.62, 1.8))}
    ${top('M 90 80 C 98 106 114 122 136 129', 0.72)}${mirror(175, top('M 90 80 C 98 106 114 122 136 129', 0.72))}
    ${top('M 92 104 C 102 114 112 122 124 128', 0.6)}${mirror(175, top('M 92 104 C 102 114 112 122 124 128', 0.6))}
    ${rivet(89, 81)}${rivet(132, 126)}${rivet(261, 81)}${rivet(218, 126)}
    ${c.flat('M 104 78 L 132 78 L 132 98 Q 132 102 128 102 L 108 102 Q 104 102 104 98 Z', c.panel, '', 0)}
    ${c.outline('M 104 78 L 132 78 L 132 98 Q 132 102 128 102 L 108 102 Q 104 102 104 98 Z', 1.6, 0.75)}
    ${top('M 108 83 L 128 83 L 128 97 L 108 97 Z', 0.7)}
    ${top('M 88 450 Q 126 454 162 450', 0.72)}${mirror(175, top('M 88 450 Q 126 454 162 450', 0.72))}
    ${top('M 88 444 Q 126 448 162 444', 0.55)}${mirror(175, top('M 88 444 Q 126 448 162 444', 0.55))}
    ${c.seam('M 142 190 Q 162 194 176 188', 0.26, 1.5)}${mirror(175, c.seam('M 142 190 Q 162 194 176 188', 0.26, 1.5))}
    ${topLine('M 124 160 C 120 260 120 360 120 446', 0.16, 1.4)}
  `;
}

// 10 黑色阔腿裤：高腰、双褶、宽裤脚、垂坠烫线。
function widePants(c) {
  const body = 'M 114 48 Q 185 42 256 48 L 262 54 L 266 80 C 276 112 280 140 280 170 C 288 236 306 356 324 444 Q 328 458 314 460 L 202 460 Q 188 460 188 446 L 188 222 Q 188 200 185 186 Q 182 200 182 222 L 178 446 Q 178 460 164 460 L 54 460 Q 40 458 44 444 C 64 356 82 236 90 170 C 90 140 94 112 104 80 L 108 54 Z';
  const pleat = (x1, x2) => `
    ${c.shade(`M ${x1} 84 C ${x1 - 6} 112 ${x1 - 6} 136 ${x1} 160 L ${x2} 160 C ${x2 - 2} 136 ${x2 - 2} 112 ${x2} 84 Z`, 0.13)}
    ${c.fold(`M ${x1} 84 C ${x1 - 6} 112 ${x1 - 6} 136 ${x1} 160`, 0.5, 1.8)}
    ${c.fold(`M ${x2} 84 C ${x2 - 2} 112 ${x2 - 2} 136 ${x2} 160`, 0.5, 1.8)}
  `;
  return `
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body')}
    ${c.fold('M 124 180 C 118 260 112 360 108 448', 0.36, 1.8)}
    ${mirror(185, c.fold('M 124 180 C 118 260 112 360 108 448', 0.36, 1.8))}
    ${c.fold('M 88 220 C 80 290 72 370 66 440', 0.2, 2.2)}
    ${mirror(185, c.fold('M 88 220 C 80 290 72 370 66 440', 0.2, 2.2))}
    ${c.fold('M 138 190 Q 156 198 176 194', 0.22)}
    ${mirror(185, c.fold('M 138 190 Q 156 198 176 194', 0.22))}
    ${c.flat('M 107 82 Q 185 88 263 82 L 262 51 Q 185 45 108 51 Z', c.band, '', 0)}
    ${c.outline('M 107 82 Q 185 88 263 82 L 262 51 Q 185 45 108 51 Z', 1.9, 0.9)}
    ${c.stitch('M 112 58 Q 185 52 258 58', 0.5, 1.1)}
    ${c.stitch('M 111 77 Q 185 83 259 77', 0.5, 1.1)}
    <rect x="120" y="45" width="8" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="158" y="45" width="8" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="204" y="45" width="8" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="242" y="45" width="8" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    ${button(c, 185, 65, 4)}
    ${pleat(132, 150)}${mirror(185, pleat(132, 150))}
    ${c.seam('M 108 88 Q 126 106 140 136', 0.6, 1.7)}${mirror(185, c.seam('M 108 88 Q 126 106 140 136', 0.6, 1.7))}
    ${c.stitch('M 112 92 Q 128 108 140 132', 0.45, 1.1)}${mirror(185, c.stitch('M 112 92 Q 128 108 140 132', 0.45, 1.1))}
    ${c.seam('M 185 86 L 185 162 Q 186 172 194 172', 0.55, 1.6)}
    ${c.stitch('M 190 92 L 190 158 Q 191 168 201 170', 0.5, 1.15)}
    ${c.stitch('M 60 448 Q 112 454 164 448', 0.45, 1.1)}
    ${c.stitch('M 206 448 Q 258 454 310 448', 0.45, 1.1)}
  `;
}

// 11 浅灰束脚卫裤：松紧抽绳腰、锥形裤腿、罗纹束脚、侧插袋。
function joggers(c) {
  const body = 'M 96 54 Q 170 48 244 54 L 248 84 C 256 112 260 142 260 172 C 260 220 246 286 232 340 C 224 374 218 406 220 428 Q 222 444 210 448 L 194 448 Q 182 448 182 436 L 180 256 Q 179 216 170 204 Q 161 216 160 256 L 158 436 Q 158 448 146 448 L 130 448 Q 118 444 120 428 C 122 406 116 374 108 340 C 94 286 80 220 80 172 C 80 142 84 112 92 84 Z';
  const cord = mix(c.base, CREAM, 0.72);
  const cordArt = (d, x, y) => `
    ${c.outline(d, 5.4, 0.6)}
    <path d="${d}" fill="none" stroke="${cord}" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="${x}" y="${y}" width="8" height="13" rx="3" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.1"/>
    <path d="M ${x + 2.2} ${y + 2.2} L ${x + 2.2} ${y + 6.4}" stroke="${BRASS_HI}" stroke-width="1.3" stroke-linecap="round"/>
  `;
  return `
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.24, glow: 0.2 })}
    ${c.fold('M 104 292 Q 128 306 150 298', 0.26)}
    ${mirror(170, c.fold('M 104 292 Q 128 306 150 298', 0.26))}
    ${c.fold('M 120 360 Q 138 370 156 362', 0.22)}
    ${mirror(170, c.fold('M 120 360 Q 138 370 156 362', 0.22))}
    ${c.fold('M 150 214 Q 160 224 170 220', 0.24)}
    ${mirror(170, c.fold('M 150 214 Q 160 224 170 220', 0.24))}
    ${c.seam('M 170 90 L 170 190', 0.38, 1.6)}
    ${c.seam('M 92 100 Q 102 126 124 140', 0.6, 1.8)}
    ${mirror(170, c.seam('M 92 100 Q 102 126 124 140', 0.6, 1.8))}
    ${c.stitch('M 96 100 Q 106 124 126 137', 0.5, 1.15)}
    ${mirror(170, c.stitch('M 96 100 Q 106 124 126 137', 0.5, 1.15))}
    <path d="M 96 54 Q 170 48 244 54 L 248 84 Q 170 90 92 84 Z" fill="${c.band}"/>
    ${c.outline('M 96 54 Q 170 48 244 54 L 248 84 Q 170 90 92 84 Z', 2.1, 0.9)}
    ${c.ticks([102, 58], [238, 58], [98, 80], [242, 80], 21, 1.1, 0.45)}
    ${c.stitch('M 98 61 Q 170 56 242 61', 0.5, 1.1)}
    ${c.stitch('M 96 79 Q 170 84 244 79', 0.5, 1.1)}
    ${cordArt('M 166 80 C 160 98 158 116 160 132', 156, 130)}
    ${cordArt('M 174 80 C 180 98 182 114 181 128', 177, 126)}
    <ellipse cx="170" cy="78" rx="6.5" ry="4.2" fill="${cord}" stroke="${c.line}" stroke-width="1.6"/>
    <g clip-path="${c.clip('body', body)}"><path d="M 110 408 L 164 408 L 164 452 L 110 452 Z" fill="${c.band}"/><path d="M 176 408 L 230 408 L 230 452 L 176 452 Z" fill="${c.band}"/></g>
    ${c.seam('M 120 412 Q 140 418 158 412', 0.6, 1.8)}
    ${mirror(170, c.seam('M 120 412 Q 140 418 158 412', 0.6, 1.8))}
    ${c.ticks([124, 419], [154, 419], [124, 439], [154, 439], 7)}
    ${mirror(170, c.ticks([124, 419], [154, 419], [124, 439], [154, 439], 7))}
    ${c.outline('M 120 428 Q 118 444 130 448 L 146 448 Q 158 448 158 436', 2.4)}
    ${mirror(170, c.outline('M 120 428 Q 118 444 130 448 L 146 448 Q 158 448 158 436', 2.4))}
  `;
}

// 12 卡其色工装裤：立体风琴袋 + 袋盖、膝部褶、腰头挂袢、黄铜按扣。
function cargo(c) {
  const body = 'M 88 48 Q 178 42 268 48 L 272 52 L 276 72 C 284 98 288 128 288 166 C 288 220 286 270 282 320 C 280 360 280 410 280 446 Q 280 460 266 460 L 202 460 Q 188 460 188 448 L 184 208 Q 183 186 178 178 Q 173 186 172 208 L 168 448 Q 168 460 154 460 L 90 460 Q 76 460 76 446 C 76 410 76 360 74 320 C 70 270 68 220 68 166 C 68 128 72 98 80 72 L 84 52 Z';
  const pocket = 'M 55 234 Q 55 224 65 224 L 104 220 Q 114 219 115 230 L 118 312 Q 118 322 108 322 L 68 326 Q 57 327 56 316 Z';
  const flap = 'M 56 232 Q 55 220 67 219 L 102 216 Q 114 215 115 228 L 117 246 Q 117 256 106 257 L 68 261 Q 57 262 56 250 Z';
  const cargoPocket = `
    ${c.flat(pocket, c.panel, '', 0)}
    <g clip-path="${c.clip('cargoP', pocket)}"><path d="M 52 258 L 122 252 L 122 278 L 52 284 Z" fill="${c.lo}" opacity=".16"/></g>
    ${c.outline(pocket, 2.1)}
    ${c.fold('M 85 262 C 82 282 82 300 85 318', 0.42, 1.7)}
    ${c.seam('M 66 254 L 66 318', 0.32, 1.5)}${c.seam('M 106 251 L 108 314', 0.32, 1.5)}
    ${c.flat(flap, c.band, '', 0)}
    ${c.outline(flap, 2.1)}
    ${c.stitch('M 62 236 Q 86 233 110 230', 0.5, 1.15)}
    ${c.stitch('M 63 253 Q 86 251 110 248', 0.45, 1.1)}
    ${snap(86, 240, 3.2)}
  `;
  const knee = `
    ${c.seam('M 78 334 Q 122 346 168 334', 0.46, 1.8)}
    ${c.stitch('M 84 340 Q 122 350 162 340', 0.38, 1.15)}
    ${c.fold('M 92 356 Q 106 366 120 360', 0.24)}
  `;
  return `
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.17, glow: 0.2 })}
    ${c.fold('M 138 190 Q 158 200 176 194', 0.22)}
    ${mirror(178, c.fold('M 138 190 Q 158 200 176 194', 0.22))}
    ${c.fold('M 126 360 C 122 390 122 422 122 446', 0.2, 1.6)}
    ${mirror(178, c.fold('M 126 360 C 122 390 122 422 122 446', 0.2, 1.6))}
    ${knee}${mirror(178, knee)}
    ${c.flat('M 86 50 Q 178 44 270 50 L 274 72 Q 178 78 82 72 Z', c.band, '', 0)}
    ${c.outline('M 86 50 Q 178 44 270 50 L 274 72 Q 178 78 82 72 Z', 1.9, 0.9)}
    ${c.stitch('M 90 56 Q 178 50 266 56', 0.5, 1.1)}
    ${c.stitch('M 86 68 Q 178 74 270 68', 0.5, 1.1)}
    <rect x="94" y="44" width="9" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="134" y="44" width="9" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="213" y="44" width="9" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    <rect x="252" y="44" width="9" height="38" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.5"/>
    ${snap(178, 63, 4.6)}
    <path d="M 270 44 L 285 44 L 285 62 L 278 62 L 278 50 L 270 50 Z" fill="${c.band}" stroke="${c.line}" stroke-width="1.5" stroke-linejoin="round"/>
    ${snap(280, 53, 2)}
    ${c.seam('M 88 80 Q 108 100 122 130', 0.6, 1.7)}${mirror(178, c.seam('M 88 80 Q 108 100 122 130', 0.6, 1.7))}
    ${c.stitch('M 92 84 Q 110 102 122 126', 0.45, 1.1)}${mirror(178, c.stitch('M 92 84 Q 110 102 122 126', 0.45, 1.1))}
    ${c.seam('M 178 79 L 178 160 Q 179 170 188 170', 0.55, 1.6)}
    ${c.stitch('M 184 86 L 184 156 Q 185 166 195 168', 0.5, 1.15)}
    ${cargoPocket}${mirror(178, cargoPocket)}
    ${c.stitch('M 86 450 L 160 450', 0.5, 1.1)}${c.stitch('M 196 450 L 270 450', 0.5, 1.1)}
  `;
}

// 13 酒红色针织半裙：松紧腰、A 字中长、竖向坑条与罗纹下摆。
function skirt(c) {
  const body = 'M 104 54 Q 165 48 226 54 L 230 84 C 242 140 252 214 260 296 C 266 352 270 406 272 442 Q 272 460 254 460 L 76 460 Q 58 460 58 442 C 60 406 64 352 70 296 C 78 214 88 140 100 84 Z';
  let ribs = '';
  for (let i = 1; i <= 13; i++) {
    const k = i / 14;
    const xt = 106 + 118 * k;
    const xb = 64 + 204 * k;
    ribs += c.fold(`M ${round1(xt)} 94 C ${round1(xt + (xb - xt) * 0.2)} 180 ${round1(xt + (xb - xt) * 0.55)} 300 ${round1(xb)} 448`, i % 2 ? 0.24 : 0.15, i % 2 ? 1.5 : 1.2);
  }
  return `
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.24, glow: 0.18 })}
    <g clip-path="${c.clip('body', body)}">
      <path d="M 114 92 C 108 180 98 300 88 452 L 116 452 C 122 312 128 190 136 92 Z" fill="${c.lo}" opacity=".11"/>
      <path d="M 198 92 C 206 190 216 312 224 452 L 252 452 C 242 300 232 180 220 92 Z" fill="${c.lo}" opacity=".09"/>
      ${ribs}
    </g>
    <path d="M 104 54 Q 165 48 226 54 L 230 84 Q 165 90 100 84 Z" fill="${c.band}"/>
    ${c.outline('M 104 54 Q 165 48 226 54 L 230 84 Q 165 90 100 84 Z', 2.1, 0.9)}
    ${c.ticks([108, 58], [222, 58], [104, 81], [226, 81], 20, 1.15, 0.45)}
    ${c.stitch('M 106 61 Q 165 56 224 61', 0.5, 1.1)}
    ${c.stitch('M 103 79 Q 165 85 227 79', 0.5, 1.1)}
    ${c.ticks([108, 88], [222, 88], [102, 100], [228, 100], 13, 1.2, 0.3)}
    <g clip-path="${c.clip('body', body)}"><path d="M 50 438 L 280 438 L 280 466 L 50 466 Z" fill="${c.band}"/></g>
    ${c.seam('M 60 440 Q 165 447 270 440', 0.62, 1.9)}
    ${c.ticks([70, 445], [260, 445], [66, 456], [264, 456], 17)}
    ${c.outline('M 58 442 Q 58 460 76 460 L 254 460 Q 272 460 272 442', 2.4)}
  `;
}

// 14 黑色针织连衣裙：长袖、收腰、A 字过膝裙摆，罗纹圆领 / 袖口 / 下摆。
function dress(c) {
  const slv = 'M 122 94 C 100 98 88 118 83 146 C 76 190 70 260 58 314 Q 55 328 66 334 L 92 346 Q 104 351 108 339 C 114 288 122 230 132 174 L 158 124 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.26, glow: 0.18 })}
    ${c.fold('M 114 142 C 104 184 100 230 96 272', 0.24)}
    ${c.fold('M 76 258 Q 88 270 102 262', 0.24)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 54 298 L 120 320 L 112 356 L 48 334 Z" fill="${c.band}"/></g>
    ${c.ticks([66, 313], [111, 329], [69, 337], [96, 350], 7)}
    ${c.seam('M 61 307 Q 86 321 115 330', 0.62, 1.8)}
    ${c.outline('M 58 314 Q 55 328 66 334 L 92 346 Q 104 351 108 339', 2.4)}
  `;
  const body = 'M 144 88 Q 170 102 196 88 L 220 104 C 228 140 228 190 216 230 C 210 252 210 276 218 300 C 232 344 244 402 248 442 Q 250 462 234 462 L 106 462 Q 90 462 92 442 C 96 402 108 344 122 300 C 130 276 130 252 124 230 C 112 190 112 140 120 104 Z';
  let ribs = '';
  for (let i = 1; i <= 9; i++) {
    const k = i / 10;
    const xt = 134 + 62 * k;
    const xb = 108 + 126 * k;
    ribs += c.fold(`M ${round1(xt)} 246 C ${round1(xt + (xb - xt) * 0.22)} 300 ${round1(xt + (xb - xt) * 0.6)} 380 ${round1(xb)} 452`, i % 2 ? 0.22 : 0.13, 1.4);
  }
  return `
    ${left}${mirror(170, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.26, glow: 0.22 })}
    <g clip-path="${c.clip('body', body)}">
      <path d="M 126 90 C 118 140 120 190 130 230 L 138 230 C 128 190 128 140 136 90 Z" fill="${c.lo}" opacity=".14"/>
      <path d="M 214 90 C 224 140 220 190 210 230 L 204 230 C 214 190 214 140 206 90 Z" fill="${c.lo}" opacity=".12"/>
      ${ribs}
    </g>
    ${c.seam('M 140 106 C 136 150 138 194 146 228', 0.42, 1.6)}
    ${mirror(170, c.seam('M 140 106 C 136 150 138 194 146 228', 0.42, 1.6))}
    ${c.fold('M 126 246 C 118 310 108 380 102 444', 0.24, 2)}
    ${mirror(170, c.fold('M 126 246 C 118 310 108 380 102 444', 0.24, 2))}
    ${c.shade('M 124 232 Q 170 240 216 232 L 220 246 Q 170 254 120 246 Z', 0.14)}
    ${c.seam('M 124 232 Q 170 240 216 232', 0.62, 1.9)}
    ${c.ticks([130, 238], [210, 238], [124, 250], [216, 250], 15, 1.15, 0.35)}
    <g clip-path="${c.clip('body', body)}"><path d="M 86 442 L 254 442 L 254 468 L 86 468 Z" fill="${c.band}"/></g>
    ${c.seam('M 92 445 Q 170 453 248 445', 0.62, 1.9)}
    ${c.ticks([102, 450], [238, 450], [98, 459], [242, 459], 15)}
    ${c.outline('M 92 442 Q 90 462 106 462 L 234 462 Q 250 462 248 442', 2.4)}
    <path d="M 144 88 Q 170 102 196 88" fill="none" stroke="${c.band}" stroke-width="15" stroke-linecap="round"/>
    ${c.arcTicks([144, 88], [170, 102], [196, 88], 11, 6.6, 0.5, 1.25, 0.1, 0.9)}
    ${c.seam('M 144 88 Q 170 114 196 88', 0.78, 1.8)}
    ${c.outline('M 144 88 Q 170 93 196 88', 2.2)}
    ${c.seam('M 146 94 Q 132 100 124 112', 0.45, 1.6)}
    ${mirror(170, c.seam('M 146 94 Q 132 100 124 112', 0.45, 1.6))}
  `;
}

/* ---------- 外层 ---------- */

// 15 米白色羽绒服：立领、横向充绒格、中央拉链、斜插拉链袋、罗纹防风袖口。
function puffer(c) {
  const slv = 'M 140 98 C 104 108 86 136 78 172 C 70 214 62 274 50 326 Q 47 342 60 348 L 94 360 Q 108 366 112 352 C 122 306 134 250 144 198 L 178 126 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.18, glow: 0.16 })}
    <g clip-path="${c.clip('slv', slv)}">
      <path d="M 60 164 Q 104 180 150 170" fill="none" stroke="${c.seamC}" stroke-width="1.9" opacity=".55"/>
      <path d="M 62 158 Q 104 174 150 164" fill="none" stroke="${c.hi}" stroke-width="7" opacity=".26" stroke-linecap="round"/>
      <path d="M 62 172 Q 104 188 150 178" fill="none" stroke="${c.lo}" stroke-width="6" opacity=".12" stroke-linecap="round"/>
      <path d="M 54 218 Q 98 234 142 224" fill="none" stroke="${c.seamC}" stroke-width="1.9" opacity=".55"/>
      <path d="M 56 212 Q 98 228 142 218" fill="none" stroke="${c.hi}" stroke-width="7" opacity=".26" stroke-linecap="round"/>
      <path d="M 56 226 Q 98 242 142 232" fill="none" stroke="${c.lo}" stroke-width="6" opacity=".12" stroke-linecap="round"/>
      <path d="M 48 272 Q 92 288 136 278" fill="none" stroke="${c.seamC}" stroke-width="1.9" opacity=".55"/>
      <path d="M 50 266 Q 92 282 136 272" fill="none" stroke="${c.hi}" stroke-width="7" opacity=".26" stroke-linecap="round"/>
      <path d="M 50 280 Q 92 296 136 286" fill="none" stroke="${c.lo}" stroke-width="6" opacity=".12" stroke-linecap="round"/>
      <path d="M 42 316 L 126 338 L 114 368 L 36 344 Z" fill="${c.band}"/>
    </g>
    ${c.ticks([58, 322], [118, 338], [62, 344], [96, 356], 7)}
    ${c.seam('M 54 318 Q 86 334 122 342', 0.68, 1.8)}
    ${c.outline('M 50 326 Q 47 342 60 348 L 94 360 Q 108 366 112 352', 2.4)}
  `;
  const body = 'M 166 92 Q 215 110 264 92 L 294 102 C 316 114 326 148 328 190 C 330 240 328 300 326 344 C 324 376 318 396 310 404 Q 302 420 282 420 L 148 420 Q 128 420 120 404 C 112 396 106 376 104 344 C 102 300 100 240 102 190 C 104 148 114 114 136 102 Z';
  let quilt = '';
  for (let i = 0; i < 6; i++) {
    const y = 150 + i * 44;
    quilt += `
      <path d="M 96 ${y} Q 215 ${y + 12} 334 ${y}" fill="none" stroke="${c.seamC}" stroke-width="1.9" opacity=".55"/>
      <path d="M 100 ${y - 5} Q 215 ${y + 7} 330 ${y - 5}" fill="none" stroke="${c.hi}" stroke-width="8" opacity=".26" stroke-linecap="round"/>
      <path d="M 100 ${y + 8} Q 215 ${y + 20} 330 ${y + 8}" fill="none" stroke="${c.lo}" stroke-width="8" opacity=".13" stroke-linecap="round"/>
    `;
  }
  const pocket = `
    <path d="M 126 318 L 162 341" fill="none" stroke="${c.band}" stroke-width="9" stroke-linecap="round"/>
    ${c.seam('M 126 318 L 162 341', 0.7, 1.8)}
    ${c.stitch('M 130 321 L 160 340', 0.65, 1.2, '2.4 3')}
    ${snap(164, 344, 3.4)}
  `;
  const collar = 'M 176 94 L 174 54 Q 173 40 188 38 Q 215 32 242 38 Q 257 40 256 54 L 254 94 Q 235 104 215 104 Q 195 104 176 94 Z';
  return `
    ${left}${mirror(215, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.2, glow: 0.18 })}
    <g clip-path="${c.clip('body', body)}">${quilt}</g>
    ${c.fold('M 152 132 Q 142 146 136 168', 0.22)}
    ${mirror(215, c.fold('M 152 132 Q 142 146 136 168', 0.22))}
    ${c.stitch('M 130 398 Q 215 406 300 398', 0.42, 1.1)}
    ${c.seam('M 160 102 Q 146 108 134 122', 0.42, 1.6)}
    ${mirror(215, c.seam('M 160 102 Q 146 108 134 122', 0.42, 1.6))}
    <rect x="208.5" y="100" width="13" height="318" fill="${c.panel}"/>
    ${c.outline('M 208.5 100 L 208.5 418', 1.5, 0.75)}
    ${c.outline('M 221.5 100 L 221.5 418', 1.5, 0.75)}
    <path d="M 215 100 L 215 418" fill="none" stroke="${c.seamC}" stroke-width="2.6" stroke-dasharray="2.2 3.6" opacity=".85"/>
    <rect x="207.5" y="102" width="15" height="10" rx="2.5" fill="${c.line}"/>
    <rect x="211" y="108" width="8" height="19" rx="3.5" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.3"/>
    <circle cx="215" cy="121" r="2" fill="${BRASS_LO}"/>
    ${pocket}${mirror(215, pocket)}
    <path d="${collar}" ${c.attrs}/>
    ${c.volume(collar, 'collar', { shade: 0.16, glow: 0.14 })}
    <g clip-path="${c.clip('collar', collar)}">
      <path d="M 174 66 Q 215 75 256 66" fill="none" stroke="${c.seamC}" stroke-width="1.9" opacity=".55"/>
      <path d="M 174 60 Q 215 69 256 60" fill="none" stroke="${c.hi}" stroke-width="7" opacity=".26"/>
      <path d="M 172 74 Q 215 83 258 74" fill="none" stroke="${c.lo}" stroke-width="6" opacity=".13"/>
    </g>
    ${c.outline(collar, 2.4)}
    ${c.stitch('M 182 58 Q 215 64 248 58', 0.4, 1.1)}
  `;
}

// 16 卡其色风衣：宽翻领、双排扣、腰带 + 黄铜扣、肩章、枪挡、袖袢、斜插袋。
function trench(c) {
  const slv = 'M 134 82 C 108 88 92 110 84 140 C 74 180 62 252 42 356 Q 38 372 50 378 L 86 395 Q 100 401 104 388 C 116 328 126 254 138 190 L 170 124 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.22, glow: 0.14 })}
    ${c.fold('M 124 138 C 112 180 102 228 94 274', 0.24)}
    ${c.fold('M 74 252 Q 88 264 102 256', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 48 342 L 120 360 L 108 404 L 42 384 Z" fill="${c.panel}"/></g>
    ${c.ticks([54, 350], [113, 366], [52, 380], [103, 398], 8, 1.25, 0.42)}
    ${c.seam('M 54 349 Q 84 360 118 365', 0.68, 1.9)}
    ${c.seam('M 49 381 Q 76 392 105 401', 0.68, 1.9)}
    <g transform="rotate(9 75 371)"><rect x="64" y="363" width="23" height="16" rx="3" fill="none" stroke="${BRASS}" stroke-width="4"/><path d="M 75 367 L 75 375" stroke="${BRASS_LO}" stroke-width="2"/></g>
    ${c.outline('M 42 356 Q 38 372 50 378 L 86 395 Q 100 401 104 388', 2.4)}
  `;
  const body = 'M 160 60 Q 190 78 220 60 L 250 84 C 260 120 262 180 260 230 C 258 250 256 260 256 270 C 254 330 262 420 270 506 Q 272 524 254 524 L 126 524 Q 108 524 110 506 C 118 420 126 330 124 270 C 124 260 122 250 120 230 C 118 180 120 120 130 84 Z';
  const lapelL = 'M 156 64 L 132 80 L 148 138 L 184 114 L 170 78 Z';
  return `
    ${left}${mirror(190, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.24, glow: 0.16 })}
    ${c.fold('M 146 300 C 140 370 132 450 128 510', 0.24, 2)}
    ${mirror(190, c.fold('M 146 300 C 140 370 132 450 128 510', 0.24, 2))}
    ${c.fold('M 238 160 C 244 230 246 320 254 420', 0.2, 1.8)}
    <path d="M 232 142 C 236 230 242 330 250 420 C 254 470 258 500 262 522 L 278 522 C 270 430 264 330 258 230 C 254 190 250 160 246 140 Z" fill="${c.lo}" opacity=".1"/>
    ${c.outline('M 232 142 C 236 230 242 330 250 420 C 254 470 258 500 262 522', 1.9, 0.78)}
    ${c.flat('M 130 342 L 172 349 L 170 361 L 128 354 Z', c.panel, '', 1.9)}
    ${c.stitch('M 133 346 L 168 352', 0.6, 1.15)}
    ${mirror(190, c.flat('M 130 342 L 172 349 L 170 361 L 128 354 Z', c.panel, '', 1.9) + c.stitch('M 133 346 L 168 352', 0.6, 1.15))}
    ${c.flat('M 132 96 L 186 112 L 190 136 L 148 130 L 126 118 Z', c.panel, '', 1.9)}
    ${c.stitch('M 138 103 L 184 117 L 186 130', 0.55, 1.15)}
    ${snap(154, 122, 2.9)}
    ${c.flat('M 132 82 L 158 72 L 163 82 L 137 92 Z', c.band, '', 1.8)}
    ${snap(150, 81, 2.4)}
    ${mirror(190, c.flat('M 132 82 L 158 72 L 163 82 L 137 92 Z', c.band, '', 1.8) + snap(150, 81, 2.4))}
    ${c.flat(lapelL, c.fill, '', 2.3)}${mirror(190, c.flat(lapelL, c.fill, '', 2.3))}
    ${c.stitch('M 155 73 L 143 84 L 153 127 L 176 111', 0.55, 1.15)}
    ${mirror(190, c.stitch('M 155 73 L 143 84 L 153 127 L 176 111', 0.55, 1.15))}
    <path d="M 156 62 Q 190 82 224 62 L 228 76 Q 190 97 152 76 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.stitch('M 160 70 Q 190 88 220 70', 0.5, 1.15)}
    ${snap(166, 166, 4)}${snap(214, 166, 4)}${snap(166, 204, 4)}${snap(214, 204, 4)}${snap(166, 242, 4)}${snap(214, 242, 4)}${snap(166, 324, 4)}${snap(214, 324, 4)}${snap(166, 366, 4)}${snap(214, 366, 4)}
    <path d="M 120 262 Q 190 272 260 262 L 262 292 Q 190 302 118 292 Z" fill="${c.panel}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.stitch('M 124 268 Q 190 278 256 268', 0.55, 1.15)}
    ${c.stitch('M 122 286 Q 190 296 258 286', 0.55, 1.15)}
    <rect x="251" y="252" width="9" height="42" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.6"/>
    <rect x="120" y="252" width="9" height="42" rx="3" fill="${c.band}" stroke="${c.line}" stroke-width="1.6"/>
    <path d="M 176 284 C 164 294 154 304 150 320 L 142 352 L 154 356 L 164 326 C 168 310 178 298 190 292 Z" fill="${c.panel}" stroke="${c.line}" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="151" cy="341" r="1.8" fill="${c.line}" opacity=".6"/><circle cx="155" cy="331" r="1.8" fill="${c.line}" opacity=".6"/>
    <rect x="174" y="263" width="32" height="28" rx="5" fill="none" stroke="${BRASS}" stroke-width="5"/>
    <rect x="174" y="263" width="32" height="28" rx="5" fill="none" stroke="${BRASS_HI}" stroke-width="1.2" opacity=".7"/>
    <path d="M 190 267 L 190 287" stroke="${BRASS_LO}" stroke-width="2.6" stroke-linecap="round"/>
  `;
}

// 17 深蓝色牛仔外套：短款箱型、翻领、金属扣门襟、双胸袋盖、腰头调节袢、暖色明线。
function denimJacket(c) {
  const slv = 'M 134 86 C 108 90 92 108 84 136 C 76 174 68 238 54 328 Q 50 344 62 350 L 94 364 Q 108 370 112 356 C 120 306 128 246 138 190 L 166 122 Z';
  const top = (d, o = 0.78, w = 1.2) => `<path d="${d}" fill="none" stroke="#D8B889" stroke-width="${w}" stroke-linecap="round" stroke-dasharray="4 3.2" opacity="${o}"/>`;
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.22, glow: 0.14 })}
    ${c.fold('M 120 138 C 108 178 100 224 94 268', 0.22)}
    ${c.fold('M 76 250 Q 90 262 104 254', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 52 308 L 122 326 L 110 376 L 44 350 Z" fill="${c.band}"/></g>
    ${top('M 58 315 Q 88 326 120 333', 0.8)}
    ${top('M 55 321 Q 86 332 116 339', 0.6)}
    ${c.seam('M 56 312 Q 88 324 122 331', 0.65, 1.8)}
    ${snap(88, 347, 3.4)}
    ${c.outline('M 54 328 Q 50 344 62 350 L 94 364 Q 108 370 112 356', 2.4)}
  `;
  const body = 'M 164 68 Q 200 88 236 68 L 274 86 C 286 124 288 186 286 238 C 284 292 282 336 280 362 L 280 386 Q 280 402 264 402 L 136 402 Q 120 402 120 386 L 120 362 C 118 336 116 292 114 238 C 112 186 114 124 126 86 Z';
  const pocketL = `
    <path d="M 136 176 L 172 176 L 172 212 Q 172 218 166 218 L 142 218 Q 136 218 136 212 Z" fill="${c.panel}" stroke="${c.line}" stroke-width="1.9" stroke-linejoin="round"/>
    ${top('M 141 191 L 167 191', 0.7)}${top('M 141 213 L 167 213', 0.65)}
    <path d="M 132 166 L 176 166 L 176 179 L 154 192 L 132 179 Z" fill="${c.band}" stroke="${c.line}" stroke-width="1.9" stroke-linejoin="round"/>
    ${top('M 136 169 L 172 169', 0.8)}${top('M 135 176 L 152 187', 0.65)}${top('M 173 176 L 156 187', 0.65)}
    ${snap(154, 177, 3.2)}
  `;
  return `
    ${left}${mirror(200, left)}
    <path d="${body}" ${c.attrs}/>
    <g clip-path="${c.clip('body', body)}">
      <path d="M 146 112 C 172 132 216 136 252 116 L 262 160 C 222 180 174 178 136 152 Z" fill="${c.hi}" opacity=".2"/>
      <path d="M 122 250 C 128 300 126 350 124 396 L 150 396 C 148 350 150 300 146 250 Z" fill="${c.lo}" opacity=".1"/>
      <path d="M 278 250 C 272 300 274 350 276 396 L 250 396 C 252 350 250 300 254 250 Z" fill="${c.lo}" opacity=".1"/>
    </g>
    ${c.volume(body, 'body', { shade: 0.22, glow: 0.14 })}
    ${c.fold('M 144 296 C 154 330 172 348 194 350', 0.2)}
    ${c.fold('M 288 290 C 278 326 260 344 240 348', 0.2)}
    ${c.seam('M 124 142 Q 200 156 276 142', 0.62, 1.9)}
    ${top('M 126 147 Q 200 161 274 147', 0.72)}${top('M 126 154 Q 200 168 274 154', 0.55)}
    ${c.seam('M 130 150 C 128 220 128 300 130 370', 0.55, 1.8)}
    ${mirror(200, c.seam('M 130 150 C 128 220 128 300 130 370', 0.55, 1.8))}
    ${top('M 136 152 C 134 220 134 300 136 368', 0.68)}${mirror(200, top('M 136 152 C 134 220 134 300 136 368', 0.68))}
    <g clip-path="${c.clip('body', body)}"><path d="M 110 366 L 290 366 L 290 406 L 110 406 Z" fill="${c.band}"/></g>
    ${c.seam('M 120 368 Q 200 376 280 368', 0.68, 1.9)}
    ${top('M 124 376 Q 200 384 276 376', 0.78)}${top('M 123 381 Q 200 389 277 381', 0.55)}
    ${c.outline('M 120 362 L 120 386 Q 120 402 136 402 L 264 402 Q 280 402 280 386 L 280 362', 2.4)}
    <rect x="121" y="378" width="26" height="15" rx="4" fill="${c.panel}" stroke="${c.line}" stroke-width="1.6"/>
    ${snap(134, 385.5, 2.8)}
    ${mirror(200, `<rect x="121" y="378" width="26" height="15" rx="4" fill="${c.panel}" stroke="${c.line}" stroke-width="1.6"/>${snap(134, 385.5, 2.8)}`)}
    <rect x="189" y="90" width="22" height="310" fill="${c.band}"/>
    ${c.outline('M 189 90 L 189 400', 1.7, 0.82)}
    ${c.outline('M 211 90 L 211 400', 1.7, 0.82)}
    ${top('M 194 96 L 194 396', 0.72)}${top('M 206 96 L 206 396', 0.72)}
    ${snap(200, 122, 4)}${snap(200, 172, 4)}${snap(200, 222, 4)}${snap(200, 272, 4)}${snap(200, 322, 4)}
    ${pocketL}${mirror(200, pocketL)}
    <path d="M 162 66 Q 200 86 238 66 L 242 80 Q 200 100 158 80 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.flat('M 162 68 L 136 80 L 144 112 L 180 88 Z', c.fill, '', 2.2)}
    ${mirror(200, c.flat('M 162 68 L 136 80 L 144 112 L 180 88 Z', c.fill, '', 2.2))}
    ${top('M 160 73 L 141 82 L 147 106', 0.72)}${mirror(200, top('M 160 73 L 141 82 L 147 106', 0.72))}
    ${c.seam('M 178 84 L 202 98', 0.42, 1.5)}${mirror(200, c.seam('M 178 84 L 202 98', 0.42, 1.5))}
    ${c.seam('M 170 80 Q 152 86 138 96', 0.42, 1.6)}
    ${mirror(200, c.seam('M 170 80 Q 152 86 138 96', 0.42, 1.6))}
  `;
}

// 18 黑色长款大衣：及膝长线条、戗驳领、单排扣、袋盖、袖口三扣，羊毛呢的柔光。
function longCoat(c) {
  const slv = 'M 126 82 C 102 88 88 110 80 140 C 70 180 60 250 44 366 Q 40 382 52 388 L 86 404 Q 100 410 104 396 C 114 334 124 258 136 194 L 168 126 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.28, glow: 0.16 })}
    ${c.fold('M 122 138 C 110 180 100 228 92 276', 0.24)}
    ${c.fold('M 72 254 Q 86 266 100 258', 0.24)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 46 350 L 122 366 L 110 416 L 38 392 Z" fill="${c.band}"/></g>
    ${c.seam('M 54 358 Q 84 372 118 374', 0.62, 1.8)}
    ${button(c, 94, 372, 2.7)}${button(c, 96, 388, 2.7)}
    ${c.outline('M 44 366 Q 40 382 52 388 L 86 404 Q 100 410 104 396', 2.4)}
  `;
  const body = 'M 152 62 Q 180 76 208 62 L 242 84 C 252 130 250 190 244 236 C 240 270 238 290 238 304 C 238 340 250 430 264 516 Q 266 534 248 534 L 112 534 Q 94 534 96 516 C 110 430 122 340 122 304 C 122 290 120 270 116 236 C 110 190 108 130 118 84 Z';
  const lapelL = 'M 152 66 L 130 88 L 146 112 L 136 120 L 170 174 L 185 150 L 179 90 Z';
  return `
    ${left}${mirror(180, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.3, glow: 0.2 })}
    ${c.fold('M 146 300 C 140 370 132 450 128 516', 0.24, 2)}
    ${mirror(180, c.fold('M 146 300 C 140 370 132 450 128 516', 0.24, 2))}
    ${c.glow('M 160 110 C 174 104 190 104 202 112 L 204 300 C 190 290 172 290 158 296 Z', 0.12)}
    <path d="M 190 160 C 192 260 194 400 200 520 L 216 520 C 210 410 206 270 204 160 Z" fill="${c.lo}" opacity=".12"/>
    ${c.outline('M 190 160 C 192 260 194 400 200 520', 1.9, 0.8)}
    ${c.flat('M 130 360 L 172 366 L 170 382 L 128 376 Z', c.panel, '', 1.9)}
    ${c.stitch('M 133 364 L 168 369', 0.55, 1.15)}
    ${mirror(180, c.flat('M 130 360 L 172 366 L 170 382 L 128 376 Z', c.panel, '', 1.9) + c.stitch('M 133 364 L 168 369', 0.55, 1.15))}
    ${c.flat(lapelL, c.fill, '', 2.4)}${mirror(180, c.flat(lapelL, c.fill, '', 2.4))}
    ${c.stitch('M 152 74 L 137 89 L 150 109 L 143 118 L 172 164 L 180 147', 0.55, 1.2)}
    ${mirror(180, c.stitch('M 152 74 L 137 89 L 150 109 L 143 118 L 172 164 L 180 147', 0.55, 1.2))}
    <path d="M 150 62 Q 180 80 210 62 L 214 76 Q 180 96 146 76 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.stitch('M 153 70 Q 180 86 207 70', 0.5, 1.15)}
    ${button(c, 186, 208, 4.2)}${button(c, 187, 274, 4.2)}${button(c, 188, 338, 4.2)}
    ${c.stitch('M 176 207 L 176 211', 0.65, 1.4)}${c.stitch('M 177 273 L 177 277', 0.65, 1.4)}${c.stitch('M 178 337 L 178 341', 0.65, 1.4)}
    ${c.fold('M 128 300 Q 148 312 166 306', 0.18)}
    ${mirror(180, c.fold('M 128 300 Q 148 312 166 306', 0.18))}
  `;
}

// 19 藏青色西装外套：收腰廓形、平驳领、两粒扣、袋盖与手巾袋、袖口三扣。
function blazer(c) {
  const slv = 'M 132 82 C 108 88 94 108 86 136 C 78 174 68 244 54 342 Q 50 358 62 364 L 94 380 Q 108 386 112 372 C 120 318 128 250 138 190 L 168 122 Z';
  const left = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.24, glow: 0.18 })}
    ${c.fold('M 122 138 C 110 178 102 226 96 270', 0.22)}
    ${c.fold('M 76 252 Q 90 264 104 256', 0.24)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 52 312 L 122 330 L 110 386 L 44 358 Z" fill="${c.band}"/></g>
    ${c.seam('M 58 330 Q 88 344 120 350', 0.66, 1.8)}
    ${button(c, 96, 350, 2.6)}${button(c, 97, 362, 2.6)}${button(c, 98, 374, 2.6)}
    ${c.outline('M 54 342 Q 50 358 62 364 L 94 380 Q 108 386 112 372', 2.4)}
  `;
  const body = 'M 160 66 Q 195 84 230 66 L 262 84 C 272 120 270 176 258 220 C 250 246 248 262 250 278 C 254 302 272 340 282 384 L 282 416 Q 282 432 266 432 L 124 432 Q 108 432 108 416 L 108 384 C 118 340 136 302 140 278 C 142 262 140 246 132 220 C 120 176 118 120 128 84 Z';
  const lapelL = 'M 162 68 L 140 88 L 154 112 L 146 120 L 178 168 L 190 146 L 184 92 Z';
  const flap = `<path d="M 124 362 L 170 368 L 168 386 L 122 380 Z" fill="${c.panel}" stroke="${c.line}" stroke-width="1.9" stroke-linejoin="round"/>${c.stitch('M 128 366 L 165 371', 0.55, 1.15)}`;
  return `
    ${left}${mirror(195, left)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.24, glow: 0.2 })}
    ${c.fold('M 142 288 C 136 330 126 380 120 426', 0.22, 1.8)}
    ${mirror(195, c.fold('M 142 288 C 136 330 126 380 120 426', 0.22, 1.8))}
    <path d="M 198 168 C 200 250 200 340 204 430 L 220 430 C 214 340 212 250 208 168 Z" fill="${c.lo}" opacity=".12"/>
    ${c.outline('M 198 168 C 200 250 200 340 204 430', 1.9, 0.8)}
    ${flap}${mirror(195, flap)}
    <path d="M 236 166 L 272 162 L 272 170 L 236 174 Z" fill="${c.band}" stroke="${c.line}" stroke-width="1.6" stroke-linejoin="round"/>
    ${c.stitch('M 240 169 L 268 166', 0.55, 1.15)}
    ${c.flat(lapelL, c.fill, '', 2.4)}${mirror(195, c.flat(lapelL, c.fill, '', 2.4))}
    ${c.stitch('M 162 76 L 146 89 L 157 108 L 151 117 L 179 160 L 185 145', 0.55, 1.2)}
    ${mirror(195, c.stitch('M 162 76 L 146 89 L 157 108 L 151 117 L 179 160 L 185 145', 0.55, 1.2))}
    <path d="M 160 64 Q 195 82 230 64 L 234 78 Q 195 98 156 78 Z" fill="${c.band}" stroke="${c.line}" stroke-width="2.2" stroke-linejoin="round"/>
    ${c.stitch('M 163 72 Q 195 88 227 72', 0.5, 1.15)}
    ${button(c, 190, 286, 4.2)}${button(c, 190, 332, 4.2)}
    ${c.stitch('M 180 285 L 180 289', 0.65, 1.4)}${c.stitch('M 180 331 L 180 335', 0.65, 1.4)}
    ${c.seam('M 168 80 Q 150 86 136 98', 0.42, 1.6)}
    ${mirror(195, c.seam('M 168 80 Q 150 86 136 98', 0.42, 1.6))}
  `;
}

// 20 浅灰薄款针织开衫：无扣对开前襟、V 领罗纹包边、大贴袋、长款落肩。
function knitCardigan(c) {
  const slv = 'M 136 94 C 104 100 86 128 77 166 C 68 210 58 276 47 334 Q 44 346 56 352 L 93 369 Q 106 375 110 362 C 118 312 127 254 137 198 L 172 128 Z';
  const leftSleeve = `
    <path d="${slv}" ${c.attrs}/>
    ${c.volume(slv, 'slv', { shade: 0.18, glow: 0.14 })}
    ${c.fold('M 122 142 C 108 182 100 228 94 274', 0.22)}
    ${c.fold('M 74 254 Q 88 266 102 258', 0.26)}
    <g clip-path="${c.clip('slv', slv)}"><path d="M 50 304 L 124 328 L 112 376 L 44 348 Z" fill="${c.band}"/></g>
    ${c.ticks([57, 313], [117, 331], [60, 345], [97, 363], 8)}
    ${c.seam('M 53 307 Q 86 323 121 331', 0.68, 1.8)}
    ${c.outline('M 47 334 Q 44 346 56 352 L 93 369 Q 106 375 110 362', 2.4)}
  `;
  const panel = 'M 172 84 L 198 138 C 200 200 196 300 194 380 C 193 420 192 446 194 466 L 126 466 Q 112 466 112 448 C 108 380 106 250 116 160 C 120 120 128 96 142 86 Z';
  const band = 'M 167 88 L 191 138 C 194 200 191 300 189 380 C 188 420 187 446 188 464';
  const pocket = 'M 124 354 L 176 354 L 176 406 Q 176 414 168 414 L 132 414 Q 124 414 124 406 Z';
  const left = `
    <path d="${panel}" ${c.attrs}/>
    ${c.volume(panel, 'panel', { shade: 0.18, glow: 0.16 })}
    <g clip-path="${c.clip('panel', panel)}">
      <path d="${band}" fill="none" stroke="${c.band}" stroke-width="15" stroke-linecap="butt" stroke-linejoin="round"/>
      ${c.ticks([161, 93], [184, 138], [173, 87], [196, 132], 6, 1.15, 0.42)}
      ${c.ticks([183, 150], [197, 150], [181, 456], [195, 456], 21, 1.15, 0.42)}
      <path d="M 96 446 L 206 446 L 206 470 L 96 470 Z" fill="${c.band}"/>
    </g>
    ${c.seam('M 184 98 L 197 134', 0.42, 1.5)}
    ${c.seam('M 182 152 L 181 454', 0.34, 1.5)}
    ${c.seam('M 112 446 Q 152 452 194 446', 0.62, 1.9)}
    ${c.ticks([118, 450], [188, 450], [118, 460], [188, 460], 10)}
    ${c.flat(pocket, c.panel, '', 0)}
    <g clip-path="${c.clip('pocket', pocket)}"><path d="M 124 354 L 180 354 L 180 366 L 124 366 Z" fill="${c.lo}" opacity=".14"/></g>
    ${c.outline(pocket, 2, 0.85)}
    ${c.stitch('M 130 359 L 170 359', 0.55, 1.15)}
    ${c.seam('M 172 84 L 198 138 C 200 200 196 300 194 380 C 193 420 192 446 194 466', 0.8, 2.2)}
    ${c.outline(panel, 2.4)}
    ${c.seam('M 160 96 Q 142 104 130 122', 0.42, 1.6)}
  `;
  return `
    ${leftSleeve}${mirror(205, leftSleeve)}
    ${left}${mirror(205, left)}
  `;
}

/* ---------- 鞋履 ---------- */

// 21 小白鞋：一对低帮皮质板鞋（侧视略俯），简约拼片 / 鞋带 / 厚橡胶底。
function sneakers(c) {
  const sole = 'M 28 131 C 14 145 18 162 38 167 L 212 173 C 238 175 256 162 252 147 C 250 141 245 139 240 143 L 236 147 L 40 138 Z';
  const upper = 'M 28 131 C 20 112 23 90 37 78 C 34 62 46 48 62 48 C 75 48 85 57 87 70 L 99 82 C 101 65 110 50 124 44 C 137 38 149 46 152 60 L 160 84 C 184 91 208 103 226 116 C 242 126 250 137 248 147 L 241 152 L 36 140 Z';
  const lace = (d) => `${c.outline(d, 5.2, 0.85)}<path d="${d}" fill="none" stroke="${c.hi}" stroke-width="2.8" stroke-linecap="round"/>`;
  const one = `
    <path d="${sole}" ${c.attrs}/>
    ${c.seam('M 34 158 L 214 165 C 236 167 250 159 251 149', 0.5, 1.5)}
    ${c.ticks([64, 160], [226, 168], [64, 170], [226, 178], 9, 1.3, 0.32)}
    <path d="${upper}" ${c.attrs}/>
    ${c.fold('M 40 78 C 42 62 52 50 64 50 C 76 50 84 60 86 72 C 72 64 54 64 40 78 Z', 0.2, 1.6)}
    ${c.shade('M 190 112 C 186 122 186 134 190 146 L 241 152 C 246 136 238 124 226 116 Z', 0.13)}
    ${c.glow('M 150 84 C 180 93 206 105 224 118 C 198 110 170 97 146 92 Z', 0.3)}
    ${c.shade('M 40 120 C 68 128 108 134 146 138 L 150 144 L 48 140 Z', 0.14)}
    ${c.seam('M 38 92 C 58 110 86 122 116 128 C 140 132 162 140 178 146', 0.5, 1.6)}
    ${c.stitch('M 45 98 C 64 114 90 124 118 130', 0.4, 1.1)}
    ${c.seam('M 54 60 C 50 82 50 112 54 140', 0.42, 1.6)}
    ${c.seam('M 190 112 C 186 122 186 134 190 146', 0.6, 1.8)}
    ${c.stitch('M 196 114 C 192 124 192 134 195 144', 0.45, 1.1)}
    ${lace('M 112 68 L 132 58')}
    ${lace('M 120 78 L 140 68')}
    ${lace('M 128 88 L 148 78')}
    ${lace('M 136 96 L 156 86')}
    ${snap(134, 58, 1.7)}${snap(142, 68, 1.7)}${snap(150, 78, 1.7)}${snap(158, 86, 1.7)}
    ${c.flat('M 31 56 L 42 54 L 44 74 L 33 76 Z', c.band, '', 1.6)}
    ${c.outline(upper, 2.4)}
  `;
  return `<g transform="translate(162 26) scale(.94) rotate(-2)">${one}</g><g transform="translate(22 74) rotate(1.5)">${one}</g>`;
}

// 22 棕色乐福鞋：一对低跟便士乐福，围裙缝、便士带、皮质柔光与叠跟。
function loafers(c) {
  const heel = 'M 30 130 L 74 133 L 74 160 Q 74 166 66 166 L 38 166 Q 30 166 30 158 Z';
  const fore = 'M 72 136 L 228 146 C 242 148 252 154 248 160 L 238 165 L 74 165 Z';
  const upper = 'M 32 132 C 24 118 26 96 38 84 C 38 68 50 56 66 56 C 80 56 88 64 92 76 C 100 82 112 86 128 86 C 156 84 190 94 214 108 C 232 118 246 130 248 142 L 242 150 L 38 138 Z';
  const sole = mix(c.base, '#1F1812', 0.34);
  const hc = mix(c.base, SHADOW, 0.22);
  const one = `
    ${c.flat(heel, sole, '', 2.2)}
    ${c.flat(fore, sole, '', 2.2)}
    ${c.seam('M 33 147 L 74 150', 0.5, 1.5)}
    ${c.seam('M 33 157 L 74 159', 0.5, 1.5)}
    ${c.seam('M 80 157 L 236 158 C 244 158 248 155 247 151', 0.46, 1.4)}
    ${c.ticks([100, 160], [226, 164], [100, 166], [226, 168], 8, 1.2, 0.28)}
    <path d="${upper}" ${c.attrs}/>
    ${c.fold('M 40 84 C 44 66 54 58 66 58 C 79 58 88 66 92 78 C 78 72 56 72 40 84 Z', 0.24, 1.8)}
    ${c.glow('M 164 102 C 194 100 222 114 236 134 C 214 124 188 114 160 112 Z', 0.3)}
    ${c.glow('M 40 116 C 40 96 48 74 64 62 C 56 82 52 108 56 132 Z', 0.18)}
    ${c.shade('M 46 128 C 100 136 180 142 236 148 L 240 152 L 40 140 Z', 0.16)}
    ${c.seam('M 40 94 C 62 108 88 114 112 108', 0.5, 1.7)}
    ${c.stitch('M 46 100 C 66 112 88 116 110 112', 0.4, 1.1)}
    ${c.seam('M 46 88 C 41 104 41 124 45 140', 0.45, 1.7)}
    ${c.seam('M 136 90 C 150 104 168 104 186 100 C 206 96 224 108 232 128 C 234 134 232 142 226 148', 0.62, 1.9)}
    ${c.stitch('M 142 94 C 156 106 172 106 188 102 C 206 98 220 110 226 128', 0.5, 1.15)}
    ${c.seam('M 148 96 C 160 106 174 106 190 102', 0.3, 1.5)}
    <g transform="rotate(16 132 82)"><rect x="112" y="69" width="44" height="23" rx="7" fill="${hc}" stroke="${c.line}" stroke-width="2"/><rect x="128" y="75" width="13" height="5.5" rx="2.6" fill="${c.line}" opacity=".55"/></g>
    ${c.stitch('M 116 74 L 152 74', 0.4, 1.1)}
    ${c.outline(upper, 2.4)}
  `;
  return `<g transform="translate(152 18) scale(.94) rotate(-2)">${one}</g><g transform="translate(22 78) rotate(1.5)">${one}</g>`;
}

// 23 黑色短靴：一双切尔西短靴，侧松紧、后提环、粗跟与圆头，皮革哑光高光。
function boots(c) {
  const sole = mix(c.base, '#12100D', 0.5);
  const heel = 'M 32 152 L 84 156 L 84 182 Q 84 192 74 192 L 46 192 Q 34 192 34 182 Z';
  const fore = 'M 80 158 L 230 168 C 246 170 254 176 250 182 L 240 190 L 82 190 Z';
  const upper = 'M 34 156 C 26 128 26 88 32 56 Q 34 36 52 36 L 80 36 Q 98 36 100 54 L 104 88 C 114 100 138 106 168 116 C 198 127 226 138 240 150 Q 248 158 242 164 L 234 168 L 36 162 Z';
  const one = `
    ${c.flat(heel, sole, '', 2.2)}
    ${c.flat(fore, sole, '', 2.2)}
    ${c.seam('M 36 170 L 82 173', 0.4, 1.4)}
    ${c.seam('M 36 180 L 82 183', 0.4, 1.4)}
    ${c.seam('M 88 179 L 234 184 C 242 184 246 182 248 178', 0.4, 1.4)}
    ${c.ticks([100, 181], [226, 186], [100, 188], [226, 192], 8, 1.2, 0.26)}
    <path d="${upper}" ${c.attrs}/>
    ${c.volume(upper, 'upper', { shade: 0.3, glow: 0.14 })}
    ${c.glow('M 172 120 C 202 128 228 140 240 154 C 216 146 190 134 164 126 Z', 0.2)}
    ${c.fold('M 40 76 C 37 100 37 126 42 148', 0.2, 4)}
    ${c.fold('M 120 102 C 152 116 196 132 232 152', 0.2, 1.6)}
    ${c.flat('M 62 50 Q 63 46 68 46 L 79 45 Q 86 45 86 51 L 90 124 Q 90 132 83 132 L 68 133 Q 62 133 62 127 Z', c.panel, '', 1.9)}
    ${c.seam('M 67 52 C 67 78 68 104 68 128', 0.45, 1.2)}
    ${c.seam('M 72 51 C 72 77 73 103 73 129', 0.45, 1.2)}
    ${c.seam('M 77 50 C 77 76 78 102 78 129', 0.45, 1.2)}
    ${c.seam('M 82 50 C 82 76 83 102 83 128', 0.45, 1.2)}
    <path d="M 36 40 L 34 26 Q 34 18 42 18 L 50 18 Q 57 18 57 26 L 55 40 Z" fill="${c.band}" stroke="${c.line}" stroke-width="1.9" stroke-linejoin="round"/>
    ${c.stitch('M 40 37 L 39 26', 0.45, 1.1)}
    ${c.fold('M 36 46 Q 64 43 98 48', 0.42, 1.8)}
    ${c.seam('M 104 90 C 138 106 190 126 236 154', 0.58, 1.8)}
    ${c.stitch('M 110 96 C 142 112 188 130 228 154', 0.45, 1.15)}
    ${c.seam('M 198 134 C 194 146 196 158 202 168', 0.58, 1.8)}
    ${c.stitch('M 204 138 C 200 148 202 158 206 166', 0.4, 1.1)}
    ${c.seam('M 44 96 C 40 118 42 140 48 160', 0.42, 1.7)}
    ${c.outline(upper, 2.4)}
  `;
  return `<g transform="translate(162 28) scale(.94) rotate(-2)">${one}</g><g transform="translate(22 54) rotate(1)">${one}</g>`;
}

/* ---------- 包袋 ---------- */

// 24 灰色托特包：梯形包身、双圆提手、正面大贴袋、黄铜铆钉与包脚。
function tote(c) {
  const hc = mix(c.base, SHADOW, 0.13);
  const backH = 'M 128 182 C 122 108 142 68 180 68 C 218 68 238 108 232 182';
  const frontH = 'M 112 186 C 106 114 132 58 180 58 C 228 58 254 114 248 186';
  const handle = (d, col, stitch = false) => `
    <path d="${d}" fill="none" stroke="${c.line}" stroke-width="17" stroke-linecap="round"/>
    <path d="${d}" fill="none" stroke="${col}" stroke-width="12.6" stroke-linecap="round"/>
    <path d="${d}" fill="none" stroke="${c.hi}" stroke-width="2.6" stroke-linecap="round" opacity=".38" transform="translate(-2 -2)"/>
    ${stitch ? `<path d="${d}" fill="none" stroke="${c.thread}" stroke-width="1.1" stroke-linecap="round" stroke-dasharray="3.4 3.2" opacity=".55"/>` : ''}
  `;
  const body = 'M 86 176 Q 180 166 274 176 L 300 406 Q 302 424 282 426 L 78 426 Q 58 424 60 406 Z';
  const pocket = 'M 116 270 Q 116 260 126 260 L 234 260 Q 244 260 244 270 L 246 376 Q 246 388 234 388 L 126 388 Q 114 388 114 376 Z';
  const tab = `<rect x="102" y="164" width="27" height="36" rx="8" fill="${hc}" stroke="${c.line}" stroke-width="2"/>
    <path d="M 109 170 L 109 194" stroke="${c.thread}" stroke-width="1.1" stroke-dasharray="3.2 3" opacity=".55"/>
    ${snap(115.5, 182, 3)}`;
  return `
    ${handle(backH, mix(c.base, SHADOW, 0.3))}
    ${handle(frontH, hc, true)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.18, glow: 0.22 })}
    <g clip-path="${c.clip('body', body)}">
      <path d="M 80 170 Q 180 160 280 170 L 278 200 Q 180 190 82 200 Z" fill="${c.lo}" opacity=".26"/>
      <path d="M 84 174 Q 180 164 276 174 L 275 188 Q 180 179 85 188 Z" fill="${c.band}"/>
      <path d="M 96 196 C 90 260 84 340 76 412 L 88 412 C 94 344 100 266 104 196 Z" fill="${c.hi}" opacity=".2"/>
    </g>
    ${c.seam('M 86 188 Q 180 179 274 188', 0.66, 1.9)}
    ${c.stitch('M 88 195 Q 180 186 272 195', 0.5, 1.15)}
    ${c.seam('M 92 192 C 88 254 82 332 74 410', 0.42, 1.7)}
    ${mirror(180, c.seam('M 92 192 C 88 254 82 332 74 410', 0.42, 1.7))}
    ${c.fold('M 152 200 C 148 222 146 242 146 258', 0.22)}
    ${mirror(180, c.fold('M 152 200 C 148 222 146 242 146 258', 0.22))}
    ${c.flat(pocket, c.panel, '', 0)}
    <g clip-path="${c.clip('pocket', pocket)}"><path d="M 112 258 L 248 258 L 248 280 L 112 280 Z" fill="${c.lo}" opacity=".18"/><path d="M 112 372 L 248 372 L 248 392 L 112 392 Z" fill="${c.lo}" opacity=".1"/></g>
    ${c.outline(pocket, 2.1, 0.88)}
    ${c.stitch('M 121 272 L 121 375 Q 121 382 128 382 L 232 382 Q 239 382 239 375 L 239 272', 0.55, 1.15)}
    ${c.seam('M 130 268 Q 180 272 230 268', 0.45, 1.6)}
    ${c.seam('M 120 376 Q 180 383 240 376', 0.38, 1.5)}
    ${c.fold('M 78 398 Q 104 408 132 408', 0.22)}
    ${mirror(180, c.fold('M 78 398 Q 104 408 132 408', 0.22))}
    ${tab}${mirror(180, tab)}
    <rect x="86" y="424" width="20" height="7" rx="3.5" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.1"/>
    ${mirror(180, `<rect x="86" y="424" width="20" height="7" rx="3.5" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.1"/>`)}
  `;
}

// 25 棕色斜挎包：翻盖小方包、长肩带、调节扣、D 形环与黄铜转锁。
function crossbody(c) {
  const hc = mix(c.base, SHADOW, 0.17);
  const strap = 'M 94 236 C 66 122 114 52 185 52 C 256 52 304 122 276 236';
  const body = 'M 100 236 Q 100 222 116 220 L 254 220 Q 270 222 270 236 L 264 388 Q 262 404 244 404 L 126 404 Q 108 404 106 388 Z';
  const flap = 'M 100 236 Q 100 222 116 220 L 254 220 Q 270 222 270 236 L 268 294 Q 266 314 246 322 Q 216 334 185 334 Q 154 334 124 322 Q 104 314 102 294 Z';
  return `
    <path d="${strap}" fill="none" stroke="${c.line}" stroke-width="12.5" stroke-linecap="round"/>
    <path d="${strap}" fill="none" stroke="${hc}" stroke-width="8.8" stroke-linecap="round"/>
    <path d="${strap}" fill="none" stroke="${c.hi}" stroke-width="1.8" stroke-linecap="round" opacity=".34" transform="translate(-1.5 -1.5)"/>
    <path d="${strap}" fill="none" stroke="${c.thread}" stroke-width="1" stroke-linecap="round" stroke-dasharray="3.2 3" opacity=".5"/>
    <g transform="rotate(-28 265 104)"><rect x="253" y="96" width="24" height="16" rx="3" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="1.7"/><rect x="258" y="101" width="14" height="6" rx="2.2" fill="${BRASS_HI}"/></g>
    <circle cx="94" cy="236" r="10" fill="none" stroke="${c.line}" stroke-width="7"/>
    <circle cx="94" cy="236" r="10" fill="none" stroke="${BRASS}" stroke-width="4.2"/>
    <circle cx="276" cy="236" r="10" fill="none" stroke="${c.line}" stroke-width="7"/>
    <circle cx="276" cy="236" r="10" fill="none" stroke="${BRASS}" stroke-width="4.2"/>
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.21, glow: 0.2 })}
    ${c.fold('M 144 380 Q 162 392 184 394', 0.24)}
    ${mirror(185, c.fold('M 144 380 Q 162 392 184 394', 0.24))}
    ${c.seam('M 108 336 C 108 356 112 376 122 392', 0.42, 1.7)}
    ${mirror(185, c.seam('M 108 336 C 108 356 112 376 122 392', 0.42, 1.7))}
    <path d="${flap}" ${c.attrs}/>
    ${c.volume(flap, 'flap', { shade: 0.14, glow: 0.22 })}
    ${c.glow('M 112 232 Q 185 222 258 232 L 256 252 Q 185 242 114 252 Z', 0.22)}
    ${c.stitch('M 112 238 Q 112 230 122 228 L 248 228 Q 258 230 258 238 L 256 292 Q 254 306 240 313 Q 214 324 185 324 Q 156 324 130 313 Q 116 306 114 292 Z', 0.58, 1.15)}
    ${c.seam('M 124 262 Q 185 270 246 262', 0.26, 1.5)}
    ${c.outline(flap, 2.4)}
    <circle cx="185" cy="320" r="11" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="2"/>
    <circle cx="185" cy="320" r="11" fill="none" stroke="${BRASS_HI}" stroke-width="1.1" opacity=".6"/>
    <rect x="176" y="317" width="18" height="6" rx="3" fill="${BRASS_LO}"/>
    <circle cx="181" cy="315" r="1.6" fill="${BRASS_HI}"/>
  `;
}

// 26 蓝色手提包：梯形挺括包身、顶部翻盖、短提手、黄铜转锁与包脚。
function handbag(c) {
  const hc = mix(c.base, SHADOW, 0.14);
  const backH = 'M 122 208 C 118 140 136 100 178 100 C 220 100 238 140 234 208';
  const frontH = 'M 110 212 C 104 130 130 84 178 84 C 226 84 252 130 246 212';
  const handle = (d, col, stitch = false) => `
    <path d="${d}" fill="none" stroke="${c.line}" stroke-width="15" stroke-linecap="round"/>
    <path d="${d}" fill="none" stroke="${col}" stroke-width="11" stroke-linecap="round"/>
    <path d="${d}" fill="none" stroke="${c.hi}" stroke-width="2.4" stroke-linecap="round" opacity=".38" transform="translate(-2 -2)"/>
    ${stitch ? `<path d="${d}" fill="none" stroke="${c.thread}" stroke-width="1" stroke-linecap="round" stroke-dasharray="3.2 3" opacity=".55"/>` : ''}
  `;
  const body = 'M 86 218 Q 86 204 102 202 L 254 202 Q 270 204 270 218 L 298 384 Q 304 404 282 404 L 74 404 Q 52 404 58 384 Z';
  const flap = 'M 86 218 Q 86 204 102 202 L 254 202 Q 270 204 270 218 L 268 252 Q 264 276 244 282 Q 212 291 178 291 Q 144 291 112 282 Q 92 276 88 252 Z';
  const tab = `<rect x="102" y="198" width="27" height="36" rx="8" fill="${hc}" stroke="${c.line}" stroke-width="2"/>
    <path d="M 109 204 L 109 228" stroke="${c.thread}" stroke-width="1.1" stroke-dasharray="3.2 3" opacity=".55"/>
    ${snap(115.5, 216, 3)}`;
  return `
    ${handle(backH, mix(c.base, SHADOW, 0.24))}
    ${handle(frontH, hc, true)}
    <path d="${body}" ${c.attrs}/>
    ${c.volume(body, 'body', { shade: 0.19, glow: 0.22 })}
    <g clip-path="${c.clip('body', body)}">
      <path d="M 100 300 C 92 336 84 366 78 394 L 92 394 C 98 364 104 336 110 302 Z" fill="${c.hi}" opacity=".2"/>
      <path d="M 60 390 Q 178 400 296 390 L 296 410 L 60 410 Z" fill="${c.lo}" opacity=".12"/>
    </g>
    ${c.seam('M 100 290 C 90 330 82 364 76 394', 0.44, 1.8)}
    ${mirror(178, c.seam('M 100 290 C 90 330 82 364 76 394', 0.44, 1.8))}
    ${c.seam('M 70 390 Q 178 399 286 390', 0.36, 1.6)}
    ${c.stitch('M 78 394 Q 178 402 278 394', 0.45, 1.1)}
    ${c.fold('M 128 374 Q 148 386 172 388', 0.22)}
    ${mirror(178, c.fold('M 128 374 Q 148 386 172 388', 0.22))}
    ${snap(88, 409, 4.2)}${snap(128, 411, 4.2)}${snap(228, 411, 4.2)}${snap(268, 409, 4.2)}
    <path d="${flap}" ${c.attrs}/>
    ${c.volume(flap, 'flap', { shade: 0.14, glow: 0.22 })}
    ${c.glow('M 100 212 Q 178 200 256 212 L 254 232 Q 178 221 102 232 Z', 0.22)}
    ${c.stitch('M 98 218 Q 98 212 106 210 L 250 210 Q 258 212 258 218 L 256 250 Q 252 269 236 275 Q 208 283 178 283 Q 148 283 120 275 Q 104 269 100 250 Z', 0.58, 1.15)}
    ${c.seam('M 110 238 Q 178 246 246 238', 0.26, 1.5)}
    ${c.outline(flap, 2.4)}
    ${tab}${mirror(178, tab)}
    <rect x="164" y="270" width="28" height="20" rx="6" fill="${BRASS}" stroke="${BRASS_LO}" stroke-width="2"/>
    <rect x="164" y="270" width="28" height="20" rx="6" fill="none" stroke="${BRASS_HI}" stroke-width="1.1" opacity=".6"/>
    <rect x="171" y="277" width="14" height="6" rx="3" fill="${BRASS_LO}"/>
    <circle cx="171" cy="274" r="1.6" fill="${BRASS_HI}"/>
  `;
}

/* ---------- 版型注册与匹配 ---------- */

const ART = {
  sweater: { box: [45.5, 73.5, 339, 332], draw: sweater },
  tee: { box: [42.5, 56.5, 355, 303], draw: tee },
  shirt: { box: [51.5, 64.5, 317, 371], draw: shirt },
  shirtWhite: { box: [53.5, 62.5, 303, 373], draw: shirtWhite },
  turtleneck: { box: [61, 34.5, 218, 405], draw: turtleneck },
  hoodie: { box: [47, 28, 346, 387.5], draw: hoodie },
  cardigan: { box: [47, 71, 336, 342.5], draw: cardigan },
  trousers: { box: [66.5, 43, 217, 416.5], draw: trousers },
  jeans: { box: [64.5, 45, 221, 417.5], draw: jeans },
  widePants: { box: [41.5, 43.5, 285, 418], draw: widePants },
  joggers: { box: [78.5, 49.5, 183, 400], draw: joggers },
  cargo: { box: [53.5, 43, 249, 418.5], draw: cargo },
  skirt: { box: [56.5, 49.5, 217, 412], draw: skirt },
  dress: { box: [56, 80.5, 228, 383], draw: dress },
  puffer: { box: [48, 33.5, 334, 388], draw: puffer },
  trench: { box: [39.5, 58.5, 301, 467], draw: trench },
  denimJacket: { box: [51.5, 64.5, 297, 339], draw: denimJacket },
  longCoat: { box: [41.5, 60.5, 277, 475], draw: longCoat },
  blazer: { box: [51.5, 62.5, 287, 371], draw: blazer },
  knitCardigan: { box: [45, 82.5, 320, 385], draw: knitCardigan },
  sneakers: { box: [36.5, 59.5, 369, 198], draw: sneakers },
  loafers: { box: [44.5, 67, 347.5, 185], draw: loafers },
  boots: { box: [46.5, 42, 358.5, 208], draw: boots },
  tote: { box: [58.5, 49.5, 243, 382], draw: tote },
  crossbody: { box: [79.5, 45.5, 211, 360], draw: crossbody },
  handbag: { box: [55.5, 76.5, 245, 339.5], draw: handbag },
};

const RULES = {
  top: [
    [/开衫|cardigan/i, 'cardigan'],
    [/高领|打底|turtleneck|mock/i, 'turtleneck'],
    [/连帽|卫衣|hoodie|sweatshirt/i, 'hoodie'],
    [/t恤|t-shirt|tee\b/i, 'tee'],
    [/衬衫|shirt/i, 'shirt'],
    [/圆领|毛衣|针织|sweater|knit/i, 'sweater'],
  ],
  bottom: [
    [/半裙|裙|skirt/i, 'skirt'],
    [/牛仔|jeans?|denim/i, 'jeans'],
    [/阔腿|wide/i, 'widePants'],
    [/束脚|卫裤|joggers?|sweatpants?/i, 'joggers'],
    [/工装|cargo/i, 'cargo'],
    [/直筒|西裤|休闲裤|裤|pants?|trousers?/i, 'trousers'],
  ],
  outer: [
    [/羽绒|棉服|puffer|down/i, 'puffer'],
    [/风衣|trench/i, 'trench'],
    [/牛仔|denim/i, 'denimJacket'],
    [/西装|blazer|suit/i, 'blazer'],
    [/开衫|cardigan/i, 'knitCardigan'],
    [/大衣|coat|overcoat/i, 'longCoat'],
  ],
  dress: [[/./, 'dress']],
  shoes: [
    [/乐福|loafer/i, 'loafers'],
    [/靴|boot/i, 'boots'],
    [/小白鞋|运动|跑鞋|球鞋|sneaker|trainer/i, 'sneakers'],
  ],
  accessory: [
    [/托特|tote/i, 'tote'],
    [/斜挎|crossbody|cross-body|messenger/i, 'crossbody'],
    [/手提|手袋|handbag|top.?handle/i, 'handbag'],
  ],
};

const DEFAULT_ART = {
  top: 'sweater',
  bottom: 'trousers',
  dress: 'dress',
  outer: 'longCoat',
  shoes: 'sneakers',
  accessory: 'tote',
};

// 名称缺失时用示例编号兜底，方便接入方只传 code。
const SAMPLE_BY_CODE = {
  1: 'sweater', 2: 'tee', 3: 'shirt', 4: 'turtleneck', 5: 'hoodie', 6: 'shirtWhite', 7: 'cardigan',
  8: 'trousers', 9: 'jeans', 10: 'widePants', 11: 'joggers', 12: 'cargo', 13: 'skirt',
  14: 'dress', 15: 'puffer', 16: 'trench', 17: 'denimJacket', 18: 'longCoat', 19: 'blazer', 20: 'knitCardigan',
  21: 'sneakers', 22: 'loafers', 23: 'boots',
  24: 'tote', 25: 'crossbody', 26: 'handbag',
};

function pickArt(category, name, code) {
  const cat = typeof category === 'string' ? category : '';
  const n = String(name || '').trim();
  const fallback = DEFAULT_ART[cat] || 'tee';
  if (!n) {
    const byCode = SAMPLE_BY_CODE[code];
    return byCode && ART[byCode] ? byCode : fallback;
  }
  const rules = RULES[cat] || [];
  for (const [re, key] of rules) {
    if (re.test(n)) {
      // 白色翻领衬衫走独立版型，与雾霾蓝休闲衬衫区分开。
      if (key === 'shirt' && /白|翻领/.test(n)) return 'shirtWhite';
      return key;
    }
  }
  return fallback;
}

/**
 * 生成示例单品的商品插画。
 * @param {{category?: string, color?: string, name?: string, code?: number}} [item]
 * @returns {string} `data:image/svg+xml;charset=utf-8,...`（透明底、按外轮廓紧裁）
 */
export function svgPhoto({ category, color = '其他', name = '', code = 0 } = {}) {
  const key = pickArt(category, name, code);
  const art = ART[key] || ART.sweater;
  const named = HEX[String(color || '').trim()];
  const hex = named || (parseHex(color) ? toHex(parseHex(color)) : HEX['其他']);
  const rawId = String(code || key).replace(/[^a-z0-9]/gi, '').slice(0, 10) || '0';
  const id = `g${rawId}`;
  const [x, y, w, h] = art.box;
  const ctx = makeCtx(id, hex, art.box);
  const content = art.draw(ctx);
  const vx = round1(x - PAD);
  const vy = round1(y - PAD);
  const vw = round1(w + PAD * 2);
  const vh = round1(h + PAD * 2);
  // preserveAspectRatio="none"：在试衣台上允许按舞台比例做轻微水平收窄；
  // 商品缩略图用 object-fit: contain，仍会按原始宽高比显示。
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}" preserveAspectRatio="none"><defs>${ctx.defs.join('')}</defs>${content}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
