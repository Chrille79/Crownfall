import { HEX_NEIGHBOR_DIRS, hexKey, hexToWorld, worldToHex } from '../world/mapData';
import { type AxialCoord, MAP_FILE_FORMAT, type MapFile, type MapOutline, type MapRow, describeSize, isInsideOutline } from '../world/mapFile';

// ============================================================================
// THE MAP BEING EDITED
// ============================================================================
// A state is never changed in place: every operation returns a new one that shares whatever it
// left alone. That makes undo a list of states, and shows what has to be redrawn.
// ============================================================================

export interface EditCell {
  ground: string; // See GROUND_CODES
  level: number; // Half levels; 2 is the ordinary meadow
}

export type ItemKind = 'buildings' | 'goldMines' | 'stones' | 'units' | 'props' | 'torches';
export type Item = { [K in ItemKind]: { kind: K; data: MapFile[K][number] } }[ItemKind];
export interface EditTree {
  type: 'oak' | 'pine';
  x: number;
  z: number;
  size: number;
}

export interface MapState {
  id: string;
  name: string;
  subtitle: string;
  size: number;
  outline?: MapOutline;
  seed: number;
  cells: ReadonlyMap<string, EditCell>;
  roads: readonly AxialCoord[][];
  items: readonly Item[];
  trees: readonly EditTree[];
  cameras: MapFile['cameras'];
  clearings: MapFile['clearings'];
}

export const BASE_LEVEL = 2;
export const MAX_LEVEL = 12;
const ITEM_KINDS: ItemKind[] = ['buildings', 'goldMines', 'stones', 'units', 'props', 'torches'];
const round2 = (v: number) => Math.round(v * 100) / 100;
const round4 = (v: number) => Math.round(v * 10000) / 10000;

export const parseHexKey = (key: string) => key.split(',').map(Number) as AxialCoord;

// ---------------------------------------------------------------- To and from map files

export function stateFromFile(file: MapFile): MapState {
  const cells = new Map<string, EditCell>();
  for (const row of file.rows) {
    for (let i = 0; i < row.ground.length; i++) {
      if (row.ground[i] === '.') continue;
      cells.set(hexKey(row.q + i, row.r), { ground: row.ground[i], level: parseInt(row.level[i], 36) });
    }
  }
  return {
    id: file.id,
    name: file.name,
    subtitle: file.subtitle,
    size: file.size,
    outline: file.outline,
    seed: file.seed,
    cells,
    roads: file.roads,
    items: ITEM_KINDS.flatMap((kind) => file[kind].map((data) => ({ kind, data }) as Item)),
    trees: (['oak', 'pine'] as const).flatMap((type) => file.trees[type].map(([x, z, size]) => ({ type, x, z, size }))),
    cameras: file.cameras,
    clearings: file.clearings,
  };
}

export function stateToFile(state: MapState): MapFile {
  const byRow = new Map<number, number[]>();
  for (const key of state.cells.keys()) {
    const [q, r] = parseHexKey(key);
    const row = byRow.get(r);
    if (row) row.push(q);
    else byRow.set(r, [q]);
  }
  const rows: MapRow[] = [...byRow]
    .sort(([a], [b]) => a - b)
    .map(([r, qs]) => {
      const first = Math.min(...qs);
      const row: MapRow = { r, q: first, ground: '', level: '' };
      for (let q = first; q <= Math.max(...qs); q++) {
        const cell = state.cells.get(hexKey(q, r));
        row.ground += cell?.ground ?? '.';
        row.level += cell ? cell.level.toString(36) : '0';
      }
      return row;
    });
  const itemsOf = <K extends ItemKind>(kind: K) =>
    state.items.filter((i) => i.kind === kind).map((i) => i.data) as MapFile[K];
  const treesOf = (type: EditTree['type']) =>
    state.trees.filter((t) => t.type === type).map(({ x, z, size }): [number, number, number] => [x, z, size]);
  return {
    format: MAP_FILE_FORMAT,
    id: state.id,
    name: state.name,
    subtitle: state.subtitle,
    size: state.size,
    ...(state.outline && { outline: state.outline }),
    seed: state.seed,
    cameras: state.cameras,
    rows,
    roads: state.roads as AxialCoord[][],
    buildings: itemsOf('buildings'),
    goldMines: itemsOf('goldMines'),
    stones: itemsOf('stones'),
    units: itemsOf('units'),
    props: itemsOf('props'),
    torches: itemsOf('torches'),
    clearings: state.clearings,
    trees: { oak: treesOf('oak'), pine: treesOf('pine') },
  };
}

/** One line per thing on the map, so that git shows what changed. */
export function formatMapFile(file: MapFile): string {
  const inline = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`;
    if (v && typeof v === 'object') {
      const fields = Object.entries(v).filter(([, x]) => x !== undefined);
      return `{${fields.map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')}}`;
    }
    return JSON.stringify(v);
  };
  const list = (items: string[], indent: string) =>
    items.length ? `[\n${items.map((s) => `${indent}  ${s}`).join(',\n')}\n${indent}]` : '[]';
  const treeLines = (trees: [number, number, number][]) => {
    const lines: string[] = [];
    for (let i = 0; i < trees.length; i += 6) {
      lines.push(trees.slice(i, i + 6).map((t) => JSON.stringify(t)).join(', '));
    }
    return list(lines, '    ');
  };
  const { trees, ...rest } = file;
  const fields = Object.entries(rest).map(([key, value]) => {
    if (!Array.isArray(value)) return `  "${key}": ${JSON.stringify(value)}`;
    const compact = key === 'rows' || key === 'roads';
    return `  "${key}": ${list(value.map((v) => (compact ? JSON.stringify(v) : inline(v))), '  ')}`;
  });
  fields.push(`  "trees": {\n    "oak": ${treeLines(trees.oak)},\n    "pine": ${treeLines(trees.pine)}\n  }`);
  return `{\n${fields.join(',\n')}\n}\n`;
}

// ---------------------------------------------------------------- Symmetry

export type Symmetry = 'none' | 'rotate' | 'mirrorX' | 'mirrorZ';

export function mirrorPoint(sym: Symmetry, x: number, z: number): [number, number] {
  return [sym === 'mirrorZ' || sym === 'none' ? x : -x, sym === 'mirrorX' || sym === 'none' ? z : -z];
}

export function mirrorHex(sym: Symmetry, [q, r]: AxialCoord): AxialCoord {
  if (sym === 'rotate') return [-q, -r];
  if (sym === 'mirrorX') return [-q - r, r];
  if (sym === 'mirrorZ') return [q + r, -r];
  return [q, r];
}

const swapTeam = (s: string) => s.replace(/blue|red/g, (t) => (t === 'blue' ? 'red' : 'blue'));

/** The same thing on the other side of the map, for the other team. */
export function mirrorItem(sym: Symmetry, item: Item): Item {
  const turn = (yaw: number) => (sym === 'rotate' ? yaw + Math.PI : sym === 'mirrorX' ? -yaw : Math.PI - yaw);
  const mirrored = transformItem(item, (x, z) => mirrorPoint(sym, x, z), turn);
  if (mirrored.kind === 'buildings') mirrored.data.team = mirrored.data.team === 'blue' ? 'red' : 'blue';
  if (mirrored.kind === 'units' && mirrored.data.type === 'worker') {
    mirrored.data.team = mirrored.data.team === 'blue' ? 'red' : 'blue';
  }
  if (mirrored.kind === 'goldMines' && mirrored.data.owner !== 'neutral') {
    mirrored.data.owner = mirrored.data.owner === 'blue' ? 'red' : 'blue';
  }
  if (mirrored.kind === 'props') mirrored.data.model = swapTeam(mirrored.data.model);
  return mirrored;
}

function transformItem(item: Item, point: (x: number, z: number) => [number, number], turn: (yaw: number) => number): Item {
  const copy = structuredClone(item);
  const move = (x: number, z: number) => point(x, z).map(round2) as [number, number];
  [copy.data.x, copy.data.z] = move(copy.data.x, copy.data.z);
  if ('yaw' in copy.data) {
    const yaw = turn(copy.data.yaw);
    if (yaw !== copy.data.yaw) copy.data.yaw = round4(Math.atan2(Math.sin(yaw), Math.cos(yaw)));
  }
  if (copy.kind === 'buildings' && copy.data.dropoff) copy.data.dropoff = move(...copy.data.dropoff);
  if (copy.kind === 'goldMines') copy.data.entrance = move(...copy.data.entrance);
  return copy;
}

/** Moves to (x, z) and turns by `turn`; the place where workers go in comes along. */
export function placeItemAt(item: Item, x: number, z: number, turn = 0): Item {
  const { x: ox, z: oz } = item.data;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  return transformItem(
    item,
    (px, pz) => {
      const dx = px - ox;
      const dz = pz - oz;
      return [x + dx * cos + dz * sin, z - dx * sin + dz * cos];
    },
    (yaw) => yaw + turn
  );
}

const itemType = (item: Item): string => {
  switch (item.kind) {
    case 'buildings':
      return item.data.kind + item.data.team;
    case 'goldMines':
      return item.data.owner;
    case 'units':
      return item.data.type + item.data.team;
    case 'props':
      return item.data.model;
    default:
      return '';
  }
};

/** The item standing where the mirror image of `item` belongs, if there is one. */
export function findTwin(state: MapState, sym: Symmetry, item: Item): Item | null {
  if (sym === 'none') return null;
  const want = mirrorItem(sym, item);
  return (
    state.items.find(
      (i) =>
        i !== item &&
        i.kind === item.kind &&
        itemType(i) === itemType(want) &&
        Math.hypot(i.data.x - want.data.x, i.data.z - want.data.z) < 0.75
    ) ?? null
  );
}

// ---------------------------------------------------------------- Hexes

export function hexesWithin([cq, cr]: AxialCoord, radius: number): AxialCoord[] {
  const out: AxialCoord[] = [];
  for (let dq = -radius; dq <= radius; dq++) {
    for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) {
      out.push([cq + dq, cr + dr]);
    }
  }
  return out;
}

/** Neighbouring hexes in a straight line from a to b, both included. */
export function hexLine(a: AxialCoord, b: AxialCoord): AxialCoord[] {
  const dq = b[0] - a[0];
  const dr = b[1] - a[1];
  const steps = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  const from = hexToWorld(...a);
  const to = hexToWorld(...b);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = steps ? i / steps : 0;
    // The nudge keeps points that fall exactly between two hexes on one side
    const { q, r } = worldToHex(from.x + (to.x - from.x) * t + 1e-4, from.z + (to.z - from.z) * t + 2e-4);
    return [q, r];
  });
}

const neighborKeys = (key: string) => {
  const [q, r] = parseHexKey(key);
  return HEX_NEIGHBOR_DIRS.map(([dq, dr]) => hexKey(q + dq, r + dr));
};

/** Beach tiles exist for one to four wet sides in a row. */
const hasBeachTile = (wet: boolean[]) => {
  const sides = wet.filter(Boolean).length;
  const starts = wet.filter((w, i) => w && !wet[(i + 5) % 6]).length;
  return sides <= 4 && starts === 1;
};

const ROCK = 'cpmh';
const DEFAULT_LEVELS: Record<string, number> = { w: BASE_LEVEL, s: BASE_LEVEL, h: 4, c: 4, p: 4, m: 4 };

/** Paints ground on hexes; '.' takes them away and leaves open sea. */
export function paintGround(state: MapState, keys: string[], ground: string, autoShore: boolean): MapState {
  const cells = new Map(state.cells);
  for (const key of keys) {
    if (ground === '.') {
      cells.delete(key);
      continue;
    }
    const old = cells.get(key);
    const keepLevel = old && !ROCK.includes(old.ground) ? old.level : BASE_LEVEL;
    cells.set(key, { ground, level: DEFAULT_LEVELS[ground] ?? keepLevel });
  }
  let next: MapState = { ...state, cells };
  if ('.ws'.includes(ground)) next = eraseRoads(next, new Set(keys));
  if (!'gsk'.includes(ground)) next = eraseTreesOn(next, new Set(keys));

  if (autoShore) {
    const onRoad = new Set(next.roads.flatMap((road) => road.map(([q, r]) => hexKey(q, r))));
    for (const key of new Set(keys.flatMap((k) => [k, ...neighborKeys(k)]))) {
      const cell = cells.get(key);
      if (!cell || (cell.ground !== 'g' && cell.ground !== 's')) continue;
      const beach =
        cell.level === BASE_LEVEL &&
        !onRoad.has(key) &&
        hasBeachTile(neighborKeys(key).map((n) => (cells.get(n)?.ground ?? 'w') === 'w'));
      cells.set(key, { ground: beach ? 's' : 'g', level: cell.level });
    }
  }
  return next;
}

/** Water and beaches always lie at the ordinary height. */
export function setLevels(state: MapState, keys: string[], levelFor: (old: number) => number): MapState {
  const cells = new Map(state.cells);
  for (const key of keys) {
    const cell = cells.get(key);
    if (!cell || 'ws'.includes(cell.ground)) continue;
    cells.set(key, { ...cell, level: Math.max(BASE_LEVEL, Math.min(MAX_LEVEL, levelFor(cell.level))) });
  }
  return { ...state, cells };
}

// ---------------------------------------------------------------- Roads

const edgeKey = (a: AxialCoord, b: AxialCoord) => [hexKey(...a), hexKey(...b)].sort().join('>');

/** Adds the parts of `path` that aren't road already. */
export function addRoad(state: MapState, path: AxialCoord[]): MapState {
  const known = new Set(state.roads.flatMap((road) => road.slice(1).map((to, i) => edgeKey(road[i], to))));
  const added: AxialCoord[][] = [];
  let chain: AxialCoord[] = [];
  const endChain = () => {
    if (chain.length > 1) added.push(chain);
    chain = [];
  };
  path.forEach((hex, i) => {
    const cell = state.cells.get(hexKey(...hex));
    if (!cell || 'ws'.includes(cell.ground)) return endChain();
    if (chain.length > 0) {
      const edge = edgeKey(path[i - 1], hex);
      if (known.has(edge)) endChain();
      known.add(edge);
    }
    chain.push(hex);
  });
  endChain();
  return added.length ? { ...state, roads: [...state.roads, ...added] } : state;
}

export function eraseRoads(state: MapState, keys: ReadonlySet<string>): MapState {
  if (!state.roads.some((road) => road.some((h) => keys.has(hexKey(...h))))) return state;
  const roads = state.roads.flatMap((road) => {
    const parts: AxialCoord[][] = [[]];
    for (const hex of road) {
      if (keys.has(hexKey(...hex))) parts.push([]);
      else parts[parts.length - 1].push(hex);
    }
    return parts.filter((p) => p.length > 1);
  });
  return { ...state, roads };
}

// ---------------------------------------------------------------- Trees and items

const treeHex = (t: EditTree) => {
  const { q, r } = worldToHex(t.x, t.z);
  return hexKey(q, r);
};

export function eraseTreesOn(state: MapState, keys: ReadonlySet<string>): MapState {
  const trees = state.trees.filter((t) => !keys.has(treeHex(t)));
  return trees.length === state.trees.length ? state : { ...state, trees };
}

const TREE_SPACING = 1.7;

/** Fills hexes up to `perHex` trees each. The mirror image gets the same trees. */
export function plantTrees(
  state: MapState,
  hexes: AxialCoord[],
  type: 'oak' | 'pine' | 'mixed',
  perHex: number,
  sym: Symmetry
): MapState {
  const trees = [...state.trees];
  const counts = new Map<string, number>();
  for (const t of trees) counts.set(treeHex(t), (counts.get(treeHex(t)) ?? 0) + 1);
  const onRoad = new Set(state.roads.flatMap((road) => road.map(([q, r]) => hexKey(q, r))));
  const blocked = state.items.map((i) => ({ x: i.data.x, z: i.data.z, r: itemRadius(i) + 1.2 }));
  // Three trees close a hex, so nobody may stand in one that is planted
  const occupied = new Set(
    state.items.flatMap(({ kind, data }) => {
      const { q, r } = worldToHex(data.x, data.z);
      return kind === 'units' ? [hexKey(q, r)] : [];
    })
  );
  const fits = (x: number, z: number, key: string) => {
    const cell = state.cells.get(key);
    const at = worldToHex(x, z);
    return (
      cell !== undefined &&
      'gk'.includes(cell.ground) &&
      hexKey(at.q, at.r) === key &&
      !onRoad.has(key) &&
      !occupied.has(key) &&
      trees.every((t) => Math.hypot(t.x - x, t.z - z) >= TREE_SPACING) &&
      blocked.every((b) => Math.hypot(b.x - x, b.z - z) >= b.r)
    );
  };
  for (const hex of hexes) {
    const key = hexKey(...hex);
    const center = hexToWorld(...hex);
    for (let tries = 0; tries < 24 && (counts.get(key) ?? 0) < perHex; tries++) {
      const x = round2(center.x + (Math.random() - 0.5) * 4.4);
      const z = round2(center.z + (Math.random() - 0.5) * 5);
      if (!fits(x, z, key)) continue;
      const tree: EditTree = {
        type: type === 'mixed' ? (Math.random() < 0.5 ? 'oak' : 'pine') : type,
        x,
        z,
        size: round2(2.7 + Math.random() * 1.6),
      };
      trees.push(tree);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (sym === 'none') continue;
      const [mx, mz] = mirrorPoint(sym, x, z);
      const mirrorKey = hexKey(...mirrorHex(sym, hex));
      if (mirrorKey === key ? !fits(mx, mz, key) : !fits(mx, mz, mirrorKey)) continue;
      trees.push({ ...tree, x: mx, z: mz });
      counts.set(mirrorKey, (counts.get(mirrorKey) ?? 0) + 1);
    }
  }
  return trees.length === state.trees.length ? state : { ...state, trees };
}

/** How much room an item takes, for picking it and for keeping other things away. */
export function itemRadius(item: Item): number {
  switch (item.kind) {
    case 'buildings':
      return { keep: 5.8, farm: 3.2, tower: 2.8, lumbermill: 3.4 }[item.data.kind];
    case 'goldMines':
      return 4.2;
    case 'stones':
      return 1.8;
    case 'props':
      return Math.max(1, Math.min(2.6, item.data.clearance ?? 1));
    default:
      return 1;
  }
}

/** A team has one keep and at most one lumber mill from the start. */
export const isUnique = (item: Item) =>
  item.kind === 'buildings' && (item.data.kind === 'keep' || item.data.kind === 'lumbermill');
export const isKeep = (item: Item) => item.kind === 'buildings' && item.data.kind === 'keep';

/** Puts items on the map, in place of `replaced`. A new keep or lumber mill replaces the team's old one. */
export function putItems(state: MapState, added: Item[], replaced: (Item | null)[] = []): MapState {
  const uniques = new Set(added.filter(isUnique).map(itemType));
  const gone = new Set<Item | null>([
    ...replaced,
    ...state.items.filter((i) => isUnique(i) && uniques.has(itemType(i))),
  ]);
  // The camera that shows a base follows its keep
  let { cameras } = state;
  for (const item of added) {
    if (item.kind !== 'buildings' || item.data.kind !== 'keep') continue;
    const old = state.items.find((i) => isKeep(i) && itemType(i) === itemType(item));
    if (!old) continue;
    const id = `${item.data.team}_base`;
    const dx = item.data.x - old.data.x;
    const dz = item.data.z - old.data.z;
    cameras = cameras.map((c) =>
      c.id === id ? { ...c, target: [round2(c.target[0] + dx), c.target[1], round2(c.target[2] + dz)] } : c
    );
  }
  return { ...state, cameras, items: [...state.items.filter((i) => !gone.has(i)), ...added] };
}

/** Keeps can be moved but not removed: without them there is no match. */
export function removeItems(state: MapState, removed: (Item | null)[]): MapState {
  const items = state.items.filter((i) => isKeep(i) || !removed.includes(i));
  return items.length === state.items.length ? state : { ...state, items };
}

// ---------------------------------------------------------------- A new map

export const MAP_SIZES = [140, 180, 220, 260];
export const HEX_MAP_SIZES = [180, 220, 260]; // Two bases need the room

/** An island with two finished bases, so that a new map can be played right away. */
export function createNewMap(name: string, shape: Pick<MapState, 'size' | 'outline'>): MapState {
  const { size, outline } = shape;
  const isHex = outline?.shape === 'hex';
  const half = size / 2;
  const { width, depth } = outline?.shape === 'rect' ? outline : { width: size, depth: size };
  const reach = Math.ceil(size / 4) + 2;
  const inside = hexesWithin([0, 0], reach * 2).filter((h) => isInsideOutline(shape, h));
  const keys = inside.map((h) => hexKey(...h));
  // In opposite corners
  const [kx, kz] = isHex ? [-(half - 34), 0] : [-(width / 2 - 34), depth / 2 - 38];
  const camera = (id: string, label: string, x: number, z: number, distance: number) => ({
    id,
    label,
    target: [x, 3.5, z] as [number, number, number],
    distance,
    yaw: 0.48,
    pitch: 0.74,
  });
  let state: MapState = {
    id: '',
    name,
    subtitle: `Egen karta · ${describeSize(shape)}`,
    size,
    outline,
    seed: Math.floor(Math.random() * 100000),
    cells: new Map(),
    roads: [],
    items: [],
    trees: [],
    cameras: [
      camera('blue_base', 'Blå bas', kx + 6, kz - 6, 66),
      camera('center', 'Mitten', 0, 0, 88),
      camera('red_base', 'Röd bas', -kx - 6, -kz + 6, 66),
    ],
    clearings: [],
  };
  state = paintGround(state, keys, 'g', true);

  const worker = (dx: number, dz: number, yaw: number, role: 'wood' | 'stone' | 'gold'): Item => ({
    kind: 'units',
    data: { team: 'blue', type: 'worker', x: kx + dx, z: kz + dz, yaw, role },
  });
  const stone = (dx: number, dz: number, stoneSize: number, yaw: number): Item => ({
    kind: 'stones',
    data: { x: kx + dx, z: kz + dz, size: stoneSize, yaw },
  });
  const blue: Item[] = [
    { kind: 'buildings', data: { kind: 'keep', team: 'blue', x: kx, z: kz, yaw: 2.3562 } },
    { kind: 'buildings', data: { kind: 'lumbermill', team: 'blue', x: kx + 11, z: kz + 6, yaw: 0.58 } },
    { kind: 'buildings', data: { kind: 'farm', team: 'blue', x: kx + 21, z: kz + 2, yaw: 0.55 } },
    newGoldMine('blue', kx - 12, kz - 18, 0.852),
    isHex ? newGoldMine('neutral', half * -0.15, half * -0.66, 0.2235) : newGoldMine('neutral', kx - 6, -kz, 0.9828),
    stone(-1, -26, 11.2, 0),
    stone(-5, -29, 12.6, 1.25),
    stone(-9, -26, 10.4, 2.5),
    stone(2, -29, 9.8, 3.75),
    worker(16, 9, 2.6, 'wood'),
    worker(12, 11, -2.9, 'wood'),
    worker(5, 11, -2.1, 'wood'),
    worker(-3, -17, -0.6, 'stone'),
    worker(-6, -11, -0.9, 'gold'),
  ];
  state = putItems(state, [...blue, ...blue.map((i) => mirrorItem('rotate', i))]);

  const front = worldToHex(kx + 8, kz - 8);
  const toMiddle = hexLine([front.q, front.r], [0, 0]);
  state = addRoad(state, [...toMiddle, ...toMiddle.slice(0, -1).reverse().map((h) => mirrorHex('rotate', h))]);

  // Woods behind the lumber mill and out on the flanks
  const woods: [number, number, number][] = [
    [kx + 12, kz + 25, 2],
    [kx + 24, kz + 24, 2],
    [kx + 36, kz + 22, 2],
    ...((isHex
      ? [
          [half * -0.48, half * -0.58, 3],
          [half * -0.3, half * 0.62, 3],
          [half * -0.12, half * -0.3, 2],
        ]
      : [
          [kx - 2, Math.min(kz * 0.1, kz - 45), 3],
          [kx * 0.1, kz + 6, 3],
          [kx * 0.45, kz * -0.15, 2],
        ]) as [number, number, number][]),
  ];
  for (const [x, z, radius] of woods) {
    const { q, r } = worldToHex(x, z);
    state = plantTrees(state, hexesWithin([q, r], radius), 'mixed', 3, 'rotate');
  }
  return state;
}

export function newGoldMine(owner: 'blue' | 'red' | 'neutral', x: number, z: number, yaw: number): Item {
  const entrance: [number, number] = [round2(x + Math.sin(yaw) * 4.6), round2(z + Math.cos(yaw) * 4.6)];
  return { kind: 'goldMines', data: { owner, x, z, yaw, entrance } };
}

/** File name for a map: "Åsnans ö" becomes asnans_o. */
export function idFromName(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'karta'
  );
}
