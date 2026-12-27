// 3D 小人：Three.js 程序化生成，不依赖外部模型文件。
// 衣服按单品的类别 + 颜色做成可旋转的 3D 示意；配饰用它的透明底图。

const COLOR_HEX = {
  白色: 0xf3eee4, 米色: 0xdac5a6, 黑色: 0x34302c, 灰色: 0x9d9a94,
  棕色: 0x8d6747, 蓝色: 0x607ea1, 绿色: 0x6f8c63, 红色: 0xb85850,
  粉色: 0xe3a8af, 黄色: 0xd8b65e, 紫色: 0x8c739a, 花色: 0xc59b73, 其他: 0xb9ad9c,
};

function colorOf(item) {
  return COLOR_HEX[item?.color] ?? COLOR_HEX['其他'];
}

export function createAvatarView(THREE, canvas, { items = [], selection = {}, avatarState = {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 1.55, 6.7);
  camera.lookAt(0, 1.5, 0);

  scene.add(new THREE.HemisphereLight(0xfff8ed, 0x6d5d4a, 2.25));
  const key = new THREE.DirectionalLight(0xfff0dd, 2.7);
  key.position.set(2.6, 4.8, 4.6);
  key.target.position.set(0, 1.3, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(512, 512);
  key.shadow.camera.left = -2;
  key.shadow.camera.right = 2;
  key.shadow.camera.top = 3.8;
  key.shadow.camera.bottom = -0.2;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 16;
  key.shadow.bias = -0.001;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xffe2c4, 0.95);
  fill.position.set(-3, 2.2, 2);
  scene.add(fill);

  const root = new THREE.Group();
  root.rotation.y = Number(avatarState.yaw) || 0;
  scene.add(root);

  const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.88, metalness: 0, ...extra });
  const add = (geometry, material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    root.add(m);
    return m;
  };

  const base = add(new THREE.CylinderGeometry(0.67, 0.74, 0.05, 48), mat(0xd2bea1, { roughness: 0.75 }), 0, -0.05, 0);
  base.castShadow = false;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(0.94, 48), new THREE.ShadowMaterial({ opacity: 0.2 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.002;
  floor.receiveShadow = true;
  scene.add(floor);

  const skin = mat(0xe4cfb9, { roughness: 0.92 });
  const hairMat = mat(0x4b372e, { roughness: 0.96 });
  const faceDark = mat(0x352b24, { roughness: 0.6 });

  // 身体
  const torso = add(new THREE.CapsuleGeometry(0.27, 0.34, 6, 24), skin, 0, 1.98, 0);
  torso.scale.z = 0.66;
  const hips = add(new THREE.CylinderGeometry(0.245, 0.268, 0.36, 24), skin, 0, 1.44, 0);
  hips.scale.z = 0.66;
  add(new THREE.CylinderGeometry(0.082, 0.1, 0.2, 16), skin, 0, 2.43, 0);
  const head = add(new THREE.SphereGeometry(0.235, 32, 24), skin, 0, 2.68, 0);
  head.scale.set(1, 1.05, 0.94);

  for (const side of [-1, 1]) {
    const arm = add(new THREE.CapsuleGeometry(0.072, 0.48, 4, 14), skin, side * 0.31, 1.93, 0.01);
    arm.rotation.z = side * 0.15;
    add(new THREE.SphereGeometry(0.074, 16, 12), skin, side * 0.355, 1.56, 0.05);
    add(new THREE.CapsuleGeometry(0.105, 0.88, 4, 16), skin, side * 0.13, 0.72, 0);
    add(new THREE.BoxGeometry(0.17, 0.13, 0.32), skin, side * 0.13, 0.065, 0.07);
  }

  // 头发、眼睛和嘴
  const hair = add(new THREE.SphereGeometry(0.243, 32, 18, 0, Math.PI * 2, 0, Math.PI * 0.5), hairMat, 0, 2.687, 0);
  hair.scale.z = 0.98;
  add(new THREE.SphereGeometry(0.085, 18, 12), hairMat, 0, 2.885, -0.115);
  for (const side of [-1, 1]) add(new THREE.SphereGeometry(0.018, 14, 10), faceDark, side * 0.078, 2.68, 0.218);
  const mouth = add(new THREE.SphereGeometry(0.018, 12, 8), faceDark, 0, 2.607, 0.22);
  mouth.scale.set(1.6, 0.55, 0.45);
  add(new THREE.SphereGeometry(0.027, 12, 10), skin, 0, 2.647, 0.235);

  const find = (cat) => items.find((it) => it.id === selection[cat] && it.category === cat && !it.aiPending);
  const top = find('top'), bottom = find('bottom'), dress = find('dress'), outer = find('outer'), shoes = find('shoes'), accessory = find('accessory');
  const cloth = (it, extra = {}) => new THREE.MeshStandardMaterial({ color: colorOf(it), roughness: 0.92, metalness: 0, ...extra });

  if (dress) {
    const m = add(new THREE.CylinderGeometry(0.31, 0.58, 1.05, 28, 1, true), cloth(dress, { side: THREE.DoubleSide }), 0, 1.73, 0);
    m.scale.z = 0.76;
  } else {
    if (top) {
      const tm = cloth(top);
      const t = add(new THREE.CylinderGeometry(0.32, 0.285, 0.82, 24, 1), tm, 0, 1.99, 0);
      t.scale.z = 0.68;
      const longSleeve = Number(top.warmth) >= 4;
      for (const side of [-1, 1]) {
        const sleeve = add(new THREE.CapsuleGeometry(0.085, longSleeve ? 0.48 : 0.16, 4, 12), tm, side * 0.31, longSleeve ? 1.93 : 2.07, 0.01);
        sleeve.rotation.z = side * 0.15;
      }
    }
    if (bottom) {
      const bm = cloth(bottom);
      const waist = add(new THREE.CylinderGeometry(0.275, 0.285, 0.38, 24), bm, 0, 1.45, 0);
      waist.scale.z = 0.68;
      for (const side of [-1, 1]) add(new THREE.CapsuleGeometry(0.115, 0.59, 4, 14), bm, side * 0.13, 0.74, 0);
    }
  }

  if (outer) {
    const om = cloth(outer, { side: THREE.DoubleSide });
    const shell = add(new THREE.CylinderGeometry(0.365, 0.405, 0.86, 24, 1, true), om, 0, 2.02, 0);
    shell.scale.z = 0.75;
    for (const side of [-1, 1]) {
      const sleeve = add(new THREE.CapsuleGeometry(0.1, 0.48, 4, 12), om, side * 0.315, 1.93, 0.01);
      sleeve.rotation.z = side * 0.15;
    }
  }

  if (shoes) {
    const sm = cloth(shoes);
    for (const side of [-1, 1]) add(new THREE.BoxGeometry(0.195, 0.15, 0.35), sm, side * 0.13, 0.07, 0.075);
  }

  if (accessory && /^data:image\/(png|webp);base64,/.test(accessory.photo || '')) {
    const tex = new THREE.TextureLoader().load(accessory.photo);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sprite.center.set(0.5, 0.5);
    let x = 0.58, y = 2.05, z = 0.1, s = 0.55;
    if (/帽/.test(accessory.name)) { x = 0; y = 2.96; z = 0.01; s = 0.58; }
    else if (/眼镜|墨镜/.test(accessory.name)) { x = 0; y = 2.68; z = 0.24; s = 0.36; }
    else if (/包|袋/.test(accessory.name)) { x = 0.58; y = 1.66; z = 0.12; s = 0.62; }
    else if (/围巾|项链/.test(accessory.name)) { x = 0; y = 2.3; z = 0.22; s = 0.48; }
    sprite.position.set(x, y, z);
    sprite.scale.set(s, s, 1);
    sprite.renderOrder = 10;
    root.add(sprite);
  }

  function resize() {
    const w = Math.max(1, canvas.clientWidth || 360);
    const h = Math.max(1, canvas.clientHeight || 440);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  let dragging = false, lastX = 0, raf = 0, disposed = false;
  const down = (e) => {
    if (e.button != null && e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
  };
  const move = (e) => {
    if (!dragging) return;
    avatarState.yaw = (Number(avatarState.yaw) || 0) + (e.clientX - lastX) * 0.011;
    lastX = e.clientX;
    e.preventDefault();
  };
  const up = (e) => {
    dragging = false;
    canvas.style.cursor = 'grab';
    try { if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId); } catch {}
  };
  const wheel = (e) => {
    avatarState.yaw = (Number(avatarState.yaw) || 0) + e.deltaY * 0.0015;
    e.preventDefault();
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', up);
    canvas.removeEventListener('wheel', wheel);
    try { renderer.dispose(); } catch {}
    try { renderer.forceContextLoss(); } catch {}
  }

  function tick() {
    if (disposed) return;
    if (!canvas.isConnected) { dispose(); return; }
    root.rotation.y = Number(avatarState.yaw) || 0;
    renderer.render(scene, camera);
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);

  return { canvas, dispose };
}
