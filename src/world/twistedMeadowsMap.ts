import * as THREE from 'three/webgpu';
import { materialColor, vec4 } from 'three/tsl';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import {
  applyCrownfallMaterialNodes,
  createCloudShadowNode,
  createMeadowVariationNode,
} from './tslShaders';
import {
  HEX_NEIGHBOR_DIRS,
  HEX_R,
  HEX_SCALE_XZ,
  HexBiome,
  HexCell,
  LEVEL_TO_METERS,
  VALLEY_Y,
  WATER_Y,
  createRng,
  hexToWorld,
  noise2D,
} from './mapData';
import type { AnimatedPart, BuildBlocker, TorchAnchor, TreeTarget, WorldPropsResult } from './propsAndBuildings';
import type { SharedWorldUniforms } from './terrain';
import { createEconomyNodesManager } from './economyNodes';
import { createEnemyBuildingsManager } from './enemyBuildings';
import { createInteractiveTreeManager } from './treeManager';
import {
  StaticCollider,
  WorldMapData,
  computeBuildingColliderRadius,
  createHexGridQueries,
} from './worldMap';

// ============================================================================
// TWISTED MEADOWS (220×220 m Classic Warcraft III 1v1 Skirmish Map)
// ============================================================================
// 180° rotationally symmetric 1v1 layout:
// - SW Main Base (Player - Blue Alliance) on high plateau (level 2.0) with 2 ramps
// - NE Main Base (Enemy - Red Empire) mirrored 180° on high plateau (level 2.0)
// - NW & SE Natural Expansion plateaus (level 1.5) with Golden Neutral Mines
// - Wide open center meadow crossroads framed by 4 tactical wooded cliff ridges
// - 2 scenic outer flank ponds & complete KayKit 3D road network + sloped ramps
// ============================================================================

export const TM_MAP_SIZE = 220;
export const TM_HALF_MAP = TM_MAP_SIZE / 2;

export const TM_BLUE_BASE = { x: -72, z: 68 };
export const TM_RED_BASE = { x: 72, z: -68 };
export const TM_NW_EXP = { x: -70, z: -66 };
export const TM_SE_EXP = { x: 70, z: 66 };

export const TM_BLUE_MINE = { x: -88, z: 54 };
export const TM_RED_MINE = { x: 88, z: -54 };
export const TM_NW_MINE = { x: -85, z: -76 };
export const TM_SE_MINE = { x: 85, z: 76 };

// 4 compact impassable cliff obstacles (level 2.0) framing the center so armies must flank around them!
const TM_CENTER_RIDGES: { x: number; z: number; rx: number; rz: number; peakLevel: number }[] = [
  { x: -33, z: -26, rx: 11.5, rz: 9.5, peakLevel: 2.0 },
  { x: 33, z: 26, rx: 11.5, rz: 9.5, peakLevel: 2.0 },
  { x: -27, z: 33, rx: 10.0, rz: 9.0, peakLevel: 2.0 },
  { x: 27, z: -33, rx: 10.0, rz: 9.0, peakLevel: 2.0 },
];

// 2 outer flank ponds (mirrored W & E) for lush KayKit water & sandy shoreline contrast
const TM_PONDS: { x: number; z: number; radius: number }[] = [
  { x: -88, z: 2, radius: 13.0 },
  { x: 88, z: -2, radius: 13.0 },
];

// Clean 100% flat KayKit road routes winding cleanly AROUND the 4 cliff obstacles (180° symmetric!)
const TM_ROAD_ROUTES: [number, number][][] = [
  // SW Blue Base -> South Meadow -> SE Expansion
  [
    [-64, 68],
    [-32, 68],
    [0, 68],
    [36, 68],
    [62, 66],
  ],
  // NE Red Base -> North Meadow -> NW Expansion (180° mirror)
  [
    [64, -68],
    [32, -68],
    [0, -68],
    [-36, -68],
    [-62, -66],
  ],
  // SW Blue Base -> West Meadow (east of West Pond) -> NW Expansion
  [
    [-70, 56],
    [-62, 30],
    [-60, 0],
    [-62, -30],
    [-68, -56],
  ],
  // NE Red Base -> East Meadow (west of East Pond) -> SE Expansion (180° mirror)
  [
    [70, -56],
    [62, -30],
    [60, 0],
    [62, 30],
    [68, 56],
  ],
  // Main Diagonal: SW Base -> Open Gap between Ridges -> Center Crossroads -> NE Base
  [
    [-58, 60],
    [-46, 46],
    [-42, 16],
    [-16, 8],
    [0, 0],
    [16, -8],
    [42, -16],
    [46, -46],
    [58, -60],
  ],
  // Cross Diagonal: NW Expansion -> Open Gap between Ridges -> Center Crossroads -> SE Expansion
  [
    [-56, -58],
    [-44, -44],
    [-14, -40],
    [-6, -16],
    [0, 0],
    [6, 16],
    [14, 40],
    [44, 44],
    [56, 58],
  ],
];

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / lenSq));
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

function isOnAnyRoad(x: number, z: number, threshold = 2.8): boolean {
  for (const route of TM_ROAD_ROUTES) {
    for (let i = 0; i < route.length - 1; i++) {
      if (distToSegment(x, z, route[i][0], route[i][1], route[i + 1][0], route[i + 1][1]) < threshold) {
        return true;
      }
    }
  }
  return false;
}

function buildTwistedMeadowsHexCells(): HexCell[] {
  const cells: HexCell[] = [];
  const map = new Map<string, HexCell>();

  // Step 1: Populate organic 180°-symmetric island hex footprint surrounded by open ocean!
  const islandRadius = TM_HALF_MAP - 1.5;
  for (let r = -32; r <= 32; r++) {
    for (let q = -42; q <= 42; q++) {
      const { x: cx, z: cz } = hexToWorld(q, r);
      if (Math.abs(cx) > TM_HALF_MAP - 2.0 || Math.abs(cz) > TM_HALF_MAP - 2.0) continue;

      // Use 180°-symmetric noise so both halves of the island are 100% fair & mirrored!
      const sx = cx >= 0 ? cx : -cx;
      const sz = cx >= 0 ? cz : -cz;
      const symNoise = noise2D(sx * 0.045 + 3.1, sz * 0.045 + 7.4);

      // Rounded superellipse island contour with organic symmetric coves & headlands
      const nx = cx / islandRadius;
      const nz = cz / islandRadius;
      const superDist = Math.pow(Math.pow(Math.abs(nx), 4) + Math.pow(Math.abs(nz), 4), 0.25);
      const coastJitter = (symNoise - 0.5) * 0.055;
      if (superDist + coastJitter > 1.0) continue;

      let level = 1.0;
      let biome: HexBiome = 'grass';

      // 1. Mostly FLAT Warcraft III Battlefield (level = 1.0 across all 4 bases, expansions & open meadows!)
      // Compact stone Keep plinth directly under Blue & Red Keeps
      const dBlueKeep = Math.hypot(cx - (TM_BLUE_BASE.x - 4), cz - (TM_BLUE_BASE.z + 4));
      const dRedKeep = Math.hypot(cx - (TM_RED_BASE.x + 4), cz - (TM_RED_BASE.z - 4));
      if (dBlueKeep < 6.8 || dRedKeep < 6.8) {
        biome = 'citadel';
      }

      // 2. Dramatic Headland Sea Cliffs framing the 4 outer corners behind the Gold Mines
      const dBlue = Math.hypot(cx - TM_BLUE_BASE.x, cz - TM_BLUE_BASE.z);
      const dRed = Math.hypot(cx - TM_RED_BASE.x, cz - TM_RED_BASE.z);
      const dNW = Math.hypot(cx - TM_NW_EXP.x, cz - TM_NW_EXP.z);
      const dSE = Math.hypot(cx - TM_SE_EXP.x, cz - TM_SE_EXP.z);
      const cornerSum = Math.abs(cx) + Math.abs(cz);
      if (
        superDist > 0.90 &&
        cornerSum > 142 &&
        dBlue > 27 &&
        dRed > 27 &&
        dNW > 22 &&
        dSE > 22
      ) {
        if (superDist > 0.935 || symNoise > 0.54) {
          level = 2.0;
          biome = symNoise > 0.60 ? 'stone_grass_peak' : 'stone_cliff';
        }
      }

      // 3. 4 Compact Impassable Cliff Barriers (level = 2.0, sheer 1-level step -> forces flanking around!)
      for (const ridge of TM_CENTER_RIDGES) {
        const dx = (cx - ridge.x) / ridge.rx;
        const dz = (cz - ridge.z) / ridge.rz;
        const rd = Math.hypot(dx, dz);
        if (rd < 1.0) {
          level = 2.0;
          biome = rd < 0.62 ? 'stone_grass_peak' : 'earth_hill';
        }
      }

      // 4. 2 Mirrored Flank Ponds on flat ground (official KayKit water + coast tiles!)
      for (const pond of TM_PONDS) {
        const dp = Math.hypot(cx - pond.x, cz - pond.z);
        if (dp < pond.radius - 4.2) {
          level = 1.0;
          biome = 'water';
        } else if (dp < pond.radius) {
          level = 1.0;
          biome = 'coast';
        }
      }

      const cell: HexCell = {
        q,
        r,
        cx,
        cz,
        level,
        height: level * LEVEL_TO_METERS,
        biome,
      };
      cells.push(cell);
      map.set(`${q},${r}`, cell);
    }
  }

  const getNeighbor = (cell: HexCell, e: number) => {
    const [dq, dr] = HEX_NEIGHBOR_DIRS[e];
    return map.get(`${cell.q + dq},${cell.r + dr}`);
  };

  // Step 2: Trim isolated 1-hex ocean nubs & auto-tile sandy KayKit beaches around BOTH the island perimeter AND flank ponds!
  for (let i = cells.length - 1; i >= 0; i--) {
    const cell = cells[i];
    let presentNbs = 0;
    for (let e = 0; e < 6; e++) {
      if (getNeighbor(cell, e)) presentNbs++;
    }
    if (presentNbs <= 2) {
      map.delete(`${cell.q},${cell.r}`);
      cells.splice(i, 1);
    }
  }

  // Turn flat outer-perimeter grass hexes bordering the open ocean into sandy KayKit coast tiles!
  for (const cell of cells) {
    if (cell.biome === 'grass' && cell.level <= 1.05) {
      let oceanMask = 0;
      let oceanCount = 0;
      for (let e = 0; e < 6; e++) {
        const nb = getNeighbor(cell, e);
        if (!nb || nb.biome === 'water') {
          oceanMask |= 1 << e;
          oceanCount++;
        }
      }
      if (oceanCount >= 1 && oceanCount <= 4) {
        cell.biome = 'coast';
        cell.waterEdgeMask = oceanMask;
      } else if (oceanCount >= 5) {
        cell.biome = 'water';
      }
    }
  }

  for (const cell of cells) {
    if (cell.biome === 'coast') {
      let mask = 0;
      let count = 0;
      for (let e = 0; e < 6; e++) {
        const nb = getNeighbor(cell, e);
        if (!nb || nb.biome === 'water') {
          mask |= 1 << e;
          count++;
        }
      }
      if (count === 0) {
        cell.biome = 'grass';
      } else if (count >= 5) {
        cell.biome = 'water';
      } else {
        cell.waterEdgeMask = mask;
      }
    }
  }

  // Step 3: Carve the Official KayKit 3D Road Network (A* / direct hex-chain along every route!)
  const worldToKey = (wx: number, wz: number): [number, number] => {
    const qf = ((Math.sqrt(3) / 3) * wx - (1 / 3) * wz) / HEX_R;
    const rf = ((2 / 3) * wz) / HEX_R;
    const sf = -qf - rf;
    let q = Math.round(qf);
    let r = Math.round(rf);
    const s = Math.round(sf);
    const dq = Math.abs(q - qf);
    const dr = Math.abs(r - rf);
    const ds = Math.abs(s - sf);
    if (dq > dr && dq > ds) q = -r - s;
    else if (dr > ds) r = -q - s;
    return [q, r];
  };

  const roadCells = new Set<string>();
  const roadEdgeMasks = new Map<string, number>();
  const addRoadEdge = (a: HexCell, b: HexCell) => {
    for (let e = 0; e < 6; e++) {
      const nb = getNeighbor(a, e);
      if (nb === b) {
        roadEdgeMasks.set(`${a.q},${a.r}`, (roadEdgeMasks.get(`${a.q},${a.r}`) ?? 0) | (1 << e));
        roadEdgeMasks.set(`${b.q},${b.r}`, (roadEdgeMasks.get(`${b.q},${b.r}`) ?? 0) | (1 << ((e + 3) % 6)));
        return;
      }
    }
  };

  // Walk clean hex-by-hex chains between each route waypoint pair
  for (const route of TM_ROAD_ROUTES) {
    for (let i = 0; i < route.length - 1; i++) {
      const [sq, sr] = worldToKey(route[i][0], route[i][1]);
      const [eq, er] = worldToKey(route[i + 1][0], route[i + 1][1]);
      let cur = map.get(`${sq},${sr}`);
      const goal = map.get(`${eq},${er}`);
      if (!cur || !goal) continue;
      roadCells.add(`${cur.q},${cur.r}`);
      let guard = 0;
      while (cur !== goal && guard++ < 80) {
        let bestNb: HexCell | undefined;
        let bestScore = Infinity;
        for (let e = 0; e < 6; e++) {
          const nb = getNeighbor(cur, e);
          if (!nb || nb.biome === 'water' || nb.biome === 'coast' || nb.level >= 1.9) continue;
          const dist = Math.hypot(nb.cx - goal.cx, nb.cz - goal.cz);
          const score = dist;
          if (score < bestScore) {
            bestScore = score;
            bestNb = nb;
          }
        }
        if (!bestNb) break;
        addRoadEdge(cur, bestNb);
        roadCells.add(`${bestNb.q},${bestNb.r}`);
        cur = bestNb;
      }
    }
  }

  // Apply road biome & detect clean single-step sloped ramps where a road crosses a height change!
  for (const key of roadCells) {
    const cell = map.get(key);
    if (!cell || cell.biome === 'water' || cell.biome === 'coast') continue;
    cell.biome = 'road';
    cell.roadEdgeMask = roadEdgeMasks.get(key) ?? 0b100100;
  }

  // Smooth ramp transitions: wherever a road hex sits directly between a higher road hex and a lower road hex,
  // turn it into an official KayKit sloped road (`hex_road_A_sloped_low` or `_high`)!
  for (const key of roadCells) {
    const cell = map.get(key);
    if (!cell || cell.biome !== 'road') continue;
    const mask = cell.roadEdgeMask ?? 0;
    // Only apply sloped ramp on straight 2-port opposite-edge transitions
    let portCount = 0;
    const ports: number[] = [];
    for (let e = 0; e < 6; e++) {
      if (mask & (1 << e)) {
        portCount++;
        ports.push(e);
      }
    }
    if (portCount === 2 && (ports[0] + 3) % 6 === ports[1]) {
      const nbA = getNeighbor(cell, ports[0]);
      const nbB = getNeighbor(cell, ports[1]);
      if (nbA && nbB && nbA.biome === 'road' && nbB.biome === 'road') {
        const diff = nbB.level - nbA.level;
        if (Math.abs(diff) >= 0.45 && Math.abs(diff) <= 1.05) {
          const lowEdge = diff > 0 ? ports[0] : ports[1];
          const lowLevel = Math.min(nbA.level, nbB.level);
          const highLevel = Math.max(nbA.level, nbB.level);
          cell.level = (lowLevel + highLevel) * 0.5;
          cell.height = cell.level * LEVEL_TO_METERS;
          cell.roadSlope = { lowLevel, highLevel, lowEdge };
        }
      }
    }
  }

  // Ensure any sudden 1.0-level road step without an intermediate hex gets an intermediate 0.5/1.0 smooth ramp
  for (const key of roadCells) {
    const cell = map.get(key);
    if (!cell || cell.biome !== 'road' || cell.roadSlope) continue;
    const mask = cell.roadEdgeMask ?? 0;
    for (let e = 0; e < 6; e++) {
      if (!(mask & (1 << e))) continue;
      const nb = getNeighbor(cell, e);
      if (nb && nb.biome === 'road' && !nb.roadSlope && cell.level - nb.level >= 0.45) {
        // Check if opposite edge connects cleanly to same-level road
        const opp = (e + 3) % 6;
        const nbOpp = getNeighbor(cell, opp);
        if (nbOpp && nbOpp.biome === 'road' && Math.abs(nbOpp.level - cell.level) < 0.1) {
          const rise = Math.min(1.0, cell.level - nb.level);
          cell.roadSlope = {
            lowLevel: nb.level,
            highLevel: nb.level + rise,
            lowEdge: e,
          };
          cell.level = nb.level + rise * 0.5;
          cell.height = cell.level * LEVEL_TO_METERS;
          break;
        }
      }
    }
  }

  return cells;
}

let cachedTwistedMeadows: WorldMapData | null = null;

export function getTwistedMeadowsMap(): WorldMapData {
  if (cachedTwistedMeadows) return cachedTwistedMeadows;

  const hexCells = buildTwistedMeadowsHexCells();
  const { getCell, getNeighbor, getHeight, getNormal } = createHexGridQueries(hexCells, TM_MAP_SIZE);

  const blueBaseY = getHeight(TM_BLUE_BASE.x, TM_BLUE_BASE.z);

  cachedTwistedMeadows = {
    id: 'twisted_meadows',
    name: 'Twisted Meadows (1v1)',
    subtitle: 'Klassisk 1v1 Skirmish · 220×220 m',
    mapSize: TM_MAP_SIZE,
    halfMap: TM_HALF_MAP,
    hexCells,
    getHexCell: getCell,
    getHexNeighbor: getNeighbor,
    getTerrainHeight: getHeight,
    getTerrainNormal: getNormal,
    defaultCameraId: 'blue_base',
    cameraPresets: [
      {
        id: 'blue_base',
        label: 'Blå Bas (SV)',
        target: [TM_BLUE_BASE.x + 2, blueBaseY + 1.5, TM_BLUE_BASE.z - 2],
        distance: 66,
        yaw: 0.48,
        pitch: 0.74,
      },
      {
        id: 'center',
        label: 'Mitten',
        target: [0, VALLEY_Y + 1.5, 0],
        distance: 88,
        yaw: 0.35,
        pitch: 0.78,
      },
      {
        id: 'nw_exp',
        label: 'NV Expansion',
        target: [TM_NW_EXP.x + 4, 3.8, TM_NW_EXP.z + 4],
        distance: 60,
        yaw: 0.42,
        pitch: 0.70,
      },
      {
        id: 'red_base',
        label: 'Röd Bas (NO)',
        target: [TM_RED_BASE.x - 2, blueBaseY + 1.5, TM_RED_BASE.z + 2],
        distance: 66,
        yaw: 0.48,
        pitch: 0.74,
      },
    ],
    // Player starts with classic Warcraft III vision over their SW Main Base + Ramp approaches
    staticVisionSources: [
      { x: TM_BLUE_BASE.x - 4, z: TM_BLUE_BASE.z + 4, y: blueBaseY + 4, radius: 32 },
      { x: TM_BLUE_MINE.x, z: TM_BLUE_MINE.z, y: blueBaseY + 2, radius: 18 },
      { x: -51, z: 61, y: blueBaseY + 3, radius: 18 }, // East ramp watchtower
      { x: -63, z: 47, y: blueBaseY + 3, radius: 18 }, // North ramp watchtower
    ],
    // 5 Alliance Workers showcasing the complete 4-resource economy (3 Trä, 1 Sten, 1 Guld!)
    workerSpawns: [
      { x: -61, z: 81, yaw: 2.6, role: 'wood' },
      { x: -71, z: 82, yaw: -2.9, role: 'wood' },
      { x: -80, z: 78, yaw: -2.1, role: 'wood' },
      { x: -79, z: 54, yaw: -0.6, role: 'stone' },
      { x: -82, z: 62, yaw: -0.9, role: 'gold' },
    ],
    // Red Empire defenders guarding the NE Main Base + 2 expansion skirmish guards!
    enemyUnitSpawns: [
      { x: 56, z: -56, yaw: -2.3, unitType: 'knight' },
      { x: 60, z: -64, yaw: -2.5, unitType: 'archer' },
      { x: 66, z: -54, yaw: -2.1, unitType: 'knight' },
      { x: 70, z: -60, yaw: -2.4, unitType: 'archer' },
      { x: 54, z: -68, yaw: -2.2, unitType: 'knight' },
      // Expansion guards (classic Warcraft III creep guards near NW & SE golden mines!)
      { x: -73, z: -68, yaw: 0.9, unitType: 'knight' },
      { x: -66, z: -72, yaw: 0.7, unitType: 'archer' },
      { x: 73, z: 68, yaw: -2.2, unitType: 'knight' },
      { x: 66, z: 72, yaw: -2.4, unitType: 'archer' },
    ],
    // The AI player starts with the same 5 workers as the player
    enemyWorkerSpawns: [
      { x: 60, z: -76, yaw: -2.6, role: 'wood' },
      { x: 72, z: -81, yaw: 2.9, role: 'wood' },
      { x: 61, z: -71, yaw: 2.1, role: 'wood' },
      { x: 79, z: -58, yaw: 0.6, role: 'stone' },
      { x: 82, z: -62, yaw: 0.9, role: 'gold' },
    ],
    minimapLandmarks: [
      { x: TM_BLUE_BASE.x - 4, z: TM_BLUE_BASE.z + 4, color: '#38bdf8', size: 8, shape: 'square' },
      { x: TM_RED_BASE.x + 4, z: TM_RED_BASE.z - 4, color: '#f87171', size: 8, shape: 'square', requiresExplored: true },
      { x: TM_BLUE_MINE.x, z: TM_BLUE_MINE.z, color: '#facc15', size: 6, shape: 'diamond' },
      { x: TM_RED_MINE.x, z: TM_RED_MINE.z, color: '#facc15', size: 6, shape: 'diamond', requiresExplored: true },
      { x: TM_NW_MINE.x, z: TM_NW_MINE.z, color: '#facc15', size: 6, shape: 'diamond', requiresExplored: true },
      { x: TM_SE_MINE.x, z: TM_SE_MINE.z, color: '#facc15', size: 6, shape: 'diamond', requiresExplored: true },
    ],
    shadowExtent: 128,
    maxCameraDist: 145,
  };

  return cachedTwistedMeadows;
}

// ============================================================================
// BUILD ALL STRUCTURES, GOLD MINES, RUINS, TREES & ROCKS FOR TWISTED MEADOWS
// ============================================================================
export const TWISTED_MEADOWS_EXTRA_ASSETS: string[] = [
  'buildings/red/building_castle_red.gltf',
  'buildings/red/building_mine_red.gltf',
  'buildings/red/building_tower_B_red.gltf',
  'buildings/red/building_windmill_red.gltf',
  'buildings/red/building_barracks_red.gltf',
  'buildings/red/building_lumbermill_red.gltf',
  'buildings/yellow/building_mine_yellow.gltf',
  'buildings/neutral/building_destroyed.gltf',
];

export function buildTwistedMeadowsProps(
  bank: AssetBank,
  map: WorldMapData,
  sharedUniforms: SharedWorldUniforms
): WorldPropsResult {
  const group = new THREE.Group();
  group.name = 'TwistedMeadowsPropsGroup';

  const chimneyPositions: THREE.Vector3[] = [];
  const torchAnchors: TorchAnchor[] = [];
  const windowGlowMeshes: THREE.Mesh[] = [];
  const animatedParts: AnimatedPart[] = [];
  const exclusions: { x: number; z: number; r: number }[] = [];

  const economyNodes = createEconomyNodesManager(bank);
  group.add(economyNodes.group);
  const enemyBuildings = createEnemyBuildingsManager(bank);
  group.add(enemyBuildings.group);

  const addExcl = (x: number, z: number, r: number) => exclusions.push({ x, z, r });
  const isClear = (x: number, z: number, pad = 1.0) => {
    for (const e of exclusions) {
      const dx = x - e.x;
      const dz = z - e.z;
      const rr = e.r + pad;
      if (dx * dx + dz * dz < rr * rr) return false;
    }
    return true;
  };

  const windowMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2b2016'),
    emissive: new THREE.Color('#ffaa38'),
    emissiveIntensity: 0,
    roughness: 0.3,
    toneMapped: false,
  });

  const addWindowGlow = (x: number, y: number, z: number, rotY: number, w = 0.85, h = 1.1) => {
    const pane = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.14), windowMat);
    pane.position.set(x, y, z);
    pane.rotation.y = rotY;
    pane.visible = false;
    group.add(pane);
    windowGlowMeshes.push(pane);
  };

  const buildBlockers: BuildBlocker[] = [];
  const colliders: StaticCollider[] = [];
  const placeModel = (
    assetPath: string,
    x: number,
    z: number,
    scale: number,
    rotY: number,
    exclRadius: number,
    sinkY = 0.14
  ) => {
    const obj = bank.clone(assetPath);
    const y = map.getTerrainHeight(x, z);
    obj.position.set(x, y - sinkY, z);
    obj.rotation.y = rotY;
    obj.scale.setScalar(scale);
    group.add(obj);
    if (exclRadius > 0) {
      addExcl(x, z, exclRadius);
      if (assetPath.startsWith('buildings/')) buildBlockers.push({ x, z, r: exclRadius });
    }
    const colR = computeBuildingColliderRadius(assetPath, scale);
    if (colR > 0) colliders.push({ x, z, radius: colR });
    return { obj, y };
  };

  // Keep player worker spawns & base clearing open
  for (const w of map.workerSpawns) addExcl(w.x, w.z, 4.0);
  addExcl(TM_BLUE_BASE.x + 2, TM_BLUE_BASE.z - 2, 16);
  addExcl(TM_RED_BASE.x - 2, TM_RED_BASE.z + 2, 16);
  addExcl(TM_NW_EXP.x + 2, TM_NW_EXP.z + 2, 14);
  addExcl(TM_SE_EXP.x - 2, TM_SE_EXP.z - 2, 14);
  addExcl(0, 0, 14); // Open central battle arena

  // --------------------------------------------------------------------------
  // 1. SW PLAYER MAIN BASE (BLUE ALLIANCE)
  // --------------------------------------------------------------------------
  const blueKeepYaw = Math.atan2(1, -1); // Face NE toward center
  const blueKeep = placeModel(
    'buildings/blue/building_castle_blue.gltf',
    TM_BLUE_BASE.x - 4,
    TM_BLUE_BASE.z + 4,
    4.3,
    blueKeepYaw,
    7.5
  );
  enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Slottet',
    x: TM_BLUE_BASE.x - 4,
    y: blueKeep.y,
    z: TM_BLUE_BASE.z + 4,
    radius: 5.8,
    scale: 4.3,
    maxHp: 6400,
    isKeep: true,
    bountyGold: 200,
    mesh: blueKeep.obj,
  });
  addWindowGlow(TM_BLUE_BASE.x - 1.7, blueKeep.y + 4.0, TM_BLUE_BASE.z + 1.7, blueKeepYaw, 1.1, 1.7);
  chimneyPositions.push(new THREE.Vector3(TM_BLUE_BASE.x - 6, blueKeep.y + 8.5, TM_BLUE_BASE.z + 6));

  // Blue Gold Mine tucked cleanly in the NW corner of Blue's base
  const blueMine = placeModel(
    'buildings/blue/building_mine_blue.gltf',
    TM_BLUE_MINE.x,
    TM_BLUE_MINE.z,
    3.9,
    Math.atan2(TM_BLUE_BASE.x - TM_BLUE_MINE.x, TM_BLUE_BASE.z - TM_BLUE_MINE.z),
    5.8
  );
  economyNodes.addGoldMine(
    TM_BLUE_MINE.x,
    blueMine.y,
    TM_BLUE_MINE.z,
    TM_BLUE_MINE.x + 3.4,
    TM_BLUE_MINE.z + 3.2,
    3000
  );
  const keepDropoffPos = new THREE.Vector3(TM_BLUE_BASE.x - 2.2, blueKeep.y, TM_BLUE_BASE.z - 2.0);

  // Blue Farm / Windmill snapped cleanly onto hex (-22, 19) + 3 hex-snapped Golden Grain Fields (1:1 over hex tiles!)
  const blueMillPos = hexToWorld(-22, 19);
  const blueWindmill = placeModel(
    'buildings/blue/building_windmill_blue.gltf',
    blueMillPos.x,
    blueMillPos.z,
    3.65,
    0.55,
    4.2
  );
  enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Väderkvarn',
    x: blueMillPos.x,
    y: blueWindmill.y,
    z: blueMillPos.z,
    radius: 3.5,
    scale: 3.65,
    maxHp: 625,
    bountyGold: 35,
    foodBonus: 6,
    mesh: blueWindmill.obj,
  });
  const blueFan = blueWindmill.obj.getObjectByName('building_windmill_top_fan_blue');
  if (blueFan) animatedParts.push({ mesh: blueFan, axis: 'z', speed: 1.5 });

  const blueGrainHexes: [number, number][] = [
    [-21, 19],
    [-22, 20],
    [-21, 20],
  ];
  for (let i = 0; i < blueGrainHexes.length; i++) {
    const gp = hexToWorld(blueGrainHexes[i][0], blueGrainHexes[i][1]);
    placeModel(
      'buildings/neutral/building_grain.gltf',
      gp.x,
      gp.z,
      HEX_SCALE_XZ,
      (i * Math.PI) / 3, // Exact 60° hex symmetry!
      2.6,
      0.02
    );
  }

  // Harvestable Stone Quarry (Stenbrott!) — chunky KayKit quarry boulders north of Blue Keep!
  const blueQuarryCoords: [number, number, number][] = [
    [-77, 46, 11.2],
    [-81, 43, 12.6],
    [-85, 46, 10.4],
    [-74, 43, 9.8],
    [-80, 49, 10.2],
  ];
  for (let i = 0; i < blueQuarryCoords.length; i++) {
    const [sx, sz, sc] = blueQuarryCoords[i];
    economyNodes.addStoneNode(sx, map.getTerrainHeight(sx, sz), sz, sc, i * 1.25, 140);
    addExcl(sx, sz, 2.9);
  }
  // Mirrored Red Quarry & Expansion Stone Deposits
  for (let i = 0; i < blueQuarryCoords.length; i++) {
    const [sx, sz, sc] = blueQuarryCoords[i];
    economyNodes.addStoneNode(-sx, map.getTerrainHeight(-sx, -sz), -sz, sc, i * 1.25 + Math.PI, 140);
    addExcl(-sx, -sz, 2.9);
  }
  const expStones: [number, number, number][] = [
    [-58, -76, 11.5],
    [-54, -73, 10.2],
    [58, 76, 11.5],
    [54, 73, 10.2],
  ];
  for (let i = 0; i < expStones.length; i++) {
    const [sx, sz, sc] = expStones[i];
    economyNodes.addStoneNode(sx, map.getTerrainHeight(sx, sz), sz, sc, i * 1.5, 140);
    addExcl(sx, sz, 2.9);
  }

  // Two Alliance Guard Towers overlooking Blue's East & North ramps
  const blueTowerE = placeModel('buildings/blue/building_tower_B_blue.gltf', -51, 61, 3.5, Math.PI * 0.4, 4.2);
  const blueTowerN = placeModel('buildings/blue/building_tower_B_blue.gltf', -63, 47, 3.5, -Math.PI * 0.15, 4.2);
  enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Vakttorn',
    x: -51,
    y: blueTowerE.y,
    z: 61,
    radius: 3.4,
    scale: 3.5,
    maxHp: 1000,
    isTower: true,
    bountyGold: 50,
    mesh: blueTowerE.obj,
  });
  enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Vakttorn',
    x: -63,
    y: blueTowerN.y,
    z: 47,
    radius: 3.4,
    scale: 3.5,
    maxHp: 1000,
    isTower: true,
    bountyGold: 50,
    mesh: blueTowerN.obj,
  });
  torchAnchors.push(
    { pos: new THREE.Vector3(TM_BLUE_BASE.x + 1.5, blueKeep.y + 0.1, TM_BLUE_BASE.z - 1.5), hasPointLight: true },
    { pos: new THREE.Vector3(-48.5, blueTowerE.y + 0.1, 63.0), hasPointLight: true },
    { pos: new THREE.Vector3(-66.0, blueTowerN.y + 0.1, 47.0), hasPointLight: false }
  );

  // Starter Blue Lumber Mill (Brädgård) tucked right between Blue Keep and the SW timberline!
  const blueLumberMill = placeModel('buildings/blue/building_lumbermill_blue.gltf', -66, 75, 3.65, -2.55, 4.6);
  const blueLumberMillBuilding = enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Brädgård',
    x: -66,
    y: blueLumberMill.y,
    z: 75,
    radius: 3.8,
    scale: 3.65,
    maxHp: 700,
    bountyGold: 40,
    mesh: blueLumberMill.obj,
  });
  const lumberDropoffPos = new THREE.Vector3(-66.0, blueLumberMill.y, 78.6);
  const blueFlag = placeModel('decoration/props/flag_blue.gltf', TM_BLUE_BASE.x + 3.5, TM_BLUE_BASE.z + 2.5, 4.5, 0.5, 1.2);
  const applyFlagWind = (flagObj: THREE.Object3D) => {
    flagObj.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        if ((m.material as THREE.MeshStandardMaterial)?.isMeshStandardMaterial) {
          m.material = enhanceStylizedMaterial(m.material as THREE.MeshStandardMaterial, sharedUniforms, {
            windSway: true,
            windAmp: 0.09,
            roughness: 0.68,
          });
        }
      }
    });
  };
  applyFlagWind(blueFlag.obj);
  placeModel('decoration/props/resource_lumber.gltf', -61.8, 74.2, 3.4, 0.4, 2.0);
  placeModel('decoration/props/crate_A_big.gltf', -70.5, 75.5, 3.2, 0.9, 1.6);

  // --------------------------------------------------------------------------
  // 2. NE ENEMY MAIN BASE (RED EMPIRE - 180° MIRROR!)
  // --------------------------------------------------------------------------
  const redKeepYaw = Math.atan2(-1, 1); // Face SW toward center
  const redKeep = placeModel(
    'buildings/red/building_castle_red.gltf',
    TM_RED_BASE.x + 4,
    TM_RED_BASE.z - 4,
    4.3,
    redKeepYaw,
    7.5
  );
  enemyBuildings.registerBuilding({
    name: 'Rött Slott',
    x: TM_RED_BASE.x + 4,
    y: redKeep.y,
    z: TM_RED_BASE.z - 4,
    radius: 5.8,
    scale: 4.3,
    maxHp: 6400,
    isKeep: true,
    bountyGold: 200,
    mesh: redKeep.obj,
  });
  addWindowGlow(TM_RED_BASE.x + 1.7, redKeep.y + 4.0, TM_RED_BASE.z - 1.7, redKeepYaw, 1.1, 1.7);
  chimneyPositions.push(new THREE.Vector3(TM_RED_BASE.x + 6, redKeep.y + 8.5, TM_RED_BASE.z - 6));

  const redMine = placeModel(
    'buildings/red/building_mine_red.gltf',
    TM_RED_MINE.x,
    TM_RED_MINE.z,
    3.9,
    Math.atan2(TM_RED_BASE.x - TM_RED_MINE.x, TM_RED_BASE.z - TM_RED_MINE.z),
    5.8
  );
  economyNodes.addGoldMine(
    TM_RED_MINE.x,
    redMine.y,
    TM_RED_MINE.z,
    TM_RED_MINE.x - 3.4,
    TM_RED_MINE.z - 3.2,
    3000
  );

  const redTowerW = placeModel('buildings/red/building_tower_B_red.gltf', 51, -61, 3.5, -Math.PI * 0.6, 4.2);
  enemyBuildings.registerBuilding({
    name: 'Rött Vakttorn',
    x: 51,
    y: redTowerW.y,
    z: -61,
    radius: 3.4,
    scale: 3.5,
    maxHp: 1000,
    isTower: true,
    bountyGold: 50,
    mesh: redTowerW.obj,
  });
  const redTowerS = placeModel('buildings/red/building_tower_B_red.gltf', 63, -47, 3.5, Math.PI * 0.85, 4.2);
  enemyBuildings.registerBuilding({
    name: 'Rött Vakttorn',
    x: 63,
    y: redTowerS.y,
    z: -47,
    radius: 3.4,
    scale: 3.5,
    maxHp: 1000,
    isTower: true,
    bountyGold: 50,
    mesh: redTowerS.obj,
  });
  const redLm = placeModel('buildings/red/building_lumbermill_red.gltf', 66, -75, 3.65, 0.58, 4.6);
  const redLumberMillBuilding = enemyBuildings.registerBuilding({
    name: 'Röd Brädgård',
    x: 66,
    y: redLm.y,
    z: -75,
    radius: 3.8,
    scale: 3.65,
    maxHp: 700,
    bountyGold: 40,
    mesh: redLm.obj,
  });
  const redMillPos = hexToWorld(22, -19);
  const redWindmill = placeModel(
    'buildings/red/building_windmill_red.gltf',
    redMillPos.x,
    redMillPos.z,
    3.65,
    -2.6,
    4.2
  );
  enemyBuildings.registerBuilding({
    name: 'Röd Väderkvarn',
    x: redMillPos.x,
    y: redWindmill.y,
    z: redMillPos.z,
    radius: 3.5,
    scale: 3.65,
    maxHp: 625,
    bountyGold: 35,
    foodBonus: 6,
    mesh: redWindmill.obj,
  });
  const redFan = redWindmill.obj.getObjectByName('building_windmill_top_fan_red');
  if (redFan) animatedParts.push({ mesh: redFan, axis: 'z', speed: 1.5 });
  for (let i = 0; i < blueGrainHexes.length; i++) {
    const gp = hexToWorld(-blueGrainHexes[i][0], -blueGrainHexes[i][1]);
    placeModel(
      'buildings/neutral/building_grain.gltf',
      gp.x,
      gp.z,
      HEX_SCALE_XZ,
      (i * Math.PI) / 3,
      2.6,
      0.02
    );
  }
  const redFlag = placeModel('decoration/props/flag_red.gltf', TM_RED_BASE.x - 3.5, TM_RED_BASE.z - 2.5, 4.5, -2.5, 1.2);
  applyFlagWind(redFlag.obj);
  torchAnchors.push(
    { pos: new THREE.Vector3(TM_RED_BASE.x - 1.5, redKeep.y + 0.1, TM_RED_BASE.z + 1.5), isCampfire: true, hasPointLight: true },
    { pos: new THREE.Vector3(48.5, redTowerW.y + 0.1, -63.0), hasPointLight: true },
    { pos: new THREE.Vector3(66.0, redTowerS.y + 0.1, -47.0), hasPointLight: false }
  );

  // --------------------------------------------------------------------------
  // 3. NW & SE NATURAL EXPANSION GOLDEN MINES + CENTRAL ANCIENT RUIN LANDMARK
  // --------------------------------------------------------------------------
  const nwMine = placeModel(
    'buildings/yellow/building_mine_yellow.gltf',
    TM_NW_MINE.x,
    TM_NW_MINE.z,
    4.0,
    Math.atan2(TM_NW_EXP.x - TM_NW_MINE.x, TM_NW_EXP.z - TM_NW_MINE.z),
    6.2
  );
  economyNodes.addGoldMine(TM_NW_MINE.x, nwMine.y, TM_NW_MINE.z, TM_NW_MINE.x + 3.6, TM_NW_MINE.z + 2.8, 3000);
  const seMine = placeModel(
    'buildings/yellow/building_mine_yellow.gltf',
    TM_SE_MINE.x,
    TM_SE_MINE.z,
    4.0,
    Math.atan2(TM_SE_EXP.x - TM_SE_MINE.x, TM_SE_EXP.z - TM_SE_MINE.z),
    6.2
  );
  economyNodes.addGoldMine(TM_SE_MINE.x, seMine.y, TM_SE_MINE.z, TM_SE_MINE.x - 3.6, TM_SE_MINE.z - 2.8, 3000);

  // Subtle neutral weathered ruin monument off-center so center crossroads stays wide for armies
  placeModel('buildings/neutral/building_destroyed.gltf', -9.5, -9.5, 3.2, 0.8, 4.0);
  placeModel('buildings/neutral/building_destroyed.gltf', 9.5, 9.5, 3.2, 0.8 + Math.PI, 4.0);
  torchAnchors.push(
    { pos: new THREE.Vector3(-6.2, VALLEY_Y + 0.1, -6.2), hasPointLight: false },
    { pos: new THREE.Vector3(6.2, VALLEY_Y + 0.1, 6.2), hasPointLight: false }
  );

  // --------------------------------------------------------------------------
  // 4. DENSE SYMMETRIC WARCRAFT III FOREST BELTS & RIDGE PINES (~750 instanced trees!)
  // --------------------------------------------------------------------------
  const rng = createRng(90210);
  interface TreeInst {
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

  const oakList: TreeInst[] = [];
  const pineList: TreeInst[] = [];
  const mountainPineList: TreeInst[] = [];
  const placedCoords: [number, number][] = [];
  const tmpN = new THREE.Vector3();

  // Mountain-ledge pines on stone_grass_peak hexes
  for (const cell of map.hexCells) {
    if (cell.biome !== 'stone_grass_peak') continue;
    if (rng() > 0.72) continue;
    const count = rng() > 0.55 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      const ang = rng() * Math.PI * 2;
      const rad = count === 1 ? rng() * 0.5 : 0.85;
      const tx = cell.cx + Math.cos(ang + k * Math.PI) * rad;
      const tz = cell.cz + Math.sin(ang + k * Math.PI) * rad;
      const sc = 2.7 + rng() * 1.4;
      const tint = new THREE.Color('#ffffff').offsetHSL(0, 0, (rng() - 0.5) * 0.05);
      mountainPineList.push({
        x: tx,
        y: cell.height - 0.1,
        z: tz,
        sx: sc,
        sy: sc * (0.95 + rng() * 0.2),
        sz: sc,
        rotY: rng() * Math.PI * 2,
        leanX: 0,
        leanZ: 0,
        color: tint,
      });
      placedCoords.push([tx, tz]);
    }
  }

  // ============================================================================
  // WARCRAFT III SKIRMISH FOREST BELTS (180° Symmetric, Hex-Driven Dense + Fringe)
  // ============================================================================
  // Dense forest hexes get 4 trees (~1.65 m apart) -> airtight impassable A* wall until chopped down to <=2!
  // Neighboring fringe hexes get 1-2 trees -> passable at 90%/80% speed with physical trunk hitboxes!
  interface ForestBelt {
    ax: number;
    az: number;
    bx: number;
    bz: number;
    radius: number;
    pineBias: number;
  }

  const halfDenseBelts: ForestBelt[] = [
    // 1. SW Blue Base backing timberlines (thick lumber wall right behind Brädgård & west corner)
    { ax: -86, az: 90, bx: -34, bz: 90, radius: 9.5, pineBias: 0.50 },
    { ax: -95, az: 80, bx: -96, bz: 30, radius: 9.0, pineBias: 0.58 },
    // 2. Choppable flank barrier north of Blue Quarry toward West Pond
    { ax: -84, az: 30, bx: -72, bz: 23, radius: 6.5, pineBias: 0.55 },
    // 3. West-Center forest wall separating West Lane (x=-60) from Center Diagonal (choppable backdoor!)
    { ax: -50, az: 22, bx: -49, bz: -18, radius: 6.8, pineBias: 0.52 },
    // 4. NW Expansion outer timberlines & pond flank woods
    { ax: -95, az: -26, bx: -94, bz: -60, radius: 9.5, pineBias: 0.65 },
    { ax: -62, az: -92, bx: -14, bz: -91, radius: 9.5, pineBias: 0.56 },
    { ax: -76, az: -20, bx: -72, bz: -30, radius: 6.5, pineBias: 0.62 },
    // 5. South-Center forest wall framing South Road (z=68) with choppable shortcuts into Center!
    { ax: -34, az: 52, bx: 6, bz: 52, radius: 7.2, pineBias: 0.48 },
    { ax: -18, az: 88, bx: 30, bz: 88, radius: 9.0, pineBias: 0.52 },
    // 6. Wooded bluffs hugging the central cliff ridges
    { ax: -35, az: -35, bx: -24, bz: -28, radius: 7.5, pineBias: 0.62 },
    { ax: -35, az: 35, bx: -22, bz: 42, radius: 7.2, pineBias: 0.50 },
    { ax: -34, az: -6, bx: -36, bz: 8, radius: 6.2, pineBias: 0.50 },
  ];

  // Mirror every forest belt 180° for exact fair 1v1 Warcraft geometry!
  const allDenseBelts: ForestBelt[] = [
    ...halfDenseBelts,
    ...halfDenseBelts.map((b) => ({
      ax: -b.ax,
      az: -b.az,
      bx: -b.bx,
      bz: -b.bz,
      radius: b.radius,
      pineBias: b.pineBias,
    })),
  ];

  // Light 1-2 tree meadow copses in open flanks (passable at 80-90% speed)
  const halfLightCopses: { x: number; z: number; radius: number; pineBias: number }[] = [
    { x: -20, z: 20, radius: 5.5, pineBias: 0.45 },
    { x: -20, z: -18, radius: 5.5, pineBias: 0.55 },
    { x: -42, z: -56, radius: 5.5, pineBias: 0.50 },
  ];
  const allLightCopses = [
    ...halfLightCopses,
    ...halfLightCopses.map((c) => ({ ...c, x: -c.x, z: -c.z })),
  ];

  const isEligibleForestHex = (cell: HexCell): boolean => {
    if (cell.biome !== 'grass' || cell.level > 1.05) return false;
    if (Math.abs(cell.cx) > TM_HALF_MAP - 5.5 || Math.abs(cell.cz) > TM_HALF_MAP - 5.5) return false;
    if (!isClear(cell.cx, cell.cz, 2.2)) return false;
    if (isOnAnyRoad(cell.cx, cell.cz, 4.9)) return false;
    // Keep generous buildable clearings right around Blue & Red main Keeps (still allow lumber line south/north of Brädgård!)
    if (Math.hypot(cell.cx - TM_BLUE_BASE.x, cell.cz - (TM_BLUE_BASE.z - 5)) < 17.5) return false;
    if (Math.hypot(cell.cx - TM_RED_BASE.x, cell.cz - (TM_RED_BASE.z + 5)) < 17.5) return false;
    // Keep NW/SE expansion clearings open for bases & mines
    if (Math.hypot(cell.cx - TM_NW_EXP.x, cell.cz - TM_NW_EXP.z) < 16.5) return false;
    if (Math.hypot(cell.cx - TM_SE_EXP.x, cell.cz - TM_SE_EXP.z) < 16.5) return false;
    for (const pond of TM_PONDS) {
      if (Math.hypot(cell.cx - pond.x, cell.cz - pond.z) < pond.radius + 3.0) return false;
    }
    return true;
  };

  // Classify each eligible grass hex as 'dense' (4 trees, A*-blocked) or 'fringe' (1-2 trees, 90%/80% speed)
  const denseHexMap = new Map<HexCell, number>(); // cell -> pineBias
  for (const cell of map.hexCells) {
    if (!isEligibleForestHex(cell)) continue;
    for (const belt of allDenseBelts) {
      if (distToSegment(cell.cx, cell.cz, belt.ax, belt.az, belt.bx, belt.bz) <= belt.radius) {
        denseHexMap.set(cell, belt.pineBias);
        break;
      }
    }
  }

  const fringeHexMap = new Map<HexCell, number>(); // cell -> pineBias
  for (const [denseCell, pineBias] of denseHexMap) {
    for (let e = 0; e < 6; e++) {
      const nb = map.getHexNeighbor(denseCell, e);
      if (!nb || denseHexMap.has(nb) || fringeHexMap.has(nb)) continue;
      if (!isEligibleForestHex(nb)) continue;
      // Keep direct road shoulders mostly crisp; feather ~65% of adjacent hexes into sparse 1-2 tree fringes!
      const sx = nb.cx >= 0 ? nb.cx : -nb.cx;
      const sz = nb.cx >= 0 ? nb.cz : -nb.cz;
      if (noise2D(sx * 0.19 + 5.7, sz * 0.19 + 11.3) > 0.34) {
        fringeHexMap.set(nb, pineBias);
      }
    }
  }
  for (const cell of map.hexCells) {
    if (denseHexMap.has(cell) || fringeHexMap.has(cell) || !isEligibleForestHex(cell)) continue;
    for (const copse of allLightCopses) {
      if (Math.hypot(cell.cx - copse.x, cell.cz - copse.z) <= copse.radius) {
        fringeHexMap.set(cell, copse.pineBias);
        break;
      }
    }
  }

  const isPointInHex = (px: number, pz: number, cell: HexCell): boolean => {
    const qf = ((Math.sqrt(3) / 3) * px - (1 / 3) * pz) / HEX_R;
    const rf = ((2 / 3) * pz) / HEX_R;
    const sf = -qf - rf;
    let tq = Math.round(qf);
    let tr = Math.round(rf);
    const ts = Math.round(sf);
    const tdq = Math.abs(tq - qf);
    const tdr = Math.abs(tr - rf);
    const tds = Math.abs(ts - sf);
    if (tdq > tdr && tdq > tds) tq = -tr - ts;
    else if (tdr > tds) tr = -tq - ts;
    return tq === cell.q && tr === cell.r;
  };

  // Spatial bucket for fast min-distance check while planting ~1300 trees
  const treePlaceBuckets = new Map<string, [number, number][]>();
  const addPlacedTreeCoord = (x: number, z: number) => {
    placedCoords.push([x, z]);
    const bx = Math.floor(x / 4);
    const bz = Math.floor(z / 4);
    const key = `${bx},${bz}`;
    let b = treePlaceBuckets.get(key);
    if (!b) {
      b = [];
      treePlaceBuckets.set(key, b);
    }
    b.push([x, z]);
  };
  for (let i = 0; i < placedCoords.length; i++) {
    const [px, pz] = placedCoords[i];
    const key = `${Math.floor(px / 4)},${Math.floor(pz / 4)}`;
    let b = treePlaceBuckets.get(key);
    if (!b) {
      b = [];
      treePlaceBuckets.set(key, b);
    }
    b.push([px, pz]);
  }
  const hasTreeCloserThan = (x: number, z: number, minDistSq: number): boolean => {
    const bx = Math.floor(x / 4);
    const bz = Math.floor(z / 4);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const b = treePlaceBuckets.get(`${bx + dx},${bz + dz}`);
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const ddx = x - b[k][0];
          const ddz = z - b[k][1];
          if (ddx * ddx + ddz * ddz < minDistSq) return true;
        }
      }
    }
    return false;
  };

  const plantTreesInHex = (
    cell: HexCell,
    targetCount: number,
    minDistSq: number,
    pineBias: number,
    isDense: boolean
  ) => {
    let placed = 0;
    const baseAngle = rng() * Math.PI * 2;
    const maxAttempts = targetCount * 14;
    for (let attempt = 0; attempt < maxAttempts && placed < targetCount; attempt++) {
      let tx: number;
      let tz: number;
      if (isDense && attempt < targetCount) {
        // Seed first pass on jittered sector rings so 4 trees pack cleanly & naturally inside the hex!
        const ang = baseAngle + (attempt * Math.PI * 2) / targetCount + (rng() - 0.5) * 0.55;
        const rad = HEX_R * (0.34 + rng() * 0.42);
        tx = cell.cx + Math.cos(ang) * rad;
        tz = cell.cz + Math.sin(ang) * rad;
      } else {
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * (HEX_R * 0.80);
        tx = cell.cx + Math.cos(ang) * rad;
        tz = cell.cz + Math.sin(ang) * rad;
      }

      if (!isPointInHex(tx, tz, cell)) continue;
      if (!isClear(tx, tz, 1.35)) continue;
      if (isOnAnyRoad(tx, tz, 4.1)) continue;
      const ty = map.getTerrainHeight(tx, tz);
      if (ty < WATER_Y + 0.2) continue;
      map.getTerrainNormal(tx, tz, tmpN);
      if (tmpN.y < 0.78) continue;
      if (hasTreeCloserThan(tx, tz, minDistSq)) continue;

      addPlacedTreeCoord(tx, tz);
      placed++;

      const sc = isDense ? 2.65 + rng() * 1.45 : 2.85 + rng() * 1.55;
      const hStretch = 0.92 + rng() * 0.24;
      const tint = new THREE.Color('#ffffff').offsetHSL(0, 0, (rng() - 0.5) * 0.06);
      const entry: TreeInst = {
        x: tx,
        y: ty - 0.12,
        z: tz,
        sx: sc,
        sy: sc * hStretch,
        sz: sc,
        rotY: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.07,
        leanZ: (rng() - 0.5) * 0.07,
        color: tint,
      };
      if (rng() < pineBias) pineList.push(entry);
      else oakList.push(entry);
    }
  };

  for (const [cell, pineBias] of denseHexMap) {
    // 4 trees per dense hex (3+ blocks A* -> airtight forest wall; chop 2 trees to open an 80% path!)
    plantTreesInHex(cell, 4, 2.55, pineBias, true);
  }
  for (const [cell, pineBias] of fringeHexMap) {
    // 1 or 2 trees per fringe hex (90% / 80% speed, weave around trunk hitboxes!)
    const fringeCount = rng() < 0.55 ? 2 : 1;
    plantTreesInHex(cell, fringeCount, 4.2, pineBias, false);
  }

  const buildTrees = (
    relPath: string,
    list: TreeInst[],
    windAmp: number,
    targetGroup: THREE.Group
  ): THREE.InstancedMesh | null => {
    const asset = bank.getGeometryAndMaterial(relPath);
    if (!asset || list.length === 0) return null;
    const windMat = enhanceStylizedMaterial(asset.material, sharedUniforms, {
      windSway: true,
      windAmp,
      roughness: 0.78,
    });
    const inst = new THREE.InstancedMesh(asset.geometry, windMat, list.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.leanX, t.rotY, t.leanZ);
      dummy.scale.set(t.sx, t.sy, t.sz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, t.color);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    targetGroup.add(inst);
    return inst;
  };

  const mountainPinesGroup = new THREE.Group();
  mountainPinesGroup.name = 'TwistedMeadowsMountainPines';
  group.add(mountainPinesGroup);

  const treeManager = createInteractiveTreeManager(bank);
  group.add(treeManager.group);

  const oakInst = buildTrees('decoration/nature/tree_single_A.gltf', oakList, 0.068, group);
  const pineInst = buildTrees('decoration/nature/tree_single_B.gltf', pineList, 0.055, group);
  if (oakInst) treeManager.registerInstancedTrees('oak', oakInst, oakList);
  if (pineInst) treeManager.registerInstancedTrees('pine', pineInst, pineList);
  buildTrees('decoration/nature/tree_single_B.gltf', mountainPineList, 0.055, mountainPinesGroup);

  // Scatter crisp KayKit rocks on earth_hill & cliff bases + pond waterlilies
  const rockPaths = [
    'decoration/nature/rock_single_A.gltf',
    'decoration/nature/rock_single_B.gltf',
    'decoration/nature/rock_single_C.gltf',
  ];
  const rockDummy = new THREE.Object3D();
  for (let b = 0; b < rockPaths.length; b++) {
    const asset = bank.getGeometryAndMaterial(rockPaths[b]);
    if (!asset) continue;
    const pts: { x: number; y: number; z: number; s: number; ry: number }[] = [];
    for (const cell of map.hexCells) {
      if (cell.biome !== 'earth_hill' && cell.biome !== 'stone_grass_peak') continue;
      if (rng() > 0.14) continue;
      if (!isClear(cell.cx, cell.cz, 0.5)) continue;
      pts.push({
        x: cell.cx + (rng() - 0.5) * 1.5,
        y: cell.height - 0.08,
        z: cell.cz + (rng() - 0.5) * 1.5,
        s: 2.5 + rng() * 2.8,
        ry: rng() * Math.PI * 2,
      });
    }
    if (pts.length === 0) continue;
    const inst = new THREE.InstancedMesh(asset.geometry, asset.material, pts.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < pts.length; i++) {
      rockDummy.position.set(pts[i].x, pts[i].y, pts[i].z);
      rockDummy.rotation.set(0, pts[i].ry, 0);
      rockDummy.scale.setScalar(pts[i].s);
      rockDummy.updateMatrix();
      inst.setMatrixAt(i, rockDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // Water lilies in the two flank ponds
  const lilyAsset = bank.getGeometryAndMaterial('decoration/nature/waterlily_A.gltf');
  const waterHexes = map.hexCells.filter((c) => c.biome === 'water');
  if (lilyAsset && waterHexes.length > 0) {
    const lilyCount = Math.min(28, waterHexes.length * 2);
    const inst = new THREE.InstancedMesh(lilyAsset.geometry, lilyAsset.material, lilyCount);
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    for (let i = 0; i < lilyCount; i++) {
      const c = waterHexes[Math.floor(rng() * waterHexes.length)];
      rockDummy.position.set(c.cx + (rng() - 0.5) * 2.2, WATER_Y + 0.04, c.cz + (rng() - 0.5) * 2.2);
      rockDummy.rotation.set(0, rng() * Math.PI * 2, 0);
      rockDummy.scale.setScalar(2.8 + rng() * 1.5);
      rockDummy.updateMatrix();
      inst.setMatrixAt(i, rockDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // ==========================================================================
  // 5. LIVING MEADOW FLORA (Cohesive, Root-Blended Grass Clusters, Subtle Wildflowers & Reeds)
  // ==========================================================================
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

  const grassTransforms: { x: number; y: number; z: number; sx: number; sy: number; ry: number; col: THREE.Color }[] = [];
  const flowerTransforms: { x: number; y: number; z: number; s: number; ry: number; col: THREE.Color }[] = [];
  // Harmonious natural meadow palette (warm buttercup yellow + creamy white, no harsh neon confetti)
  const flowerPalette = [
    new THREE.Color('#f2d66b'), // Soft golden buttercup
    new THREE.Color('#f2d66b'), // Weighted toward warm yellow
    new THREE.Color('#f7f2df'), // Creamy daisy white
    new THREE.Color('#f7f2df'),
    new THREE.Color('#a8c9eb'), // Subtle rare meadow bluebell
  ];

  // Cluster grass naturally near trees, cliffs, ponds & cohesive sunlit pockets (leaving open meadows calm & clean!)
  const isNearLandmarkEdge = (x: number, z: number): boolean => {
    for (const p of TM_PONDS) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.radius + 9.0) return true;
    }
    for (const r of TM_CENTER_RIDGES) {
      const d = Math.hypot((x - r.x) / (r.rx + 7), (z - r.z) / (r.rz + 7));
      if (d < 1.0) return true;
    }
    for (const b of allDenseBelts) {
      if (distToSegment(x, z, b.ax, b.az, b.bx, b.bz) < b.radius + 7.5) return true;
    }
    return false;
  };

  for (const cell of map.hexCells) {
    if (cell.biome !== 'grass' && cell.biome !== 'earth_hill') continue;
    if (!isClear(cell.cx, cell.cz, 0.2)) continue;

    const patchNoise = noise2D(cell.cx * 0.065 + 1.3, cell.cz * 0.065 + 4.9);
    const nearEdge = isNearLandmarkEdge(cell.cx, cell.cz);
    // Dense cozy patches near forests/cliffs/ponds; sparse calm pockets out in open fields!
    if (!nearEdge && patchNoise < 0.68) continue;
    if (nearEdge && patchNoise < 0.42) continue;

    // Group 2-3 tufts tightly together as one cohesive grass clump rather than scattered lone spikes
    const clumpAng = rng() * Math.PI * 2;
    const clumpRad = rng() * (HEX_R * 0.45);
    const bx = cell.cx + Math.cos(clumpAng) * clumpRad;
    const bz = cell.cz + Math.sin(clumpAng) * clumpRad;
    if (isOnAnyRoad(bx, bz, 3.4) || !isClear(bx, bz, 0.2)) continue;

    const subTufts = nearEdge && patchNoise > 0.6 ? 3 : 2;
    for (let k = 0; k < subTufts; k++) {
      const a = rng() * Math.PI * 2;
      const r = 0.25 + rng() * 0.55;
      const gx = bx + Math.cos(a) * r;
      const gz = bz + Math.sin(a) * r;
      if (isOnAnyRoad(gx, gz, 3.2)) continue;

      const sx = 0.9 + rng() * 0.45;
      const sy = 0.85 + rng() * 0.45;
      const col = new THREE.Color('#ffffff').offsetHSL((rng() - 0.5) * 0.02, 0, (rng() - 0.5) * 0.05);
      grassTransforms.push({ x: gx, y: cell.height, z: gz, sx, sy, ry: rng() * Math.PI * 2, col });
    }

    // Tasteful small wildflower accents tucked right inside lush grass clumps (never floating alone!)
    if (nearEdge && patchNoise > 0.62 && rng() < 0.30) {
      const fCol = flowerPalette[Math.floor(rng() * flowerPalette.length)];
      flowerTransforms.push({
        x: bx + (rng() - 0.5) * 0.45,
        y: cell.height,
        z: bz + (rng() - 0.5) * 0.45,
        s: 0.85 + rng() * 0.35,
        ry: rng() * Math.PI * 2,
        col: fCol,
      });
    }
  }

  if (grassTransforms.length > 0) {
    const grassGeom = createStylizedGrassTuftGeom();
    const grassMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    applyCrownfallMaterialNodes(grassMat, sharedUniforms, { windSway: true, windAmp: 0.14 });
    const cloudFactor = createCloudShadowNode(sharedUniforms);
    const meadowTint = createMeadowVariationNode();
    grassMat.colorNode = vec4(materialColor.rgb.mul(meadowTint).mul(cloudFactor), materialColor.a);

    const grassInst = new THREE.InstancedMesh(grassGeom, grassMat, grassTransforms.length);
    grassInst.castShadow = false;
    grassInst.receiveShadow = true;
    grassInst.frustumCulled = false;
    for (let i = 0; i < grassTransforms.length; i++) {
      const g = grassTransforms[i];
      rockDummy.position.set(g.x, g.y, g.z);
      rockDummy.rotation.set(0, g.ry, 0);
      rockDummy.scale.set(g.sx, g.sy, g.sx);
      rockDummy.updateMatrix();
      grassInst.setMatrixAt(i, rockDummy.matrix);
      grassInst.setColorAt(i, g.col);
    }
    grassInst.instanceMatrix.needsUpdate = true;
    if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
    group.add(grassInst);
  }

  if (flowerTransforms.length > 0) {
    const flowerGeom = createWildflowerClusterGeom();
    const flowerMat = new THREE.MeshStandardNodeMaterial({
      color: 0xffffff,
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    applyCrownfallMaterialNodes(flowerMat, sharedUniforms, { windSway: true, windAmp: 0.11 });

    const flowerInst = new THREE.InstancedMesh(flowerGeom, flowerMat, flowerTransforms.length);
    flowerInst.castShadow = false;
    flowerInst.receiveShadow = true;
    flowerInst.frustumCulled = false;
    for (let i = 0; i < flowerTransforms.length; i++) {
      const f = flowerTransforms[i];
      rockDummy.position.set(f.x, f.y, f.z);
      rockDummy.rotation.set(0, f.ry, 0);
      rockDummy.scale.setScalar(f.s);
      rockDummy.updateMatrix();
      flowerInst.setMatrixAt(i, rockDummy.matrix);
      flowerInst.setColorAt(i, f.col);
    }
    flowerInst.instanceMatrix.needsUpdate = true;
    if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
    group.add(flowerInst);
  }

  // Pond & shoreline KayKit reeds (waterplant_A & waterplant_B swaying gently in the breeze!)
  const reedAssets = ['decoration/nature/waterplant_A.gltf', 'decoration/nature/waterplant_B.gltf'];
  const pondCoastHexes = map.hexCells.filter((c) => {
    if (c.biome !== 'coast') return false;
    return TM_PONDS.some((p) => Math.hypot(c.cx - p.x, c.cz - p.z) < p.radius + 3.5);
  });
  for (let rIdx = 0; rIdx < reedAssets.length; rIdx++) {
    const asset = bank.getGeometryAndMaterial(reedAssets[rIdx]);
    if (!asset || pondCoastHexes.length === 0) continue;
    const reedMat = enhanceStylizedMaterial(asset.material, sharedUniforms, {
      windSway: true,
      windAmp: 0.08,
      roughness: 0.76,
    });
    const pts: { x: number; z: number; s: number; ry: number }[] = [];
    for (const c of pondCoastHexes) {
      if (rng() > 0.62) continue;
      const nearestPond = TM_PONDS.reduce((a, b) =>
        Math.hypot(c.cx - a.x, c.cz - a.z) < Math.hypot(c.cx - b.x, c.cz - b.z) ? a : b
      );
      const dx = nearestPond.x - c.cx;
      const dz = nearestPond.z - c.cz;
      const len = Math.hypot(dx, dz) || 1;
      pts.push({
        x: c.cx + (dx / len) * (1.0 + rng() * 1.1) + (rng() - 0.5) * 0.8,
        z: c.cz + (dz / len) * (1.0 + rng() * 1.1) + (rng() - 0.5) * 0.8,
        s: 3.1 + rng() * 1.4,
        ry: rng() * Math.PI * 2,
      });
    }
    if (pts.length === 0) continue;
    const reedInst = new THREE.InstancedMesh(asset.geometry, reedMat, pts.length);
    reedInst.castShadow = false;
    reedInst.receiveShadow = true;
    reedInst.frustumCulled = false;
    for (let i = 0; i < pts.length; i++) {
      rockDummy.position.set(pts[i].x, WATER_Y - 0.04, pts[i].z);
      rockDummy.rotation.set(0, pts[i].ry, 0);
      rockDummy.scale.setScalar(pts[i].s);
      rockDummy.updateMatrix();
      reedInst.setMatrixAt(i, rockDummy.matrix);
    }
    reedInst.instanceMatrix.needsUpdate = true;
    group.add(reedInst);
  }

  const treeTargets: TreeTarget[] = [
    ...oakList.map((t) => ({ x: t.x, y: t.y, z: t.z })),
    ...pineList.map((t) => ({ x: t.x, y: t.y, z: t.z })),
  ];

  return {
    buildBlockers,
    colliders,
    group,
    mountainPinesGroup,
    chimneyPositions,
    torchAnchors,
    windowGlowMeshes,
    animatedParts,
    treeTargets,
    treeManager,
    economyNodes,
    enemyBuildings,
    lumberDropoffPos,
    keepDropoffPos,
    lumberMill: blueLumberMillBuilding,
    redBase: {
      keepDropoffPos: new THREE.Vector3(TM_RED_BASE.x + 2.2, redKeep.y, TM_RED_BASE.z + 2.0),
      lumberDropoffPos: new THREE.Vector3(66.0, redLm.y, -78.6),
      lumberMill: redLumberMillBuilding,
    },
    foodCapacity: 12,
  };
}
