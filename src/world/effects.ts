import * as THREE from 'three';
import { enhanceStylizedMaterial } from './assets';
import { WATER_Y, createRng } from './mapData';
import type { TorchAnchor } from './propsAndBuildings';
import type { SharedWorldUniforms } from './terrain';
import type { WorldMapData } from './worldMap';

export interface EffectsSystem {
  group: THREE.Group;
  update: (
    dt: number,
    elapsed: number,
    nightFactor: number,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number }
  ) => void;
}

function createSoftParticleTexture(innerColor: string, midColor: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, innerColor);
  grad.addColorStop(0.45, midColor);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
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

  // ==========================================================================
  // 1. TORCH BRAZIERS, CAMPFIRE & DYNAMIC NIGHT LIGHTS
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
  const flameMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffaa33'),
    toneMapped: false,
  });
  const flameCoreMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#fff1b8'),
    toneMapped: false,
  });

  const postGeom = new THREE.CylinderGeometry(0.11, 0.15, 1.85, 6);
  const bowlGeom = new THREE.CylinderGeometry(0.32, 0.16, 0.28, 7);
  const flameOuterGeom = new THREE.ConeGeometry(0.24, 0.72, 6);
  const flameInnerGeom = new THREE.ConeGeometry(0.13, 0.45, 5);
  const logGeom = new THREE.CylinderGeometry(0.14, 0.16, 1.35, 6);

  const flameMeshes: {
    outer: THREE.Mesh;
    inner: THREE.Mesh;
    phase: number;
    isCampfire: boolean;
    x: number;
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
      // Crossed campfire logs + stone ring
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

    const outer = new THREE.Mesh(flameOuterGeom, flameMat);
    outer.position.y = flameY + 0.28;
    const inner = new THREE.Mesh(flameInnerGeom, flameCoreMat);
    inner.position.y = flameY + 0.18;
    if (anchor.isCampfire) {
      outer.scale.set(2.1, 1.85, 2.1);
      inner.scale.set(1.9, 1.65, 1.9);
    }
    holder.add(outer, inner);

    const phase = rng() * Math.PI * 2;
    flameMeshes.push({
      outer,
      inner,
      phase,
      isCampfire: Boolean(anchor.isCampfire),
      x: anchor.pos.x,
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
  // 2. CHIMNEY & CAMPFIRE RISING SMOKE PUFFS
  // ==========================================================================
  const puffsPerChimney = 12;
  const totalPuffs = chimneyPositions.length * puffsPerChimney;
  const smokePositions = new Float32Array(totalPuffs * 3);
  const smokeMeta: {
    origin: THREE.Vector3;
    phase: number;
    speed: number;
    driftX: number;
    driftZ: number;
  }[] = [];

  for (const origin of chimneyPositions) {
    for (let j = 0; j < puffsPerChimney; j++) {
      smokeMeta.push({
        origin,
        phase: j / puffsPerChimney + rng() * 0.08,
        speed: 0.20 + rng() * 0.09,
        driftX: 1.4 + rng() * 0.8,
        driftZ: 0.8 + rng() * 0.6,
      });
    }
  }

  const smokeGeom = new THREE.BufferGeometry();
  smokeGeom.setAttribute('position', new THREE.BufferAttribute(smokePositions, 3));
  const smokeTex = createSoftParticleTexture('rgba(235, 238, 244, 0.72)', 'rgba(185, 195, 208, 0.25)');
  const smokeMat = new THREE.PointsMaterial({
    map: smokeTex,
    size: 2.35,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
    color: new THREE.Color('#dce2eb'),
  });
  const smokePoints = new THREE.Points(smokeGeom, smokeMat);
  smokePoints.renderOrder = 6;
  group.add(smokePoints);

  // ==========================================================================
  // 3. VALLEY AMBIENT MOTES (Pollen in Day -> Warm Fireflies at Night)
  // ==========================================================================
  const moteCount = map.mapSize > 160 ? 150 : 90;
  const motePositions = new Float32Array(moteCount * 3);
  const moteMeta: { bx: number; by: number; bz: number; phase: number; speed: number }[] = [];

  for (let i = 0; i < moteCount; i++) {
    const mx = (rng() - 0.5) * (map.halfMap * 1.65);
    const mz = (rng() - 0.5) * (map.halfMap * 1.65);
    const groundY = Math.max(WATER_Y + 0.4, map.getTerrainHeight(mx, mz));
    const my = groundY + 1.0 + rng() * 5.0;
    motePositions[i * 3] = mx;
    motePositions[i * 3 + 1] = my;
    motePositions[i * 3 + 2] = mz;
    moteMeta.push({ bx: mx, by: my, bz: mz, phase: rng() * Math.PI * 2, speed: 0.4 + rng() * 0.6 });
  }

  const moteGeom = new THREE.BufferGeometry();
  moteGeom.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
  const moteTex = createSoftParticleTexture('rgba(255, 250, 200, 1.0)', 'rgba(255, 210, 90, 0.45)');
  const moteMat = new THREE.PointsMaterial({
    map: moteTex,
    size: 0.85,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    color: new THREE.Color('#ffe58a'),
    toneMapped: false,
  });
  const motePoints = new THREE.Points(moteGeom, moteMat);
  motePoints.renderOrder = 7;
  group.add(motePoints);

  // Grab shared window material if present
  const sharedWindowMat =
    windowGlowMeshes.length > 0
      ? (windowGlowMeshes[0].material as THREE.MeshStandardMaterial)
      : null;

  return {
    group,
    update(
      _dt: number,
      elapsed: number,
      nightFactor: number,
      fowQuery?: (x: number, z: number) => { explored: number; visible: number }
    ) {
      // Smooth glow curve: dim during bright day, warm at sunset, vivid at night
      const fireActivity = Math.min(1, Math.max(0.22, Math.pow(nightFactor, 0.65)));
      const windowGlow = Math.max(0, (nightFactor - 0.18) / 0.82);

      // Update glowing windows on castles, towers, houses, tavern & outpost (masked by Fog of War!)
      if (sharedWindowMat) {
        sharedWindowMat.emissiveIntensity = windowGlow * windowGlow * 1.65;
        const hideWindows = windowGlow < 0.04;
        for (let i = 0; i < windowGlowMeshes.length; i++) {
          const w = windowGlowMeshes[i];
          const inFog = fowQuery ? fowQuery(w.position.x, w.position.z).visible < 0.35 : false;
          w.visible = !hideWindows && !inFog;
        }
      }

      // Animate torch flames & flicker PointLights (hidden when shrouded in Fog of War!)
      for (const f of flameMeshes) {
        const vis = fowQuery ? fowQuery(f.x, f.z).visible : 1.0;
        const flicker =
          0.86 +
          0.14 * Math.sin(elapsed * 13.0 + f.phase) +
          0.08 * Math.cos(elapsed * 21.3 + f.phase * 2.1);
        const visScale = f.isCampfire
          ? (0.75 + 0.45 * fireActivity) * flicker
          : (0.2 + 0.9 * fireActivity) * flicker;
        const baseXZ = f.isCampfire ? 2.1 : 1.0;
        const baseY = f.isCampfire ? 1.85 : 1.0;
        f.outer.scale.set(baseXZ * visScale, baseY * visScale * 1.12, baseXZ * visScale);
        f.inner.scale.set(baseXZ * 0.85 * visScale, baseY * 0.85 * visScale, baseXZ * 0.85 * visScale);
        f.outer.visible = vis > 0.35 && (f.isCampfire || nightFactor > 0.08);
        f.inner.visible = f.outer.visible;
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

      // Animate curling chimney smoke (hidden inside unexplored / fogged enemy areas!)
      const sPos = smokeGeom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < totalPuffs; i++) {
        const m = smokeMeta[i];
        if (fowQuery && fowQuery(m.origin.x, m.origin.z).visible < 0.35) {
          sPos.setXYZ(i, m.origin.x, -999, m.origin.z);
          continue;
        }
        const life = (elapsed * m.speed + m.phase) % 1;
        const rise = life * 6.8;
        const swirlX = Math.sin(elapsed * 1.2 + i * 0.9) * 0.35 * life + m.driftX * life;
        const swirlZ = Math.cos(elapsed * 0.9 + i * 1.1) * 0.25 * life + m.driftZ * life;
        sPos.setXYZ(i, m.origin.x + swirlX, m.origin.y + rise, m.origin.z + swirlZ);
      }
      sPos.needsUpdate = true;
      smokeMat.opacity = 0.42 * (1 - nightFactor * 0.45);
      smokeMat.color.setRGB(
        0.86 - nightFactor * 0.42,
        0.89 - nightFactor * 0.40,
        0.92 - nightFactor * 0.32
      );

      // Animate drifting valley pollen / night fireflies (hidden outside active Fog of War!)
      const mPos = moteGeom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < moteCount; i++) {
        const m = moteMeta[i];
        const t = elapsed * m.speed + m.phase;
        const mx = m.bx + Math.sin(t * 0.7) * 2.2;
        const mz = m.bz + Math.cos(t * 0.65) * 2.2;
        if (fowQuery && fowQuery(mx, mz).visible < 0.35) {
          mPos.setXYZ(i, mx, -999, mz);
          continue;
        }
        mPos.setXYZ(i, mx, m.by + Math.sin(t * 1.35) * 0.75, mz);
      }
      mPos.needsUpdate = true;
      moteMat.opacity = 0.25 + nightFactor * 0.65;
      moteMat.size = 0.62 + nightFactor * 0.48;
    },
  };
}
