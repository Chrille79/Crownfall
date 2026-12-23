import * as THREE from 'three';
import {
  BRIDGE_HEX,
  CITADEL_CENTER,
  CITADEL_TOWERS,
  CITADEL_Y,
  FARM_CENTER,
  FARM_Y,
  HALF_MAP,
  HEX_CELLS,
  HEX_R,
  HexCell,
  MAP_SIZE,
  VALLEY_Y,
  getHexNeighbor,
  getTerrainHeight,
  getTerrainNormal,
} from './mapData';
import type { UnitTeam } from './teams';

export interface DayCyclePhases {
  morning: number;
  day: number;
  sunset: number;
  night: number;
}

export interface DayCycleConfig {
  /** Full 24h cycle duration in real seconds (default 480 = 8 min; 0 = static locked time). */
  durationSeconds?: number;
  /** Starting in-game hour in 0..24 (default 9.0 = bright morning/day). */
  startHour?: number;
  /** Lock map to a single preset (e.g. 'night' for a pure night map). */
  fixedPreset?: 'morning' | 'day' | 'sunset' | 'night';
  /** Relative phase weights (normalized automatically; default morning 0.15, day 0.45, sunset 0.15, night 0.25). */
  phases?: Partial<DayCyclePhases>;
}

export interface MapCameraPreset {
  id: string;
  label: string;
  target: [number, number, number];
  distance: number;
  yaw: number;
  pitch: number;
}

export interface MapVisionSource {
  x: number;
  z: number;
  y: number;
  radius: number;
}

export type InitialWorkerRole = 'wood' | 'stone' | 'gold';

export interface WorkerSpawn {
  team: UnitTeam;
  x: number;
  z: number;
  yaw: number;
  role?: InitialWorkerRole;
}

export interface MinimapLandmark {
  x: number;
  z: number;
  color: string;
  size: number;
  shape: 'square' | 'diamond' | 'circle';
  requiresExplored?: boolean;
}

/** Guards its post, and is never commanded by the AI player. */
export interface GarrisonSpawn {
  team: UnitTeam;
  x: number;
  z: number;
  yaw: number;
  unitType: 'knight' | 'archer';
}

export interface WorldMapData {
  id: string;
  name: string;
  subtitle: string;
  mapSize: number;
  halfMap: number;
  sizeLabel: string;
  outline: [x: number, z: number][]; // Corners; there is only sea beyond them
  hexCells: HexCell[];
  getHexCell: (q: number, r: number) => HexCell | undefined;
  getHexNeighbor: (cell: HexCell, edgeIdx: number) => HexCell | undefined;
  getTerrainHeight: (x: number, z: number) => number;
  getTerrainNormal: (x: number, z: number, out?: THREE.Vector3) => THREE.Vector3;
  bridgeHex?: [number, number];
  cameraPresets: MapCameraPreset[];
  defaultCameraId: string;
  staticVisionSources: MapVisionSource[];
  workerSpawns: WorkerSpawn[];
  garrisonSpawns: GarrisonSpawn[];
  minimapLandmarks: MinimapLandmark[];
  shadowExtent: number;
  maxCameraDist: number;
  dayCycle?: DayCycleConfig;
}

// Lookup helper shared by all hex maps
export function createHexGridQueries(cells: HexCell[], mapSize: number) {
  const map = new Map<string, HexCell>();
  for (const c of cells) {
    map.set(`${c.q},${c.r}`, c);
  }

  const dirs: [number, number][] = [
    [0, 1],
    [-1, 1],
    [-1, 0],
    [0, -1],
    [1, -1],
    [1, 0],
  ];

  const getCell = (q: number, r: number) => map.get(`${q},${r}`);
  const getNeighbor = (cell: HexCell, edgeIdx: number) => {
    const [dq, dr] = dirs[((edgeIdx % 6) + 6) % 6];
    return map.get(`${cell.q + dq},${cell.r + dr}`);
  };

  const getHeight = (x: number, z: number): number => {
    const qf = ((Math.sqrt(3) / 3) * x - (1 / 3) * z) / HEX_R;
    const rf = ((2 / 3) * z) / HEX_R;
    const sf = -qf - rf;
    let q = Math.round(qf);
    let r = Math.round(rf);
    const s = Math.round(sf);
    const dq = Math.abs(q - qf);
    const dr = Math.abs(r - rf);
    const ds = Math.abs(s - sf);
    if (dq > dr && dq > ds) q = -r - s;
    else if (dr > ds) r = -q - s;

    const cell = map.get(`${q},${r}`);
    if (!cell) return VALLEY_Y;
    if (cell.biome === 'road' && cell.roadSlope) {
      const lowEdge = cell.roadSlope.lowEdge;
      const ang = (lowEdge * Math.PI) / 3 + Math.PI / 3;
      const dirX = Math.cos(ang);
      const dirZ = Math.sin(ang);
      const apothem = HEX_R * (Math.sqrt(3) / 2);
      const proj = ((x - cell.cx) * dirX + (z - cell.cz) * dirZ) / apothem;
      // proj = +1 at lowEdge, -1 at opposite highEdge
      const t = Math.max(0, Math.min(1, (1 - proj) * 0.5));
      return (cell.roadSlope.lowLevel + (cell.roadSlope.highLevel - cell.roadSlope.lowLevel) * t) * 2.0;
    }
    return cell.height;
  };

  const getNormal = (x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 => {
    const eps = 1.25;
    const hL = getHeight(x - eps, z);
    const hR = getHeight(x + eps, z);
    const hD = getHeight(x, z - eps);
    const hU = getHeight(x, z + eps);
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  };

  void mapSize;
  return { getCell, getNeighbor, getHeight, getNormal };
}

export interface StaticCollider {
  x: number;
  z: number;
  radius: number;
}

/**
 * Physical 2D circular collision footprint for KayKit buildings.
 * Walkable surfaces (grain fields, bridges, gates) return 0 so units pass freely.
 */
export function computeBuildingColliderRadius(assetPath: string, scale: number): number {
  if (!assetPath.startsWith('buildings/')) return 0;
  if (
    assetPath.includes('grain') ||
    assetPath.includes('bridge') ||
    assetPath.includes('_gate') ||
    assetPath.includes('fence_')
  ) {
    return 0;
  }
  if (assetPath.includes('castle')) return scale * 1.1;
  if (assetPath.includes('mine')) return scale * 0.78;
  if (assetPath.includes('tower')) return scale * 0.56;
  if (assetPath.includes('well')) return scale * 0.48;
  if (assetPath.includes('windmill')) return scale * 0.62;
  if (assetPath.includes('wall_straight')) return 1.5;
  return scale * 0.64;
}

// ============================================================================
// HEX NAVIGATION (A* around sheer cliffs, deep water & buildings, plus reachability)
// ============================================================================
export const FOREST_BLOCK_TREE_COUNT = 3;

export interface HexNavigation {
  /** True if a unit standing at `from` can walk to `to`. */
  isReachable: (fromX: number, fromZ: number, toX: number, toZ: number) => boolean;
  /** True if world point (x, z) is on passable terrain and not inside a blocked building or dense forest hex. */
  isWalkablePoint: (x: number, z: number, refHeight?: number) => boolean;
  /** True if world point (x, z) is dry island land (never ocean, pond, non-bridge river, or wet coast). */
  isDryGround: (x: number, z: number) => boolean;
  /** Dynamically mark a newly placed building footprint as blocked for Hex A* pathfinding. */
  addObstacle: (x: number, z: number, radius: number) => void;
  /** Opens the ground again where an obstacle stood. */
  removeObstacleAt: (x: number, z: number) => void;
  /** Count standing trees per hex and rebuild walkability regions. */
  syncTrees: (trees: readonly { x: number; z: number; state: string }[]) => void;
  /** Decrement standing tree count at (x, z) when felled; returns true if the hex density tier changed. */
  onTreeFelled: (x: number, z: number) => boolean;
  /** Number of standing trees in the hex containing (x, z). */
  getTreeCountAt: (x: number, z: number) => number;
  /** Number of standing trees in a specific hex cell. */
  getTreeCountForCell: (cell: HexCell) => number;
  /** Movement speed multiplier for the hex at (x, z): 0 trees = 1.0, 1 tree = 0.9, 2 trees = 0.8. */
  getSpeedMultiplierAt: (x: number, z: number) => number;
  /** `to` itself if reachable, otherwise the closest reachable hex center within maxDist of it. */
  resolveReachable: (
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    maxDist?: number
  ) => { x: number; z: number } | null;
  /** Waypoints to the goal, or to the closest reachable spot if the goal can't be reached. */
  findPath: (startX: number, startZ: number, goalX: number, goalZ: number) => { x: number; z: number }[];
}

export function createHexNavigation(
  map: WorldMapData,
  initialObstacles: StaticCollider[] = []
): HexNavigation {
  const cellAt = (wx: number, wz: number): HexCell | undefined => {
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
    return map.getHexCell(q, r);
  };

  const obstacles: StaticCollider[] = [];
  const blockedCells = new Set<HexCell>();
  const treeCounts = new Map<HexCell, number>();
  const markObstacleCells = (ox: number, oz: number, radius: number) => {
    if (radius < 1.65) return;
    obstacles.push({ x: ox, z: oz, radius });
    const blockR = radius * 0.88;
    for (const c of map.hexCells) {
      if (Math.hypot(c.cx - ox, c.cz - oz) < blockR) {
        blockedCells.add(c);
      }
    }
  };
  for (const obs of initialObstacles) {
    markObstacleCells(obs.x, obs.z, obs.radius);
  }

  const isBridgeCell = (c: HexCell) =>
    map.bridgeHex !== undefined && c.q === map.bridgeHex[0] && c.r === map.bridgeHex[1];

  const popcount6 = (m: number): number => {
    let n = 0;
    for (let i = 0; i < 6; i++) if ((m >> i) & 1) n++;
    return n;
  };

  // Outward unit vectors for pointy-top hex edges 0..5 (matching HEX_NEIGHBOR_DIRS angles 60°..360°)
  const EDGE_NORMALS: [number, number][] = Array.from({ length: 6 }, (_, e) => {
    const a = ((e + 1) * Math.PI) / 3;
    return [Math.cos(a), Math.sin(a)];
  });

  // On KayKit coast tiles, reject points on the water-facing side of the beach so units never wade into sea/ponds!
  const isCoastWaterSide = (c: HexCell, x: number, z: number): boolean => {
    const mask = c.waterEdgeMask ?? 0;
    if (mask === 0) return false;
    const dx = x - c.cx;
    const dz = z - c.cz;
    for (let e = 0; e < 6; e++) {
      if ((mask & (1 << e)) === 0) continue;
      const [ex, ez] = EDGE_NORMALS[e];
      if (dx * ex + dz * ez > HEX_R * 0.14) return true;
    }
    return false;
  };

  // Shift coast hex waypoints slightly inland away from water edges so units walk cleanly on dry grass/sand
  const dryCenterOf = (c: HexCell): { x: number; z: number } => {
    if (c.biome !== 'coast' || !c.waterEdgeMask) return { x: c.cx, z: c.cz };
    let wx = 0;
    let wz = 0;
    for (let e = 0; e < 6; e++) {
      if ((c.waterEdgeMask & (1 << e)) === 0) continue;
      wx += EDGE_NORMALS[e][0];
      wz += EDGE_NORMALS[e][1];
    }
    const len = Math.hypot(wx, wz);
    if (len < 0.001) return { x: c.cx, z: c.cz };
    return {
      x: c.cx - (wx / len) * (HEX_R * 0.36),
      z: c.cz - (wz / len) * (HEX_R * 0.36),
    };
  };

  const isTerrainDry = (c: HexCell) =>
    c.biome !== 'water' &&
    (c.biome !== 'river' || isBridgeCell(c)) &&
    c.biome !== 'stone_peak' &&
    c.biome !== 'stone_grass_peak' &&
    !(c.biome === 'coast' && popcount6(c.waterEdgeMask ?? 0) >= 3);

  const getTreeCountForCell = (c: HexCell): number => treeCounts.get(c) ?? 0;

  const getTreeCountAt = (x: number, z: number): number => {
    const c = cellAt(x, z);
    return c ? (treeCounts.get(c) ?? 0) : 0;
  };

  const getSpeedMultiplierAt = (x: number, z: number): number => {
    const tc = getTreeCountAt(x, z);
    if (tc <= 0) return 1.0;
    if (tc === 1) return 0.9;
    if (tc === 2) return 0.8;
    return 0.65;
  };

  const isCellPassable = (c: HexCell) =>
    !blockedCells.has(c) && getTreeCountForCell(c) < FOREST_BLOCK_TREE_COUNT && isTerrainDry(c);

  // Symmetric between passable cells, which is what makes the region lookup below exact.
  const canStep = (from: HexCell, to: HexCell): boolean => {
    if (!isCellPassable(to)) return false;
    // Allow walking onto/off sloped roads seamlessly; otherwise block sheer cliffs (|Δlevel| >= 1.0)!
    if (from.biome === 'road' && to.biome === 'road') return Math.abs(to.level - from.level) <= 1.05;
    if (from.roadSlope || to.roadSlope) return Math.abs(to.level - from.level) <= 0.75;
    return Math.abs(to.level - from.level) <= 0.55;
  };

  // Flood fill: cells share a region id exactly when a unit can walk between them.
  const regionOf = new Map<HexCell, number>();
  const rebuildRegions = () => {
    regionOf.clear();
    let regionCount = 0;
    for (const seed of map.hexCells) {
      if (!isCellPassable(seed) || regionOf.has(seed)) continue;
      const region = regionCount++;
      regionOf.set(seed, region);
      const stack = [seed];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (let e = 0; e < 6; e++) {
          const nb = map.getHexNeighbor(cur, e);
          if (!nb || regionOf.has(nb) || !canStep(cur, nb)) continue;
          regionOf.set(nb, region);
          stack.push(nb);
        }
      }
    }
  };
  rebuildRegions();

  const addObstacle = (x: number, z: number, radius: number) => {
    const before = blockedCells.size;
    markObstacleCells(x, z, radius);
    if (blockedCells.size !== before) rebuildRegions();
  };

  const removeObstacleAt = (x: number, z: number) => {
    const rest = obstacles.filter((o) => Math.hypot(o.x - x, o.z - z) > 0.1);
    if (rest.length === obstacles.length) return;
    obstacles.length = 0;
    blockedCells.clear();
    for (const o of rest) markObstacleCells(o.x, o.z, o.radius); // Others may block the same cells
    rebuildRegions();
  };

  const syncTrees = (trees: readonly { x: number; z: number; state: string }[]) => {
    treeCounts.clear();
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      if (t.state !== 'standing') continue;
      const c = cellAt(t.x, t.z);
      if (!c) continue;
      treeCounts.set(c, (treeCounts.get(c) ?? 0) + 1);
    }
    rebuildRegions();
  };

  const onTreeFelled = (x: number, z: number): boolean => {
    const c = cellAt(x, z);
    if (!c) return false;
    const prev = treeCounts.get(c) ?? 0;
    if (prev <= 0) return false;
    const next = prev - 1;
    if (next === 0) treeCounts.delete(c);
    else treeCounts.set(c, next);

    const unlocked = prev >= FOREST_BLOCK_TREE_COUNT && next < FOREST_BLOCK_TREE_COUNT;
    if (unlocked) rebuildRegions();
    return unlocked || next === 0;
  };

  const isDryGround = (x: number, z: number): boolean => {
    const c = cellAt(x, z);
    if (!c || !isTerrainDry(c)) return false;
    if (c.biome === 'coast' && isCoastWaterSide(c, x, z)) return false;
    return true;
  };

  const isWalkablePoint = (x: number, z: number, refHeight?: number): boolean => {
    const c = cellAt(x, z);
    if (!c || !isCellPassable(c)) return false;
    if (c.biome === 'coast' && isCoastWaterSide(c, x, z)) return false;
    if (refHeight !== undefined) {
      const h = map.getTerrainHeight(x, z);
      if (Math.abs(h - refHeight) > 1.25) return false;
    }
    return true;
  };

  const nearestCell = (x: number, z: number, region: number | null, maxDist = Infinity): HexCell | null => {
    let best: HexCell | null = null;
    let bestDist = maxDist;
    for (const [cell, cellRegion] of regionOf) {
      if (region !== null && cellRegion !== region) continue;
      const d = Math.hypot(cell.cx - x, cell.cz - z);
      if (d < bestDist) {
        bestDist = d;
        best = cell;
      }
    }
    return best;
  };

  // The cell a unit walks from; falls back to the nearest walkable cell if it stands on blocked ground.
  const startCellAt = (x: number, z: number): HexCell | null => {
    const cell = cellAt(x, z);
    return cell && isCellPassable(cell) ? cell : nearestCell(x, z, null);
  };

  const isReachable = (fromX: number, fromZ: number, toX: number, toZ: number): boolean => {
    const from = startCellAt(fromX, fromZ);
    const to = cellAt(toX, toZ);
    if (!from || !to) return false;
    const toRegion = regionOf.get(to);
    return toRegion !== undefined && toRegion === regionOf.get(from);
  };

  const resolveReachable = (fromX: number, fromZ: number, toX: number, toZ: number, maxDist = Infinity) => {
    if (isReachable(fromX, fromZ, toX, toZ)) {
      if (isDryGround(toX, toZ)) return { x: toX, z: toZ };
      const c = cellAt(toX, toZ);
      if (c) return dryCenterOf(c);
    }
    const from = startCellAt(fromX, fromZ);
    if (!from) return null;
    const cell = nearestCell(toX, toZ, regionOf.get(from)!, maxDist);
    return cell ? dryCenterOf(cell) : null;
  };

  const findPath = (startX: number, startZ: number, goalX: number, goalZ: number): { x: number; z: number }[] => {
    const startCell = startCellAt(startX, startZ);
    const goal = resolveReachable(startX, startZ, goalX, goalZ);
    const goalCell = goal && cellAt(goal.x, goal.z);
    if (!startCell || !goal || !goalCell) return [{ x: startX, z: startZ }];
    if (startCell === goalCell) return [goal];

    const heuristic = (c: HexCell) => Math.hypot(goalCell.cx - c.cx, goalCell.cz - c.cz);
    const open: HexCell[] = [startCell];
    const closed = new Set<HexCell>();
    const cameFrom = new Map<HexCell, HexCell>();
    const gScore = new Map<HexCell, number>([[startCell, 0]]);
    const fScore = new Map<HexCell, number>([[startCell, heuristic(startCell)]]);

    while (open.length > 0) {
      // Pick lowest fScore node
      let bestIdx = 0;
      let bestF = Infinity;
      for (let i = 0; i < open.length; i++) {
        const f = fScore.get(open[i])!;
        if (f < bestF) {
          bestF = f;
          bestIdx = i;
        }
      }
      const cur = open.splice(bestIdx, 1)[0];
      if (cur === goalCell) break;
      closed.add(cur);

      const curG = gScore.get(cur)!;
      for (let e = 0; e < 6; e++) {
        const nb = map.getHexNeighbor(cur, e);
        if (!nb || closed.has(nb) || !canStep(cur, nb)) continue;
        const baseCost = nb.biome === 'road' ? 4.1 : 4.5; // Slight natural preference for roads!
        const tc = getTreeCountForCell(nb);
        const stepCost = tc === 0 ? baseCost : tc === 1 ? baseCost * 1.35 : baseCost * 1.8;
        const tentG = curG + stepCost;
        const knownG = gScore.get(nb);
        if (knownG !== undefined && tentG >= knownG) continue;
        cameFrom.set(nb, cur);
        gScore.set(nb, tentG);
        fScore.set(nb, tentG + heuristic(nb));
        if (knownG === undefined) open.push(nb);
      }
    }

    // Reconstruct hex chain, ending on the exact goal point instead of its hex center
    const waypoints: { x: number; z: number }[] = [goal];
    let trace = cameFrom.get(goalCell);
    while (trace && trace !== startCell) {
      waypoints.push(dryCenterOf(trace));
      trace = cameFrom.get(trace);
    }
    // Standing on blocked ground: step onto the walkable start cell first
    if (cellAt(startX, startZ) !== startCell) waypoints.push(dryCenterOf(startCell));
    return waypoints.reverse();
  };

  return {
    isReachable,
    isWalkablePoint,
    isDryGround,
    addObstacle,
    removeObstacleAt,
    syncTrees,
    onTreeFelled,
    getTreeCountAt,
    getTreeCountForCell,
    getSpeedMultiplierAt,
    resolveReachable,
    findPath,
  };
}

export function getDemoValleyMap(): WorldMapData {
  const { getCell } = createHexGridQueries(HEX_CELLS, MAP_SIZE);
  return {
    id: 'demo_valley',
    name: 'Demo: Lordaeron-dal',
    subtitle: 'Lookdev POC · 120×120 m',
    mapSize: MAP_SIZE,
    halfMap: HALF_MAP,
    sizeLabel: `${MAP_SIZE}×${MAP_SIZE} m`,
    outline: [[HALF_MAP, HALF_MAP], [-HALF_MAP, HALF_MAP], [-HALF_MAP, -HALF_MAP], [HALF_MAP, -HALF_MAP]],
    hexCells: HEX_CELLS,
    getHexCell: getCell,
    getHexNeighbor,
    getTerrainHeight,
    getTerrainNormal,
    bridgeHex: BRIDGE_HEX,
    defaultCameraId: 'overview',
    cameraPresets: [
      { id: 'overview', label: 'Översikt', target: [-3, 3.0, -3], distance: 76, yaw: 0.34, pitch: 0.76 },
      { id: 'citadel', label: 'Borgen', target: [-21, 9.2, -16], distance: 44, yaw: 0.56, pitch: 0.56 },
      { id: 'waterfall', label: 'Bro & Flod', target: [10, 3.2, -5], distance: 43, yaw: -0.32, pitch: 0.48 },
      { id: 'outpost', label: 'Utpost', target: [25, 4.8, 16], distance: 36, yaw: 2.35, pitch: 0.54 },
    ],
    staticVisionSources: [
      { x: CITADEL_CENTER.x, z: CITADEL_CENTER.z, y: CITADEL_Y + 4, radius: 28 },
      ...CITADEL_TOWERS.map((t) => ({ x: t.x, z: t.z, y: CITADEL_Y + 3, radius: 17 })),
      { x: -11.0, z: 8.5, y: VALLEY_Y + 2, radius: 16 },
      { x: 5.5, z: 2.5, y: VALLEY_Y + 2, radius: 14 },
      { x: FARM_CENTER.x, z: FARM_CENTER.z, y: FARM_Y + 2, radius: 18 },
    ],
    workerSpawns: [
      { team: 'blue', x: -19.5, z: 11.2, yaw: -Math.PI * 0.65, role: 'wood' },
      { team: 'blue', x: -24.0, z: 11.5, yaw: -1.8, role: 'stone' },
    ],
    garrisonSpawns: [
      { team: 'red', x: 20.5, z: 12.5, yaw: -2.2, unitType: 'knight' },
      { team: 'red', x: 26.5, z: 12.0, yaw: -2.4, unitType: 'archer' },
      { team: 'red', x: 24.0, z: 18.5, yaw: -2.1, unitType: 'knight' },
    ],
    minimapLandmarks: [
      { x: CITADEL_CENTER.x, z: CITADEL_CENTER.z, color: '#38bdf8', size: 7, shape: 'square' },
      { x: 25, z: 16, color: '#f87171', size: 6, shape: 'square', requiresExplored: true },
    ],
    shadowExtent: 74,
    maxCameraDist: 94,
  };
}
