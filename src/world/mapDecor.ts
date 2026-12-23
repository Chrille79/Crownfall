import * as THREE from 'three/webgpu';
import { materialColor, vec4 } from 'three/tsl';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import { HEX_R, HexBiome, HexCell, WATER_Y, createRng, hexToWorld, noise2D } from './mapData';
import type { MapFile } from './mapFile';
import type { BuildBlocker } from './propsAndBuildings';
import type { SharedWorldUniforms } from './terrain';
import { applyCrownfallMaterialNodes, createCloudShadowNode, createMeadowVariationNode } from './tslShaders';
import type { WorldMapData } from './worldMap';

// Decoration that isn't in the map file: it grows by itself from the ground types, the same way
// every time for the same map. Every hex has its own random numbers, so changing one part of a map
// leaves the rest as it was.

export interface TreeInstance {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  leanX: number;
  leanZ: number;
  color: THREE.Color;
}

export function buildTrees(
  bank: AssetBank,
  sharedUniforms: SharedWorldUniforms,
  kind: 'oak' | 'pine',
  list: TreeInstance[],
  targetGroup: THREE.Group
): THREE.InstancedMesh | null {
  const asset = bank.getGeometryAndMaterial(
    kind === 'oak' ? 'decoration/nature/tree_single_A.gltf' : 'decoration/nature/tree_single_B.gltf'
  );
  if (!asset || list.length === 0) return null;
  const windMat = enhanceStylizedMaterial(asset.material, sharedUniforms, {
    windSway: true,
    windAmp: kind === 'oak' ? 0.068 : 0.055,
    roughness: 0.78,
  });
  const inst = new THREE.InstancedMesh(asset.geometry, windMat, list.length);
  inst.castShadow = true;
  inst.receiveShadow = true;
  const dummy = new THREE.Object3D();
  list.forEach((t, i) => {
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(t.leanX, t.rotY, t.leanZ);
    dummy.scale.set(t.sx, t.sy, t.sz);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    inst.setColorAt(i, t.color);
  });
  inst.name = `${targetGroup.name}_${kind}`;
  targetGroup.add(inst);
  return inst;
}

interface DecorInstance {
  x: number;
  y: number;
  z: number;
  scaleXZ: number;
  scaleY: number;
  rotY: number;
  color?: THREE.Color;
}

function addInstances(
  group: THREE.Group,
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  list: DecorInstance[],
  { castShadow = false, frustumCulled = false } = {}
): void {
  if (list.length === 0) return;
  const inst = new THREE.InstancedMesh(geometry, material, list.length);
  inst.name = name;
  inst.castShadow = castShadow;
  inst.receiveShadow = true;
  inst.frustumCulled = frustumCulled;
  const dummy = new THREE.Object3D();
  list.forEach((d, i) => {
    dummy.position.set(d.x, d.y, d.z);
    dummy.rotation.set(0, d.rotY, 0);
    dummy.scale.set(d.scaleXZ, d.scaleY, d.scaleXZ);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    if (d.color) inst.setColorAt(i, d.color);
  });
  group.add(inst);
}

// Helper: Soft, low, root-blended stylized grass tuft (blends seamlessly into ground without dark dots!)
const createStylizedGrassTuftGeom = () => {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  // Root matches exact emerald ground (#469837) so tufts never read as dark speckles from RTS height!
  const rootCol = new THREE.Color('#469837');
  const tipCol = new THREE.Color('#74c947');
  let v = 0;

  const blades = [
    { ang: 0.0, w: 0.22, h: 0.48, lean: 0.16, ox: 0.0, oz: 0.0 },
    { ang: Math.PI / 3 + 0.14, w: 0.20, h: 0.40, lean: 0.17, ox: 0.12, oz: -0.08 },
    { ang: (2 * Math.PI) / 3 - 0.10, w: 0.21, h: 0.44, lean: 0.15, ox: -0.10, oz: 0.09 },
  ];
  for (const b of blades) {
    const c = Math.cos(b.ang);
    const s = Math.sin(b.ang);
    positions.push(b.ox - b.w * c, 0.0, b.oz - b.w * s);
    positions.push(b.ox + b.w * c, 0.0, b.oz + b.w * s);
    positions.push(b.ox + b.lean * s, b.h, b.oz - b.lean * c);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    colors.push(
      rootCol.r, rootCol.g, rootCol.b,
      rootCol.r, rootCol.g, rootCol.b,
      tipCol.r, tipCol.g, tipCol.b
    );
    indices.push(v, v + 1, v + 2);
    v += 3;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
};

// Helper: dainty low-poly meadow wildflower cluster (small subtle accents, never confetti!)
const createWildflowerClusterGeom = () => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let v = 0;

  const heads = [
    { ox: 0.0, oy: 0.34, oz: 0.0, r: 0.13 },
    { ox: 0.18, oy: 0.28, oz: 0.12, r: 0.105 },
    { ox: -0.15, oy: 0.30, oz: -0.11, r: 0.11 },
  ];
  for (const h of heads) {
    const r = h.r;
    positions.push(
      h.ox, h.oy + r * 0.42, h.oz,
      h.ox - r, h.oy, h.oz,
      h.ox, h.oy, h.oz + r,
      h.ox + r, h.oy, h.oz,
      h.ox, h.oy, h.oz - r
    );
    for (let k = 0; k < 5; k++) normals.push(0, 1, 0);
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3, v, v + 3, v + 4, v, v + 4, v + 1);
    v += 5;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setIndex(indices);
  return geom;
};

const GRASS_NEAR: Partial<Record<HexBiome, number>> = {
  water: 13.0,
  earth_hill: 7.0,
  stone_grass_peak: 7.0,
};
const GRASS_NEAR_TREE = 5.0;

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / (vx * vx + vz * vz)));
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

export function addMapDecor(
  bank: AssetBank,
  map: WorldMapData,
  file: MapFile,
  sharedUniforms: SharedWorldUniforms,
  clearings: BuildBlocker[],
  group: THREE.Group,
  mountainPinesGroup: THREE.Group
): void {
  /** `layer` keeps the different kinds of decoration on a hex independent of each other. */
  const rngFor = (cell: HexCell, layer: number) =>
    createRng(file.seed + cell.q * 73856093 + cell.r * 19349663 + layer * 83492791);
  const isClear = (x: number, z: number, pad: number) =>
    clearings.every((c) => Math.hypot(x - c.x, z - c.z) >= c.r + pad);

  const roadSegments = file.roads.flatMap((road) =>
    road.slice(1).map((to, i) => [hexToWorld(...road[i]), hexToWorld(...to)] as const)
  );
  const isNearRoad = (x: number, z: number, dist: number) =>
    roadSegments.some(([a, b]) => distToSegment(x, z, a.x, a.z, b.x, b.z) < dist);

  // Pines on grassy mountain tops
  const mountainPines: TreeInstance[] = [];
  for (const cell of map.hexCells) {
    if (cell.biome !== 'stone_grass_peak') continue;
    const rng = rngFor(cell, 0);
    if (rng() > 0.72) continue;
    const count = rng() > 0.55 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      const ang = rng() * Math.PI * 2;
      const rad = count === 1 ? rng() * 0.5 : 0.85;
      const size = 2.7 + rng() * 1.4;
      mountainPines.push({
        x: cell.cx + Math.cos(ang + k * Math.PI) * rad,
        y: cell.height - 0.1,
        z: cell.cz + Math.sin(ang + k * Math.PI) * rad,
        sx: size,
        sy: size * (0.95 + rng() * 0.2),
        sz: size,
        rotY: rng() * Math.PI * 2,
        leanX: 0,
        leanZ: 0,
        color: new THREE.Color('#ffffff').offsetHSL(0, 0, (rng() - 0.5) * 0.05),
      });
    }
  }
  buildTrees(bank, sharedUniforms, 'pine', mountainPines, mountainPinesGroup);

  // Rocks on hills and cliffs
  ['A', 'B', 'C'].forEach((variant, i) => {
    const asset = bank.getGeometryAndMaterial(`decoration/nature/rock_single_${variant}.gltf`);
    if (!asset) return;
    const rocks: DecorInstance[] = [];
    for (const cell of map.hexCells) {
      if (cell.biome !== 'earth_hill' && cell.biome !== 'stone_grass_peak') continue;
      const rng = rngFor(cell, 1 + i);
      if (rng() > 0.14 || !isClear(cell.cx, cell.cz, 0.5)) continue;
      const scale = 2.5 + rng() * 2.8;
      rocks.push({
        x: cell.cx + (rng() - 0.5) * 1.5,
        y: cell.height - 0.08,
        z: cell.cz + (rng() - 0.5) * 1.5,
        scaleXZ: scale,
        scaleY: scale,
        rotY: rng() * Math.PI * 2,
      });
    }
    addInstances(group, `rocks_${variant}`, asset.geometry, asset.material, rocks, { castShadow: true, frustumCulled: true });
  });

  // Water lilies, on average one per pond hex
  const lilyAsset = bank.getGeometryAndMaterial('decoration/nature/waterlily_A.gltf');
  const waterCells = map.hexCells.filter((c) => c.biome === 'water');
  if (lilyAsset) {
    const lilies: DecorInstance[] = [];
    for (const cell of waterCells) {
      const rng = rngFor(cell, 4);
      const count = Math.floor(rng() * 3);
      for (let k = 0; k < count; k++) {
        const scale = 2.8 + rng() * 1.5;
        lilies.push({
          x: cell.cx + (rng() - 0.5) * 2.2,
          y: WATER_Y + 0.04,
          z: cell.cz + (rng() - 0.5) * 2.2,
          scaleXZ: scale,
          scaleY: scale,
          rotY: rng() * Math.PI * 2,
        });
      }
    }
    addInstances(group, 'lilies', lilyAsset.geometry, lilyAsset.material, lilies);
  }

  // Reeds on pond shores, leaning out over the water (not along the open sea)
  ['A', 'B'].forEach((variant, i) => {
    const asset = bank.getGeometryAndMaterial(`decoration/nature/waterplant_${variant}.gltf`);
    if (!asset) return;
    const reeds: DecorInstance[] = [];
    for (const cell of map.hexCells) {
      if (cell.biome !== 'coast') continue;
      let dx = 0;
      let dz = 0;
      for (let e = 0; e < 6; e++) {
        const nb = map.getHexNeighbor(cell, e);
        if (nb?.biome !== 'water') continue;
        dx += nb.cx - cell.cx;
        dz += nb.cz - cell.cz;
      }
      const len = Math.hypot(dx, dz);
      const rng = rngFor(cell, 5 + i);
      if (len < 0.01 || rng() > 0.62) continue;
      const scale = 3.1 + rng() * 1.4;
      reeds.push({
        x: cell.cx + (dx / len) * (1.0 + rng() * 1.1) + (rng() - 0.5) * 0.8,
        y: WATER_Y - 0.04,
        z: cell.cz + (dz / len) * (1.0 + rng() * 1.1) + (rng() - 0.5) * 0.8,
        scaleXZ: scale,
        scaleY: scale,
        rotY: rng() * Math.PI * 2,
      });
    }
    const reedMat = enhanceStylizedMaterial(asset.material, sharedUniforms, {
      windSway: true,
      windAmp: 0.08,
      roughness: 0.76,
    });
    addInstances(group, `reeds_${variant}`, asset.geometry, reedMat, reeds);
  });

  // Grass and flowers: dense near forests, cliffs and ponds, sparse out on the open meadow
  const landmarks: { x: number; z: number; r: number }[] = [
    ...[...file.trees.oak, ...file.trees.pine].map(([x, z]) => ({ x, z, r: GRASS_NEAR_TREE })),
    ...map.hexCells.flatMap((c) => {
      const r = GRASS_NEAR[c.biome];
      return r ? [{ x: c.cx, z: c.cz, r }] : [];
    }),
  ];
  const flowerPalette = [
    new THREE.Color('#f2d66b'), // Soft golden buttercup
    new THREE.Color('#f2d66b'), // Weighted toward warm yellow
    new THREE.Color('#f7f2df'), // Creamy daisy white
    new THREE.Color('#f7f2df'),
    new THREE.Color('#a8c9eb'), // Subtle rare meadow bluebell
  ];
  const grass: DecorInstance[] = [];
  const flowers: DecorInstance[] = [];
  for (const cell of map.hexCells) {
    if (cell.biome !== 'grass' && cell.biome !== 'earth_hill') continue;
    if (!isClear(cell.cx, cell.cz, 0.2)) continue;
    const patchNoise = noise2D(cell.cx * 0.065 + 1.3, cell.cz * 0.065 + 4.9);
    if (patchNoise < 0.42) continue;
    const nearEdge = landmarks.some((l) => Math.hypot(cell.cx - l.x, cell.cz - l.z) < l.r);
    if (!nearEdge && patchNoise < 0.68) continue;

    // Tufts stand 2-3 together as one clump
    const rng = rngFor(cell, 7);
    const clumpAng = rng() * Math.PI * 2;
    const clumpRad = rng() * (HEX_R * 0.45);
    const bx = cell.cx + Math.cos(clumpAng) * clumpRad;
    const bz = cell.cz + Math.sin(clumpAng) * clumpRad;
    if (isNearRoad(bx, bz, 3.4) || !isClear(bx, bz, 0.2)) continue;

    const tufts = nearEdge && patchNoise > 0.6 ? 3 : 2;
    for (let k = 0; k < tufts; k++) {
      const a = rng() * Math.PI * 2;
      const r = 0.25 + rng() * 0.55;
      const x = bx + Math.cos(a) * r;
      const z = bz + Math.sin(a) * r;
      if (isNearRoad(x, z, 3.2)) continue;
      grass.push({
        x,
        y: cell.height,
        z,
        scaleXZ: 0.9 + rng() * 0.45,
        scaleY: 0.85 + rng() * 0.45,
        rotY: rng() * Math.PI * 2,
        color: new THREE.Color('#ffffff').offsetHSL((rng() - 0.5) * 0.02, 0, (rng() - 0.5) * 0.05),
      });
    }
    if (nearEdge && patchNoise > 0.62 && rng() < 0.3) {
      const scale = 0.85 + rng() * 0.35;
      flowers.push({
        x: bx + (rng() - 0.5) * 0.45,
        y: cell.height,
        z: bz + (rng() - 0.5) * 0.45,
        scaleXZ: scale,
        scaleY: scale,
        rotY: rng() * Math.PI * 2,
        color: flowerPalette[Math.floor(rng() * flowerPalette.length)],
      });
    }
  }

  const grassMat = new THREE.MeshStandardNodeMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyCrownfallMaterialNodes(grassMat, sharedUniforms, { windSway: true, windAmp: 0.14 });
  grassMat.colorNode = vec4(
    materialColor.rgb.mul(createMeadowVariationNode()).mul(createCloudShadowNode(sharedUniforms)),
    materialColor.a
  );
  addInstances(group, 'grass', createStylizedGrassTuftGeom(), grassMat, grass);

  const flowerMat = new THREE.MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: 0.62,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyCrownfallMaterialNodes(flowerMat, sharedUniforms, { windSway: true, windAmp: 0.11 });
  addInstances(group, 'flowers', createWildflowerClusterGeom(), flowerMat, flowers);
}
