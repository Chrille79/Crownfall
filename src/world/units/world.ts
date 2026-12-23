import type * as THREE from 'three';
import type { AssetBank } from '../assets';
import type { ConstructionSite } from '../construction';
import type { EconomyNodesManager } from '../economyNodes';
import type { EnemyBuilding, EnemyBuildingsManager } from '../enemyBuildings';
import { PLAYER_TEAM } from '../teams';
import type { SharedWorldUniforms } from '../terrain';
import type { InteractiveTreeManager } from '../treeManager';
import type { HexNavigation, StaticCollider, WorldMapData } from '../worldMap';
import type { CharacterAssets } from './assets';
import { CATAPULT_SPEED } from './catapult';
import type { FowQuery, GameUnit, ResourceKind, TeamBase, UnitTeam } from './types';

/** Everything the unit system needs from the rest of the game. */
export interface UnitSystemDeps {
  bank: AssetBank;
  sharedUniforms: SharedWorldUniforms;
  map: WorldMapData;
  nav: HexNavigation;
  staticColliders: StaticCollider[];
  treeManager: InteractiveTreeManager;
  economyNodes: EconomyNodesManager;
  enemyBuildings: EnemyBuildingsManager;
  bases: ReadonlyMap<UnitTeam, TeamBase>; // The player always has one
  onSelectionChange?: (selectedCount: number, totalCount: number) => void;
  onDeliverResource?: (kind: ResourceKind, amount: number, worldPos: THREE.Vector3, team: UnitTeam) => void;
  onBuildingDestroyed?: (b: EnemyBuilding, by: UnitTeam) => void;
  onUnitKilled?: (team: UnitTeam, bountyGold: number, worldPos: THREE.Vector3, by: UnitTeam) => void;
  onAttacked?: (team: UnitTeam, x: number, z: number) => void;
}

/** State shared by the unit modules. `units` is only ever changed in place. */
export interface UnitWorld extends UnitSystemDeps {
  assets: CharacterAssets;
  group: THREE.Group;
  units: GameUnit[];
  scaleMultiplier: number;
  getUnitRadius: () => number;
  baseOf: (team: UnitTeam) => TeamBase;
  allSites: () => ConstructionSite[];
  fowQuery?: FowQuery; // What the player sees, as of the latest frame
}

export const BASE_UNIT_SCALE = 0.88;
export const WALK_SPEED = 5.5;
export const SOLDIER_SPEED = 7.6;
export const CARRY_SPEED = 4.6;
export const marchSpeed = (u: GameUnit) =>
  u.unitType === 'worker' ? WALK_SPEED : u.unitType === 'catapult' ? CATAPULT_SPEED : SOLDIER_SPEED;
export const CHOP_STAND_DIST = 1.48;
export const RESOURCE_PER_TRIP = 10;
export const DROPOFF_REACH = 5.5;

export function createUnitWorld(deps: UnitSystemDeps, assets: CharacterAssets, group: THREE.Group): UnitWorld {
  const { bases } = deps;
  const playerBase = bases.get(PLAYER_TEAM)!;
  const allSites = (): ConstructionSite[] => [...bases.values()].flatMap((b) => [...b.construction.getSites()]);

  const world: UnitWorld = {
    ...deps,
    assets,
    group,
    units: [],
    scaleMultiplier: 1.5,
    getUnitRadius: () => 0.50 * world.scaleMultiplier,
    baseOf: (team) => bases.get(team) ?? playerBase,
    allSites,
  };
  return world;
}
