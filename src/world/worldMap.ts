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

export type MapId = 'twisted_meadows' | 'demo_valley';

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

export interface EnemyUnitSpawn {
  x: number;
  z: number;
  yaw: number;
  unitType: 'knight' | 'archer';
}

export interface WorldMapData {
  id: MapId;
  name: string;
  subtitle: string;
  mapSize: number;
  halfMap: number;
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
  enemyUnitSpawns: EnemyUnitSpawn[];
  minimapLandmarks: MinimapLandmark[];
  shadowExtent: number;
  maxCameraDist: number;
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

// ============================================================================
// HEX A* PATHFINDER (Steers units around sheer cliffs (|Δlevel| >= 1.0) & deep water!)
// ============================================================================
export function findHexPath(
  map: WorldMapData,
  startX: number,
  startZ: number,
  goalX: number,
  goalZ: number
): { x: number; z: number }[] {
  const worldToAxial = (wx: number, wz: number): [number, number] => {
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

  const [sq, sr] = worldToAxial(startX, startZ);
  const [gq, gr] = worldToAxial(goalX, goalZ);
  const startCell = map.getHexCell(sq, sr);
  let goalCell = map.getHexCell(gq, gr);
  if (!startCell || !goalCell) return [{ x: goalX, z: goalZ }];

  const isCellPassable = (c: HexCell) =>
    c.biome !== 'water' && c.biome !== 'stone_peak' && c.biome !== 'stone_grass_peak';

  const canStep = (from: HexCell, to: HexCell): boolean => {
    if (!isCellPassable(to)) return false;
    // Allow walking onto/off sloped roads seamlessly; otherwise block sheer cliffs (|Δlevel| >= 1.0)!
    if (from.biome === 'road' && to.biome === 'road') return Math.abs(to.level - from.level) <= 1.05;
    if (from.roadSlope || to.roadSlope) return Math.abs(to.level - from.level) <= 0.75;
    return Math.abs(to.level - from.level) <= 0.55;
  };

  // If the clicked target cell is on an impassable cliff/pond, snap goal to the nearest walkable neighbor
  if (!isCellPassable(goalCell)) {
    let bestNb: HexCell | undefined;
    let bestD = Infinity;
    for (let e = 0; e < 6; e++) {
      const nb = map.getHexNeighbor(goalCell, e);
      if (nb && isCellPassable(nb)) {
        const d = Math.hypot(nb.cx - startX, nb.cz - startZ);
        if (d < bestD) {
          bestD = d;
          bestNb = nb;
        }
      }
    }
    if (!bestNb) return [{ x: goalX, z: goalZ }];
    goalCell = bestNb;
  }

  if (startCell === goalCell) {
    return [{ x: goalX, z: goalZ }];
  }

  const keyOf = (c: HexCell) => `${c.q},${c.r}`;
  const startKey = keyOf(startCell);
  const goalKey = keyOf(goalCell);

  const open: HexCell[] = [startCell];
  const openSet = new Set<string>([startKey]);
  const closed = new Set<string>();
  const cameFrom = new Map<string, HexCell>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const fScore = new Map<string, number>([
    [startKey, Math.hypot(goalCell.cx - startCell.cx, goalCell.cz - startCell.cz)],
  ]);

  let closestCell = startCell;
  let closestDist = Math.hypot(goalCell.cx - startCell.cx, goalCell.cz - startCell.cz);
  let expansions = 0;

  while (open.length > 0 && expansions++ < 1400) {
    // Pick lowest fScore node
    let bestIdx = 0;
    let bestF = fScore.get(keyOf(open[0])) ?? Infinity;
    for (let i = 1; i < open.length; i++) {
      const f = fScore.get(keyOf(open[i])) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        bestIdx = i;
      }
    }
    const cur = open.splice(bestIdx, 1)[0];
    const curKey = keyOf(cur);
    openSet.delete(curKey);
    closed.add(curKey);

    const dToGoal = Math.hypot(goalCell.cx - cur.cx, goalCell.cz - cur.cz);
    if (dToGoal < closestDist) {
      closestDist = dToGoal;
      closestCell = cur;
    }

    if (curKey === goalKey) {
      closestCell = cur;
      break;
    }

    const curG = gScore.get(curKey) ?? Infinity;
    for (let e = 0; e < 6; e++) {
      const nb = map.getHexNeighbor(cur, e);
      if (!nb) continue;
      const nbKey = keyOf(nb);
      if (closed.has(nbKey)) continue;
      if (!canStep(cur, nb)) continue;

      const stepCost = nb.biome === 'road' ? 4.1 : 4.5; // Slight natural preference for roads!
      const tentG = curG + stepCost;
      if (tentG < (gScore.get(nbKey) ?? Infinity)) {
        cameFrom.set(nbKey, cur);
        gScore.set(nbKey, tentG);
        fScore.set(nbKey, tentG + Math.hypot(goalCell.cx - nb.cx, goalCell.cz - nb.cz));
        if (!openSet.has(nbKey)) {
          open.push(nb);
          openSet.add(nbKey);
        }
      }
    }
  }

  // Reconstruct hex chain
  const chain: HexCell[] = [];
  let trace: HexCell | undefined = closestCell;
  while (trace && trace !== startCell) {
    chain.push(trace);
    trace = cameFrom.get(keyOf(trace));
  }
  chain.reverse();

  if (chain.length === 0) return [{ x: goalX, z: goalZ }];

  const waypoints: { x: number; z: number }[] = chain.map((c) => ({ x: c.cx, z: c.cz }));
  // Replace final hex center with exact click point if the goal cell itself was reached cleanly
  if (closestCell === goalCell && isCellPassable(goalCell)) {
    waypoints[waypoints.length - 1] = { x: goalX, z: goalZ };
  }
  return waypoints;
}

export function getDemoValleyMap(): WorldMapData {
  const { getCell } = createHexGridQueries(HEX_CELLS, MAP_SIZE);
  return {
    id: 'demo_valley',
    name: 'Demo: Lordaeron-dal',
    subtitle: 'Lookdev POC · 120×120 m',
    mapSize: MAP_SIZE,
    halfMap: HALF_MAP,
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
      { x: -19.5, z: 11.2, yaw: -Math.PI * 0.65, role: 'wood' },
      { x: -24.0, z: 11.5, yaw: -1.8, role: 'stone' },
    ],
    enemyUnitSpawns: [
      { x: 20.5, z: 12.5, yaw: -2.2, unitType: 'knight' },
      { x: 26.5, z: 12.0, yaw: -2.4, unitType: 'archer' },
      { x: 24.0, z: 18.5, yaw: -2.1, unitType: 'knight' },
    ],
    minimapLandmarks: [
      { x: CITADEL_CENTER.x, z: CITADEL_CENTER.z, color: '#38bdf8', size: 7, shape: 'square' },
      { x: 25, z: 16, color: '#f87171', size: 6, shape: 'square', requiresExplored: true },
    ],
    shadowExtent: 74,
    maxCameraDist: 94,
  };
}
