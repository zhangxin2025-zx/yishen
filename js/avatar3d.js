// 3D 小人：人体、脸、头发和样衣来自 humanforge / MakeHuman（CC0）的真人比例模型。
// 目前提供 5 套内置样衣；衣橱单品的 3D 版型映射还没有做。

export const AVATAR_OUTFITS = [
  { id: 'sport', label: '运动装', desc: '短上衣 · 紧身裤', preview: 'previews/clothes-female_sportsuit01.webp', clothes: ['female_sportsuit01', 'shoes06'] },
  { id: 'office', label: '通勤装', desc: '衬衫 · 半裙', preview: 'previews/clothes-female_elegantsuit01.webp', clothes: ['female_elegantsuit01', 'shoes04'] },
  { id: 'knee', label: '及膝裙', desc: '短袖 · 收腰', preview: 'previews/clothes-dress_knee01.webp', clothes: ['dress_knee01', 'shoes03'], tint: '#4b6b8b' },
  { id: 'maxi', label: '长裙', desc: '短袖 · 长摆', preview: 'previews/clothes-dress_maxi01.webp', clothes: ['dress_maxi01', 'shoes02'], tint: '#b25d4e' },
  { id: 'gown', label: '晚礼服', desc: '无袖 · 缎面', preview: 'previews/clothes-gown01.webp', clothes: ['gown01', 'shoes04'], tint: '#334b66' },
];

export async function createAvatarView(THREE, hf, humanPkg, canvas, { avatarState = {} } = {}) {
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

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.67, 0.74, 0.05, 48), mat(0xd2bea1, { roughness: 0.75 }));
  base.position.y = -0.05;
  base.receiveShadow = true;
  scene.add(base);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(0.94, 48), new THREE.ShadowMaterial({ opacity: 0.2 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.002;
  floor.receiveShadow = true;
  scene.add(floor);

  // 真人比例模型（MakeHuman base mesh + CC0 皮肤/头发/衣服），统一缩放到我们搭的 2.9 单位舞台。
  const human = new hf.HumanAvatar(humanPkg);
  human.textureSize = '1k';
  const outfit = AVATAR_OUTFITS.find((o) => o.id === avatarState.outfit) || AVATAR_OUTFITS[0];
  await human.setConfig({
    gender: 0, age: 0.14, height: 0.5, weight: 0.46, muscle: 0.46, proportions: 0.5, cupSize: 0.48,
    african: 0, asian: 1, caucasian: 0,
    skin: 'young_asian_female', skinTint: '#ffffff', eyes: 'brownlight',
    eyebrows: 'eyebrow001', eyebrowColor: '#3b2a1e', eyelashes: 'eyelashes01',
    hair: 'ponytail01', hairColor: '#2b1c14',
    clothes: outfit.clothes,
    garmentColors: outfit.tint ? { outfit: outfit.tint } : {},
  });
  // 默认 A-pose 太展开；把上臂放下来，像真人站立，也和我们简单衣服的袖子对齐。
  const la = human.bones.find((b) => b.name.endsWith('LeftArm'));
  const ra = human.bones.find((b) => b.name.endsWith('RightArm'));
  if (la) la.rotation.z -= 0.78;
  if (ra) ra.rotation.z += 0.78;
  human.group.scale.setScalar(1.817);
  root.add(human.group);
  human.group.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; }
  });
  human.group.updateMatrixWorld(true);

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
