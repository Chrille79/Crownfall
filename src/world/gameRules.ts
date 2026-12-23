import { PLAYER_TEAM, TEAM_INFO, type UnitTeam } from './teams';
import type { UnitType } from './units/types';

// Balance numbers that hold on every map. Map files only say what stands where.

export const GOLD_PER_MINE = 3000;
export const STONE_PER_DEPOSIT = 140;
export const STARTING_FOOD_CAPACITY = 12;
export const MAX_TRAINING_QUEUE = 5; // Per building

/** Buildings that can stand on a map from the start. */
export type MapBuildingKind = 'keep' | 'farm' | 'tower' | 'lumbermill';

export const BUILDING_STATS: Record<
  MapBuildingKind | 'barracks' | 'archeryrange' | 'church',
  { maxHp: number; foodBonus: number; trains?: UnitType }
> = {
  keep: { maxHp: 6400, foodBonus: 0, trains: 'worker' },
  farm: { maxHp: 625, foodBonus: 6 },
  barracks: { maxHp: 1250, foodBonus: 0, trains: 'knight' },
  archeryrange: { maxHp: 1000, foodBonus: 0, trains: 'archer' },
  church: { maxHp: 1000, foodBonus: 0, trains: 'priest' },
  tower: { maxHp: 1000, foodBonus: 0 },
  lumbermill: { maxHp: 700, foodBonus: 0 },
};

export interface MapBuildingRules {
  name: string;
  ownName?: string; // What the player's own is called, if not the same
  neuter?: boolean; // Goes with TeamInfo.neuterLabel
  asset: string; // See teamAsset
  scale: number;
  radius: number; // Hit radius
  clearance: number; // Nothing can be built this close
  bountyGold: number;
  vision?: { radius: number; height: number }; // Sight for the player from the start
}

export const MAP_BUILDINGS: Record<MapBuildingKind, MapBuildingRules> = {
  keep: {
    name: 'Slott',
    ownName: 'Slottet',
    neuter: true,
    asset: 'buildings/{team}/building_castle_{team}.gltf',
    scale: 4.3,
    radius: 5.8,
    clearance: 7.5,
    bountyGold: 200,
    vision: { radius: 32, height: 4 },
  },
  farm: {
    name: 'Väderkvarn',
    asset: 'buildings/{team}/building_windmill_{team}.gltf',
    scale: 3.65,
    radius: 3.5,
    clearance: 4.2,
    bountyGold: 35,
  },
  tower: {
    name: 'Vakttorn',
    neuter: true,
    asset: 'buildings/{team}/building_tower_B_{team}.gltf',
    scale: 3.5,
    radius: 3.4,
    clearance: 4.2,
    bountyGold: 50,
    vision: { radius: 18, height: 3 },
  },
  lumbermill: {
    name: 'Brädgård',
    asset: 'buildings/{team}/building_lumbermill_{team}.gltf',
    scale: 3.65,
    radius: 3.8,
    clearance: 4.6,
    bountyGold: 40,
  },
};

export function mapBuildingName(kind: MapBuildingKind, team: UnitTeam): string {
  const { name, ownName, neuter } = MAP_BUILDINGS[kind];
  if (team === PLAYER_TEAM) return ownName ?? name;
  return `${neuter ? TEAM_INFO[team].neuterLabel : TEAM_INFO[team].label} ${name}`;
}

export type MineOwner = UnitTeam | 'neutral';

const baseMine = (team: UnitTeam) => ({ asset: `buildings/${team}/building_mine_${team}.gltf`, scale: 3.9, clearance: 5.8 });

/** Base mines are painted in the owner's colour; the ones up for grabs are yellow and slightly larger. */
export const MINE_MODELS: Record<MineOwner, { asset: string; scale: number; clearance: number }> = {
  blue: baseMine('blue'),
  red: baseMine('red'),
  green: baseMine('green'),
  yellow: baseMine('yellow'),
  neutral: { asset: 'buildings/yellow/building_mine_yellow.gltf', scale: 4.0, clearance: 6.2 },
};
export const PLAYER_MINE_VISION = { radius: 18, height: 2 };
