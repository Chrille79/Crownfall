import type { UnitTeam, UnitType } from './units/types';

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
  names: Record<UnitTeam, string>;
  asset: string; // '{team}' is replaced with the owner's colour
  scale: number;
  radius: number; // Hit radius
  clearance: number; // Nothing can be built this close
  bountyGold: number;
  vision?: { radius: number; height: number }; // Sight for the player from the start
}

export const MAP_BUILDINGS: Record<MapBuildingKind, MapBuildingRules> = {
  keep: {
    names: { blue: 'Slottet', red: 'Rött Slott' },
    asset: 'buildings/{team}/building_castle_{team}.gltf',
    scale: 4.3,
    radius: 5.8,
    clearance: 7.5,
    bountyGold: 200,
    vision: { radius: 32, height: 4 },
  },
  farm: {
    names: { blue: 'Väderkvarn', red: 'Röd Väderkvarn' },
    asset: 'buildings/{team}/building_windmill_{team}.gltf',
    scale: 3.65,
    radius: 3.5,
    clearance: 4.2,
    bountyGold: 35,
  },
  tower: {
    names: { blue: 'Vakttorn', red: 'Rött Vakttorn' },
    asset: 'buildings/{team}/building_tower_B_{team}.gltf',
    scale: 3.5,
    radius: 3.4,
    clearance: 4.2,
    bountyGold: 50,
    vision: { radius: 18, height: 3 },
  },
  lumbermill: {
    names: { blue: 'Brädgård', red: 'Röd Brädgård' },
    asset: 'buildings/{team}/building_lumbermill_{team}.gltf',
    scale: 3.65,
    radius: 3.8,
    clearance: 4.6,
    bountyGold: 40,
  },
};

export type MineOwner = UnitTeam | 'neutral';

/** Base mines are painted in the owner's colour; the ones up for grabs are yellow and slightly larger. */
export const MINE_MODELS: Record<MineOwner, { asset: string; scale: number; clearance: number }> = {
  blue: { asset: 'buildings/blue/building_mine_blue.gltf', scale: 3.9, clearance: 5.8 },
  red: { asset: 'buildings/red/building_mine_red.gltf', scale: 3.9, clearance: 5.8 },
  neutral: { asset: 'buildings/yellow/building_mine_yellow.gltf', scale: 4.0, clearance: 6.2 },
};
export const PLAYER_MINE_VISION = { radius: 18, height: 2 };
