// 极简线性图标。全部内联 SVG，不依赖外部字体或图片。

const P = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  ruler: '<path d="M4 16L16 4l4 4L8 20z"/><path d="M8 12l2 2M11 9l2 2M14 6l2 2"/>',
  sliders: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  hanger: '<path d="M12 9a2.2 2.2 0 1 1 2.2-2.2"/><path d="M12 9v2.4L3.6 17a1 1 0 0 0 .6 1.9h15.6a1 1 0 0 0 .6-1.9L12 11.4"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v14.5H6.5A2.5 2.5 0 0 0 4 20z"/><path d="M4 20a2.5 2.5 0 0 1 2.5-2.5H20"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 21c.6-4.1 3.5-6.2 7.5-6.2s6.9 2.1 7.5 6.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  'arrow-left': '<path d="M15 18l-6-6 6-6"/>',
  'arrow-right': '<path d="M9 6l6 6-6 6"/>',
  'chevron-right': '<path d="M9 6l6 6-6 6"/>',
  sparkle: '<path d="M11 3l1.7 5.3L18 10l-5.3 1.7L11 17l-1.7-5.3L4 10l5.3-1.7z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  thermometer: '<path d="M10 14V5a2 2 0 1 1 4 0v9a4 4 0 1 1-4 0z"/><path d="M12 9v8"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-1.7 5"/><path d="M20 4v7h-7"/>',
  check: '<path d="M5 12.5l4.5 4.6L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  swap: '<path d="M4 8h14m0 0l-3-3m3 3l-3 3"/><path d="M20 16H6m0 0l3 3m-3-3l3-3"/>',
  download: '<path d="M12 4v11m0 0l4-4m-4 4l-4-4"/><path d="M5 19h14"/>',
  upload: '<path d="M12 16V5m0 0l4 4m-4-4L8 9"/><path d="M5 19h14"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.7-8.9A6 6 0 0 1 18 10a3.8 3.8 0 0 1 .5 7.6z"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  shirt: '<path d="M9 4l3 2 3-2 4.5 3-2.5 3.5-1.5-1V20H7.5V9.5L6 10.5 3.5 7z"/>',
  'circle-check': '<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16 9.5"/>',
  shield: '<path d="M12 3l7 3v5c0 4.6-2.9 8.2-7 10-4.1-1.8-7-5.4-7-10V6z"/><path d="M8.5 12l2.3 2.3 4.7-4.8"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  logout: '<path d="M10 4H5v16h5"/><path d="M14 8l4 4-4 4"/><path d="M18 12H9"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M2.5 20c.4-3.3 2.8-5 6.5-5s6.1 1.7 6.5 5"/><path d="M16 5.5a3 3 0 0 1 0 5.8"/><path d="M18 15c1.8.6 3.2 2 3.5 5"/>',
};

export function icon(name, size = 22, cls = '') {
  return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
