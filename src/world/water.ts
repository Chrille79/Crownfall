import * as THREE from 'three/webgpu';
import {
  Fn,
  clamp,
  cos,
  float,
  materialColor,
  mix,
  positionWorld,
  select,
  sin,
  smoothstep,
  uv,
  vec3,
  vec4,
} from 'three/tsl';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import { createCloudShadowNode } from './tslShaders';
import {
  HEX_SCALE_XZ,
  HEX_SCALE_Y,
  LEVEL_TO_METERS,
  VALLEY_Y,
} from './mapData';
import type { SharedWorldUniforms } from './terrain';
import type { WorldMapData } from './worldMap';

export const KAYKIT_WATER_ASSETS: string[] = [
  'tiles/base/hex_water.gltf',
  'tiles/base/hex_grass_bottom.gltf',
  // Official KayKit river tiles ("flod" — water carved cleanly into grass!)
  'tiles/rivers/hex_river_A.gltf',
  'tiles/rivers/hex_river_A_curvy.gltf',
  'tiles/rivers/hex_river_crossing_A.gltf',
  'tiles/rivers/hex_river_B.gltf',
  'tiles/rivers/hex_river_C.gltf',
  'tiles/rivers/hex_river_D.gltf',
  'tiles/rivers/hex_river_E.gltf',
  'tiles/rivers/hex_river_F.gltf',
  'tiles/rivers/hex_river_G.gltf',
  'tiles/rivers/hex_river_H.gltf',
  'tiles/rivers/hex_river_I.gltf',
  'tiles/rivers/hex_river_J.gltf',
  'tiles/rivers/hex_river_K.gltf',
  'tiles/rivers/hex_river_L.gltf',
  // Official KayKit coast tiles ("mot vatten" — grass -> sand beach -> open water!)
  'tiles/coast/hex_coast_A.gltf',
  'tiles/coast/hex_coast_B.gltf',
  'tiles/coast/hex_coast_C.gltf',
  'tiles/coast/hex_coast_D.gltf',
  'tiles/coast/hex_coast_E.gltf',
  // Official KayKit road tiles (flat roads, curves, forks, dead-ends & sloped ramps!)
  'tiles/roads/hex_road_A.gltf',
  'tiles/roads/hex_road_A_sloped_low.gltf',
  'tiles/roads/hex_road_A_sloped_high.gltf',
  'tiles/roads/hex_road_B.gltf',
  'tiles/roads/hex_road_C.gltf',
  'tiles/roads/hex_road_D.gltf',
  'tiles/roads/hex_road_E.gltf',
  'tiles/roads/hex_road_F.gltf',
  'tiles/roads/hex_road_G.gltf',
  'tiles/roads/hex_road_H.gltf',
  'tiles/roads/hex_road_I.gltf',
  'tiles/roads/hex_road_J.gltf',
  'tiles/roads/hex_road_K.gltf',
  'tiles/roads/hex_road_L.gltf',
  'tiles/roads/hex_road_M.gltf',
];

export interface WaterSystem {
  group: THREE.Group;
  setPaletteMode: (mode: 'custom' | 'kaykit') => void;
  updateLighting: (params: {
    sunDir: THREE.Vector3;
    sunColor: THREE.Color;
    skyTop: THREE.Color;
    skyHorizon: THREE.Color;
    fogColor: THREE.Color;
    fogDensity: number;
    nightFactor: number;
  }) => void;
  update: (dt: number, elapsed: number) => void;
}

const RIVER_TILE_SIGNATURES: { asset: string; mask: number }[] = [
  { asset: 'tiles/rivers/hex_river_A_curvy.gltf', mask: 0b100100 },
  { asset: 'tiles/rivers/hex_river_B.gltf', mask: 0b010100 },
  { asset: 'tiles/rivers/hex_river_C.gltf', mask: 0b001100 },
  { asset: 'tiles/rivers/hex_river_D.gltf', mask: 0b010101 },
  { asset: 'tiles/rivers/hex_river_E.gltf', mask: 0b110100 },
  { asset: 'tiles/rivers/hex_river_F.gltf', mask: 0b100101 },
  { asset: 'tiles/rivers/hex_river_G.gltf', mask: 0b001110 },
  { asset: 'tiles/rivers/hex_river_H.gltf', mask: 0b101110 },
  { asset: 'tiles/rivers/hex_river_I.gltf', mask: 0b011011 },
  { asset: 'tiles/rivers/hex_river_J.gltf', mask: 0b100111 },
  { asset: 'tiles/rivers/hex_river_K.gltf', mask: 0b011111 },
  { asset: 'tiles/rivers/hex_river_L.gltf', mask: 0b111111 },
];

const COAST_TILE_SIGNATURES: { asset: string; mask: number }[] = [
  { asset: 'tiles/coast/hex_coast_A.gltf', mask: 0b000001 },
  { asset: 'tiles/coast/hex_coast_B.gltf', mask: 0b000011 },
  { asset: 'tiles/coast/hex_coast_C.gltf', mask: 0b100011 },
  { asset: 'tiles/coast/hex_coast_D.gltf', mask: 0b110011 },
];

// Measured 6-edge road port bitmasks from KayKit's official hex_road_A..M .gltf binaries!
const ROAD_TILE_SIGNATURES: { asset: string; mask: number }[] = [
  { asset: 'tiles/roads/hex_road_M.gltf', mask: 0b000100 }, // 1-port terminus (edge 2)
  { asset: 'tiles/roads/hex_road_A.gltf', mask: 0b100100 }, // Straight (edges 2,5)
  { asset: 'tiles/roads/hex_road_B.gltf', mask: 0b010100 }, // Gentle 120° curve (edges 2,4)
  { asset: 'tiles/roads/hex_road_C.gltf', mask: 0b001100 }, // Sharp 60° curve (edges 2,3)
  { asset: 'tiles/roads/hex_road_D.gltf', mask: 0b010101 }, // Y-junction (edges 0,2,4)
  { asset: 'tiles/roads/hex_road_E.gltf', mask: 0b110100 }, // T-fork (edges 2,4,5)
  { asset: 'tiles/roads/hex_road_F.gltf', mask: 0b100101 }, // Mirrored T-fork (edges 0,2,5)
  { asset: 'tiles/roads/hex_road_G.gltf', mask: 0b001110 }, // 3-way (edges 1,2,3)
  { asset: 'tiles/roads/hex_road_H.gltf', mask: 0b101110 }, // 4-way
  { asset: 'tiles/roads/hex_road_I.gltf', mask: 0b011011 }, // 4-way
  { asset: 'tiles/roads/hex_road_J.gltf', mask: 0b100111 }, // 4-way
  { asset: 'tiles/roads/hex_road_K.gltf', mask: 0b011111 }, // 5-way
  { asset: 'tiles/roads/hex_road_L.gltf', mask: 0b111111 }, // 6-way
];

function rotateMask6(mask: number, k: number): number {
  const s = ((k % 6) + 6) % 6;
  return ((mask << s) | (mask >> (6 - s))) & 0b111111;
}

function popcount6(m: number): number {
  let c = 0;
  for (let i = 0; i < 6; i++) if ((m >> i) & 1) c++;
  return c;
}

function matchTile(
  targetMask: number,
  table: { asset: string; mask: number }[]
): { asset: string; rotY: number } {
  for (const entry of table) {
    for (let k = 0; k < 6; k++) {
      if (rotateMask6(entry.mask, k) === targetMask) {
        return { asset: entry.asset, rotY: -k * (Math.PI / 3) };
      }
    }
  }

  let best = { asset: table[0].asset, rotY: 0, score: -999 };
  for (const entry of table) {
    for (let k = 0; k < 6; k++) {
      const rm = rotateMask6(entry.mask, k);
      const matched = popcount6(rm & targetMask);
      const extra = popcount6(rm & ~targetMask);
      const missing = popcount6(~rm & targetMask);
      const score = matched * 4 - extra * 2 - missing * 3;
      if (score > best.score) {
        best = { asset: entry.asset, rotY: -k * (Math.PI / 3), score };
      }
    }
  }
  return { asset: best.asset, rotY: best.rotY };
}

function createEmeraldMatchedAtlas(sourceTex: THREE.Texture): THREE.CanvasTexture | null {
  const img = sourceTex.image as HTMLImageElement | HTMLCanvasElement | undefined;
  if (!img || !img.width || !img.height) return null;

  const w = img.width;
  const h = img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);

  // Remap KayKit's tile grass swatch (col 0, row 2) to our exact darker emerald green (#479938)!
  const cellW = w / 8;
  const cellH = h / 4;
  const x0 = 0;
  const y0 = cellH * 2;

  const grad = ctx.createLinearGradient(0, y0, 0, y0 + cellH);
  grad.addColorStop(0.0, '#479938');
  grad.addColorStop(0.42, '#479938');
  grad.addColorStop(0.62, '#3c872f');
  grad.addColorStop(1.0, '#2c6822');
  ctx.fillStyle = grad;
  ctx.fillRect(x0, y0, cellW, cellH);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = sourceTex.flipY;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Lift outer grass rim bevel vertices (y ≈ -0.05 on outer hex edge) flush to y = 0.00 so flat KayKit
// river, coast & road tiles blend seamlessly into our borderless Egen Hex emerald grass!
function createSeamlessGrassRimGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = src.clone();
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const uv = geom.attributes.uv as THREE.BufferAttribute | undefined;
  if (!pos || !uv) return geom;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const u = uv.getX(i);
    const v = uv.getY(i);
    const isGrassUV = u < 0.125 && v > 0.48 && v < 0.76;
    const r = Math.hypot(x, z);
    if (isGrassUV && y > -0.075 && y < -0.01 && r > 0.94) {
      pos.setY(i, 0.0);
    }
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

export function buildWaterSystem(
  bank: AssetBank,
  sharedUniforms: SharedWorldUniforms,
  map: WorldMapData
): WaterSystem {
  const group = new THREE.Group();
  group.name = 'KayKitOfficialRiverCoastAndRoadSystem';

  const sampleWater = bank.getGeometryAndMaterial('tiles/base/hex_water.gltf');
  if (!sampleWater) {
    return {
      group,
      setPaletteMode() {},
      updateLighting() {},
      update() {},
    };
  }

  const applyWaterShimmer = (mat: THREE.MeshStandardMaterial) => {
    const nodeMat = mat as unknown as THREE.MeshStandardNodeMaterial;
    const isWaterMask = Fn(() => {
      const texUv = uv();
      const inU = texUv.x.lessThan(0.25);
      const inV = texUv.y.greaterThan(0.24).and(texUv.y.lessThan(0.51));
      return select(inU.and(inV), float(1.0), float(0.0));
    })();

    const cloudFactor = createCloudShadowNode(sharedUniforms);
    nodeMat.colorNode = Fn(() => {
      const base = materialColor.rgb.mul(cloudFactor);
      const t = sharedUniforms.uTime;
      const wp = positionWorld.xz;
      const w1 = sin(wp.x.mul(0.85).add(t.mul(1.85)).add(wp.y.mul(0.45)));
      const w2 = cos(wp.y.mul(0.95).sub(t.mul(1.45)).add(wp.x.mul(0.35)));
      const crest = smoothstep(0.55, 0.96, w1.mul(0.55).add(w2.mul(0.45)).mul(0.5).add(0.5));
      const shimmerCol = mix(base.mul(0.95), base.mul(1.22).add(vec3(0.04, 0.08, 0.11)), crest.mul(0.42));
      const nightDim = clamp(float(1.0).sub(sharedUniforms.uNightFactor.mul(0.22)), 0.72, 1.0);
      const animatedWater = shimmerCol.mul(nightDim);
      return vec4(mix(base, animatedWater, isWaterMask), materialColor.a);
    })();

    nodeMat.roughnessNode = mix(float(0.72), float(0.16), isWaterMask);
    nodeMat.metalnessNode = mix(float(0.03), float(0.12), isWaterMask);
  };

  const originalMat = enhanceStylizedMaterial(sampleWater.material, sharedUniforms, {
    roughness: 0.72,
  });
  applyWaterShimmer(originalMat);

  let emeraldMat = originalMat;
  if (sampleWater.material.map) {
    const remappedTex = createEmeraldMatchedAtlas(sampleWater.material.map);
    if (remappedTex) {
      const cloned = sampleWater.material.clone();
      cloned.map = remappedTex;
      emeraldMat = enhanceStylizedMaterial(cloned, sharedUniforms, {
        roughness: 0.72,
      });
      applyWaterShimmer(emeraldMat);
    }
  }

  const buckets = new Map<string, THREE.Matrix4[]>();
  const pushInstance = (
    asset: string,
    cx: number,
    cy: number,
    cz: number,
    rotY: number,
    scaleY = HEX_SCALE_Y
  ) => {
    let list = buckets.get(asset);
    if (!list) {
      list = [];
      buckets.set(asset, list);
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    m.compose(
      new THREE.Vector3(cx, cy, cz),
      q,
      new THREE.Vector3(HEX_SCALE_XZ * 1.006, scaleY, HEX_SCALE_XZ * 1.006)
    );
    list.push(m);
  };

  for (const cell of map.hexCells) {
    if (cell.biome === 'water') {
      pushInstance('tiles/base/hex_water.gltf', cell.cx, VALLEY_Y, cell.cz, 0, HEX_SCALE_Y);
      pushInstance(
        'tiles/base/hex_water.gltf',
        cell.cx,
        VALLEY_Y - HEX_SCALE_Y + 0.05,
        cell.cz,
        0,
        5.5
      );
    } else if (cell.biome === 'river') {
      const isBridgeHex =
        map.bridgeHex !== undefined &&
        cell.q === map.bridgeHex[0] &&
        cell.r === map.bridgeHex[1];
      if (isBridgeHex) {
        // hex_river_crossing_A: local WATER on edges 2,5 & ROAD on edges 0,3.
        // At k = 2 (rotation.y = -120°): WATER -> edges 4,1 (NE<->SW), ROAD -> edges 2,5 (W<->E)!
        pushInstance(
          'tiles/rivers/hex_river_crossing_A.gltf',
          cell.cx,
          VALLEY_Y,
          cell.cz,
          -2 * (Math.PI / 3),
          HEX_SCALE_Y
        );
      } else {
        const match = matchTile(cell.waterEdgeMask ?? 0b100100, RIVER_TILE_SIGNATURES);
        pushInstance(match.asset, cell.cx, VALLEY_Y, cell.cz, match.rotY, HEX_SCALE_Y);
      }
    } else if (cell.biome === 'coast') {
      const match = matchTile(cell.waterEdgeMask ?? 0b000001, COAST_TILE_SIGNATURES);
      pushInstance(match.asset, cell.cx, VALLEY_Y, cell.cz, match.rotY, HEX_SCALE_Y);
    } else if (cell.biome === 'road') {
      if (cell.roadSlope) {
        // Official KayKit sloped road ramp!
        // Local edge 2 is the LOW end (y = 0.00); local edge 5 is the HIGH end (+0.50 or +1.00).
        // Rotating by k = (lowEdge - 2 + 6) % 6 maps local edge 2 -> world lowEdge!
        const rise = cell.roadSlope.highLevel - cell.roadSlope.lowLevel;
        const asset =
          rise >= 0.75
            ? 'tiles/roads/hex_road_A_sloped_high.gltf'
            : 'tiles/roads/hex_road_A_sloped_low.gltf';
        const k = (cell.roadSlope.lowEdge - 2 + 6) % 6;
        const rotY = -k * (Math.PI / 3);
        const baseY = cell.roadSlope.lowLevel * LEVEL_TO_METERS;
        // scaleY = LEVEL_TO_METERS (2.0) makes +0.50 rise = +1.0 m (0.5 level) and +1.00 rise = +2.0 m (1.0 level) EXACTLY!
        pushInstance(asset, cell.cx, baseY, cell.cz, rotY, LEVEL_TO_METERS);

        // Solid foundation pillar beneath elevated sloped road down to -5.5
        const pillarTop = baseY - LEVEL_TO_METERS + 0.06;
        if (pillarTop > -5.4) {
          pushInstance(
            'tiles/base/hex_grass_bottom.gltf',
            cell.cx,
            pillarTop,
            cell.cz,
            0,
            pillarTop - -5.5 + 0.1
          );
        }
      } else {
        // Flat KayKit road tile (curves, intersections, dead-ends!)
        const match = matchTile(cell.roadEdgeMask ?? 0b100100, ROAD_TILE_SIGNATURES);
        const topY = cell.height;
        pushInstance(match.asset, cell.cx, topY, cell.cz, match.rotY, HEX_SCALE_Y);

        // Solid foundation pillar beneath elevated flat roads (Outpost & Farm plazas)
        const pillarTop = topY - HEX_SCALE_Y + 0.06;
        if (pillarTop > -5.4) {
          pushInstance(
            'tiles/base/hex_grass_bottom.gltf',
            cell.cx,
            pillarTop,
            cell.cz,
            0,
            pillarTop - -5.5 + 0.1
          );
        }
      }
    }
  }

  const instancedMeshes: {
    mesh: THREE.InstancedMesh;
    origGeom: THREE.BufferGeometry;
    seamlessGeom: THREE.BufferGeometry;
  }[] = [];

  for (const [asset, matrices] of buckets.entries()) {
    const info = bank.getGeometryAndMaterial(asset);
    if (!info || matrices.length === 0) continue;
    // Lift outer grass bevel on flat river, coast & flat road tiles so they fuse invisibly into Egen Hex!
    const isFlatSeamlessTile =
      asset.includes('hex_river_') ||
      asset.includes('hex_coast_') ||
      (asset.includes('hex_road_') && !asset.includes('_sloped_'));
    const seamlessGeom = isFlatSeamlessTile
      ? createSeamlessGrassRimGeometry(info.geometry)
      : info.geometry;

    const inst = new THREE.InstancedMesh(seamlessGeom, emeraldMat, matrices.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
    instancedMeshes.push({ mesh: inst, origGeom: info.geometry, seamlessGeom });
  }

  return {
    group,
    setPaletteMode(mode: 'custom' | 'kaykit') {
      const useKayKit = mode === 'kaykit';
      const mat = useKayKit ? originalMat : emeraldMat;
      for (const entry of instancedMeshes) {
        entry.mesh.material = mat;
        entry.mesh.geometry = useKayKit ? entry.origGeom : entry.seamlessGeom;
      }
    },
    updateLighting() {},
    update() {},
  };
}
