// 3D 写实试衣台：MakeHuman 写实女生 + 白 Polo / 藏青百褶裙 / 白袜运动鞋 + 衣橱 2D 图层。
// 人体和默认装是真正的 3D 网格；衣橱单品是透明底照片分层，按肩 / 腰 / 腿自动对齐。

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

// 按真实人体量出来的躯干水平切片：y → 半宽 rx、前后中心 zc、半深 rz。
// 坐标是「scale 1.95 + y 上移 0.03」后的舞台坐标，衣服会照着这组尺寸贴身生成。
const TORSO_RINGS = [
  [1.45, 0.245, 0.04, 0.17],
  [1.50, 0.27, 0.04, 0.18],
  [1.55, 0.26, 0.05, 0.17],
  [1.60, 0.26, 0.07, 0.17],
  [1.65, 0.24, 0.08, 0.16],
  [1.70, 0.23, 0.09, 0.15],
  [1.75, 0.21, 0.10, 0.135],
  [1.80, 0.20, 0.10, 0.14],
  [1.85, 0.20, 0.095, 0.145],
  [1.90, 0.21, 0.095, 0.145],
  [1.95, 0.21, 0.09, 0.15],
  [2.00, 0.22, 0.08, 0.17],
  [2.05, 0.24, 0.075, 0.175],
  [2.10, 0.24, 0.065, 0.175],
  [2.15, 0.23, 0.05, 0.17],
  [2.20, 0.24, 0.035, 0.155],
  [2.25, 0.21, 0.02, 0.13],
  [2.30, 0.21, 0.015, 0.105],
  [2.35, 0.19, 0.025, 0.095],
  [2.40, 0.10, 0.045, 0.085],
];

const SKIRT_RINGS = [
  [1.04, 0.45, 0.04, 0.30],
  [1.16, 0.405, 0.04, 0.272],
  [1.28, 0.362, 0.04, 0.244],
  [1.40, 0.325, 0.04, 0.222],
  [1.50, 0.30, 0.045, 0.21],
  [1.58, 0.265, 0.065, 0.18],
  [1.60, 0.256, 0.07, 0.172],
  [1.67, 0.247, 0.078, 0.162],
];

const POLO_TOP_KEYS = [
  [0, 2.285], [0.22, 2.315], [0.50, 2.34], [0.80, 2.355], [1.06, 2.31],
  [Math.PI / 2, 2.13], [2.0, 2.29], [2.35, 2.335], [2.65, 2.355],
  [2.95, 2.325], [Math.PI, 2.29],
];

const TAU = Math.PI * 2;

// 上胸 / 肩部稍微放宽一点，给胸型和肩头留出余量；其他位置保持贴身。
function upperEase(peak) {
  return (y) => {
    let t = 0;
    if (y < 1.82) return 0;
    if (y < 1.94) t = (y - 1.82) / 0.12;
    else if (y <= 2.26) return peak;
    else if (y < 2.34) t = (2.34 - y) / 0.08;
    return peak * t * t * (3 - 2 * t);
  };
}

function profileAt(rings, y) {
  if (y <= rings[0][0]) {
    const r = rings[0];
    return { rx: r[1], zc: r[2], rz: r[3] };
  }
  const last = rings[rings.length - 1];
  if (y >= last[0]) return { rx: last[1], zc: last[2], rz: last[3] };
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (y >= a[0] && y <= b[0]) {
      const t = (y - a[0]) / (b[0] - a[0]);
      return {
        rx: a[1] + (b[1] - a[1]) * t,
        zc: a[2] + (b[2] - a[2]) * t,
        rz: a[3] + (b[3] - a[3]) * t,
      };
    }
  }
  return { rx: last[1], zc: last[2], rz: last[3] };
}

function keyedAt(keys) {
  return (a) => {
    if (a <= keys[0][0]) return keys[0][1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [a0, y0] = keys[i];
      const [a1, y1] = keys[i + 1];
      if (a >= a0 && a <= a1) return y0 + (y1 - y0) * ((a - a0) / (a1 - a0));
    }
    return keys[keys.length - 1][1];
  };
}

function addPart(group, mesh, castShadow = true) {
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

// 一片贴着身体曲面的衣片。topKeys 控制前领口、肩部、袖笼和后领的高度；
// power > 2 时截面更接近超椭圆，能在胸 / 肩的转角处包住身体。
function buildTorsoShell(THREE, material, {
  rings, topKeys, bottomY, margin = 0.016, angleSteps = 96, heightSteps = 24,
  power = 2, easeZ = () => 0, easeX = () => 0,
}) {
  const topAt = keyedAt(topKeys);
  const k = 2 / power;
  const positions = [];
  const indices = [];
  for (let ai = 0; ai < angleSteps; ai++) {
    const theta = (ai / angleSteps) * TAU;
    const sym = Math.abs(theta > Math.PI ? theta - TAU : theta);
    const topY = Math.max(bottomY + 0.02, topAt(sym));
    for (let vi = 0; vi <= heightSteps; vi++) {
      const y = bottomY + (topY - bottomY) * (vi / heightSteps);
      const p = profileAt(rings, y);
      const sx = Math.sin(theta);
      const cz = Math.cos(theta);
      positions.push(
        Math.sign(sx) * Math.pow(Math.abs(sx), k) * (p.rx + margin + easeX(y)),
        y,
        p.zc + Math.sign(cz) * Math.pow(Math.abs(cz), k) * (p.rz + margin + easeZ(y)),
      );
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
  return new THREE.Mesh(geometry, material);
}

// 藏青百褶短裙：腰部收、下摆散开，24 道褶从腰向下渐深。
function buildSkirt(THREE, material) {
  const waistY = 1.67;
  const hemY = 1.04;
  const pleats = 24;
  const amp = 0.045;
  const angleSteps = 192;
  const heightSteps = 14;
  const positions = [];
  const indices = [];
  for (let ai = 0; ai < angleSteps; ai++) {
    const theta = (ai / angleSteps) * TAU;
    for (let vi = 0; vi <= heightSteps; vi++) {
      const v = vi / heightSteps;
      const y = hemY + (waistY - hemY) * v;
      const p = profileAt(SKIRT_RINGS, y);
      const depth = Math.pow((waistY - y) / (waistY - hemY), 0.9);
      const fold = 1 + amp * depth * Math.sin(pleats * theta);
      positions.push(Math.sin(theta) * p.rx * fold, y, p.zc + Math.cos(theta) * p.rz * fold);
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
  return new THREE.Mesh(geometry, material);
}

// 顺着身体前表面贴上去的一条窄拉链 / 门襟。
function buildFrontStrip(THREE, material, { y0, y1, width, margin, zOffset = 0.004, segments = 28 }) {
  const positions = [];
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const y = y0 + (y1 - y0) * (i / segments);
    const p = profileAt(TORSO_RINGS, y);
    const z = p.zc + p.rz + margin + zOffset;
    positions.push(-width / 2, y, z, width / 2, y, z);
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 3;
    const d = a + 2;
    indices.push(a, b, c, a, c, d);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

// 短袖：袖山顶是一段圆顺的肩头，往下顺着上臂套到上臂中段，袖口平齐。
function buildSleeve(THREE, material, shoulder, elbow) {
  const dir = new THREE.Vector3().subVectors(elbow, shoulder).normalize();
  const top = shoulder.clone().addScaledVector(dir, -0.07);
  const radius = 0.096;
  const capH = 0.07;
  const total = 0.31;
  const profile = [];
  for (let i = 0; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    profile.push(new THREE.Vector2(Math.sin(a) * radius, capH - Math.cos(a) * capH));
  }
  profile.push(new THREE.Vector2(radius * 1.02, total - 0.015));
  profile.push(new THREE.Vector2(radius * 1.02, total));
  const sleeve = new THREE.Mesh(new THREE.LatheGeometry(profile, 32), material);
  sleeve.position.copy(top);
  sleeve.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  return sleeve;
}

// 白袜：照着腿肚子的实际截面做一圈贴合的袜筒，盖住运动鞋素材里自带的灰袜。
// 每行是 y、中心 x/z、横截面半宽/半深（左侧小腿，右侧镜像）。
const SOCK_RINGS = [
  [0.16, 0.292, 0.050, 0.050, 0.062],
  [0.24, 0.292, 0.050, 0.054, 0.064],
  [0.32, 0.290, 0.046, 0.061, 0.070],
  [0.40, 0.286, 0.044, 0.068, 0.077],
  [0.50, 0.282, 0.040, 0.071, 0.078],
];

function sockAt(y) {
  if (y <= SOCK_RINGS[0][0]) {
    const r = SOCK_RINGS[0];
    return { cx: r[1], cz: r[2], rx: r[3], rz: r[4] };
  }
  const last = SOCK_RINGS[SOCK_RINGS.length - 1];
  if (y >= last[0]) return { cx: last[1], cz: last[2], rx: last[3], rz: last[4] };
  for (let i = 0; i < SOCK_RINGS.length - 1; i++) {
    const a = SOCK_RINGS[i];
    const b = SOCK_RINGS[i + 1];
    if (y >= a[0] && y <= b[0]) {
      const t = (y - a[0]) / (b[0] - a[0]);
      return {
        cx: a[1] + (b[1] - a[1]) * t,
        cz: a[2] + (b[2] - a[2]) * t,
        rx: a[3] + (b[3] - a[3]) * t,
        rz: a[4] + (b[4] - a[4]) * t,
      };
    }
  }
  return { cx: last[1], cz: last[2], rx: last[3], rz: last[4] };
}

function buildSock(THREE, material, side, { y0 = 0.16, y1 = 0.50, ease = 0.012, angleSteps = 32, heightSteps = 12 } = {}) {
  const positions = [];
  const indices = [];
  for (let ai = 0; ai < angleSteps; ai++) {
    const phi = (ai / angleSteps) * TAU;
    const sx = Math.sin(phi);
    const cz = Math.cos(phi);
    for (let vi = 0; vi <= heightSteps; vi++) {
      const y = y0 + (y1 - y0) * (vi / heightSteps);
      const r = sockAt(y);
      positions.push(side * (r.cx + sx * (r.rx + ease)), y, r.cz + cz * (r.rz + ease));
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
  return new THREE.Mesh(geometry, material);
}

export async function createAvatarView(THREE, hf, humanPkg, canvas, { items = [], selection = {}, avatarState = {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(0xffffff, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);
  const camera = new THREE.PerspectiveCamera(29, 1, 0.1, 40);
  camera.position.set(0, 1.43, 6.95);
  camera.lookAt(0, 1.43, 0);

  scene.add(new THREE.HemisphereLight(0xfff9f2, 0xc9c4bd, 2.0));
  const key = new THREE.DirectionalLight(0xfff3e3, 2.35);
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
  const fill = new THREE.DirectionalLight(0xfff5ea, 0.8);
  fill.position.set(-3, 2.2, 2.6);
  scene.add(fill);

  const root = new THREE.Group();
  scene.add(root);

  const floorShadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.15, 64),
    new THREE.ShadowMaterial({ opacity: 0.14 }),
  );
  floorShadow.rotation.x = -Math.PI / 2;
  floorShadow.position.y = 0.004;
  floorShadow.receiveShadow = true;
  scene.add(floorShadow);

  // ---------- 写实人体：MakeHuman CC0 模型 ----------
  const human = new hf.HumanAvatar(humanPkg);
  human.textureSize = '1k';
  await human.setConfig({
    gender: 0, age: 0.04, height: 0.52, weight: 0.42, muscle: 0.44,
    proportions: 0.52, cupSize: 0.45, african: 0, asian: 1, caucasian: 0,
    skin: 'young_asian_female', skinTint: '#fff8f2',
    eyes: 'brownlight', eyebrows: 'eyebrow001', eyebrowColor: '#3b2a1e',
    eyelashes: 'eyelashes01', hair: 'ponytail01', hairColor: '#271a12',
    clothes: ['shoes05'],
    detail: {
      faceFat: -0.02, jaw: -0.18, chinWidth: -0.16, headOval: 0.12,
      cheekVolume: 0.26, cheekBones: 0.10,
      eyeSize: 0.28, eyeOpening: 0.17, eyeTilt: 0.12,
      noseWidth: -0.20, noseTip: 0.12, mouthWidth: -0.04,
      upperLip: 0.20, lowerLip: 0.20,
    },
  });
  // 参考图是长马尾 + 轻薄刘海。Ponytail 解决了后面的马尾，这里再叠一层短刘海发片
  // 盖住高发际线；发片跟马尾共用同一副骨架和发色。加完发片后重新 reshape，
  // 让发片也按当前头型缩放，并把被鞋子删掉的脚部面片恢复回来。
  try {
    const fringe = await human.loadProxy('hair-cortu_straight_bangs');
    if (fringe) {
      for (const mesh of [fringe.mesh, fringe.soft].filter(Boolean)) {
        mesh.material.color.set('#271a12');
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
      }
      human.proxies.set('hair-fringe', fringe);
      human.group.add(fringe.mesh);
      if (fringe.soft) human.group.add(fringe.soft);
      human.reshape();
    }
  } catch (err) {
    console.warn('fringe hair', err);
  }
  // 轻微笑意，避免写实模型显得太严肃。
  human.setMood('smiling', 0.5);
  // 默认 A-pose 手臂太张开，改成自然垂下的站姿。
  const leftArm = human.bones.find((b) => b.name.endsWith('LeftArm'));
  const rightArm = human.bones.find((b) => b.name.endsWith('RightArm'));
  if (leftArm) leftArm.rotation.z -= 0.76;
  if (rightArm) rightArm.rotation.z += 0.76;
  human.group.scale.setScalar(1.95);
  human.group.position.y = 0.03;
  scene.add(human.group);
  human.group.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
    }
  });
  human.group.updateMatrixWorld(true);

  // 加载鞋子代理时 HumanForge 会删掉被鞋袜遮住的脚部面片；这里恢复完整身体，
  // 避免换鞋或衣物接缝处露出不完整的脚。
  try {
    human.body.geometry.setIndex(new THREE.BufferAttribute(human.fullIndex.slice(), 1));
  } catch (err) {
    console.warn('restore body index', err);
  }

  const boneWorld = (suffix, fallback) => {
    const bone = human.bones.find((b) => b.name.endsWith(suffix));
    return bone ? bone.getWorldPosition(new THREE.Vector3()) : fallback.clone();
  };
  const shoulderL = boneWorld('LeftArm', new THREE.Vector3(0.26, 2.21, 0.03));
  const shoulderR = boneWorld('RightArm', new THREE.Vector3(-0.26, 2.21, 0.03));
  const elbowL = boneWorld('LeftForeArm', new THREE.Vector3(0.25, 1.81, 0.03));
  const elbowR = boneWorld('RightForeArm', new THREE.Vector3(-0.25, 1.81, 0.03));

  const clothMat = (color, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness: 0.84, metalness: 0, side: THREE.DoubleSide, ...extra });
  const whiteMat = clothMat(0xffffff, { roughness: 0.8 });
  const skirtMat = clothMat(0x1e293c, { roughness: 0.9 });
  const sockMat = clothMat(0xf3f2ed, { roughness: 0.93 });
  const zipMat = new THREE.MeshStandardMaterial({ color: 0xc7c4bd, roughness: 0.45, metalness: 0.45, side: THREE.DoubleSide });

  // ---------- 默认装：白 Polo + 藏青百褶裙 + 白袜 + 运动鞋 ----------
  const outfitGroup = new THREE.Group();
  root.add(outfitGroup);

  // 白色短袖 Polo 衣身。
  const polo = buildTorsoShell(THREE, whiteMat, {
    rings: TORSO_RINGS, topKeys: POLO_TOP_KEYS, bottomY: 1.58,
    margin: 0.026, power: 3.4, easeZ: upperEase(0.012), easeX: upperEase(0.003),
    angleSteps: 96, heightSteps: 26,
  });
  addPart(outfitGroup, polo);

  // 短袖。
  for (const [shoulder, elbow] of [[shoulderL, elbowL], [shoulderR, elbowR]]) {
    addPart(outfitGroup, buildSleeve(THREE, whiteMat, shoulder, elbow));
  }

  // 翻领：一圈前襟开口的小立领，露出脖子和一点锁骨。
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.14, 0.095, 48, 1, true, 0.24, TAU - 0.48),
    whiteMat,
  );
  collar.position.set(0, 2.375, 0.03);
  collar.scale.z = 0.95;
  addPart(outfitGroup, collar);

  // 前胸拉链 / 门襟，细窄一条，颜色比衣身略深。
  const zip = buildFrontStrip(THREE, zipMat, { y0: 1.63, y1: 2.27, width: 0.016, margin: 0.018, zOffset: 0.004 });
  addPart(outfitGroup, zip, false);
  const zipperPull = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.03, 0.012), zipMat);
  zipperPull.position.set(0, 2.08, profileAt(TORSO_RINGS, 2.08).zc + profileAt(TORSO_RINGS, 2.08).rz + 0.026);
  addPart(outfitGroup, zipperPull, false);

  // 藏青百褶短裙。
  const skirt = buildSkirt(THREE, skirtMat);
  addPart(outfitGroup, skirt);
  // 手在裙子前面会投下很重的影子；裙子只保留整体明暗，不接收投影，画面更干净。
  skirt.receiveShadow = false;

  // 白袜：盖住鞋素材自带的灰袜。
  for (const side of [-1, 1]) {
    addPart(outfitGroup, buildSock(THREE, sockMat, side));
    addPart(outfitGroup, buildSock(THREE, sockMat, side, { y0: 0.45, y1: 0.505, ease: 0.019 }));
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

  // 鼠标 / 触控笔可以直接在模特身上拖动当前选中的图层；手机没有拖动时仍可用下方按钮微调。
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
    // 每层单独记录位移和缩放；换装或隐藏不会移动人体。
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
