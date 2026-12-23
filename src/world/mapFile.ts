import type { MapBuildingKind, MineOwner } from './gameRules';
import { MAP_BUILDINGS, MINE_MODELS, PLAYER_MINE_VISION } from './gameRules';
import { HEX_NEIGHBOR_DIRS, HEX_R, HexBiome, HexCell, LEVEL_TO_METERS, SQRT3, hexKey, hexToWorld } from './mapData';
import type { UnitTeam } from './units/types';
import {
  DayCycleConfig,
  InitialWorkerRole,
  MapCameraPreset,
  MapVisionSource,
  MinimapLandmark,
  WorldMapData,
  createHexGridQueries,
} from './worldMap';

// ============================================================================
// MAP FILES (src/maps/*.json)
// ============================================================================
// A map file says what the ground looks like and what stands on it. Everything that follows from
// that (beach and road tiles, ramps, minimap markers, starting vision) is worked out here, and
// hit points, mine contents and the like come from gameRules.ts.
//
// Positions are metres from the middle of the map: +x is east, +z is south. Angles are radians.
// ============================================================================

export const MAP_FILE_FORMAT = 1;

export type AxialCoord = [q: number, r: number];

/** One row of hexes, west to east. `ground` and `level` hold one character per hex. */
export interface MapRow {
  r: number;
  q: number; // Column of the first hex
  ground: string; // See GROUND_CODES; '.' is no hex (open sea)
  level: string; // Height in half levels, base 36: '2' is the ordinary meadow, '4' one cliff up
}

/**
 * The shape of a map that isn't square. The world is always a square of `size` metres; whatever lies
 * outside the outline is open sea. A hexagon has corners to the east and west.
 */
export type MapOutline = { shape: 'rect'; width: number; depth: number } | { shape: 'hex' };

export interface MapFile {
  format: number;
  id: string;
  name: string;
  subtitle: string;
  size: number; // Metres along each side, or the longest one
  outline?: MapOutline; // Square without it
  seed: number; // Placement of grass, pebbles and other decoration
  rows: MapRow[];
  /** Each road is a chain of neighbouring hexes. */
  roads: AxialCoord[][];
  cameras: MapCameraPreset[]; // The first one is where the game starts
  /** `dropoff` is where workers hand in resources; by default in front of the building. */
  buildings: { kind: MapBuildingKind; team: UnitTeam; x: number; z: number; yaw: number; dropoff?: [number, number] }[];
  goldMines: { owner: MineOwner; x: number; z: number; yaw: number; entrance: [number, number] }[];
  stones: { x: number; z: number; size: number; yaw: number }[];
  units: (
    | { team: UnitTeam; type: 'worker'; x: number; z: number; yaw: number; role?: InitialWorkerRole }
    | { team: 'red'; type: 'knight' | 'archer'; x: number; z: number; yaw: number }
  )[];
  /** [x, z, size] */
  trees: { oak: [number, number, number][]; pine: [number, number, number][] };
  /** Scenery. `clearance` keeps building sites and grass away, `sink` lowers the model into the ground. */
  props: { model: string; x: number; z: number; scale: number; yaw: number; clearance?: number; sink?: number }[];
  torches: { x: number; z: number; light?: boolean; campfire?: boolean }[];
  /** Circles kept free from grass and pebbles: [x, z, radius] */
  clearings: [number, number, number][];
  /** Optional per-map day/night cycle settings (duration, starting hour, phase weights, or fixed night/sunset map). */
  dayCycle?: DayCycleConfig;
}

export const GROUND_CODES: Record<string, HexBiome> = {
  g: 'grass',
  h: 'earth_hill',
  c: 'stone_cliff',
  p: 'stone_peak',
  m: 'stone_grass_peak',
  k: 'citadel',
  s: 'coast',
  w: 'water',
};

/** Checks what the loader relies on, so a broken file fails here with a reason instead of halfway into the scene. */
export function parseMapFile(data: unknown): MapFile {
  const file = data as MapFile;
  const fail = (why: string): never => {
    throw new Error(`Map file "${file?.id ?? '?'}": ${why}`);
  };
  if (!file || typeof file !== 'object') fail('is not an object');
  if (file.format !== MAP_FILE_FORMAT) fail(`format ${file.format} is not supported (expected ${MAP_FILE_FORMAT})`);
  if (!file.id || !file.name) fail('id and name are required');
  if (!(file.size > 0)) fail('size must be positive');
  const { outline } = file;
  if (outline && outline.shape !== 'hex') {
    if (outline.shape !== 'rect') fail(`unknown outline "${(outline as { shape: unknown }).shape}"`);
    if (!(outline.width > 0 && outline.depth > 0)) fail('outline needs a width and a depth');
    if (Math.max(outline.width, outline.depth) !== file.size) fail('size must be the longest side of the outline');
  }
  for (const key of ['rows', 'roads', 'cameras', 'buildings', 'goldMines', 'stones', 'units', 'props', 'torches', 'clearings'] as const) {
    if (!Array.isArray(file[key])) fail(`${key} must be a list`);
  }
  if (!Array.isArray(file.trees?.oak) || !Array.isArray(file.trees?.pine)) fail('trees must have oak and pine lists');
  if (file.cameras.length === 0) fail('needs at least one camera');

  const cells = new Set<string>();
  for (const row of file.rows) {
    if (row.ground.length !== row.level.length) fail(`row ${row.r}: ground and level differ in length`);
    for (let i = 0; i < row.ground.length; i++) {
      const code = row.ground[i];
      if (code === '.') continue;
      if (!GROUND_CODES[code]) fail(`row ${row.r}: unknown ground "${code}"`);
      if (Number.isNaN(parseInt(row.level[i], 36))) fail(`row ${row.r}: unknown level "${row.level[i]}"`);
      const key = hexKey(row.q + i, row.r);
      if (cells.has(key)) fail(`hex ${key} is listed twice`);
      cells.add(key);
    }
  }
  for (const road of file.roads) {
    road.forEach(([q, r], i) => {
      if (!cells.has(hexKey(q, r))) fail(`road hex ${q},${r} is outside the map`);
      if (i > 0 && edgeBetween(road[i - 1], road[i]) < 0) fail(`road breaks before hex ${q},${r}`);
    });
  }
  for (const b of file.buildings) if (!MAP_BUILDINGS[b.kind]) fail(`unknown building "${b.kind}"`);
  for (const m of file.goldMines) if (!MINE_MODELS[m.owner]) fail(`unknown mine owner "${m.owner}"`);
  for (const team of ['blue', 'red'] as const) {
    const count = (kind: MapBuildingKind) => file.buildings.filter((b) => b.team === team && b.kind === kind).length;
    if (count('keep') > 1 || (team === 'blue' && count('keep') === 0)) fail(`${team} needs exactly one keep`);
    if (count('lumbermill') > 1) fail(`${team} can start with only one lumber mill`);
  }
  return file;
}

type MapShape = Pick<MapFile, 'size' | 'outline'>;

const EDGE_MARGIN = 4; // Sea between the outermost hexes and the edge of the world

/** Whether a hex belongs to the map, going by its shape. */
export function isInsideOutline({ size, outline }: MapShape, [q, r]: AxialCoord): boolean {
  if (outline?.shape === 'hex') {
    const radius = Math.floor((size / 2 - EDGE_MARGIN) / (SQRT3 * HEX_R));
    return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= radius;
  }
  const { x, z } = hexToWorld(q, r);
  const { width, depth } = outline ?? { width: size, depth: size };
  return Math.abs(x) <= width / 2 - EDGE_MARGIN && Math.abs(z) <= depth / 2 - EDGE_MARGIN;
}

export function outlineCorners({ size, outline }: MapShape): [number, number][] {
  const h = size / 2;
  if (outline?.shape === 'hex') {
    const d = (h * SQRT3) / 2;
    return [[h, 0], [h / 2, d], [-h / 2, d], [-h, 0], [-h / 2, -d], [h / 2, -d]];
  }
  const [x, z] = outline ? [outline.width / 2, outline.depth / 2] : [h, h];
  return [[x, z], [-x, z], [-x, -z], [x, -z]];
}

export function describeSize({ size, outline }: MapShape): string {
  if (outline?.shape === 'hex') return `hexagon ${size} m`;
  return `${outline?.width ?? size}×${outline?.depth ?? size} m`;
}

function edgeBetween(a: AxialCoord, b: AxialCoord): number {
  return HEX_NEIGHBOR_DIRS.findIndex(([dq, dr]) => a[0] + dq === b[0] && a[1] + dr === b[1]);
}

function buildCells(file: MapFile): HexCell[] {
  const cells: HexCell[] = [];
  const byKey = new Map<string, HexCell>();
  for (const row of file.rows) {
    for (let i = 0; i < row.ground.length; i++) {
      if (row.ground[i] === '.') continue;
      const q = row.q + i;
      const { x: cx, z: cz } = hexToWorld(q, row.r);
      const level = parseInt(row.level[i], 36) / 2;
      const biome = GROUND_CODES[row.ground[i]];
      const cell: HexCell = { q, r: row.r, cx, cz, level, height: level * LEVEL_TO_METERS, biome };
      cells.push(cell);
      byKey.set(hexKey(q, row.r), cell);
    }
  }
  const neighbor = (cell: HexCell, e: number) =>
    byKey.get(hexKey(cell.q + HEX_NEIGHBOR_DIRS[e][0], cell.r + HEX_NEIGHBOR_DIRS[e][1]));

  // Beach tiles face whichever sides have water, or the sea outside the map
  const coastMasks = new Map<HexCell, number>();
  for (const cell of cells) {
    if (cell.biome !== 'coast') continue;
    let mask = 0;
    for (let e = 0; e < 6; e++) {
      const nb = neighbor(cell, e);
      if (!nb || nb.biome === 'water') mask |= 1 << e;
    }
    coastMasks.set(cell, mask);
  }
  for (const [cell, mask] of coastMasks) {
    const sides = mask.toString(2).replace(/0/g, '').length;
    if (sides === 0) cell.biome = 'grass';
    else if (sides >= 5) cell.biome = 'water'; // There is no beach tile for this
    else cell.waterEdgeMask = mask;
  }

  const roadCells = new Set<HexCell>();
  for (const road of file.roads) {
    road.forEach((coord, i) => {
      const cell = byKey.get(hexKey(...coord))!;
      if (cell.biome === 'water' || cell.biome === 'coast') return;
      cell.biome = 'road';
      roadCells.add(cell);
      for (const other of [road[i - 1], road[i + 1]]) {
        if (other) cell.roadEdgeMask = (cell.roadEdgeMask ?? 0) | (1 << edgeBetween(coord, other));
      }
    });
  }
  for (const cell of roadCells) cell.roadEdgeMask ??= 0b100100;

  const makeRamp = (cell: HexCell, lowLevel: number, highLevel: number, lowEdge: number) => {
    cell.roadSlope = { lowLevel, highLevel, lowEdge };
    cell.level = (lowLevel + highLevel) / 2;
    cell.height = cell.level * LEVEL_TO_METERS;
  };
  // A straight road hex between a higher and a lower one becomes a ramp
  for (const cell of roadCells) {
    const ports = [0, 1, 2, 3, 4, 5].filter((e) => cell.roadEdgeMask! & (1 << e));
    if (ports.length !== 2 || ports[0] + 3 !== ports[1]) continue;
    const a = neighbor(cell, ports[0]);
    const b = neighbor(cell, ports[1]);
    if (a?.biome !== 'road' || b?.biome !== 'road') continue;
    const diff = b.level - a.level;
    if (Math.abs(diff) < 0.45 || Math.abs(diff) > 1.05) continue;
    makeRamp(cell, Math.min(a.level, b.level), Math.max(a.level, b.level), diff > 0 ? ports[0] : ports[1]);
  }
  // A step without a hex in between is evened out on the upper hex
  for (const cell of roadCells) {
    if (cell.roadSlope) continue;
    for (let e = 0; e < 6; e++) {
      if (!(cell.roadEdgeMask! & (1 << e))) continue;
      const low = neighbor(cell, e);
      const behind = neighbor(cell, (e + 3) % 6);
      if (low?.biome !== 'road' || low.roadSlope || cell.level - low.level < 0.45) continue;
      if (behind?.biome !== 'road' || Math.abs(behind.level - cell.level) >= 0.1) continue;
      makeRamp(cell, low.level, low.level + Math.min(1.0, cell.level - low.level), e);
      break;
    }
  }
  return cells;
}

export function createMapFromFile(file: MapFile): WorldMapData {
  const hexCells = buildCells(file);
  const { getCell, getNeighbor, getHeight, getNormal } = createHexGridQueries(hexCells, file.size);

  // The player sees their own base from the start
  const staticVisionSources: MapVisionSource[] = [];
  const addVision = (x: number, z: number, vision: { radius: number; height: number }) =>
    staticVisionSources.push({ x, z, y: getHeight(x, z) + vision.height, radius: vision.radius });
  for (const b of file.buildings) {
    const { vision } = MAP_BUILDINGS[b.kind];
    if (b.team === 'blue' && vision) addVision(b.x, b.z, vision);
  }
  for (const m of file.goldMines) if (m.owner === 'blue') addVision(m.x, m.z, PLAYER_MINE_VISION);

  const minimapLandmarks: MinimapLandmark[] = [
    ...file.buildings
      .filter((b) => b.kind === 'keep')
      .map(({ x, z, team }): MinimapLandmark =>
        team === 'blue'
          ? { x, z, color: '#38bdf8', size: 8, shape: 'square' }
          : { x, z, color: '#f87171', size: 8, shape: 'square', requiresExplored: true }
      ),
    ...file.goldMines.map(({ x, z, owner }): MinimapLandmark => ({
      x,
      z,
      color: '#facc15',
      size: 6,
      shape: 'diamond',
      ...(owner === 'blue' ? {} : { requiresExplored: true }),
    })),
  ];

  const workersOf = (team: UnitTeam) =>
    file.units.flatMap(({ team: t, ...u }) => {
      if (t !== team || u.type !== 'worker') return [];
      const { type: _type, ...spawn } = u;
      return [spawn];
    });

  return {
    id: file.id,
    name: file.name,
    subtitle: file.subtitle,
    mapSize: file.size,
    halfMap: file.size / 2,
    sizeLabel: describeSize(file),
    outline: outlineCorners(file),
    hexCells,
    getHexCell: getCell,
    getHexNeighbor: getNeighbor,
    getTerrainHeight: getHeight,
    getTerrainNormal: getNormal,
    cameraPresets: file.cameras,
    defaultCameraId: file.cameras[0].id,
    staticVisionSources,
    workerSpawns: workersOf('blue'),
    enemyWorkerSpawns: workersOf('red'),
    enemyUnitSpawns: file.units.flatMap(({ type, x, z, yaw }) => (type === 'worker' ? [] : [{ x, z, yaw, unitType: type }])),
    minimapLandmarks,
    shadowExtent: Math.round(file.size * 0.58),
    maxCameraDist: Math.round(file.size * 0.66),
    dayCycle: file.dayCycle,
  };
}
