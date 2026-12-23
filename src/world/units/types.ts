import type * as THREE from 'three';
import type { ConstructionSite, ConstructionSystem } from '../construction';
import type { GoldMineNode, StoneQuarryNode } from '../economyNodes';
import type { EnemyBuilding } from '../enemyBuildings';
import type { UnitTeam } from '../teams';
import type { GroundLog, HarvestableTree } from '../treeManager';

export type { UnitTeam };

export type ResourceKind = 'wood' | 'stone' | 'gold';
export type WorkerCommandMode = 'idle' | 'wood' | 'stone' | 'gold';
export type UnitType = 'worker' | 'knight' | 'archer' | 'priest' | 'catapult';

export const UNIT_COSTS: Record<
  UnitType,
  { gold: number; wood: number; food: number; trainSeconds: number; label: string; icon: string }
> = {
  worker: { gold: 50, wood: 0, food: 1, trainSeconds: 12, label: 'Arbetare', icon: '🪓' },
  knight: { gold: 90, wood: 20, food: 2, trainSeconds: 20, label: 'Riddare', icon: '🛡️' },
  archer: { gold: 80, wood: 30, food: 1, trainSeconds: 16, label: 'Bågskytt', icon: '🏹' },
  priest: { gold: 110, wood: 0, food: 1, trainSeconds: 20, label: 'Präst', icon: '✨' },
  catapult: { gold: 160, wood: 120, food: 3, trainSeconds: 32, label: 'Katapult', icon: '☄️' },
};

export const STARTING_RESOURCES: Record<ResourceKind, number> = { wood: 100, stone: 50, gold: 250 };

/** Where a team starts on the map. */
export interface StartingBase {
  lumberDropoffPos: THREE.Vector3;
  keepDropoffPos: THREE.Vector3;
  lumberMill?: EnemyBuilding; // Set where the starter lumber mill can be destroyed
}

/** What a team's units need to know about their own base. */
export interface TeamBase extends StartingBase {
  construction: ConstructionSystem;
}

export interface HpBarDescriptor {
  id: string;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  isEnemy: boolean;
  isBuilding: boolean;
}

export type UnitTask =
  | 'idle'
  | 'walk'
  | 'to_tree'
  | 'chopping'
  | 'picking_up'
  | 'to_stone'
  | 'mining_stone'
  | 'to_gold'
  | 'mining_gold'
  | 'to_build'
  | 'building'
  | 'repair'
  | 'carrying'
  | 'attack_unit'
  | 'attack_building'
  | 'heal'
  | 'dead';

export type AnimKey =
  | 'idle'
  | 'walk'
  | 'carry_walk'
  | 'run'
  | 'chop'
  | 'pickaxe'
  | 'hammer'
  | 'pickup'
  | 'melee'
  | 'bow'
  | 'heal'
  | 'death';

export type FowQuery = (x: number, z: number) => { explored: number; visible: number };

export interface GameUnit {
  id: number;
  team: UnitTeam;
  garrison: boolean; // Placed by the map: free of food cost and never sent out by the AI player
  unitType: UnitType;
  foodCost: number;
  hp: number;
  maxHp: number;
  attackDamage: number;
  attackRange: number;
  attackInterval: number;
  attackCooldown: number;
  alive: boolean;
  deathTimer: number;
  hitFlashTimer: number;
  initialRole: ResourceKind;
  selected: boolean;
  root: THREE.Group;
  charObj: THREE.Object3D;
  axeObj: THREE.Object3D | null;
  pickaxeObj: THREE.Object3D | null;
  hammerObj: THREE.Object3D | null;
  carriedWoodObj: THREE.Object3D | null;
  carriedStoneObj: THREE.Object3D | null;
  carriedGoldObj: THREE.Object3D | null;
  selectionRing: THREE.Mesh;
  selectionRingMat: THREE.MeshBasicMaterial;
  visionRing: THREE.Mesh;
  mixer: THREE.AnimationMixer;
  /** Time the animation has yet to catch up with, while nobody sees the unit. */
  animationLag: number;
  actions: Record<AnimKey, THREE.AnimationAction>;
  activeAnim: AnimKey;
  pos: THREE.Vector3;
  moveTarget: THREE.Vector3;
  pathQueue: { x: number; z: number }[];
  startPos: THREE.Vector3;
  guardPos: { x: number; z: number } | null; // Where a soldier returns when a fight it picked itself is over
  attackMoveGoal: { x: number; z: number } | null; // Active Attack-Move destination: fight enemies along the way!
  chasedUnit: GameUnit | null; // Foe the current path was calculated for
  chaseGoal: { x: number; z: number };
  repathTimer: number;
  startYaw: number;
  yaw: number;
  task: UnitTask;
  targetTree: HarvestableTree | null;
  targetStone: StoneQuarryNode | null;
  targetMine: GoldMineNode | null;
  targetSite: ConstructionSite | null;
  targetEnemyUnit: GameUnit | null;
  targetEnemyBuilding: EnemyBuilding | null;
  targetPatient: GameUnit | null; // The friend a priest is healing, or the catapult a worker is repairing
  targetRepair: EnemyBuilding | null; // The building a worker is repairing, or the ruin it is clearing away
  resumeWork: boolean; // Goes back to its job when the repair is done, instead of staying
  healOrdered: boolean; // By the player, so it is followed anywhere
  pendingLog: GroundLog | null;
  pickupTimer: number;
  miningHits: number;
  carryingKind: ResourceKind | null;
  carryingAmount: number;
  lastSwingNormTime: number;
  stuckTimer: number;
  lastProgressDist: number;
}

export interface UnitSystem {
  group: THREE.Group;
  getPositions: () => THREE.Vector3[];
  getUnitCount: () => number;
  getArmyCount: () => number;
  getFoodUsed: (team?: UnitTeam) => number;
  getSelectedCount: () => number;
  getSelectedUnits: () => GameUnit[];
  getPrimaryPosition: () => THREE.Vector3;
  getPrimaryYaw: () => number;
  getMode: () => WorkerCommandMode;
  setMode: (mode: WorkerCommandMode) => void;
  setUnitScaleMultiplier: (mult: number) => void;
  selectAll: () => void;
  selectArmy: () => void;
  clearSelection: () => void;
  selectUnitAt: (x: number, z: number, toggle?: boolean) => boolean;
  /** The player's unit nearest to a point on the screen, at most `maxPx` from it. */
  findUnitOnScreen: (
    x: number,
    y: number,
    maxPx: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ) => GameUnit | null;
  selectInScreenRect: (
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ) => number;
  /** A newly trained unit steps out of `building` and takes a free place in front of it. */
  spawnUnit: (unitType: UnitType, building: EnemyBuilding) => void;
  /** Selects only `u`, or nobody. */
  selectOnly: (u: GameUnit | null) => void;
  /** Selects all alive player units in `list` (used by control groups 1..5). */
  selectUnitSet: (list: GameUnit[]) => boolean;
  assignSelectedToBuild: (site: ConstructionSite) => void;
  orderAttackMoveAt: (x: number, z: number, fowQuery?: FowQuery) => void;
  commandOrSelectAt: (
    x: number,
    z: number,
    forceCommand?: boolean,
    fowQuery?: FowQuery,
    pointedAt?: EnemyBuilding | null // The building under the pointer, when the ground behind it is what was hit
  ) => void;
  getHpBars: (fowQuery?: FowQuery) => HpBarDescriptor[];
  /** Living units and orders for the AI player. Garrison units are included; see `garrison`. */
  getTeamUnits: (team: UnitTeam) => GameUnit[];
  /** Living units of everybody `team` is at war with. */
  getFoes: (team: UnitTeam) => GameUnit[];
  orderMove: (u: GameUnit, x: number, z: number) => void;
  /** Walks there, but fights whatever comes near on the way. */
  orderAttackMove: (u: GameUnit, x: number, z: number) => void;
  orderAttackUnit: (u: GameUnit, foe: GameUnit) => void;
  orderBuild: (u: GameUnit, site: ConstructionSite) => boolean;
  orderRepair: (u: GameUnit, catapult: GameUnit) => boolean;
  /** Repairs a damaged building of its own team, or clears away anybody's ruin. False if there is nothing to do. */
  orderRepairBuilding: (u: GameUnit, b: EnemyBuilding) => boolean;
  /** Makes `kind` the worker's standing job. Returns false if there is none left to gather. */
  orderGather: (u: GameUnit, kind: ResourceKind) => boolean;
  isStandingIdle: (u: GameUnit) => boolean;
  resetStart: () => void;
  update: (
    dt: number,
    elapsed: number,
    fowQuery?: FowQuery,
    camera?: THREE.Camera
  ) => void;
}
