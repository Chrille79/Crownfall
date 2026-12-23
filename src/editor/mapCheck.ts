import { STARTING_FOOD_CAPACITY } from '../world/gameRules';
import { type MapFile, parseMapFile } from '../world/mapFile';
import type { WorldPropsResult } from '../world/propsAndBuildings';
import type { UnitTeam } from '../world/units/types';
import { UNIT_COSTS } from '../world/units/types';
import { type WorldMapData, createHexNavigation } from '../world/worldMap';
import { type Item, itemRadius } from './mapDoc';

export interface MapIssue {
  level: 'error' | 'warning'; // Errors make the map unplayable
  text: string;
  at?: { x: number; z: number };
}

const HOME_RANGE = 45; // How far from the keep a base's resources should lie
const MINE_REACH = 5.5; // Workers make do with a spot this close to the entrance, as in units/gathering.ts
const TEAM_NAMES: Record<UnitTeam, string> = { blue: 'Blå', red: 'Röd' };

/** Looks for what would spoil a match, with the same pathfinding as the game. */
export function checkMap(file: MapFile, map: WorldMapData, props: WorldPropsResult, items: readonly Item[]): MapIssue[] {
  const issues: MapIssue[] = [];
  const report = (level: MapIssue['level'], text: string, at?: { x: number; z: number }) =>
    issues.push({ level, text, at: at && { x: at.x, z: at.z } });

  try {
    parseMapFile({ ...file, id: file.id || 'new' });
  } catch (err) {
    report('error', err instanceof Error ? err.message : String(err));
  }

  const nav = createHexNavigation(map, props.colliders);
  nav.syncTrees(props.treeManager.trees);
  const blueHome = props.keepDropoffPos;
  const canMine = (from: { x: number; z: number }, { entrance: [x, z] }: { entrance: [number, number] }) =>
    nav.resolveReachable(from.x, from.z, x, z, MINE_REACH) !== null;
  const bases: [UnitTeam, { x: number; z: number }][] = [['blue', blueHome]];
  if (props.redBase) bases.push(['red', props.redBase.keepDropoffPos]);
  else report('warning', 'Rött slott saknas, så det finns ingen motståndare');

  for (const [team, home] of bases) {
    const name = TEAM_NAMES[team];
    if (!nav.isWalkablePoint(home.x, home.z)) {
      report('error', `${name}: det går inte att gå fram till slottet`, home);
      continue;
    }
    const isNear = (o: { x: number; z: number }) => Math.hypot(o.x - home.x, o.z - home.z) < HOME_RANGE;
    const canReach = (x: number, z: number) => nav.isReachable(home.x, home.z, x, z);

    if (!file.goldMines.some((m) => isNear(m) && canMine(home, m))) {
      report('error', `${name}: ingen guldgruva nära slottet går att nå`, home);
    }
    if (!file.stones.some((s) => isNear(s) && canReach(s.x, s.z))) {
      report('warning', `${name}: ingen sten nära slottet`, home);
    }
    const trees = [...file.trees.oak, ...file.trees.pine].filter(([x, z]) => isNear({ x, z })).length;
    if (trees < 15) report('warning', `${name}: ont om skog nära slottet (${trees} träd)`, home);

    const units = file.units.filter((u) => u.team === team);
    const workers = units.filter((u) => u.type === 'worker');
    if (workers.length === 0) report('error', `${name}: inga arbetare`, home);
    for (const w of workers) if (!canReach(w.x, w.z)) report('error', `${name}: en arbetare kommer inte hem till slottet`, w);
    const food = workers.reduce((sum, u) => sum + UNIT_COSTS[u.type].food, 0);
    if (food > STARTING_FOOD_CAPACITY) {
      report('warning', `${name}: fler arbetare än maten räcker till (${food} av ${STARTING_FOOD_CAPACITY})`, home);
    }
  }
  if (props.redBase) {
    const { x, z } = props.redBase.keepDropoffPos;
    if (!nav.isReachable(blueHome.x, blueHome.z, x, z)) report('error', 'Det går inte att gå mellan slotten', { x, z });
  }
  for (const { entrance: [x, z], owner } of file.goldMines) {
    if (owner === 'neutral' && !canMine(blueHome, { entrance: [x, z] })) {
      report('warning', 'En gul guldgruva går inte att nå', { x, z });
    }
  }

  const solid = items.filter((i) => i.kind === 'buildings' || i.kind === 'goldMines');
  for (const item of items) {
    const { x, z } = item.data;
    if (!nav.isDryGround(x, z)) {
      report('warning', 'Något står i vattnet eller på ett berg', item.data);
      continue;
    }
    if (item.kind !== 'buildings' && item.kind !== 'goldMines') continue;
    const reach = itemRadius(item) * 0.7;
    const y = map.getTerrainHeight(x, z);
    const isUneven = [0, 1, 2, 3, 4, 5].some((k) => {
      const a = (k * Math.PI) / 3;
      return Math.abs(map.getTerrainHeight(x + Math.cos(a) * reach, z + Math.sin(a) * reach) - y) > 0.9;
    });
    if (isUneven) report('warning', 'En byggnad står på ojämn mark', item.data);
  }
  solid.forEach((a, i) => {
    for (const b of solid.slice(i + 1)) {
      const gap = Math.hypot(a.data.x - b.data.x, a.data.z - b.data.z);
      if (gap < (itemRadius(a) + itemRadius(b)) * 0.8) report('warning', 'Två byggnader står i varandra', a.data);
    }
  });
  return issues.sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
}
