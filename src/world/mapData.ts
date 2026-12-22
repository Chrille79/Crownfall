import * as THREE from 'three';

export const MAP_SIZE = 120;
export const HALF_MAP = MAP_SIZE / 2;

export const LEVEL_TO_METERS = 2.0;
export const VALLEY_Y = 2.0;

export const HEX_R = 2.6;
export const SQRT3 = Math.sqrt(3);
export const KAYKIT_UNIT_HEX_R = 2 / Math.sqrt(3);
export const HEX_SCALE_XZ = HEX_R / KAYKIT_UNIT_HEX_R;
export const HEX_SCALE_Y = 2.25;

export const WATER_Y = VALLEY_Y - 0.2 * HEX_SCALE_Y;
export const RIVER_WATER_Y = VALLEY_Y - 0.1 * HEX_SCALE_Y;
export const UPPER_POOL_Y = 12.2;

export interface Vec2 {
  x: number;
  z: number;
}

export interface RiverSample {
  dist: number;
  signedDist: number;
  halfWidth: number;
  t: number;
  dirX: number;
  dirZ: number;
  inPool: boolean;
}

export type HexBiome =
  | 'grass'
  | 'earth_hill'
  | 'stone_cliff'
  | 'stone_peak'
  | 'stone_grass_peak'
  | 'citadel'
  | 'road'       // Official KayKit hex_road_A..M.gltf or hex_road_A_sloped_low/high.gltf!
  | 'river'      // Official KayKit hex_river_*.gltf (and hex_river_crossing_A at bridge!)
  | 'coast'      // Official KayKit hex_coast_A..D.gltf
  | 'water';     // Official KayKit hex_water.gltf

export interface RoadSlopeInfo {
  lowLevel: number;   // Lower end height level (e.g. 1.0)
  highLevel: number;  // Higher end height level (e.g. 2.0 for sloped_high, 1.5 for sloped_low)
  lowEdge: number;    // World edge index (0..5) facing the lower road neighbor
}

export interface HexCell {
  q: number;
  r: number;
  cx: number;
  cz: number;
  level: number;
  height: number;
  biome: HexBiome;
  waterEdgeMask?: number;
  roadEdgeMask?: number;
  roadSlope?: RoadSlopeInfo;
}

// Pointy-top neighbor offsets matching local KayKit edges 0..5 (angle = 60°*e + 60°)
export const HEX_NEIGHBOR_DIRS: [number, number][] = [
  [0, 1],   // Edge 0 (SE-S, 60°)
  [-1, 1],  // Edge 1 (SW-S, 120°)
  [-1, 0],  // Edge 2 (W,    180°)
  [0, -1],  // Edge 3 (NW-N, 240°)
  [1, -1],  // Edge 4 (NE-N, 300°)
  [1, 0],   // Edge 5 (E,      0°)
];

export function snapHalfLevel(val: number): number {
  return Math.round(val * 2) / 2;
}

export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

export function noise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 3): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * (noise2D(x * freq, z * freq) * 2 - 1);
    freq *= 2.03;
    amp *= 0.5;
  }
  return value;
}

export function hexKey(q: number, r: number): string {
  return `${q},${r}`;
}

export function hexToWorld(q: number, r: number): Vec2 {
  return {
    x: HEX_R * SQRT3 * (q + r * 0.5),
    z: HEX_R * 1.5 * r,
  };
}

export function worldToHex(x: number, z: number): { q: number; r: number } {
  const fq = ((SQRT3 / 3) * x - (1 / 3) * z) / HEX_R;
  const fr = ((2 / 3) * z) / HEX_R;
  const fs = -fq - fr;

  let rq = Math.round(fq);
  let rr = Math.round(fr);
  const rs = Math.round(fs);

  const dq = Math.abs(rq - fq);
  const dr = Math.abs(rr - fr);
  const ds = Math.abs(rs - fs);

  if (dq > dr && dq > ds) {
    rq = -rr - rs;
  } else if (dr > ds) {
    rr = -rq - rs;
  }
  return { q: rq, r: rr };
}

// ============================================================================
// KEY LANDMARK GEOMETRY
// ============================================================================

export const CITADEL_CENTER: Vec2 = { x: -23.5, z: -18.0 };
// Level 3.0 (6.0 m -> 4.0 m sheer stone cliff above Valley 1.0 = 2.0 m, climbed cleanly by two sloped_high road tiles!)
export const CITADEL_LEVEL = 3.0;
export const CITADEL_Y = CITADEL_LEVEL * LEVEL_TO_METERS;

export const CITADEL_TOWERS: Vec2[] = [
  { x: -38.0, z: -29.0 },
  { x: -23.0, z: -35.5 },
  { x: -8.0, z: -31.5 },
  { x: -3.2, z: -19.5 },
  { x: -5.2, z: -8.8 },
  { x: -12.4, z: -2.0 },
  { x: -25.2, z: -0.2 },
  { x: -37.8, z: -6.2 },
  { x: -42.0, z: -18.2 },
];
export const CITADEL_GATE_SEG_INDEX = 4;

export const OUTPOST_CENTER: Vec2 = { x: 29.0, z: 18.0 };
export const OUTPOST_LEVEL = 2.5; // 5.0 m (climbed cleanly by sloped_high 1->2 + sloped_low 2->2.5!)
export const OUTPOST_Y = OUTPOST_LEVEL * LEVEL_TO_METERS;
export const OUTPOST_RADIUS = 13.5;

export const FARM_CENTER: Vec2 = { x: -35.0, z: 30.0 };
export const FARM_LEVEL = 2.0; // 4.0 m (climbed cleanly by two sloped_low 1->1.5->2.0!)
export const FARM_Y = FARM_LEVEL * LEVEL_TO_METERS;
export const FARM_RADIUS = 12.0;

export const WATERFALL_TOP: Vec2 = { x: 24.0, z: -29.5 };
export const WATERFALL_POOL: Vec2 = { x: 21.0, z: -21.0 };
export const CLIFF_LEVEL = 6.5;
export const CLIFF_Y = CLIFF_LEVEL * LEVEL_TO_METERS;

// ============================================================================
// OFFICIAL KAYKIT DUAL-WATER HEX LAYOUT (RIVERS + OPEN BAY COAST)
// ============================================================================

export const MAIN_RIVER_HEXES: [number, number][] = [
  [8, -7],
  [7, -6],
  [6, -5],
  [6, -4],
  [5, -3], // Y-junction with eastern brook
  [4, -2],
  [3, -1],
  [2, 0],
  [1, 1],  // <-- BRIDGE CROSSING HEX (hex_river_crossing_A: water 4<->1, road 2<->5!)
  [0, 2],  // Flows into SW open water bay
];

export const SIDE_BROOK_HEXES: [number, number][] = [
  [9, -4],
  [8, -4],
  [7, -4],
  [7, -3],
  [6, -3],
];

export const BRIDGE_HEX: [number, number] = [1, 1];
export const BRIDGE_POS: Vec2 = hexToWorld(BRIDGE_HEX[0], BRIDGE_HEX[1]);
// building_bridge_A.gltf is pre-modeled at 60° (matching hex_river_crossing_A's local 0<->3 road axis!),
// so using the EXACT same rotation.y = -120° (-2*PI/3) snaps the bridge 100% flush onto the W<->E road!
export const BRIDGE_YAW = -2 * (Math.PI / 3);

const OPEN_WATER_SPEC: [number, number][] = [
  [-1, 3], [0, 3], [1, 3],
  [-2, 4], [-1, 4], [0, 4], [1, 4],
  [-3, 5], [-2, 5], [-1, 5], [0, 5], [1, 5],
  [-4, 6], [-3, 6], [-2, 6], [-1, 6], [0, 6],
  [-5, 7], [-4, 7], [-3, 7], [-2, 7], [-1, 7],
  [-6, 8], [-5, 8], /* ISLAND at [-4, 8] */ [-3, 8], [-2, 8],
  [-7, 9], [-6, 9], [-5, 9], [-4, 9], [-3, 9], [-2, 9],
  [-8, 10], [-7, 10], [-6, 10], [-5, 10], [-4, 10], [-3, 10],
  [-9, 11], [-8, 11], [-7, 11], [-6, 11], [-5, 11], [-4, 11],
  [-10, 12], [-9, 12], [-8, 12], [-7, 12], [-6, 12], [-5, 12],
  [-11, 13], [-10, 13], [-9, 13], [-8, 13], [-7, 13], [-6, 13],
  [-12, 14], [-11, 14], [-10, 14], [-9, 14], [-8, 14], [-7, 14],
  [-13, 15], [-12, 15], [-11, 15], [-10, 15], [-9, 15], [-8, 15],
  [-14, 16], [-13, 16], [-12, 16], [-11, 16], [-10, 16],
];

export const ISLAND_HEX: [number, number] = [-4, 8];

export const RIVER_HEX_SET = new Set<string>([
  ...MAIN_RIVER_HEXES.map(([q, r]) => hexKey(q, r)),
  ...SIDE_BROOK_HEXES.map(([q, r]) => hexKey(q, r)),
]);

export const OPEN_WATER_SET = new Set<string>(
  OPEN_WATER_SPEC.map(([q, r]) => hexKey(q, r))
);

// ============================================================================
// OFFICIAL KAYKIT HEX ROAD NETWORK (hex_road_A..M + hex_road_A_sloped_low/high!)
// Every single tile connects edge-to-edge with 100% matching heights & ports!
// ============================================================================

interface RoadCellDef {
  q: number;
  r: number;
  level: number;
  slope?: RoadSlopeInfo;
  extraPortMask?: number; // Open port facing a gate/courtyard terminus
}

const ROAD_DEFS: RoadCellDef[] = [
  // 1. Citadel Gate Ramp: straight NW (edge 3) <-> SE (edge 0) climbing 1.0 -> 2.0 -> 3.0!
  { q: -1, r: -1, level: 2.0, slope: { lowLevel: 2.0, highLevel: 3.0, lowEdge: 0 }, extraPortMask: 1 << 3 },
  { q: -1, r: 0,  level: 1.0, slope: { lowLevel: 1.0, highLevel: 2.0, lowEdge: 0 } },

  // 2. Central Valley Crossroads & East Bridge Approach (level 1.0)
  { q: -1, r: 1, level: 1.0 }, // T-junction: NW Citadel Ramp, W Village/Farm, E Bridge!
  { q: 0,  r: 1, level: 1.0 }, // Straight W<->E into hex_river_crossing_A [1, 1]!

  // 3. East Bridgehead -> Outpost Sloped Ramp -> Outpost Interior (1.0 -> 2.0 -> 2.5!)
  { q: 2, r: 1, level: 1.0 }, // Connects W to Bridge [1,1] & SE to Outpost Ramp [2,2]!
  { q: 2, r: 2, level: 1.0, slope: { lowLevel: 1.0, highLevel: 2.0, lowEdge: 3 } },
  { q: 2, r: 3, level: 2.0, slope: { lowLevel: 2.0, highLevel: 2.5, lowEdge: 3 } },
  { q: 2, r: 4, level: 2.5 }, // Outpost Gate!
  { q: 3, r: 4, level: 2.5 }, // Outpost Avenue
  { q: 4, r: 4, level: 2.5 }, // Outpost Plaza terminus (hex_road_M!)

  // 4. West Valley Village -> SW Windmill & Farm Sloped Ramp (1.0 -> 1.5 -> 2.0!)
  { q: -2, r: 1, level: 1.0 }, // Passes between Tavern & Market!
  { q: -3, r: 1, level: 1.0 },
  { q: -4, r: 1, level: 1.0 },
  { q: -5, r: 2, level: 1.0 },
  { q: -6, r: 3, level: 1.0 },
  { q: -7, r: 4, level: 1.0 },
  { q: -8, r: 5, level: 1.0, slope: { lowLevel: 1.0, highLevel: 1.5, lowEdge: 4 } },
  { q: -9, r: 6, level: 1.5, slope: { lowLevel: 1.5, highLevel: 2.0, lowEdge: 4 } },
  { q: -10, r: 7, level: 2.0 }, // Farm Terrace terminus (hex_road_M!)
];

export const ROAD_DEF_MAP = new Map<string, RoadCellDef>(
  ROAD_DEFS.map((d) => [hexKey(d.q, d.r), d])
);

export const RIVER_POINTS: Vec2[] = [
  ...MAIN_RIVER_HEXES.map(([q, r]) => hexToWorld(q, r)),
  hexToWorld(-2, 5),
  hexToWorld(-6, 9),
  hexToWorld(-10, 13),
];

// ============================================================================
// GEOMETRIC DISTANCE QUERIES
// ============================================================================

function distToSegmentSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { distSq: number; t: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq)) : 0;
  const cx = ax + vx * t;
  const cz = az + vz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return { distSq: dx * dx + dz * dz, t };
}

export function distToPolyline(x: number, z: number, pts: Vec2[]): number {
  let minSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const { distSq } = distToSegmentSq(x, z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z);
    if (distSq < minSq) minSq = distSq;
  }
  return Math.sqrt(minSq);
}

export function signedDistToPolygon(x: number, z: number, poly: Vec2[]): number {
  let inside = false;
  let minDistSq = Infinity;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
    const { distSq } = distToSegmentSq(x, z, xj, zj, xi, zi);
    if (distSq < minDistSq) minDistSq = distSq;
  }
  const d = Math.sqrt(minDistSq);
  return inside ? -d : d;
}

export function sampleRiver(x: number, z: number): RiverSample {
  const dist = distToPolyline(x, z, RIVER_POINTS);
  return {
    dist,
    signedDist: dist,
    halfWidth: 3.5,
    t: 0.5,
    dirX: -0.5,
    dirZ: 0.866,
    inPool: false,
  };
}

// ============================================================================
// STEPPED HEX WORLD GENERATION WITH OFFICIAL KAYKIT RIVER, COAST & ROAD AUTO-TILING
// ============================================================================

const MOUNTAIN_PEAKS: { x: number; z: number; radius: number; peakLevel: number; grassCapBias: number }[] = [
  { x: 40, z: -44, radius: 13.5, peakLevel: 10.5, grassCapBias: 0.45 },
  { x: 51, z: -34, radius: 12.0, peakLevel: 9.5, grassCapBias: 0.30 },
  { x: 16, z: -45, radius: 11.0, peakLevel: 9.0, grassCapBias: 0.55 },
  { x: 26, z: -51, radius: 11.5, peakLevel: 9.5, grassCapBias: 0.40 },
  { x: -49, z: -45, radius: 12.5, peakLevel: 8.5, grassCapBias: 0.45 },
  { x: -54, z: -28, radius: 10.0, peakLevel: 7.5, grassCapBias: 0.50 },
  { x: 52, z: -8, radius: 10.5, peakLevel: 6.5, grassCapBias: 0.40 },
  { x: 52, z: 42, radius: 11.5, peakLevel: 7.5, grassCapBias: 0.45 },
  { x: -52, z: 48, radius: 11.0, peakLevel: 7.0, grassCapBias: 0.40 },
];

const HILLS: { x: number; z: number; radius: number; topLevel: number; steepCliff: boolean }[] = [
  { x: 7.5, z: -18.5, radius: 5.5, topLevel: 1.5, steepCliff: false },
  { x: 32.0, z: -2.0, radius: 6.8, topLevel: 2.0, steepCliff: false },
  { x: -24.0, z: 12.0, radius: 6.0, topLevel: 1.5, steepCliff: false },
  { x: 12.5, z: 36.0, radius: 6.5, topLevel: 1.5, steepCliff: false },
  { x: 42.0, z: -10.0, radius: 7.0, topLevel: 2.5, steepCliff: true },
  { x: 26.0, z: 42.0, radius: 7.5, topLevel: 2.5, steepCliff: true },
  { x: -46.0, z: 8.0, radius: 7.2, topLevel: 2.5, steepCliff: true },
];

export const HEX_CELLS: HexCell[] = [];
export const HEX_MAP = new Map<string, HexCell>();

function generateHexWorld(): void {
  const maxR = Math.ceil((HALF_MAP + HEX_R * 2) / (HEX_R * 1.5));
  const maxQ = Math.ceil((HALF_MAP + HEX_R * 2) / (HEX_R * SQRT3)) + Math.ceil(maxR * 0.5);

  for (let r = -maxR; r <= maxR; r++) {
    for (let q = -maxQ; q <= maxQ; q++) {
      const { x: cx, z: cz } = hexToWorld(q, r);
      if (Math.abs(cx) > HALF_MAP + HEX_R * 0.5 || Math.abs(cz) > HALF_MAP + HEX_R * 0.5) {
        continue;
      }

      const key = hexKey(q, r);
      const cellHash = hash2(q * 13 + 7, r * 29 - 3);
      let level = 1.0;
      let biome: HexBiome = 'grass';
      let roadSlope: RoadSlopeInfo | undefined;

      const isIsland = q === ISLAND_HEX[0] && r === ISLAND_HEX[1];
      const isWaterHex = OPEN_WATER_SET.has(key);
      const isRiverHex = RIVER_HEX_SET.has(key);
      const roadDef = ROAD_DEF_MAP.get(key);

      let touchesOpenWater = false;
      for (const [dq, dr] of HEX_NEIGHBOR_DIRS) {
        if (OPEN_WATER_SET.has(hexKey(q + dq, r + dr))) {
          touchesOpenWater = true;
          break;
        }
      }

      const sdCitadel = signedDistToPolygon(cx, cz, CITADEL_TOWERS);
      const inCitadel = sdCitadel <= 2.3;

      const neCliffLine = cz + 28.5 - (cx - 24.0) * 0.16;
      const neWestWall = 15.0 - cx + (cz + 32.0) * 0.20;
      const inNeCliff = neCliffLine < 0.8 && neWestWall < 0.8;

      const outDist = Math.hypot((cx - OUTPOST_CENTER.x) * 0.92, (cz - OUTPOST_CENTER.z) * 1.05);
      const inOutpost = outDist <= OUTPOST_RADIUS + 0.6;

      const farmDist = Math.hypot((cx - FARM_CENTER.x) * 0.95, (cz - FARM_CENTER.z) * 1.05);
      const inFarm = farmDist <= FARM_RADIUS + 0.4;

      if (isWaterHex) {
        level = 1.0;
        biome = 'water';
      } else if (isRiverHex) {
        level = 1.0;
        biome = 'river';
      } else if (roadDef) {
        level = roadDef.level;
        biome = 'road';
        roadSlope = roadDef.slope;
      } else if (isIsland) {
        level = 1.0;
        biome = 'grass';
      } else if (touchesOpenWater && !inCitadel) {
        level = 1.0;
        biome = 'coast';
      } else if (inCitadel) {
        const keepDist = Math.hypot(cx - CITADEL_CENTER.x, cz - CITADEL_CENTER.z);
        level = CITADEL_LEVEL + (keepDist < 6.5 ? 0.5 : 0.0);
        biome = sdCitadel < -0.6 ? 'citadel' : 'stone_cliff';
      } else if (inNeCliff) {
        level = CLIFF_LEVEL;
        biome = 'stone_grass_peak';
      } else if (inOutpost) {
        level = OUTPOST_LEVEL;
        biome = 'earth_hill';
      } else if (inFarm) {
        level = FARM_LEVEL;
        biome = 'earth_hill';
      } else {
        level = 1.0;
        biome = 'grass';

        let touchesRiverOrRoad = false;
        for (const [dq, dr] of HEX_NEIGHBOR_DIRS) {
          const nk = hexKey(q + dq, r + dr);
          if (RIVER_HEX_SET.has(nk) || ROAD_DEF_MAP.has(nk)) {
            touchesRiverOrRoad = true;
            break;
          }
        }

        if (!touchesRiverOrRoad) {
          for (const hill of HILLS) {
            const d = Math.hypot(cx - hill.x, cz - hill.z);
            if (d < hill.radius) {
              if (hill.steepCliff) {
                const tier = d < hill.radius * 0.52 ? hill.topLevel : hill.topLevel - 0.5;
                if (tier > level) {
                  level = snapHalfLevel(tier);
                  biome = 'earth_hill';
                }
              } else {
                const tier = d < hill.radius * 0.55 ? hill.topLevel : 1.5;
                if (tier > level) {
                  level = snapHalfLevel(tier);
                  biome = 'grass';
                }
              }
            }
          }
        }
      }

      if (
        !inCitadel &&
        !isWaterHex &&
        !isRiverHex &&
        !roadDef &&
        !touchesOpenWater &&
        !inOutpost &&
        !inFarm
      ) {
        for (const pk of MOUNTAIN_PEAKS) {
          const d = Math.hypot(cx - pk.x, cz - pk.z);
          if (d < pk.radius) {
            const norm = 1 - d / pk.radius;
            const rawL = 3.0 + norm * (pk.peakLevel - 3.0) + (cellHash - 0.5) * 1.4;
            const steppedL = Math.round(rawL);
            if (steppedL >= level + 1.0) {
              level = steppedL;
              const isHighCore = norm > 0.55;
              biome =
                !isHighCore && cellHash < pk.grassCapBias ? 'stone_grass_peak' : 'stone_peak';
            }
          }
        }
      }

      level = snapHalfLevel(level);
      const cell: HexCell = {
        q,
        r,
        cx,
        cz,
        level,
        height: level * LEVEL_TO_METERS,
        biome,
        roadSlope,
      };
      HEX_CELLS.push(cell);
      HEX_MAP.set(key, cell);
    }
  }

  // Pass 2: Compute exact 6-edge auto-tile masks for rivers, coasts & roads!
  for (const cell of HEX_CELLS) {
    if (cell.biome === 'river') {
      let mask = 0;
      for (let e = 0; e < 6; e++) {
        const [dq, dr] = HEX_NEIGHBOR_DIRS[e];
        const nb = HEX_MAP.get(hexKey(cell.q + dq, cell.r + dr));
        if (nb && (nb.biome === 'river' || nb.biome === 'water')) {
          mask |= 1 << e;
        }
      }
      if (cell.q === 8 && cell.r === -7) mask |= 1 << 4;
      if (cell.q === 9 && cell.r === -4) mask |= 1 << 5;
      cell.waterEdgeMask = mask;
    } else if (cell.biome === 'coast') {
      let mask = 0;
      for (let e = 0; e < 6; e++) {
        const [dq, dr] = HEX_NEIGHBOR_DIRS[e];
        const nb = HEX_MAP.get(hexKey(cell.q + dq, cell.r + dr));
        if (nb && nb.biome === 'water') {
          mask |= 1 << e;
        }
      }
      cell.waterEdgeMask = mask;
    } else if (cell.biome === 'road') {
      const def = ROAD_DEF_MAP.get(hexKey(cell.q, cell.r));
      let mask = def?.extraPortMask ?? 0;
      for (let e = 0; e < 6; e++) {
        const [dq, dr] = HEX_NEIGHBOR_DIRS[e];
        const nb = HEX_MAP.get(hexKey(cell.q + dq, cell.r + dr));
        if (!nb) continue;
        const isBridgeNeighbor = nb.q === BRIDGE_HEX[0] && nb.r === BRIDGE_HEX[1];
        if (nb.biome === 'road' || isBridgeNeighbor) {
          mask |= 1 << e;
        }
      }
      cell.roadEdgeMask = mask;
    }
  }
}

generateHexWorld();

export function getHexAt(x: number, z: number): HexCell | undefined {
  const { q, r } = worldToHex(x, z);
  return HEX_MAP.get(hexKey(q, r));
}

export function getHexNeighbor(cell: HexCell, edgeIdx: number): HexCell | undefined {
  const [dq, dr] = HEX_NEIGHBOR_DIRS[edgeIdx];
  return HEX_MAP.get(hexKey(cell.q + dq, cell.r + dr));
}

export function getTerrainHeight(x: number, z: number): number {
  const cell = getHexAt(x, z);
  if (!cell) return VALLEY_Y;
  if (cell.biome === 'water') return WATER_Y;
  if (cell.biome === 'river') return VALLEY_Y;
  if (cell.roadSlope) {
    return ((cell.roadSlope.lowLevel + cell.roadSlope.highLevel) * 0.5) * LEVEL_TO_METERS;
  }
  return cell.height;
}

export function getTerrainNormal(_x: number, _z: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(0, 1, 0);
}

export function getRoadMask(x: number, z: number): number {
  const cell = getHexAt(x, z);
  return cell && cell.biome === 'road' ? 1 : 0;
}

// ============================================================================
// FOOTPRINT EXCLUSION HELPERS
// ============================================================================

export interface ExclusionCircle {
  x: number;
  z: number;
  r: number;
}

export const BUILDING_EXCLUSIONS: ExclusionCircle[] = [];

export function registerExclusion(x: number, z: number, r: number): void {
  BUILDING_EXCLUSIONS.push({ x, z, r });
}

export function isAreaClearForFoliage(x: number, z: number, extraMargin = 0): boolean {
  if (Math.abs(x) > HALF_MAP - 3 || Math.abs(z) > HALF_MAP - 3) return false;
  const cell = getHexAt(x, z);
  if (!cell) return false;
  if (
    cell.biome === 'water' ||
    cell.biome === 'river' ||
    cell.biome === 'coast' ||
    cell.biome === 'road' ||
    cell.biome === 'citadel' ||
    cell.biome === 'stone_cliff' ||
    cell.biome === 'stone_peak'
  ) {
    return false;
  }
  if (signedDistToPolygon(x, z, CITADEL_TOWERS) < 2.6) return false;
  if (Math.hypot(x - OUTPOST_CENTER.x, z - OUTPOST_CENTER.z) < OUTPOST_RADIUS - 0.8) return false;
  if (Math.hypot(x - FARM_CENTER.x, z - FARM_CENTER.z) < FARM_RADIUS - 1.5) return false;

  const distFromHexCenter = Math.hypot(x - cell.cx, z - cell.cz);
  if (cell.biome === 'stone_grass_peak' && distFromHexCenter > HEX_R * 0.48) return false;

  for (const ex of BUILDING_EXCLUSIONS) {
    const r = ex.r + extraMargin;
    const dx = x - ex.x;
    const dz = z - ex.z;
    if (dx * dx + dz * dz < r * r) return false;
  }
  return true;
}
