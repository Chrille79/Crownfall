import * as THREE from 'three';
import type { UnitWorld } from './world';

interface ImpactChip {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface HitFlash {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  baseScale: number;
}

interface SlashArc {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  baseYaw: number;
}

interface HealGlow {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  baseY: number;
}
const HEAL_GLOW_LIFE = 0.9;

export type UnitEffects = ReturnType<typeof createUnitEffects>;

/** Order pings, impact chips, hit-flashes and melee slash arcs. */
export function createUnitEffects({ group }: UnitWorld) {
  const pingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#6ee7b7'),
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const pingRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.9, 24), pingMat);
  pingRing.rotation.x = -Math.PI / 2;
  pingRing.visible = false;
  group.add(pingRing);
  let pingTimer = 0;

  const chipGeom = new THREE.BoxGeometry(0.15, 0.09, 0.22);
  const chipMats: Record<'wood' | 'stone' | 'gold' | 'fire' | 'blood' | 'spark', THREE.MeshStandardMaterial> = {
    wood: new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8a15d'), roughness: 0.85 }),
    stone: new THREE.MeshStandardMaterial({ color: new THREE.Color('#9ea7b4'), roughness: 0.8 }),
    gold: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffd046'),
      emissive: new THREE.Color('#f59e0b'),
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.4,
    }),
    fire: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ff7b29'),
      emissive: new THREE.Color('#ff5500'),
      emissiveIntensity: 0.75,
      roughness: 0.4,
    }),
    blood: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ef4444'),
      emissive: new THREE.Color('#b91c1c'),
      emissiveIntensity: 0.35,
      roughness: 0.5,
    }),
    spark: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#fff5c0'),
      emissive: new THREE.Color('#ffbe3b'),
      emissiveIntensity: 1.4,
      roughness: 0.2,
    }),
  };

  const chips: ImpactChip[] = [];
  for (let i = 0; i < 84; i++) {
    const m = new THREE.Mesh(chipGeom, chipMats.wood);
    m.visible = false;
    m.castShadow = true;
    group.add(m);
    chips.push({
      mesh: m,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3(),
      life: 0,
      maxLife: 0.55,
    });
  }
  let chipCursor = 0;
  const spawnImpactChips = (
    kind: 'wood' | 'stone' | 'gold' | 'fire' | 'blood' | 'spark',
    originX: number,
    originY: number,
    originZ: number,
    burstCount = 5,
    spreadScale = 1.0
  ) => {
    const mat = chipMats[kind];
    for (let k = 0; k < burstCount; k++) {
      const c = chips[chipCursor];
      chipCursor = (chipCursor + 1) % chips.length;
      c.mesh.material = mat;
      c.mesh.visible = true;
      c.mesh.position.set(
        originX + (Math.random() - 0.5) * 0.45 * spreadScale,
        originY + 1.15 + (Math.random() - 0.5) * 0.4 * spreadScale,
        originZ + (Math.random() - 0.5) * 0.45 * spreadScale
      );
      const ang = Math.random() * Math.PI * 2;
      const spd = (1.8 + Math.random() * 2.8) * spreadScale;
      c.vel.set(Math.cos(ang) * spd, (2.7 + Math.random() * 2.6) * spreadScale, Math.sin(ang) * spd);
      c.rotVel.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      c.maxLife = kind === 'spark' ? 0.26 + Math.random() * 0.18 : 0.48 + Math.random() * 0.34;
      c.life = c.maxLife;
      c.mesh.scale.setScalar((0.85 + Math.random() * 0.65) * Math.min(1.8, spreadScale));
    }
  };

  // Pooled additive Hit-Flashes (crisp 0.14s burst on struck units & buildings!)
  const flashGeom = new THREE.OctahedronGeometry(0.62, 1);
  const hitFlashes: HitFlash[] = [];
  for (let i = 0; i < 20; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#fff1c4'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(flashGeom, mat);
    mesh.visible = false;
    mesh.renderOrder = 9;
    group.add(mesh);
    hitFlashes.push({ mesh, mat, life: 0, maxLife: 0.15, baseScale: 1 });
  }
  let flashCursor = 0;
  const spawnHitFlash = (x: number, y: number, z: number, color = '#fff0c2', scale = 1.0) => {
    const f = hitFlashes[flashCursor];
    flashCursor = (flashCursor + 1) % hitFlashes.length;
    f.mat.color.set(color);
    f.mat.opacity = 0.88;
    f.mesh.position.set(x, y, z);
    f.mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    f.mesh.visible = true;
    f.baseScale = scale;
    f.maxLife = 0.14;
    f.life = f.maxLife;
  };

  // Pooled Melee Slash Arcs (crisp glowing sword-swing crescent for knights!)
  const slashGeom = new THREE.RingGeometry(0.75, 1.48, 12, 1, -0.85, 1.7);
  slashGeom.rotateX(-Math.PI / 2);
  slashGeom.rotateY(Math.PI / 2);
  const slashArcs: SlashArc[] = [];
  for (let i = 0; i < 12; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#fff4d2'),
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(slashGeom, mat);
    mesh.visible = false;
    mesh.renderOrder = 9;
    group.add(mesh);
    slashArcs.push({ mesh, mat, life: 0, maxLife: 0.16, baseYaw: 0 });
  }
  let slashCursor = 0;
  const spawnSlashArc = (x: number, y: number, z: number, yaw: number, color = '#fff2cc') => {
    const s = slashArcs[slashCursor];
    slashCursor = (slashCursor + 1) % slashArcs.length;
    s.mat.color.set(color);
    s.mat.opacity = 0.82;
    s.mesh.position.set(x, y + 1.35, z);
    s.baseYaw = yaw;
    s.mesh.rotation.set(0, yaw - 0.4, 0.14);
    s.mesh.scale.setScalar(0.85);
    s.mesh.visible = true;
    s.maxLife = 0.16;
    s.life = s.maxLife;
  };

  // Pooled green crosses that rise from whoever is being healed
  const crossShape = new THREE.Shape(
    [[-1, -3], [1, -3], [1, -1], [3, -1], [3, 1], [1, 1], [1, 3], [-1, 3], [-1, 1], [-3, 1], [-3, -1], [-1, -1]].map(
      ([x, y]) => new THREE.Vector2(x * 0.1, y * 0.1)
    )
  );
  const crossGeom = new THREE.ExtrudeGeometry(crossShape, { depth: 0.12, bevelEnabled: false }).translate(0, 0, -0.06);
  const healGlows: HealGlow[] = [];
  for (let i = 0; i < 24; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#6dff9c'),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(crossGeom, mat);
    mesh.visible = false;
    mesh.renderOrder = 9;
    group.add(mesh);
    healGlows.push({ mesh, mat, life: 0, baseY: 0 });
  }
  let healCursor = 0;
  const spawnHealGlow = (x: number, y: number, z: number) => {
    for (let k = 0; k < 2; k++) {
      const g = healGlows[healCursor];
      healCursor = (healCursor + 1) % healGlows.length;
      const ang = Math.random() * Math.PI * 2;
      g.baseY = y + 1.5 + k * 0.7;
      g.mesh.position.set(x + Math.cos(ang) * 0.7, g.baseY, z + Math.sin(ang) * 0.7);
      g.mesh.rotation.y = ang;
      g.life = HEAL_GLOW_LIFE;
      g.mesh.visible = true;
    }
  };

  const showPing = (color: string, x: number, y: number, z: number) => {
    pingMat.color.set(color);
    pingRing.position.set(x, y, z);
    pingTimer = 0.65;
  };

  const update = (dt: number) => {
    if (pingTimer > 0) {
      pingTimer = Math.max(0, pingTimer - dt);
      const t = 1 - pingTimer / 0.65;
      pingRing.visible = true;
      pingRing.scale.setScalar(0.55 + t * 2.1);
      pingMat.opacity = (1 - t) * 0.9;
    } else {
      pingRing.visible = false;
    }

    for (let i = 0; i < chips.length; i++) {
      const c = chips[i];
      if (c.life <= 0) continue;
      c.life -= dt;
      if (c.life <= 0) {
        c.mesh.visible = false;
        continue;
      }
      c.vel.y -= 11.5 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.rotVel.x * dt;
      c.mesh.rotation.y += c.rotVel.y * dt;
      c.mesh.rotation.z += c.rotVel.z * dt;
      c.mesh.scale.setScalar(Math.max(0.01, (c.life / c.maxLife) * 0.95));
    }

    for (let i = 0; i < hitFlashes.length; i++) {
      const f = hitFlashes[i];
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) {
        f.mesh.visible = false;
        continue;
      }
      const t = 1 - f.life / f.maxLife;
      f.mesh.scale.setScalar(f.baseScale * (0.55 + t * 1.15));
      f.mat.opacity = (1 - t) * (1 - t) * 0.88;
    }

    for (const g of healGlows) {
      if (g.life <= 0) continue;
      g.life -= dt;
      const t = Math.min(1, 1 - g.life / HEAL_GLOW_LIFE);
      g.mesh.visible = t < 1;
      g.mesh.position.y = g.baseY + t * 1.6;
      g.mesh.rotation.y += dt * 2.5;
      g.mat.opacity = Math.min(1, (1 - t) * 1.8);
    }

    for (let i = 0; i < slashArcs.length; i++) {
      const s = slashArcs[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.mesh.visible = false;
        continue;
      }
      const t = 1 - s.life / s.maxLife;
      s.mesh.rotation.y = s.baseYaw - 0.55 + t * 1.15;
      s.mesh.scale.setScalar(0.85 + t * 0.55);
      s.mat.opacity = (1 - t) * 0.82;
    }
  };

  return { spawnImpactChips, spawnHitFlash, spawnSlashArc, spawnHealGlow, showPing, update };
}
