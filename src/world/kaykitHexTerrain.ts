import * as THREE from 'three';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import {
  BRIDGE_POS,
  CITADEL_TOWERS,
  FARM_CENTER,
  FARM_RADIUS,
  HEX_R,
  OUTPOST_CENTER,
  OUTPOST_RADIUS,
  WATERFALL_TOP,
  createRng,
  signedDistToPolygon,
} from './mapData';
import type { SharedWorldUniforms } from './tslShaders';
import type { WorldMapData } from './worldMap';

export const KAYKIT_TERRAIN_ASSETS: string[] = [
  'tiles/base/hex_grass.gltf',
  'tiles/base/hex_grass_bottom.gltf',
  'tiles/base/hex_water.gltf',
  'decoration/nature/hills_A.gltf',
  'decoration/nature/hills_B.gltf',
  'decoration/nature/hills_C.gltf',
  'decoration/nature/mountain_A.gltf',
  'decoration/nature/mountain_A_grass.gltf',
  'decoration/nature/mountain_B_grass_trees.gltf',
  'decoration/nature/mountain_C_grass_trees.gltf',
];

// Official KayKit hex tile unit radius: X ∈ [-1, 1], Z ∈ [-1.1547, +1.1547]
const KAYKIT_UNIT_HEX_R = 2 / Math.sqrt(3);
const HEX_SCALE_XZ = HEX_R / KAYKIT_UNIT_HEX_R; // ~2.2517 -> pixel-perfect snap onto HEX_CELLS!
const HEX_SCALE_Y = 2.25;

export function buildKayKitHexTerrain(
  bank: AssetBank,
  sharedUniforms: SharedWorldUniforms,
  map: WorldMapData
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'KayKitOfficialHexTerrainGroup';

  const grassAsset = bank.getGeometryAndMaterial('tiles/base/hex_grass.gltf');
  const bottomAsset = bank.getGeometryAndMaterial('tiles/base/hex_grass_bottom.gltf');
  const waterAsset = bank.getGeometryAndMaterial('tiles/base/hex_water.gltf');

  if (!grassAsset || !bottomAsset || !waterAsset) {
    console.warn('Missing KayKit base hex assets');
    return group;
  }

  const grassMat = enhanceStylizedMaterial(grassAsset.material, sharedUniforms, { roughness: 0.68 });
  const bottomMat = bottomAsset.material;
  const waterMat = waterAsset.material;

  interface HexInstance {
    matrix: THREE.Matrix4;
    color?: THREE.Color;
  }

  const grassTops: HexInstance[] = [];
  const bottomPillars: HexInstance[] = [];
  const waterTiles: HexInstance[] = [];

  const dummy = new THREE.Object3D();
  const rng = createRng(55123);

  // Subtle neutral tint colors so Citadel flagstones & sandy shores read cleanly while preserving pure KayKit lime grass!
  const pureWhite = new THREE.Color('#ffffff');
  const citadelStoneTint = new THREE.Color('#b8c2ce');
  const sandShoreTint = new THREE.Color('#ffe0a8');

  const mountainAssets = [
    'decoration/nature/mountain_B_grass_trees.gltf',
    'decoration/nature/mountain_C_grass_trees.gltf',
    'decoration/nature/mountain_A_grass.gltf',
    'decoration/nature/mountain_A.gltf',
  ];
  const hillAssets = [
    'decoration/nature/hills_A.gltf',
    'decoration/nature/hills_B.gltf',
    'decoration/nature/hills_C.gltf',
  ];

  // Track placed large KayKit mountain clusters so they don't stack awkwardly
  const placedMountains: [number, number][] = [];

  for (const cell of map.hexCells) {
    // River, coast, road & open water tiles are rendered by our unified KayKit auto-tiler in water.ts!
    if (
      cell.biome === 'water' ||
      cell.biome === 'river' ||
      cell.biome === 'coast' ||
      cell.biome === 'road'
    ) {
      continue;
    }

    // 2. Mountain peak hexes -> base hex_grass pillar + official KayKit mountain_*_grass_trees.gltf on top!
    if (cell.biome === 'stone_peak' || cell.biome === 'stone_grass_peak') {
      const baseH = Math.min(cell.height, 9.2);
      // Base hex tile
      dummy.position.set(cell.cx, baseH, cell.cz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(HEX_SCALE_XZ, HEX_SCALE_Y, HEX_SCALE_XZ);
      dummy.updateMatrix();
      grassTops.push({ matrix: dummy.matrix.clone(), color: pureWhite });

      // Pillar column underneath down to -5.5
      const colBottom = baseH - HEX_SCALE_Y;
      if (colBottom > -5.4) {
        const fillH = colBottom - -5.5;
        dummy.position.set(cell.cx, colBottom + 0.05, cell.cz);
        dummy.scale.set(HEX_SCALE_XZ, fillH + 0.1, HEX_SCALE_XZ);
        dummy.updateMatrix();
        bottomPillars.push({ matrix: dummy.matrix.clone() });
      }

      // Place official KayKit mountain block on hex center (avoiding waterfall lip on Demo)
      const nearWaterfall =
        map.id === 'demo_valley' &&
        Math.hypot(cell.cx - WATERFALL_TOP.x, cell.cz - WATERFALL_TOP.z) < 5.0;
      let crowded = false;
      for (const [mx, mz] of placedMountains) {
        if (Math.hypot(cell.cx - mx, cell.cz - mz) < HEX_R * 1.45) {
          crowded = true;
          break;
        }
      }
      if (!nearWaterfall && !crowded) {
        placedMountains.push([cell.cx, cell.cz]);
        const mAsset =
          cell.biome === 'stone_peak'
            ? mountainAssets[Math.floor(rng() * 2)] // mountain_B/C_grass_trees
            : mountainAssets[2 + Math.floor(rng() * 2)]; // mountain_A_grass / mountain_A
        const mObj = bank.clone(mAsset);
        const mScale = HEX_SCALE_XZ * (1.18 + (cell.height > 14 ? 0.45 : 0.15));
        mObj.position.set(cell.cx, baseH - 0.15, cell.cz);
        mObj.scale.set(mScale, mScale * (0.95 + rng() * 0.35), mScale);
        mObj.rotation.y = (Math.floor(rng() * 6) * Math.PI) / 3;
        group.add(mObj);
      }
      continue;
    }

    // 3. Standard Grass, Ramp Steps, Earth Hills, Sand Banks, Citadel Courtyard & Cliff Rim hexes
    dummy.position.set(cell.cx, cell.height, cell.cz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(HEX_SCALE_XZ, HEX_SCALE_Y, HEX_SCALE_XZ);
    dummy.updateMatrix();

    const tint =
      cell.biome === 'citadel' || cell.biome === 'stone_cliff'
        ? citadelStoneTint
        : pureWhite;

    grassTops.push({ matrix: dummy.matrix.clone(), color: tint });

    // Stack official KayKit hex_grass_bottom.gltf pillars beneath elevated terraces
    const colBottom = cell.height - HEX_SCALE_Y;
    if (colBottom > -5.4) {
      const fillH = colBottom - -5.5;
      dummy.position.set(cell.cx, colBottom + 0.05, cell.cz);
      dummy.scale.set(HEX_SCALE_XZ, fillH + 0.1, HEX_SCALE_XZ);
      dummy.updateMatrix();
      bottomPillars.push({ matrix: dummy.matrix.clone() });
    }

    // Add charming official KayKit hills_A/B/C accents on open raised earth_hill hexes (away from outpost/farm/citadel)
    const outsideLandmarks =
      map.id !== 'demo_valley' ||
      (signedDistToPolygon(cell.cx, cell.cz, CITADEL_TOWERS) > 4.0 &&
        Math.hypot(cell.cx - OUTPOST_CENTER.x, cell.cz - OUTPOST_CENTER.z) > OUTPOST_RADIUS + 2.0 &&
        Math.hypot(cell.cx - FARM_CENTER.x, cell.cz - FARM_CENTER.z) > FARM_RADIUS + 2.0 &&
        Math.hypot(cell.cx - BRIDGE_POS.x, cell.cz - BRIDGE_POS.z) > 8.0);

    if (cell.biome === 'earth_hill' && outsideLandmarks && rng() < 0.28) {
      const hObj = bank.clone(hillAssets[Math.floor(rng() * hillAssets.length)]);
      hObj.position.set(cell.cx, cell.height - 0.05, cell.cz);
      hObj.scale.setScalar(HEX_SCALE_XZ * 0.92);
      hObj.rotation.y = (Math.floor(rng() * 6) * Math.PI) / 3;
      group.add(hObj);
    }
  }

  // Build InstancedMeshes for blazing-fast 120 FPS rendering
  const grassInst = new THREE.InstancedMesh(grassAsset.geometry, grassMat, grassTops.length);
  grassInst.castShadow = true;
  grassInst.receiveShadow = true;
  for (let i = 0; i < grassTops.length; i++) {
    grassInst.setMatrixAt(i, grassTops[i].matrix);
    grassInst.setColorAt(i, grassTops[i].color ?? pureWhite);
  }
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  group.add(grassInst);

  if (bottomPillars.length > 0) {
    const botInst = new THREE.InstancedMesh(bottomAsset.geometry, bottomMat, bottomPillars.length);
    botInst.castShadow = true;
    botInst.receiveShadow = true;
    for (let i = 0; i < bottomPillars.length; i++) {
      botInst.setMatrixAt(i, bottomPillars[i].matrix);
    }
    botInst.instanceMatrix.needsUpdate = true;
    group.add(botInst);
  }

  if (waterTiles.length > 0) {
    const watInst = new THREE.InstancedMesh(waterAsset.geometry, waterMat, waterTiles.length);
    watInst.receiveShadow = true;
    for (let i = 0; i < waterTiles.length; i++) {
      watInst.setMatrixAt(i, waterTiles[i].matrix);
    }
    watInst.instanceMatrix.needsUpdate = true;
    group.add(watInst);
  }

  return group;
}
