import * as THREE from 'three/webgpu';
import { clamp, cos, float, mix, positionLocal, positionWorld, sin, vec3 } from 'three/tsl';
import { enhanceStylizedMaterial } from './assets';
import type { EnemyBuilding } from './enemyBuildings';
import { WATER_Y, createRng } from './mapData';
import type { TorchAnchor } from './propsAndBuildings';
import type { SharedWorldUniforms } from './terrain';
import type { WorldMapData } from './worldMap';

export interface EffectsSystem {
  group: THREE.Group;
  spawnTreeFallBurst: (x: number, y: number, z: number, dirX: number, dirZ: number, kind: 'oak' | 'pine') => void;
  spawnBuildCompleteBurst: (x: number, y: number, z: number, radius?: number) => void;
  spawnBuildingCollapseBurst: (x: number, y: number, z: number, radius?: number) => void;
  update: (
    dt: number,
    elapsed: number,
    nightFactor: number,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number },
    buildings?: readonly EnemyBuilding[]
  ) => void;
}

interface BurstParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  rvx: number;
  rvy: number;
  rvz: number;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
  gravity: number;
  drag: number;
}

interface DarkSmokePuff {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rotY: number;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface EmberParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale: number;
  phase: number;
}

function createAnimatedFlameMaterial(uTime: SharedWorldUniforms['uTime'], isCore = false): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial();
  mat.toneMapped = false;
  mat.side = THREE.DoubleSide;

  const localPos = positionLocal;
  const wPos = positionWorld;
  // ConeGeometry(r, 0.85) spans y in [-0.425, +0.425] -> normalize to [0..1]
  const h = clamp(localPos.y.add(0.425).div(0.85), 0.0, 1.0);
  const phase = wPos.x.mul(1.7).add(wPos.z.mul(1.3));
  const swayX = sin(uTime.mul(11.5).add(h.mul(5.2)).add(phase)).mul(0.11).mul(h).mul(h);
  const swayZ = cos(uTime.mul(9.7).add(h.mul(4.8)).add(phase.mul(1.3))).mul(0.09).mul(h).mul(h);
  const pulse = sin(uTime.mul(15.0).add(phase.mul(2.1))).mul(0.06).mul(h);

  mat.positionNode = vec3(localPos.x.add(swayX), localPos.y.add(pulse), localPos.z.add(swayZ));

  const flicker = sin(uTime.mul(18.0).add(h.mul(8.0)).add(phase)).mul(0.12).add(0.88);
  if (isCore) {
    const baseCol = vec3(1.0, 0.98, 0.84);
    const tipCol = vec3(1.0, 0.78, 0.28);
    mat.colorNode = mix(baseCol, tipCol, h).mul(flicker.mul(1.15));
  } else {
    const lowCol = vec3(1.0, 0.82, 0.30);
    const midCol = vec3(1.0, 0.44, 0.08);
    const tipCol = vec3(0.88, 0.16, 0.04);
    const grad = mix(mix(lowCol, midCol, clamp(h.mul(1.8), 0.0, 1.0)), tipCol, clamp(h.sub(0.45).mul(2.0), 0.0, 1.0));
    mat.colorNode = grad.mul(flicker.mul(1.1));
  }

  return mat;
}

export function buildEffectsSystem(
  chimneyPositions: THREE.Vector3[],
  torchAnchors: TorchAnchor[],
  windowGlowMeshes: THREE.Mesh[],
  sharedUniforms: SharedWorldUniforms,
  map: WorldMapData
): EffectsSystem {
  const group = new THREE.Group();
  group.name = 'EffectsGroup';
  const rng = createRng(7731);

  const dummy = new THREE.Object3D();
  const hideInstance = (inst: THREE.InstancedMesh, idx: number) => {
    dummy.position.set(0, -999, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.0001, 0.0001, 0.0001);
    dummy.updateMatrix();
    inst.setMatrixAt(idx, dummy.matrix);
  };

  // ==========================================================================
  // 1. TORCH BRAZIERS, CAMPFIRE & DYNAMIC NIGHT LIGHTS (TSL Shader Flames!)
  // ==========================================================================
  const ironMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2c2f36'),
      roughness: 0.65,
      metalness: 0.55,
    }),
    sharedUniforms,
    { roughness: 0.65 }
  );
  const woodMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({
      color: new THREE.Color('#4a311e'),
      roughness: 0.9,
    }),
    sharedUniforms,
    { roughness: 0.9 }
  );
  const flameOuterMat = createAnimatedFlameMaterial(sharedUniforms.uTime, false);
  const flameInnerMat = createAnimatedFlameMaterial(sharedUniforms.uTime, true);

  const postGeom = new THREE.CylinderGeometry(0.11, 0.15, 1.85, 6);
  const bowlGeom = new THREE.CylinderGeometry(0.32, 0.16, 0.28, 7);
  const flameOuterGeom = new THREE.ConeGeometry(0.27, 0.85, 7, 4);
  const flameInnerGeom = new THREE.ConeGeometry(0.15, 0.54, 6, 3);
  const logGeom = new THREE.CylinderGeometry(0.14, 0.16, 1.35, 6);

  const flameMeshes: {
    outer: THREE.Mesh;
    inner: THREE.Mesh;
    phase: number;
    isCampfire: boolean;
    x: number;
    y: number;
    z: number;
  }[] = [];
  const torchLights: { light: THREE.PointLight; baseIntensity: number; phase: number; x: number; z: number }[] = [];

  for (let i = 0; i < torchAnchors.length; i++) {
    const anchor = torchAnchors[i];
    const holder = new THREE.Group();
    holder.position.copy(anchor.pos);

    let flameY = 1.95;
    if (anchor.isCampfire) {
      flameY = 0.42;
      for (let l = 0; l < 4; l++) {
        const log = new THREE.Mesh(logGeom, woodMat);
        log.rotation.z = Math.PI / 2 - 0.18;
        log.rotation.y = (l / 4) * Math.PI + 0.3;
        log.position.y = 0.15;
        log.castShadow = true;
        holder.add(log);
      }
    } else {
      const post = new THREE.Mesh(postGeom, ironMat);
      post.position.y = 0.92;
      post.castShadow = true;
      holder.add(post);

      const bowl = new THREE.Mesh(bowlGeom, ironMat);
      bowl.position.y = 1.82;
      holder.add(bowl);
    }

    const outer = new THREE.Mesh(flameOuterGeom, flameOuterMat);
    outer.position.y = flameY + 0.32;
    const inner = new THREE.Mesh(flameInnerGeom, flameInnerMat);
    inner.position.y = flameY + 0.20;
    if (anchor.isCampfire) {
      outer.scale.set(2.1, 1.9, 2.1);
      inner.scale.set(1.9, 1.7, 1.9);
    }
    holder.add(outer, inner);

    const phase = rng() * Math.PI * 2;
    flameMeshes.push({
      outer,
      inner,
      phase,
      isCampfire: Boolean(anchor.isCampfire),
      x: anchor.pos.x,
      y: anchor.pos.y + flameY,
      z: anchor.pos.z,
    });

    if (anchor.hasPointLight) {
      const pLight = new THREE.PointLight(
        anchor.isCampfire ? '#ff8b2b' : '#ff9d3b',
        0,
        anchor.isCampfire ? 24 : 18,
        1.65
      );
      pLight.position.set(0, flameY + 0.75, 0);
      holder.add(pLight);
      torchLights.push({
        light: pLight,
        baseIntensity: anchor.isCampfire ? 34 : 24,
        phase,
        x: anchor.pos.x,
        z: anchor.pos.z,
      });
    }

    group.add(holder);
  }

  // ==========================================================================
  // 2. STYLIZED BILLOWING CHIMNEY SMOKE (WebGPU-safe InstancedMesh!)
  // ==========================================================================
  const puffGeom = new THREE.IcosahedronGeometry(0.48, 1);
  const puffsPerChimney = 10;
  const totalChimneyPuffs = Math.max(2, chimneyPositions.length * puffsPerChimney);
  const smokeMeta: {
    origin: THREE.Vector3;
    phase: number;
    speed: number;
    driftX: number;
    driftZ: number;
    rotSpeed: number;
  }[] = [];

  for (const origin of chimneyPositions) {
    for (let j = 0; j < puffsPerChimney; j++) {
      smokeMeta.push({
        origin,
        phase: j / puffsPerChimney + rng() * 0.08,
        speed: 0.19 + rng() * 0.07,
        driftX: 1.6 + rng() * 0.9,
        driftZ: 0.9 + rng() * 0.6,
        rotSpeed: (rng() - 0.5) * 1.4,
      });
    }
  }

  const chimneySmokeMat = new THREE.MeshLambertMaterial({
    color: new THREE.Color('#dce2eb'),
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const chimneySmokeInst = new THREE.InstancedMesh(puffGeom, chimneySmokeMat, totalChimneyPuffs);
  chimneySmokeInst.frustumCulled = false;
  chimneySmokeInst.renderOrder = 6;
  for (let i = 0; i < totalChimneyPuffs; i++) hideInstance(chimneySmokeInst, i);
  chimneySmokeInst.instanceMatrix.needsUpdate = true;
  group.add(chimneySmokeInst);

  // ==========================================================================
  // 3. DAMAGED & BURNING BUILDINGS (Flames + Dark Billowing Smoke + Embers!)
  // ==========================================================================
  const FIRE_POOL = 48;
  const buildingFireOuterInst = new THREE.InstancedMesh(flameOuterGeom, flameOuterMat, FIRE_POOL);
  buildingFireOuterInst.frustumCulled = false;
  buildingFireOuterInst.renderOrder = 7;
  const buildingFireInnerInst = new THREE.InstancedMesh(flameInnerGeom, flameInnerMat, FIRE_POOL);
  buildingFireInnerInst.frustumCulled = false;
  buildingFireInnerInst.renderOrder = 7;
  for (let i = 0; i < FIRE_POOL; i++) {
    hideInstance(buildingFireOuterInst, i);
    hideInstance(buildingFireInnerInst, i);
  }
  buildingFireOuterInst.instanceMatrix.needsUpdate = true;
  buildingFireInnerInst.instanceMatrix.needsUpdate = true;
  group.add(buildingFireOuterInst, buildingFireInnerInst);

  const DARK_SMOKE_POOL = 96;
  const darkSmokeMat = new THREE.MeshLambertMaterial({
    color: new THREE.Color('#30343c'),
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
  });
  const darkSmokeInst = new THREE.InstancedMesh(puffGeom, darkSmokeMat, DARK_SMOKE_POOL);
  darkSmokeInst.frustumCulled = false;
  darkSmokeInst.renderOrder = 6;
  const darkSmokePuffs: DarkSmokePuff[] = [];
  for (let i = 0; i < DARK_SMOKE_POOL; i++) {
    hideInstance(darkSmokeInst, i);
    darkSmokePuffs.push({
      active: false,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rotY: 0,
      life: 0,
      maxLife: 1,
      maxScale: 1,
    });
  }
  darkSmokeInst.instanceMatrix.needsUpdate = true;
  group.add(darkSmokeInst);
  let darkSmokeCursor = 0;

  const spawnDarkSmoke = (x: number, y: number, z: number, maxScale = 1.45, riseSpd = 2.6) => {
    const p = darkSmokePuffs[darkSmokeCursor];
    darkSmokeCursor = (darkSmokeCursor + 1) % DARK_SMOKE_POOL;
    p.active = true;
    p.x = x + (Math.random() - 0.5) * 0.9;
    p.y = y;
    p.z = z + (Math.random() - 0.5) * 0.9;
    p.vx = 0.65 + (Math.random() - 0.5) * 0.7;
    p.vy = riseSpd * (0.85 + Math.random() * 0.35);
    p.vz = 0.35 + (Math.random() - 0.5) * 0.7;
    p.rotY = Math.random() * Math.PI * 2;
    p.maxLife = 1.7 + Math.random() * 1.1;
    p.life = p.maxLife;
    p.maxScale = maxScale * (0.85 + Math.random() * 0.35);
  };

  // Rising glowing embers (from burning buildings, campfires & torches)
  const EMBER_POOL = 96;
  const emberGeom = new THREE.OctahedronGeometry(0.11, 0);
  const emberMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffaa38'),
    toneMapped: false,
  });
  const emberInst = new THREE.InstancedMesh(emberGeom, emberMat, EMBER_POOL);
  emberInst.frustumCulled = false;
  emberInst.renderOrder = 8;
  const embers: EmberParticle[] = [];
  for (let i = 0; i < EMBER_POOL; i++) {
    hideInstance(emberInst, i);
    embers.push({
      active: false,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 1,
      scale: 1,
      phase: 0,
    });
  }
  emberInst.instanceMatrix.needsUpdate = true;
  group.add(emberInst);
  let emberCursor = 0;

  const spawnEmber = (x: number, y: number, z: number, spread = 1.0, riseSpd = 3.2) => {
    const e = embers[emberCursor];
    emberCursor = (emberCursor + 1) % EMBER_POOL;
    e.active = true;
    e.x = x + (Math.random() - 0.5) * spread;
    e.y = y + Math.random() * 0.5;
    e.z = z + (Math.random() - 0.5) * spread;
    e.vx = 0.55 + (Math.random() - 0.5) * 1.2;
    e.vy = riseSpd * (0.7 + Math.random() * 0.65);
    e.vz = 0.3 + (Math.random() - 0.5) * 1.2;
    e.maxLife = 0.9 + Math.random() * 0.9;
    e.life = e.maxLife;
    e.scale = 0.75 + Math.random() * 0.85;
    e.phase = Math.random() * Math.PI * 2;
  };

  // Track ruin smolder age per destroyed building ID
  const ruinSmolderAge = new Map<number, number>();
  let buildingEmitAccum = 0;

  // ==========================================================================
  // 4. EVENT BURSTS: TREE-FALL DUST & LEAVES + BUILD-COMPLETE & COLLAPSE DUST
  // ==========================================================================
  const DUST_POOL = 112;
  const dustMat = new THREE.MeshLambertMaterial({
    color: new THREE.Color('#cbb894'),
    transparent: true,
    opacity: 0.50,
    depthWrite: false,
  });
  const dustInst = new THREE.InstancedMesh(puffGeom, dustMat, DUST_POOL);
  dustInst.frustumCulled = false;
  dustInst.renderOrder = 6;
  const dustParticles: BurstParticle[] = [];
  for (let i = 0; i < DUST_POOL; i++) {
    hideInstance(dustInst, i);
    dustParticles.push({
      active: false,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      rvx: 0,
      rvy: 0,
      rvz: 0,
      life: 0,
      maxLife: 1,
      startScale: 0.4,
      endScale: 1.4,
      gravity: -0.4,
      drag: 2.2,
    });
  }
  dustInst.instanceMatrix.needsUpdate = true;
  group.add(dustInst);
  let dustCursor = 0;

  const LEAF_POOL = 128;
  const leafGeom = new THREE.PlaneGeometry(0.36, 0.25);
  const leafMat = new THREE.MeshLambertMaterial({
    color: new THREE.Color('#ffffff'),
    side: THREE.DoubleSide,
  });
  const leafInst = new THREE.InstancedMesh(leafGeom, leafMat, LEAF_POOL);
  leafInst.frustumCulled = false;
  leafInst.renderOrder = 7;
  const leafParticles: BurstParticle[] = [];
  const defaultLeafCol = new THREE.Color('#4a9d38');
  for (let i = 0; i < LEAF_POOL; i++) {
    hideInstance(leafInst, i);
    leafInst.setColorAt(i, defaultLeafCol);
    leafParticles.push({
      active: false,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      rvx: 0,
      rvy: 0,
      rvz: 0,
      life: 0,
      maxLife: 1,
      startScale: 1,
      endScale: 0.1,
      gravity: 3.4,
      drag: 1.6,
    });
  }
  leafInst.instanceMatrix.needsUpdate = true;
  if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
  group.add(leafInst);
  let leafCursor = 0;

  const spawnDustPuff = (
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale: number,
    endScale: number,
    maxLife: number
  ) => {
    const p = dustParticles[dustCursor];
    dustCursor = (dustCursor + 1) % DUST_POOL;
    p.active = true;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.rx = Math.random() * Math.PI;
    p.ry = Math.random() * Math.PI * 2;
    p.rz = Math.random() * Math.PI;
    p.rvx = (Math.random() - 0.5) * 1.6;
    p.rvy = (Math.random() - 0.5) * 1.6;
    p.rvz = (Math.random() - 0.5) * 1.6;
    p.startScale = startScale;
    p.endScale = endScale;
    p.maxLife = maxLife;
    p.life = maxLife;
    p.gravity = -0.35;
    p.drag = 2.4;
  };

  const tmpLeafColor = new THREE.Color();
  const spawnLeaf = (
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    hex: string,
    scale: number,
    maxLife: number,
    gravity = 3.2
  ) => {
    const idx = leafCursor;
    leafCursor = (leafCursor + 1) % LEAF_POOL;
    const p = leafParticles[idx];
    p.active = true;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.rx = Math.random() * Math.PI * 2;
    p.ry = Math.random() * Math.PI * 2;
    p.rz = Math.random() * Math.PI * 2;
    p.rvx = (Math.random() - 0.5) * 9.5;
    p.rvy = (Math.random() - 0.5) * 9.5;
    p.rvz = (Math.random() - 0.5) * 9.5;
    p.startScale = scale;
    p.endScale = scale * 0.25;
    p.maxLife = maxLife;
    p.life = maxLife;
    p.gravity = gravity;
    p.drag = 1.9;
    tmpLeafColor.set(hex).offsetHSL((Math.random() - 0.5) * 0.03, 0, (Math.random() - 0.5) * 0.08);
    leafInst.setColorAt(idx, tmpLeafColor);
    if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
  };

  const spawnTreeFallBurst = (
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    kind: 'oak' | 'pine'
  ) => {
    const len = Math.hypot(dirX, dirZ) || 1;
    const fx = dirX / len;
    const fz = dirZ / len;
    const px = -fz;
    const pz = fx;
    // Canopy lands ~2.4m ahead of the stump along fall direction
    const impactX = x + fx * 2.3;
    const impactZ = z + fz * 2.3;

    // Ground dust puffs along trunk + impact canopy
    for (let i = 0; i < 8; i++) {
      const along = 0.6 + (i / 7) * 2.8;
      const side = (Math.random() - 0.5) * 1.4;
      const outSpd = 1.2 + Math.random() * 1.8;
      const sideSign = side >= 0 ? 1 : -1;
      spawnDustPuff(
        x + fx * along + px * side * 0.5,
        y + 0.35,
        z + fz * along + pz * side * 0.5,
        px * sideSign * outSpd + fx * 0.6,
        0.9 + Math.random() * 1.1,
        pz * sideSign * outSpd + fz * 0.6,
        0.45,
        1.55 + Math.random() * 0.5,
        0.85 + Math.random() * 0.45
      );
    }

    // Fluttering leaves / pine needles bursting from fallen canopy
    const palette = kind === 'pine' ? ['#26693a', '#317d44', '#409149'] : ['#4a9e38', '#64b843', '#8bc74a'];
    for (let i = 0; i < 14; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.6 + Math.random() * 3.1;
      spawnLeaf(
        impactX + (Math.random() - 0.5) * 1.8,
        y + 0.8 + Math.random() * 1.6,
        impactZ + (Math.random() - 0.5) * 1.8,
        Math.cos(ang) * spd,
        2.0 + Math.random() * 2.6,
        Math.sin(ang) * spd,
        palette[i % palette.length],
        0.9 + Math.random() * 0.65,
        1.0 + Math.random() * 0.7
      );
    }
  };

  const spawnBuildCompleteBurst = (x: number, y: number, z: number, radius = 2.6) => {
    const count = 12;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.25;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      spawnDustPuff(
        x + c * radius * 0.85,
        y + 0.35,
        z + s * radius * 0.85,
        c * (2.2 + Math.random() * 1.2),
        1.1 + Math.random() * 0.9,
        s * (2.2 + Math.random() * 1.2),
        0.55,
        1.85 + Math.random() * 0.5,
        0.9 + Math.random() * 0.4
      );
    }
    // Golden celebratory sparkles rising around the newly completed building
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = radius * (0.4 + Math.random() * 0.65);
      spawnEmber(x + Math.cos(ang) * r, y + 0.8 + Math.random() * 2.4, z + Math.sin(ang) * r, 0.5, 4.2);
    }
  };

  const spawnBuildingCollapseBurst = (x: number, y: number, z: number, radius = 3.5) => {
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 + Math.random() * 0.3;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      spawnDustPuff(
        x + c * radius * 0.6,
        y + 0.5 + Math.random() * 1.4,
        z + s * radius * 0.6,
        c * (2.8 + Math.random() * 2.0),
        1.8 + Math.random() * 2.2,
        s * (2.8 + Math.random() * 2.0),
        0.8,
        2.6 + Math.random() * 0.8,
        1.25 + Math.random() * 0.55
      );
    }
    for (let i = 0; i < 10; i++) {
      spawnDarkSmoke(
        x + (Math.random() - 0.5) * radius,
        y + 1.4 + Math.random() * 1.5,
        z + (Math.random() - 0.5) * radius,
        2.4,
        3.5
      );
    }
    for (let i = 0; i < 18; i++) {
      spawnEmber(x, y + 1.8, z, radius * 1.1, 5.2);
    }
  };

  // ==========================================================================
  // 5. VALLEY AMBIENT MOTES (WebGPU-safe InstancedMesh: Pollen -> Fireflies)
  // ==========================================================================
  const moteCount = map.mapSize > 160 ? 110 : 70;
  const moteMeta: { bx: number; by: number; bz: number; phase: number; speed: number }[] = [];
  for (let i = 0; i < moteCount; i++) {
    const mx = (rng() - 0.5) * (map.halfMap * 1.65);
    const mz = (rng() - 0.5) * (map.halfMap * 1.65);
    const groundY = Math.max(WATER_Y + 0.4, map.getTerrainHeight(mx, mz));
    const my = groundY + 1.0 + rng() * 4.8;
    moteMeta.push({ bx: mx, by: my, bz: mz, phase: rng() * Math.PI * 2, speed: 0.45 + rng() * 0.55 });
  }
  const moteMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffe58a'),
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const moteInst = new THREE.InstancedMesh(emberGeom, moteMat, moteCount);
  moteInst.frustumCulled = false;
  moteInst.renderOrder = 7;
  for (let i = 0; i < moteCount; i++) hideInstance(moteInst, i);
  moteInst.instanceMatrix.needsUpdate = true;
  group.add(moteInst);

  const sharedWindowMat =
    windowGlowMeshes.length > 0
      ? (windowGlowMeshes[0].material as THREE.MeshStandardMaterial)
      : null;

  const updateBurstPool = (pool: BurstParticle[], inst: THREE.InstancedMesh, dt: number) => {
    let anyDirty = false;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        hideInstance(inst, i);
        continue;
      }
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rx += p.rvx * dt;
      p.ry += p.rvy * dt;
      p.rz += p.rvz * dt;

      const t = 1 - p.life / p.maxLife;
      // Smooth swell-then-shrink curve for puffs & leaves
      const fadeOut = t > 0.72 ? (1 - t) / 0.28 : 1.0;
      const sc = Math.max(0.01, (p.startScale + (p.endScale - p.startScale) * t) * fadeOut);
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(p.rx, p.ry, p.rz);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    if (anyDirty) inst.instanceMatrix.needsUpdate = true;
  };

  return {
    group,
    spawnTreeFallBurst,
    spawnBuildCompleteBurst,
    spawnBuildingCollapseBurst,
    update(
      dt: number,
      elapsed: number,
      nightFactor: number,
      fowQuery?: (x: number, z: number) => { explored: number; visible: number },
      buildings?: readonly EnemyBuilding[]
    ) {
      const fireActivity = Math.min(1, Math.max(0.32, Math.pow(nightFactor, 0.65)));
      const windowGlow = Math.max(0, (nightFactor - 0.18) / 0.82);

      // 1. Glowing windows
      if (sharedWindowMat) {
        sharedWindowMat.emissiveIntensity = windowGlow * windowGlow * 1.65;
        const hideWindows = windowGlow < 0.04;
        for (let i = 0; i < windowGlowMeshes.length; i++) {
          const w = windowGlowMeshes[i];
          const inFog = fowQuery ? fowQuery(w.position.x, w.position.z).visible < 0.35 : false;
          w.visible = !hideWindows && !inFog;
        }
      }

      // 2. Torch & campfire flames + occasional rising embers
      buildingEmitAccum += dt;
      const emitStep = buildingEmitAccum >= 0.22;
      if (emitStep) buildingEmitAccum = 0;

      for (const f of flameMeshes) {
        const vis = fowQuery ? fowQuery(f.x, f.z).visible : 1.0;
        const flicker =
          0.88 +
          0.12 * Math.sin(elapsed * 13.0 + f.phase) +
          0.07 * Math.cos(elapsed * 21.3 + f.phase * 2.1);
        const visScale = f.isCampfire
          ? (0.8 + 0.4 * fireActivity) * flicker
          : (0.45 + 0.72 * fireActivity) * flicker;
        const baseXZ = f.isCampfire ? 2.1 : 1.05;
        const baseY = f.isCampfire ? 1.9 : 1.1;
        f.outer.scale.set(baseXZ * visScale, baseY * visScale * 1.12, baseXZ * visScale);
        f.inner.scale.set(baseXZ * 0.85 * visScale, baseY * 0.85 * visScale, baseXZ * 0.85 * visScale);
        const showFlame = vis > 0.35 && (f.isCampfire || nightFactor > 0.04);
        f.outer.visible = showFlame;
        f.inner.visible = showFlame;

        if (emitStep && showFlame && Math.random() < (f.isCampfire ? 0.55 : 0.22)) {
          spawnEmber(f.x, f.y + 0.4, f.z, f.isCampfire ? 0.9 : 0.35, f.isCampfire ? 2.8 : 2.1);
        }
      }

      for (const tl of torchLights) {
        const vis = fowQuery ? fowQuery(tl.x, tl.z).visible : 1.0;
        const flicker =
          0.88 +
          0.12 * Math.sin(elapsed * 11.5 + tl.phase) +
          0.06 * Math.sin(elapsed * 19.7 + tl.phase * 1.7);
        const lightStrength = Math.max(0, (nightFactor - 0.08) / 0.92);
        tl.light.intensity = tl.baseIntensity * Math.pow(lightStrength, 0.95) * flicker * vis;
      }

      // 3. Stylized billowing chimney smoke
      for (let i = 0; i < smokeMeta.length; i++) {
        const m = smokeMeta[i];
        if (fowQuery && fowQuery(m.origin.x, m.origin.z).visible < 0.35) {
          hideInstance(chimneySmokeInst, i);
          continue;
        }
        const life = (elapsed * m.speed + m.phase) % 1;
        const rise = life * 7.2;
        const swirlX = Math.sin(elapsed * 1.3 + i * 0.9) * 0.42 * life + m.driftX * life;
        const swirlZ = Math.cos(elapsed * 1.0 + i * 1.1) * 0.30 * life + m.driftZ * life;
        const fadeOut = life > 0.74 ? (1 - life) / 0.26 : 1.0;
        const sc = Math.max(0.01, (0.42 + life * 1.35) * fadeOut);
        dummy.position.set(m.origin.x + swirlX, m.origin.y + rise, m.origin.z + swirlZ);
        dummy.rotation.set(life * 1.4, elapsed * m.rotSpeed + i, life * 0.9);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        chimneySmokeInst.setMatrixAt(i, dummy.matrix);
      }
      chimneySmokeInst.instanceMatrix.needsUpdate = true;
      chimneySmokeMat.opacity = 0.40 * (1 - nightFactor * 0.40);
      chimneySmokeMat.color.setRGB(
        0.86 - nightFactor * 0.42,
        0.89 - nightFactor * 0.40,
        0.92 - nightFactor * 0.32
      );

      // 4. Burning & smoking damaged buildings + smoldering ruins
      let fireIdx = 0;
      if (buildings) {
        for (let bi = 0; bi < buildings.length; bi++) {
          const b = buildings[bi];
          const vis = fowQuery ? fowQuery(b.x, b.z).visible : 1.0;
          if (vis < 0.35 || b.hidden) continue;

          if (b.destroyed) {
            if (!b.ruinMesh) continue;
            const age = (ruinSmolderAge.get(b.id) ?? 0) + dt;
            ruinSmolderAge.set(b.id, age);
            if (age < 26 && emitStep && Math.random() < 0.55) {
              spawnDarkSmoke(b.x, b.y + 1.1, b.z, 1.85, 2.2);
              if (age < 14 && Math.random() < 0.5) spawnEmber(b.x, b.y + 1.0, b.z, b.radius * 0.7, 3.0);
            }
            continue;
          }

          const hpFrac = b.hp / b.maxHp;
          if (hpFrac >= 0.72) continue;

          const baseH = b.isKeep ? 5.2 : b.isTower ? 5.6 : 3.2;
          const fireCount = hpFrac < 0.48 ? (b.isKeep ? 4 : hpFrac < 0.25 ? 3 : 2) : 0;

          if (emitStep) {
            const smokeChance = hpFrac < 0.48 ? 0.85 : 0.45;
            if (Math.random() < smokeChance) {
              const ang = Math.random() * Math.PI * 2;
              const r = b.radius * 0.38;
              spawnDarkSmoke(
                b.x + Math.cos(ang) * r,
                b.y + baseH * (0.72 + Math.random() * 0.25),
                b.z + Math.sin(ang) * r,
                hpFrac < 0.48 ? 1.7 : 1.2,
                hpFrac < 0.48 ? 3.1 : 2.3
              );
            }
            if (hpFrac < 0.48 && Math.random() < 0.75) {
              spawnEmber(b.x, b.y + baseH * 0.85, b.z, b.radius * 0.75, 3.8);
            }
          }

          for (let fi = 0; fi < fireCount && fireIdx < FIRE_POOL; fi++) {
            const seed = b.id * 3.7 + fi * 2.15;
            const ang = seed;
            const rad = b.radius * (b.isKeep ? 0.42 : 0.32);
            const fx = b.x + Math.cos(ang) * rad;
            const fz = b.z + Math.sin(ang) * rad;
            const fy = b.y + baseH * (0.55 + (fi % 2) * 0.28);
            const intensity = hpFrac < 0.25 ? 1.38 : 1.05;
            const flick = 0.88 + 0.16 * Math.sin(elapsed * 14.0 + seed * 4.0);
            const scXZ = (1.65 + (b.isKeep ? 0.75 : 0)) * intensity * flick;
            const scY = (2.15 + (b.isKeep ? 0.95 : 0)) * intensity * flick;

            dummy.position.set(fx, fy + scY * 0.25, fz);
            dummy.rotation.set(0, seed + elapsed * 0.4, 0);
            dummy.scale.set(scXZ, scY, scXZ);
            dummy.updateMatrix();
            buildingFireOuterInst.setMatrixAt(fireIdx, dummy.matrix);

            dummy.position.set(fx, fy + scY * 0.16, fz);
            dummy.scale.set(scXZ * 0.76, scY * 0.78, scXZ * 0.76);
            dummy.updateMatrix();
            buildingFireInnerInst.setMatrixAt(fireIdx, dummy.matrix);
            fireIdx++;
          }
        }
      }
      for (let i = fireIdx; i < FIRE_POOL; i++) {
        hideInstance(buildingFireOuterInst, i);
        hideInstance(buildingFireInnerInst, i);
      }
      buildingFireOuterInst.instanceMatrix.needsUpdate = true;
      buildingFireInnerInst.instanceMatrix.needsUpdate = true;

      // Update dark smoke puffs
      let darkDirty = false;
      for (let i = 0; i < DARK_SMOKE_POOL; i++) {
        const p = darkSmokePuffs[i];
        if (!p.active) continue;
        darkDirty = true;
        p.life -= dt;
        if (p.life <= 0) {
          p.active = false;
          hideInstance(darkSmokeInst, i);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        const t = 1 - p.life / p.maxLife;
        const fade = t > 0.7 ? (1 - t) / 0.3 : 1.0;
        const sc = Math.max(0.01, (0.45 + t * p.maxScale) * fade);
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(t * 1.8, p.rotY + t * 1.2, t * 0.7);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        darkSmokeInst.setMatrixAt(i, dummy.matrix);
      }
      if (darkDirty) darkSmokeInst.instanceMatrix.needsUpdate = true;

      // Update rising embers
      let emberDirty = false;
      for (let i = 0; i < EMBER_POOL; i++) {
        const e = embers[i];
        if (!e.active) continue;
        emberDirty = true;
        e.life -= dt;
        if (e.life <= 0) {
          e.active = false;
          hideInstance(emberInst, i);
          continue;
        }
        e.x += (e.vx + Math.sin(elapsed * 6.0 + e.phase) * 0.85) * dt;
        e.y += e.vy * dt;
        e.z += (e.vz + Math.cos(elapsed * 5.2 + e.phase) * 0.85) * dt;
        const frac = e.life / e.maxLife;
        const sc = Math.max(0.01, e.scale * frac);
        dummy.position.set(e.x, e.y, e.z);
        dummy.rotation.set(elapsed * 4 + e.phase, elapsed * 5, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        emberInst.setMatrixAt(i, dummy.matrix);
      }
      if (emberDirty) emberInst.instanceMatrix.needsUpdate = true;

      // 5. Update dust & leaf bursts
      updateBurstPool(dustParticles, dustInst, dt);
      updateBurstPool(leafParticles, leafInst, dt);

      // 6. Animate drifting valley pollen / warm night fireflies
      const moteScaleBase = 0.55 + nightFactor * 0.65;
      for (let i = 0; i < moteCount; i++) {
        const m = moteMeta[i];
        const t = elapsed * m.speed + m.phase;
        const mx = m.bx + Math.sin(t * 0.7) * 2.2;
        const mz = m.bz + Math.cos(t * 0.65) * 2.2;
        if (fowQuery && fowQuery(mx, mz).visible < 0.35) {
          hideInstance(moteInst, i);
          continue;
        }
        const my = m.by + Math.sin(t * 1.35) * 0.75;
        const blink = 0.55 + 0.45 * Math.sin(t * 3.1 + m.phase);
        dummy.position.set(mx, my, mz);
        dummy.rotation.set(t, t * 0.7, 0);
        dummy.scale.setScalar(Math.max(0.01, moteScaleBase * blink));
        dummy.updateMatrix();
        moteInst.setMatrixAt(i, dummy.matrix);
      }
      moteInst.instanceMatrix.needsUpdate = true;
      moteMat.opacity = 0.24 + nightFactor * 0.62;
    },
  };
}
