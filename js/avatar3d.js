// 3D 试衣台：中性人台 + 独立的素色打底层 + 衣橱单品照片分层。
// 人台、打底层和衣橱图层都在同一个固定正面视角下渲染，换衣不会移动人台。

const MANNEQUIN_COLOR = 0xe9e3da;
const BASE_COLOR = 0xdcb9aa;

// 每个分类在正面人台上的默认对齐位置；y 用舞台坐标，h 按图片比例换算宽度。
const OVERLAY_SPECS = {
  dress: { x: 0.02, y: 1.54, h: 1.58, z: 0.37, order: 18 },
  bottom: { x: 0.02, y: 0.93, h: 1.64, z: 0.35, order: 19 },
  top: { x: 0.02, y: 1.92, h: 0.9, z: 0.37, order: 20 },
  shoes: { x: 0.02, y: 0.12, h: 0.52, z: 0.3, order: 21 },
  outer: { x: 0.02, y: 1.86, h: 1.12, z: 0.4, order: 22 },
  accessory: { x: 0.02, y: 1.95, h: 0.52, z: 0.36, order: 23 },
};

function accessorySpec(it) {
  const name = it.name || '';
  if (/帽/.test(name)) return { x: 0.02, y: 2.81, h: 0.37, z: 0.26, order: 25 };
  if (/眼镜|墨镜/.test(name)) return { x: 0.02, y: 2.62, h: 0.23, z: 0.28, order: 25 };
  if (/包|袋/.test(name)) return { x: 0.34, y: 1.58, h: 0.58, z: 0.36, order: 24 };
  if (/围巾|项链/.test(name)) return { x: 0.02, y: 2.12, h: 0.46, z: 0.31, order: 24 };
  return OVERLAY_SPECS.accessory;
}

function limb(THREE, material, a, b, radius) {
  const direction = new THREE.Vector3().subVectors(b, a);
  const length = direction.length();
  // 两端各多伸出一小截，埋在相邻关节里，避免肘 / 膝出现一圈断缝。
  const overlap = radius * 1.35;
  const mesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2 + overlap), 10, 24),
    material,
  );
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  return mesh;
}

function addPart(group, mesh, castShadow = true) {
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

export function createAvatarView(THREE, canvas, { items = [], selection = {}, avatarState = {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(29, 1, 0.1, 40);
  camera.position.set(0, 1.45, 6.95);
  camera.lookAt(0, 1.44, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d3cb, 2.15));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(2.5, 4.6, 4.6);
  key.target.position.set(0, 1.35, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -2;
  key.shadow.camera.right = 2;
  key.shadow.camera.top = 3.8;
  key.shadow.camera.bottom = -0.2;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 16;
  key.shadow.bias = -0.001;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xfff5ea, 0.85);
  fill.position.set(-3, 2.2, 2.6);
  scene.add(fill);

  const root = new THREE.Group();
  scene.add(root);

  // 白色展示底座，只负责柔和落地阴影。
  const stand = new THREE.Mesh(
    new THREE.CylinderGeometry(0.63, 0.69, 0.045, 64),
    new THREE.MeshStandardMaterial({ color: 0xf3f0eb, roughness: 0.95, metalness: 0 }),
  );
  stand.position.y = -0.024;
  stand.receiveShadow = true;
  scene.add(stand);
  const floorShadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.28, 64),
    new THREE.ShadowMaterial({ opacity: 0.11 }),
  );
  floorShadow.rotation.x = -Math.PI / 2;
  floorShadow.position.y = 0;
  floorShadow.receiveShadow = true;
  scene.add(floorShadow);

  // ---------- 中性人台：无面部细节、无头发，标准正面站姿 ----------
  const mannequin = new THREE.Group();
  root.add(mannequin);
  const mannequinMat = new THREE.MeshStandardMaterial({ color: MANNEQUIN_COLOR, roughness: 0.86, metalness: 0 });

  // 光滑头部：只有轮廓，没有五官。
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 40, 28), mannequinMat);
  head.scale.set(0.93, 1.18, 1.0);
  head.position.set(0, 2.65, 0.005);
  addPart(mannequin, head);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.073, 0.09, 0.24, 32), mannequinMat);
  neck.position.y = 2.34;
  addPart(mannequin, neck);

  // 躯干用一条平滑的旋转轮廓塑造肩、腰、胯，保留人台感而不是真人肌肉感。
  const torsoProfile = [
    [1.48, 0.0], [1.48, 0.225], [1.52, 0.268], [1.58, 0.284], [1.66, 0.285],
    [1.76, 0.266], [1.86, 0.232], [1.96, 0.248], [2.08, 0.29], [2.17, 0.3],
    [2.23, 0.27], [2.28, 0.2], [2.32, 0.13], [2.35, 0.095],
  ];
  const torsoPoints = torsoProfile.map(([y, r]) => new THREE.Vector2(r, y));
  const torso = new THREE.Mesh(new THREE.LatheGeometry(torsoPoints, 64), mannequinMat);
  torso.scale.z = 0.66;
  addPart(mannequin, torso);

  // 人体躯干在任意高度上的半径，用来把打底背心贴合到身上。
  function torsoRadiusAt(y) {
    for (let i = 0; i < torsoProfile.length - 1; i++) {
      const [y0, r0] = torsoProfile[i];
      const [y1, r1] = torsoProfile[i + 1];
      if (y >= y0 && y <= y1) {
        const t = y1 === y0 ? 0 : (y - y0) / (y1 - y0);
        return r0 + (r1 - r0) * t;
      }
    }
    return torsoProfile[torsoProfile.length - 1][1];
  }

  for (const side of [-1, 1]) {
    const shoulder = new THREE.Vector3(side * 0.3, 2.18, 0);
    const elbow = new THREE.Vector3(side * 0.36, 1.62, 0.015);
    const wrist = new THREE.Vector3(side * 0.37, 1.08, 0.03);
    addPart(mannequin, limb(THREE, mannequinMat, shoulder, elbow, 0.083));
    addPart(mannequin, limb(THREE, mannequinMat, elbow, wrist, 0.07));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 16), mannequinMat);
    hand.scale.set(0.074, 0.12, 0.05);
    hand.position.set(side * 0.37, 0.985, 0.04);
    addPart(mannequin, hand);

    const hip = new THREE.Vector3(side * 0.125, 1.5, 0);
    const knee = new THREE.Vector3(side * 0.145, 0.82, 0.008);
    const ankle = new THREE.Vector3(side * 0.15, 0.13, 0);
    addPart(mannequin, limb(THREE, mannequinMat, hip, knee, 0.112));
    addPart(mannequin, limb(THREE, mannequinMat, knee, ankle, 0.082));
    const foot = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mannequinMat);
    foot.scale.set(0.092, 0.055, 0.175);
    foot.position.set(side * 0.15, 0.055, 0.07);
    addPart(mannequin, foot);
  }

  // ---------- 独立打底层：同色素色背心 + 平角短裤 ----------
  // 这一组可以单独隐藏或替换，不影响人台和衣橱图层。
  const baseGroup = new THREE.Group();
  root.add(baseGroup);
  const baseMat = new THREE.MeshStandardMaterial({
    color: BASE_COLOR, roughness: 0.86, metalness: 0, side: THREE.DoubleSide,
  });

  // 无袖背心：一整片贴身躯干的衣片，领口低、两侧挖袖笼、肩部留宽肩带。
  // 比一条直筒 + 圆管肩带更像真正的背心。
  const vest = (() => {
    const topKeys = [
      [0, 2.115], [0.32, 2.17], [0.56, 2.24], [0.84, 2.285], [1.13, 2.22],
      [Math.PI / 2, 2.085], [2.0, 2.22], [2.34, 2.285], [2.64, 2.24],
      [2.95, 2.18], [Math.PI, 2.16],
    ];
    const topAt = (a) => {
      for (let i = 0; i < topKeys.length - 1; i++) {
        const [a0, y0] = topKeys[i];
        const [a1, y1] = topKeys[i + 1];
        if (a >= a0 && a <= a1) return y0 + (y1 - y0) * ((a - a0) / (a1 - a0));
      }
      return topKeys[topKeys.length - 1][1];
    };
    const bottomY = 1.585;
    const angleSteps = 72;
    const heightSteps = 18;
    const positions = [];
    const indices = [];
    for (let ai = 0; ai < angleSteps; ai++) {
      const theta = (ai / angleSteps) * Math.PI * 2;
      const topY = topAt(Math.abs(theta > Math.PI ? theta - Math.PI * 2 : theta));
      for (let vi = 0; vi <= heightSteps; vi++) {
        const v = vi / heightSteps;
        const y = bottomY + (topY - bottomY) * v;
        const r = torsoRadiusAt(y) + 0.015;
        positions.push(Math.sin(theta) * r, y, Math.cos(theta) * r * 0.66);
      }
    }
    const ring = heightSteps + 1;
    for (let ai = 0; ai < angleSteps; ai++) {
      const next = (ai + 1) % angleSteps;
      for (let vi = 0; vi < heightSteps; vi++) {
        const a = ai * ring + vi;
        const b = next * ring + vi;
        const c = next * ring + vi + 1;
        const d = ai * ring + vi + 1;
        indices.push(a, b, c, a, c, d);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, baseMat);
  })();
  addPart(baseGroup, vest);

  // 平角短裤：腰胯外壳 + 两条短裤腿。
  const shortsPoints = [
    [1.38, 0.262], [1.43, 0.298], [1.52, 0.31], [1.6, 0.31], [1.69, 0.3],
  ].map(([y, r]) => new THREE.Vector2(r, y));
  const shorts = new THREE.Mesh(new THREE.LatheGeometry(shortsPoints, 64), baseMat);
  shorts.scale.z = 0.66;
  addPart(baseGroup, shorts);

  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.147, 0.137, 0.41, 32), baseMat);
    leg.position.set(side * 0.126, 1.25, 0.008);
    leg.scale.z = 0.86;
    addPart(baseGroup, leg);
  }

  // ---------- 衣橱图层：透明底单品照片，按肩 / 腰 / 腿自动对齐 ----------
  const overlayLoader = new THREE.TextureLoader();
  const overlays = {};
  function addOverlay(it, spec) {
    if (!it || !it.photo) return;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        transparent: true, alphaTest: 0.02, depthWrite: false, depthTest: false,
        side: THREE.DoubleSide, toneMapped: false,
      }),
    );
    mesh.position.set(spec.x, spec.y, spec.z);
    mesh.renderOrder = spec.order;
    mesh.frustumCulled = false;
    mesh.userData.baseX = spec.x;
    mesh.userData.baseY = spec.y;
    mesh.visible = false;
    root.add(mesh);
    overlays[it.category] = mesh;
    overlayLoader.load(it.photo, (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      mesh.material.map = texture;
      mesh.material.needsUpdate = true;
      const image = texture.image;
      if (image && image.width && image.height) {
        mesh.userData.baseH = spec.h;
        mesh.userData.baseW = spec.h * (image.width / image.height);
        mesh.visible = true;
      }
    }, undefined, () => {
      mesh.visible = false;
    });
  }
  for (const cat of ['dress', 'top', 'bottom', 'outer', 'shoes', 'accessory']) {
    const it = items.find((x) => x.id === selection[cat] && x.category === cat && !x.aiPending);
    if (it) addOverlay(it, cat === 'accessory' ? accessorySpec(it) : OVERLAY_SPECS[cat]);
  }

  function resize() {
    const w = Math.max(1, canvas.clientWidth || 360);
    const h = Math.max(1, canvas.clientHeight || 460);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  resize();

  // 鼠标 / 触控笔可以直接在人台上拖动当前选中的图层；手机没有拖动时仍可用下方按钮微调。
  let dragging = false;
  let pointerId = null;
  let lastX = 0;
  let lastY = 0;
  const worldPerPixel = () => {
    const vertical = 2 * Math.tan((camera.fov * Math.PI) / 360) * (camera.position.z - 0.37);
    return vertical / Math.max(1, canvas.clientHeight);
  };
  const down = (e) => {
    if (e.button != null && e.button !== 0) return;
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const slot = avatarState.slot;
    if (!slot || !overlays[slot] || !overlays[slot].userData.baseH) return;
    dragging = true;
    pointerId = e.pointerId;
    lastX = e.clientX;
    lastY = e.clientY;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
  };
  const move = (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    const slot = avatarState.slot;
    const mesh = overlays[slot];
    if (!mesh) return;
    avatarState.transforms = avatarState.transforms || {};
    const t = avatarState.transforms[slot] || (avatarState.transforms[slot] = { dx: 0, dy: 0, scale: 1 });
    const unit = worldPerPixel();
    t.dx = Math.max(-0.6, Math.min(0.6, (Number(t.dx) || 0) + (e.clientX - lastX) * unit));
    t.dy = Math.max(-0.9, Math.min(0.9, (Number(t.dy) || 0) - (e.clientY - lastY) * unit));
    lastX = e.clientX;
    lastY = e.clientY;
    e.preventDefault();
  };
  const up = (e) => {
    if (!dragging || (e && e.pointerId !== pointerId)) return;
    dragging = false;
    pointerId = null;
    canvas.style.cursor = 'grab';
    try { if (e && e.pointerId != null) canvas.releasePointerCapture(e.pointerId); } catch {}
  };
  const currentOverlay = overlays[avatarState.slot];
  canvas.style.cursor = currentOverlay ? 'grab' : 'default';
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);

  let raf = 0;
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    resizeObserver.disconnect();
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', up);
    try { renderer.dispose(); } catch {}
    try { renderer.forceContextLoss(); } catch {}
  }

  function tick() {
    if (disposed) return;
    if (!canvas.isConnected) { dispose(); return; }
    // 打底层独立显示 / 隐藏。
    baseGroup.visible = avatarState.showBase !== false;
    // 每层单独记录位移和缩放；换装或隐藏不会移动人台。
    for (const cat of Object.keys(overlays)) {
      const mesh = overlays[cat];
      const t = avatarState.transforms && avatarState.transforms[cat] ? avatarState.transforms[cat] : {};
      if (!mesh.userData.baseH) continue;
      const scale = Math.min(2.2, Math.max(0.4, Number(t.scale) || 1));
      mesh.scale.set(mesh.userData.baseW * scale, mesh.userData.baseH * scale, 1);
      mesh.position.x = mesh.userData.baseX + (Number(t.dx) || 0);
      mesh.position.y = mesh.userData.baseY + (Number(t.dy) || 0);
    }
    renderer.render(scene, camera);
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);

  return { canvas, dispose };
}
