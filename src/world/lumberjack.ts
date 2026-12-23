import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { soundManager } from '../audio/soundManager';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import type { ConstructionSite, ConstructionSystem } from './construction';
import type { EconomyNodesManager, GoldMineNode, StoneQuarryNode } from './economyNodes';
import type { EnemyBuilding, EnemyBuildingsManager } from './enemyBuildings';
import { WATER_Y } from './mapData';
import type { SharedWorldUniforms } from './terrain';
import type { GroundLog, HarvestableTree, InteractiveTreeManager } from './treeManager';
import type { HexNavigation, StaticCollider, WorldMapData } from './worldMap';

export type ResourceKind = 'wood' | 'stone' | 'gold';
export type WorkerCommandMode = 'idle' | 'wood' | 'stone' | 'gold';
export type UnitType = 'worker' | 'knight' | 'archer';
export type UnitTeam = 'blue' | 'red';

export const UNIT_COSTS: Record<UnitType, { gold: number; wood: number; food: number; requiresBarracks: boolean; label: string }> = {
  worker: { gold: 50, wood: 0, food: 1, requiresBarracks: false, label: 'Arbetare' },
  knight: { gold: 90, wood: 20, food: 2, requiresBarracks: true, label: 'Riddare' },
  archer: { gold: 80, wood: 30, food: 1, requiresBarracks: true, label: 'Bågskytt' },
};

export const STARTING_RESOURCES: Record<ResourceKind, number> = { wood: 100, stone: 50, gold: 250 };

/** What a team's units need to know about their own base. */
export interface TeamBase {
  construction: ConstructionSystem;
  lumberDropoffPos: THREE.Vector3;
  keepDropoffPos: THREE.Vector3;
  lumberMill?: EnemyBuilding;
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

type UnitTask =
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
  | 'carrying'
  | 'attack_unit'
  | 'attack_building'
  | 'dead';

type AnimKey = 'idle' | 'walk' | 'run' | 'chop' | 'pickaxe' | 'hammer' | 'pickup' | 'melee' | 'bow' | 'death';

export interface LumberjackSystem {
  group: THREE.Group;
  getPositions: () => THREE.Vector3[];
  getUnitCount: () => number;
  getArmyCount: () => number;
  getFoodUsed: (team?: UnitTeam) => number;
  getSelectedCount: () => number;
  getPrimaryPosition: () => THREE.Vector3;
  getPrimaryYaw: () => number;
  getMode: () => WorkerCommandMode;
  setMode: (mode: WorkerCommandMode) => void;
  setUnitScaleMultiplier: (mult: number) => void;
  selectAll: () => void;
  selectArmy: () => void;
  selectInScreenRect: (
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ) => number;
  spawnUnit: (unitType: UnitType, x: number, z: number, team?: UnitTeam) => void;
  assignWorkerToBuild: (site: ConstructionSite) => void;
  commandOrSelectAt: (
    x: number,
    z: number,
    forceCommand?: boolean,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number }
  ) => void;
  getHpBars: (fowQuery?: (x: number, z: number) => { explored: number; visible: number }) => HpBarDescriptor[];
  /** Living units and orders for the AI player. Garrison units are included; see `garrison`. */
  getTeamUnits: (team: UnitTeam) => GameUnit[];
  orderMove: (u: GameUnit, x: number, z: number) => void;
  orderAttackUnit: (u: GameUnit, foe: GameUnit) => void;
  orderBuild: (u: GameUnit, site: ConstructionSite) => boolean;
  /** Makes `kind` the worker's standing job. Returns false if there is none left to gather. */
  orderGather: (u: GameUnit, kind: ResourceKind) => boolean;
  isStandingIdle: (u: GameUnit) => boolean;
  resetStart: () => void;
  update: (
    dt: number,
    elapsed: number,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number }
  ) => void;
}

const WORKER_PATH = '/assets/kaykit/adventurers/Characters/gltf/Barbarian.glb';
const KNIGHT_PATH = '/assets/kaykit/adventurers/Characters/gltf/Knight.glb';
const RANGER_PATH = '/assets/kaykit/adventurers/Characters/gltf/Ranger.glb';
const AXE_PATH = '/assets/kaykit/adventurers/Assets/gltf/axe_1handed.gltf';
const SWORD_PATH = '/assets/kaykit/adventurers/Assets/gltf/sword_1handed.gltf';
const SHIELD_PATH = '/assets/kaykit/adventurers/Assets/gltf/shield_round_color.gltf';
const BOW_PATH = '/assets/kaykit/adventurers/Assets/gltf/bow_withString.gltf';
const ARROW_PATH = '/assets/kaykit/adventurers/Assets/gltf/arrow_bow.gltf';
const ANIM_GENERAL_PATH = '/assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_General.glb';
const ANIM_MOVE_PATH = '/assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_MovementBasic.glb';
const ANIM_TOOLS_PATH = '/assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_Tools.glb';
const ANIM_MELEE_PATH = '/assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_CombatMelee.glb';
const ANIM_RANGED_PATH = '/assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_CombatRanged.glb';

interface CachedCharacterAssets {
  workerGltf: GLTF;
  knightGltf: GLTF;
  rangerGltf: GLTF;
  axeGltf: GLTF;
  swordGltf: GLTF;
  shieldGltf: GLTF;
  bowGltf: GLTF;
  arrowGltf: GLTF;
  idleClip: THREE.AnimationClip;
  walkClip: THREE.AnimationClip;
  runClip: THREE.AnimationClip;
  chopClip: THREE.AnimationClip;
  pickaxeClip: THREE.AnimationClip;
  hammerClip: THREE.AnimationClip;
  pickupClip: THREE.AnimationClip;
  meleeClip: THREE.AnimationClip;
  bowClip: THREE.AnimationClip;
  deathClip: THREE.AnimationClip;
}

let cachedAssetsPromise: Promise<CachedCharacterAssets> | null = null;

function loadCharacterAssets(): Promise<CachedCharacterAssets> {
  if (!cachedAssetsPromise) {
    const loader = new GLTFLoader();
    cachedAssetsPromise = Promise.all([
      loader.loadAsync(WORKER_PATH),
      loader.loadAsync(KNIGHT_PATH),
      loader.loadAsync(RANGER_PATH),
      loader.loadAsync(AXE_PATH),
      loader.loadAsync(SWORD_PATH),
      loader.loadAsync(SHIELD_PATH),
      loader.loadAsync(BOW_PATH),
      loader.loadAsync(ARROW_PATH),
      loader.loadAsync(ANIM_GENERAL_PATH),
      loader.loadAsync(ANIM_MOVE_PATH),
      loader.loadAsync(ANIM_TOOLS_PATH),
      loader.loadAsync(ANIM_MELEE_PATH),
      loader.loadAsync(ANIM_RANGED_PATH),
    ]).then(
      ([
        workerGltf,
        knightGltf,
        rangerGltf,
        axeGltf,
        swordGltf,
        shieldGltf,
        bowGltf,
        arrowGltf,
        generalGltf,
        moveGltf,
        toolsGltf,
        meleeGltf,
        rangedGltf,
      ]) => {
        const findClip = (clips: THREE.AnimationClip[], name: string) =>
          clips.find((c) => c.name === name) ?? clips[0];
        return {
          workerGltf,
          knightGltf,
          rangerGltf,
          axeGltf,
          swordGltf,
          shieldGltf,
          bowGltf,
          arrowGltf,
          idleClip: findClip(generalGltf.animations, 'Idle_A'),
          walkClip: findClip(moveGltf.animations, 'Walking_A'),
          runClip: findClip(moveGltf.animations, 'Running_A'),
          chopClip: findClip(toolsGltf.animations, 'Chopping'),
          pickaxeClip: findClip(toolsGltf.animations, 'Pickaxing'),
          hammerClip: findClip(toolsGltf.animations, 'Hammering'),
          pickupClip: findClip(generalGltf.animations, 'PickUp'),
          meleeClip: findClip(meleeGltf.animations, 'Melee_1H_Attack_Chop'),
          bowClip: findClip(rangedGltf.animations, 'Ranged_Bow_Release'),
          deathClip: findClip(generalGltf.animations, 'Death_A'),
        };
      }
    );
  }
  return cachedAssetsPromise;
}

function createStylizedPickaxe(sharedUniforms: SharedWorldUniforms): THREE.Group {
  const g = new THREE.Group();
  const woodMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#7c4a26'), roughness: 0.8 }),
    sharedUniforms,
    { roughness: 0.8 }
  );
  const ironMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#667180'), roughness: 0.55, metalness: 0.25 }),
    sharedUniforms,
    { roughness: 0.55 }
  );
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.15, 0.10), woodMat);
  handle.position.y = 0.34;
  handle.castShadow = true;
  g.add(handle);

  const headMid = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.17, 0.16), ironMat);
  headMid.position.y = 0.80;
  headMid.castShadow = true;
  g.add(headMid);

  const tipFront = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.11), ironMat);
  tipFront.position.set(0.28, 0.74, 0);
  tipFront.rotation.z = -0.32;
  tipFront.castShadow = true;
  g.add(tipFront);

  const tipBack = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.11, 0.11), ironMat);
  tipBack.position.set(-0.24, 0.76, 0);
  tipBack.rotation.z = 0.28;
  tipBack.castShadow = true;
  g.add(tipBack);

  return g;
}

function createStylizedHammer(sharedUniforms: SharedWorldUniforms): THREE.Group {
  const g = new THREE.Group();
  const woodMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#8a522a'), roughness: 0.8 }),
    sharedUniforms,
    { roughness: 0.8 }
  );
  const ironMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#5a6472'), roughness: 0.5, metalness: 0.3 }),
    sharedUniforms,
    { roughness: 0.5 }
  );
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.95, 0.10), woodMat);
  handle.position.y = 0.28;
  handle.castShadow = true;
  g.add(handle);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.28, 0.26), ironMat);
  head.position.y = 0.72;
  head.castShadow = true;
  g.add(head);
  return g;
}

interface ImpactChip {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
}

interface ArrowProjectile {
  mesh: THREE.Object3D;
  start: THREE.Vector3;
  end: THREE.Vector3;
  elapsed: number;
  duration: number;
  arcHeight: number;
  damage: number;
  attackerTeam: UnitTeam;
  targetUnit: GameUnit | null;
  targetBuilding: EnemyBuilding | null;
}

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
  actions: Record<AnimKey, THREE.AnimationAction>;
  activeAnim: AnimKey;
  pos: THREE.Vector3;
  moveTarget: THREE.Vector3;
  pathQueue: { x: number; z: number }[];
  startPos: THREE.Vector3;
  guardPos: { x: number; z: number } | null; // Where a soldier returns when a fight it picked itself is over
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
  pendingLog: GroundLog | null;
  pickupTimer: number;
  miningHits: number;
  carryingKind: ResourceKind | null;
  carryingAmount: number;
  lastSwingNormTime: number;
  stuckTimer: number;
  lastProgressDist: number;
}

export async function buildLumberjackSystem(
  bank: AssetBank,
  sharedUniforms: SharedWorldUniforms,
  map: WorldMapData,
  nav: HexNavigation,
  staticColliders: StaticCollider[],
  treeManager: InteractiveTreeManager,
  economyNodes: EconomyNodesManager,
  enemyBuildings: EnemyBuildingsManager,
  bases: { blue: TeamBase; red: TeamBase | null },
  onSelectionChange?: (selectedCount: number, totalCount: number) => void,
  onDeliverResource?: (kind: ResourceKind, amount: number, worldPos: THREE.Vector3, team: UnitTeam) => void,
  onBuildingDestroyed?: (b: EnemyBuilding) => void,
  onUnitKilled?: (team: UnitTeam, bountyGold: number, worldPos: THREE.Vector3) => void,
  onAttacked?: (team: UnitTeam, x: number, z: number) => void
): Promise<LumberjackSystem> {
  const assets = await loadCharacterAssets();

  const group = new THREE.Group();
  group.name = `GameUnits_${map.id}`;

  const baseOf = (team: UnitTeam): TeamBase => bases[team] ?? bases.blue;
  const allSites = (): ConstructionSite[] =>
    bases.red ? [...bases.blue.construction.getSites(), ...bases.red.construction.getSites()] : [...bases.blue.construction.getSites()];

  const matCache = new Map<THREE.Material, Map<string, THREE.Material>>();
  const enhanceHierarchy = (root: THREE.Object3D, tintHex?: string) => {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        const orig = mesh.material;
        if (orig && !Array.isArray(orig) && (orig as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const stdOrig = orig as THREE.MeshStandardMaterial;
          let variants = matCache.get(stdOrig);
          if (!variants) matCache.set(stdOrig, (variants = new Map()));
          let enhanced = variants.get(tintHex ?? '');
          if (!enhanced) {
            const mat = enhanceStylizedMaterial(stdOrig, sharedUniforms, { roughness: tintHex ? 0.62 : 0.72 });
            if (tintHex) mat.color = new THREE.Color(tintHex);
            enhanced = mat;
            variants.set(tintHex ?? '', enhanced);
          }
          mesh.material = enhanced;
        }
      }
    });
  };

  const haloMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#47c8ff'),
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ringGeom = new THREE.RingGeometry(0.74, 0.98, 32);
  const haloGeom = new THREE.RingGeometry(15.1, 15.5, 48);

  const pingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#6ee7b7'),
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const pingRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.9, 24), pingMat);
  pingRing.rotation.x = -Math.PI / 2;
  pingRing.visible = false;
  group.add(pingRing);
  let pingTimer = 0;

  const chipGeom = new THREE.BoxGeometry(0.15, 0.09, 0.22);
  const chipMats: Record<'wood' | 'stone' | 'gold' | 'fire' | 'blood', THREE.MeshStandardMaterial> = {
    wood: new THREE.MeshStandardMaterial({ color: new THREE.Color('#d8a15d'), roughness: 0.85 }),
    stone: new THREE.MeshStandardMaterial({ color: new THREE.Color('#9ea7b4'), roughness: 0.8 }),
    gold: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffd046'),
      emissive: new THREE.Color('#f59e0b'),
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.4,
    }),
    fire: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ff7b29'),
      emissive: new THREE.Color('#ff5500'),
      emissiveIntensity: 0.7,
      roughness: 0.4,
    }),
    blood: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ef4444'),
      emissive: new THREE.Color('#b91c1c'),
      emissiveIntensity: 0.3,
      roughness: 0.5,
    }),
  };

  const chips: ImpactChip[] = [];
  for (let i = 0; i < 64; i++) {
    const m = new THREE.Mesh(chipGeom, chipMats.wood);
    m.visible = false;
    m.castShadow = true;
    group.add(m);
    chips.push({
      mesh: m,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3(),
      life: 0,
      maxLife: 0.55,
    });
  }
  let chipCursor = 0;
  const spawnImpactChips = (
    kind: 'wood' | 'stone' | 'gold' | 'fire' | 'blood',
    originX: number,
    originY: number,
    originZ: number,
    burstCount = 5,
    spreadScale = 1.0
  ) => {
    const mat = chipMats[kind];
    for (let k = 0; k < burstCount; k++) {
      const c = chips[chipCursor];
      chipCursor = (chipCursor + 1) % chips.length;
      c.mesh.material = mat;
      c.mesh.visible = true;
      c.mesh.position.set(
        originX + (Math.random() - 0.5) * 0.45 * spreadScale,
        originY + 1.15 + (Math.random() - 0.5) * 0.4 * spreadScale,
        originZ + (Math.random() - 0.5) * 0.45 * spreadScale
      );
      const ang = Math.random() * Math.PI * 2;
      const spd = (1.8 + Math.random() * 2.8) * spreadScale;
      c.vel.set(Math.cos(ang) * spd, (2.7 + Math.random() * 2.6) * spreadScale, Math.sin(ang) * spd);
      c.rotVel.set((Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14);
      c.maxLife = 0.48 + Math.random() * 0.34;
      c.life = c.maxLife;
      c.mesh.scale.setScalar((0.85 + Math.random() * 0.65) * Math.min(1.8, spreadScale));
    }
  };

  // Active flying arrows
  const arrows: ArrowProjectile[] = [];
  const spawnArrow = (
    from: THREE.Vector3,
    to: THREE.Vector3,
    damage: number,
    attackerTeam: UnitTeam,
    targetUnit: GameUnit | null,
    targetBuilding: EnemyBuilding | null
  ) => {
    const arrowMesh = assets.arrowGltf.scene.clone(true);
    enhanceHierarchy(arrowMesh);
    arrowMesh.scale.setScalar(1.6);
    arrowMesh.position.copy(from);
    group.add(arrowMesh);

    const dist = from.distanceTo(to);
    const duration = Math.max(0.18, Math.min(0.85, dist / 28));
    soundManager.playAt('bowShoot', from.x, from.z);
    arrows.push({
      mesh: arrowMesh,
      start: from.clone(),
      end: to.clone(),
      elapsed: 0,
      duration,
      arcHeight: Math.min(5.2, 0.8 + dist * 0.14),
      damage,
      attackerTeam,
      targetUnit,
      targetBuilding,
    });
  };

  const BASE_UNIT_SCALE = 0.88;
  let scaleMultiplier = 1.5;
  const getUnitRadius = () => 0.50 * scaleMultiplier;
  const WALK_SPEED = 5.5;
  const SOLDIER_SPEED = 7.6;
  const CARRY_SPEED = 4.6;
  const CHOP_STAND_DIST = 1.48;
  const RESOURCE_PER_TRIP = 10;
  const DROPOFF_REACH = 5.5;

  let nextUnitId = 1;
  const units: GameUnit[] = [];

  const switchUnitAnim = (u: GameUnit, next: AnimKey) => {
    if (next === u.activeAnim) return;
    const prevAction = u.actions[u.activeAnim];
    const nextAction = u.actions[next];
    nextAction.reset();
    nextAction.setEffectiveTimeScale(
      next === 'walk'
        ? u.carryingKind
          ? 1.0
          : 1.18
        : next === 'run'
          ? 1.12
          : next === 'melee' || next === 'bow'
            ? 1.15
            : next === 'chop' || next === 'pickaxe' || next === 'hammer'
              ? 1.1
              : next === 'pickup'
                ? 1.35
                : 1.0
    );
    nextAction.setEffectiveWeight(1);
    nextAction.play();
    prevAction.crossFadeTo(nextAction, 0.18, false);
    u.activeAnim = next;
  };

  const syncCarriedVisuals = (u: GameUnit) => {
    if (u.unitType !== 'worker') return;
    if (u.carriedWoodObj) u.carriedWoodObj.visible = u.carryingKind === 'wood';
    if (u.carriedStoneObj) u.carriedStoneObj.visible = u.carryingKind === 'stone';
    if (u.carriedGoldObj) u.carriedGoldObj.visible = u.carryingKind === 'gold';

    if (u.carryingKind !== null) {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = false;
    } else if (u.task === 'to_build' || u.task === 'building') {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = true;
    } else if (
      u.task === 'to_stone' ||
      u.task === 'mining_stone' ||
      u.task === 'to_gold' ||
      u.task === 'mining_gold'
    ) {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = true;
      if (u.hammerObj) u.hammerObj.visible = false;
    } else {
      if (u.axeObj) u.axeObj.visible = true;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = false;
    }
  };

  const refreshSelectionRings = () => {
    let selCount = 0;
    let totalBlue = 0;
    for (const u of units) {
      if (!u.alive) continue;
      if (u.team === 'red') {
        u.selectionRingMat.color.set('#ef4444');
        u.selectionRingMat.opacity = 0.72;
        continue;
      }
      totalBlue++;
      if (u.selected) selCount++;
      const activeCol =
        u.unitType === 'knight' ? '#60a5fa' : u.unitType === 'archer' ? '#34d399' : '#47c8ff';
      u.selectionRingMat.color.set(u.selected ? activeCol : '#94a3b8');
      u.selectionRingMat.opacity = u.selected ? 0.92 : 0.28;
    }
    onSelectionChange?.(selCount, totalBlue);
  };

  const applyDamageToUnit = (target: GameUnit, damage: number, source: 'melee' | 'arrow' = 'melee') => {
    if (!target.alive) return;
    onAttacked?.(target.team, target.pos.x, target.pos.z);
    target.hp = Math.max(0, target.hp - damage);
    spawnImpactChips('blood', target.pos.x, target.pos.y, target.pos.z, 4, 0.75);
    soundManager.playAt(source === 'arrow' ? 'arrowHit' : 'meleeHit', target.pos.x, target.pos.z);

    if (target.hp <= 0) {
      target.alive = false;
      target.selected = false;
      target.task = 'dead';
      target.deathTimer = 2.6;
      target.selectionRing.visible = false;
      target.visionRing.visible = false;
      treeManager.releaseClaim(target.id);
      switchUnitAnim(target, 'death');
      soundManager.playAt('unitDeath', target.pos.x, target.pos.z);

      onUnitKilled?.(target.team, 25, new THREE.Vector3(target.pos.x, target.pos.y + 2.8, target.pos.z));
      refreshSelectionRings();
    }
  };

  const applyDamageToBuilding = (b: EnemyBuilding, damage: number, source: 'melee' | 'arrow' = 'melee') => {
    if (b.destroyed) return;
    onAttacked?.(b.team, b.x, b.z);
    const res = enemyBuildings.damageBuilding(b, damage);
    spawnImpactChips(
      res.destroyedNow ? 'fire' : 'stone',
      b.x,
      b.y + 1.5,
      b.z,
      res.destroyedNow ? 18 : 5,
      res.destroyedNow ? 1.85 : 1.0
    );
    if (res.destroyedNow) {
      soundManager.playAt('buildingDestroyed', b.x, b.z);
      window.setTimeout(() => soundManager.playAt('treeCreak', b.x, b.z, 0.9), 180);
      onBuildingDestroyed?.(b);
    } else {
      soundManager.playAt(source === 'arrow' ? 'arrowHit' : 'siegeHit', b.x, b.z);
    }
  };

  const createUnitInstance = (
    unitType: UnitType,
    x: number,
    z: number,
    yaw: number,
    team: UnitTeam = 'blue',
    initialRole: ResourceKind = 'wood',
    garrison = false
  ): GameUnit => {
    const id = nextUnitId++;
    const unitRoot = new THREE.Group();
    unitRoot.name = `${team}_${unitType}_${id}`;
    group.add(unitRoot);

    const srcScene =
      unitType === 'knight'
        ? assets.knightGltf.scene
        : unitType === 'archer'
          ? assets.rangerGltf.scene
          : assets.workerGltf.scene;

    const charClone = SkeletonUtils.clone(srcScene);
    enhanceHierarchy(charClone, team === 'red' ? '#ff9696' : undefined);
    const typeScaleBoost = unitType === 'knight' ? 1.08 : 1.0;
    charClone.scale.setScalar(BASE_UNIT_SCALE * scaleMultiplier * typeScaleBoost);
    unitRoot.add(charClone);

    let handSlotR: THREE.Object3D | null = null;
    let handSlotL: THREE.Object3D | null = null;
    let chestBone: THREE.Object3D | null = null;
    charClone.traverse((obj) => {
      if (!handSlotR && /^handslot\.?r$/i.test(obj.name)) handSlotR = obj;
      if (!handSlotL && /^handslot\.?l$/i.test(obj.name)) handSlotL = obj;
      if (!chestBone && obj.name === 'chest') chestBone = obj;
    });

    let axeObj: THREE.Object3D | null = null;
    let pickaxeObj: THREE.Object3D | null = null;
    let hammerObj: THREE.Object3D | null = null;
    let carriedWoodObj: THREE.Object3D | null = null;
    let carriedStoneObj: THREE.Object3D | null = null;
    let carriedGoldObj: THREE.Object3D | null = null;

    if (unitType === 'worker') {
      axeObj = assets.axeGltf.scene.clone(true);
      enhanceHierarchy(axeObj);
      axeObj.rotation.y = Math.PI;
      pickaxeObj = createStylizedPickaxe(sharedUniforms);
      pickaxeObj.visible = false;
      hammerObj = createStylizedHammer(sharedUniforms);
      hammerObj.visible = false;

      const slotR = handSlotR ?? unitRoot;
      (slotR as THREE.Object3D).add(axeObj, pickaxeObj, hammerObj);

      carriedWoodObj = bank.clone('decoration/props/resource_lumber.gltf');
      carriedWoodObj.visible = false;
      carriedStoneObj = bank.clone('decoration/props/resource_stone.gltf');
      carriedStoneObj.visible = false;
      carriedGoldObj = bank.clone('decoration/props/resource_stone.gltf');
      enhanceHierarchy(carriedGoldObj, '#ffd23f');
      carriedGoldObj.visible = false;

      const mountCarry = (obj: THREE.Object3D, sc: number, py: number) => {
        if (chestBone) {
          obj.scale.setScalar(sc);
          obj.position.set(0.0, py, 0.44);
          obj.rotation.set(0.18, 0.0, 0.06);
          (chestBone as THREE.Object3D).add(obj);
        } else {
          obj.scale.setScalar(sc * 0.9);
          obj.position.set(0, 1.35, 0.42);
          unitRoot.add(obj);
        }
      };
      mountCarry(carriedWoodObj, 1.85, 0.26);
      mountCarry(carriedStoneObj, 1.75, 0.22);
      mountCarry(carriedGoldObj, 1.75, 0.22);
    } else if (unitType === 'knight') {
      const sword = assets.swordGltf.scene.clone(true);
      enhanceHierarchy(sword);
      if (handSlotR) (handSlotR as THREE.Object3D).add(sword);

      const shield = assets.shieldGltf.scene.clone(true);
      enhanceHierarchy(shield, team === 'red' ? '#ff8585' : undefined);
      if (handSlotL) (handSlotL as THREE.Object3D).add(shield);
    } else if (unitType === 'archer') {
      const bow = assets.bowGltf.scene.clone(true);
      enhanceHierarchy(bow);
      if (handSlotL) (handSlotL as THREE.Object3D).add(bow);
    }

    const selectionRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(team === 'red' ? '#ef4444' : '#47c8ff'),
      transparent: true,
      opacity: team === 'red' ? 0.72 : 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });
    const selectionRing = new THREE.Mesh(ringGeom, selectionRingMat);
    selectionRing.rotation.x = -Math.PI / 2;
    selectionRing.position.y = 0.08;
    unitRoot.add(selectionRing);

    const visionRing = new THREE.Mesh(haloGeom, haloMat);
    visionRing.rotation.x = -Math.PI / 2;
    visionRing.position.y = 0.07;
    visionRing.visible = team === 'blue';
    unitRoot.add(visionRing);

    const mixer = new THREE.AnimationMixer(charClone);
    const actions: Record<AnimKey, THREE.AnimationAction> = {
      idle: mixer.clipAction(assets.idleClip),
      walk: mixer.clipAction(assets.walkClip),
      run: mixer.clipAction(assets.runClip),
      chop: mixer.clipAction(assets.chopClip),
      pickaxe: mixer.clipAction(assets.pickaxeClip),
      hammer: mixer.clipAction(assets.hammerClip),
      pickup: mixer.clipAction(assets.pickupClip),
      melee: mixer.clipAction(assets.meleeClip),
      bow: mixer.clipAction(assets.bowClip),
      death: mixer.clipAction(assets.deathClip),
    };
    actions.idle.setLoop(THREE.LoopRepeat, Infinity);
    actions.walk.setLoop(THREE.LoopRepeat, Infinity);
    actions.run.setLoop(THREE.LoopRepeat, Infinity);
    actions.chop.setLoop(THREE.LoopRepeat, Infinity);
    actions.pickaxe.setLoop(THREE.LoopRepeat, Infinity);
    actions.hammer.setLoop(THREE.LoopRepeat, Infinity);
    actions.melee.setLoop(THREE.LoopRepeat, Infinity);
    actions.bow.setLoop(THREE.LoopRepeat, Infinity);
    actions.pickup.setLoop(THREE.LoopOnce, 1);
    actions.pickup.clampWhenFinished = true;
    actions.death.setLoop(THREE.LoopOnce, 1);
    actions.death.clampWhenFinished = true;
    actions.idle.play();
    actions.chop.time = (id % 5) * 0.37;
    actions.pickaxe.time = (id % 5) * 0.31;

    const startY = Math.max(WATER_Y + 0.1, map.getTerrainHeight(x, z));
    const startPos = new THREE.Vector3(x, startY, z);
    unitRoot.position.copy(startPos);
    unitRoot.rotation.y = yaw;

    const maxHp =
      unitType === 'knight'
        ? team === 'blue'
          ? 180
          : 130
        : unitType === 'archer'
          ? team === 'blue'
            ? 100
            : 80
          : 80;
    const attackDamage =
      unitType === 'knight'
        ? team === 'blue'
          ? 24
          : 15
        : unitType === 'archer'
          ? team === 'blue'
            ? 16
            : 11
          : 10;
    const attackRange = unitType === 'archer' ? 16.5 : 2.6;
    const attackInterval = unitType === 'archer' ? 1.15 : 0.95;

    const unit: GameUnit = {
      id,
      team,
      garrison,
      unitType,
      foodCost: garrison ? 0 : UNIT_COSTS[unitType].food,
      hp: maxHp,
      maxHp,
      attackDamage,
      attackRange,
      attackInterval,
      attackCooldown: 0.25,
      alive: true,
      deathTimer: 0,
      initialRole,
      selected: team === 'blue' && unitType === 'worker',
      root: unitRoot,
      charObj: charClone,
      axeObj,
      pickaxeObj,
      hammerObj,
      carriedWoodObj,
      carriedStoneObj,
      carriedGoldObj,
      selectionRing,
      selectionRingMat,
      visionRing,
      mixer,
      actions,
      activeAnim: 'idle',
      pos: startPos.clone(),
      moveTarget: startPos.clone(),
      pathQueue: [],
      startPos,
      guardPos: { x: startPos.x, z: startPos.z },
      chasedUnit: null,
      chaseGoal: { x: startPos.x, z: startPos.z },
      repathTimer: 0,
      startYaw: yaw,
      yaw,
      task: 'idle',
      targetTree: null,
      targetStone: null,
      targetMine: null,
      targetSite: null,
      targetEnemyUnit: null,
      targetEnemyBuilding: null,
      pendingLog: null,
      pickupTimer: 0,
      miningHits: 0,
      carryingKind: null,
      carryingAmount: 0,
      lastSwingNormTime: 0,
      stuckTimer: 0,
      lastProgressDist: Infinity,
    };
    units.push(unit);
    return unit;
  };

  // Spawn Blue Workers + Red Enemy Defenders
  for (const sp of map.workerSpawns) {
    createUnitInstance('worker', sp.x, sp.z, sp.yaw, 'blue', sp.role ?? 'wood');
  }
  for (const esp of map.enemyUnitSpawns) {
    createUnitInstance(esp.unitType, esp.x, esp.z, esp.yaw, 'red', 'wood', true);
  }
  if (bases.red) {
    for (const sp of map.enemyWorkerSpawns) {
      createUnitInstance('worker', sp.x, sp.z, sp.yaw, 'red', sp.role ?? 'wood');
    }
  }

  let activeMode: WorkerCommandMode = 'wood';

  const getSelectedBlueUnits = () => units.filter((u) => u.alive && u.team === 'blue' && u.selected);

  const getNearestLumberDropoff = (u: GameUnit): THREE.Vector3 => {
    const base = baseOf(u.team);
    const dropoffs = base.construction.getExtraLumberDropoffs();
    if (!base.lumberMill?.destroyed) dropoffs.unshift(base.lumberDropoffPos);
    // Without any lumber mill left, the keep takes the wood
    if (dropoffs.length === 0) return base.keepDropoffPos;
    let best = dropoffs[0];
    let bestD = Infinity;
    for (const p of dropoffs) {
      if (!nav.resolveReachable(u.pos.x, u.pos.z, p.x, p.z, DROPOFF_REACH)) continue;
      const d = Math.hypot(u.pos.x - p.x, u.pos.z - p.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  };

  const assignUnitPath = (u: GameUnit, goalX: number, goalZ: number) => {
    u.pathQueue = nav.findPath(u.pos.x, u.pos.z, goalX, goalZ);
    u.stuckTimer = 0;
    u.lastProgressDist = Infinity;
    const first = u.pathQueue.shift();
    if (first) {
      u.moveTarget.set(first.x, Math.max(WATER_Y + 0.1, map.getTerrainHeight(first.x, first.z)), first.z);
    }
  };

  const stopMoving = (u: GameUnit) => {
    u.pathQueue = [];
    u.stuckTimer = 0;
    u.lastProgressDist = Infinity;
    u.moveTarget.copy(u.pos);
  };

  const isPointClearOfBuildings = (x: number, z: number, pad: number, ignoreX?: number, ignoreZ?: number) => {
    for (let i = 0; i < staticColliders.length; i++) {
      const c = staticColliders[i];
      if (ignoreX !== undefined && ignoreZ !== undefined && Math.hypot(c.x - ignoreX, c.z - ignoreZ) < 1.5) {
        continue;
      }
      if (Math.hypot(x - c.x, z - c.z) < c.radius + pad) return false;
    }
    const sites = allSites();
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      if (ignoreX !== undefined && ignoreZ !== undefined && Math.hypot(s.x - ignoreX, s.z - ignoreZ) < 1.5) {
        continue;
      }
      if (Math.hypot(x - s.x, z - s.z) < 1.85 + pad) return false;
    }
    return true;
  };

  const isSpotClaimedByOther = (self: GameUnit, x: number, z: number, minClear: number) => {
    const clearSq = minClear * minClear;
    for (let i = 0; i < units.length; i++) {
      const o = units[i];
      if (!o.alive || o === self) continue;
      const dx = o.pos.x - x;
      const dz = o.pos.z - z;
      if (dx * dx + dz * dz < clearSq) return true;
      const endPt = o.pathQueue.length > 0 ? o.pathQueue[o.pathQueue.length - 1] : o.moveTarget;
      const gx = endPt.x - x;
      const gz = endPt.z - z;
      if (gx * gx + gz * gz < clearSq) return true;
    }
    return false;
  };

  // Closest reachable spot at `dist` from a target, preferring unoccupied & building-clear slots!
  const findStandPoint = (u: GameUnit, x: number, z: number, dist: number, samples = 12, preferredBase?: number) => {
    const base = preferredBase ?? Math.atan2(u.pos.z - z, u.pos.x - x);
    const unitR = getUnitRadius();
    const pad = unitR * 0.85;
    const clearR = unitR * 1.85;
    let clearFallback: { x: number; z: number } | null = null;
    let anyFallback: { x: number; z: number } | null = null;
    for (let k = 0; k < samples; k++) {
      const side = k % 2 === 0 ? -1 : 1;
      const ang = base + side * Math.ceil(k / 2) * ((Math.PI * 2) / samples);
      const p = { x: x + Math.cos(ang) * dist, z: z + Math.sin(ang) * dist };
      if (!nav.isReachable(u.pos.x, u.pos.z, p.x, p.z)) continue;
      if (!anyFallback) anyFallback = p;
      if (!isPointClearOfBuildings(p.x, p.z, pad, x, z)) continue;
      if (!clearFallback) clearFallback = p;
      if (!isSpotClaimedByOther(u, p.x, p.z, clearR)) return p;
    }
    return clearFallback ?? anyFallback;
  };

  const treeStandPoint = (u: GameUnit, t: HarvestableTree) =>
    findStandPoint(u, t.x, t.z, Math.max(CHOP_STAND_DIST, 0.72 + getUnitRadius() + 0.12), 10);
  const stoneStandPoint = (u: GameUnit, s: StoneQuarryNode) =>
    findStandPoint(u, s.x, s.z, Math.max(2.35, 1.35 + getUnitRadius() + 0.2), 12);
  const siteStandPoint = (u: GameUnit, s: ConstructionSite) =>
    findStandPoint(u, s.x, s.z, Math.max(2.75, 1.85 + getUnitRadius() + 0.2), 12);
  const mineStandPoint = (u: GameUnit, m: GoldMineNode) => {
    const entranceAng = Math.atan2(m.entranceZ - m.z, m.entranceX - m.x);
    const mineDist = Math.max(4.15, Math.hypot(m.entranceX - m.x, m.entranceZ - m.z));
    return (
      findStandPoint(u, m.x, m.z, mineDist, 12, entranceAng) ??
      nav.resolveReachable(u.pos.x, u.pos.z, m.entranceX, m.entranceZ, 5.5)
    );
  };
  const buildingStandPoint = (u: GameUnit, b: EnemyBuilding) =>
    (u.unitType === 'archer' ? findStandPoint(u, b.x, b.z, Math.max(8, u.attackRange - 2.0), 12) : null) ??
    findStandPoint(u, b.x, b.z, b.radius + getUnitRadius() + 0.65, 12);

  const buildingAttackRange = (u: GameUnit, b: EnemyBuilding) =>
    u.unitType === 'archer' ? u.attackRange : b.radius + getUnitRadius() + 1.55;

  const isInBuildingRange = (u: GameUnit, b: EnemyBuilding) =>
    Math.hypot(b.x - u.pos.x, b.z - u.pos.z) <= buildingAttackRange(u, b);

  const canEngage = (u: GameUnit, foe: GameUnit) =>
    Math.hypot(foe.pos.x - u.pos.x, foe.pos.z - u.pos.z) <= u.attackRange ||
    nav.isReachable(u.pos.x, u.pos.z, foe.pos.x, foe.pos.z);

  const clearUnitTargets = (u: GameUnit) => {
    treeManager.releaseClaim(u.id);
    u.targetTree = null;
    u.targetStone = null;
    u.targetMine = null;
    u.targetSite = null;
    u.targetEnemyUnit = null;
    u.targetEnemyBuilding = null;
    u.pendingLog = null;
    u.chasedUnit = null;
  };

  const orderMove = (u: GameUnit, x: number, z: number) => {
    clearUnitTargets(u);
    u.task = 'walk';
    u.guardPos = { x, z };
    syncCarriedVisuals(u);
    assignUnitPath(u, x, z);
    switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
  };

  // Fight is over: soldiers resume their move order / guard post, everyone else stays put
  const endCombat = (u: GameUnit) => {
    clearUnitTargets(u);
    u.task = 'idle';
    if (u.guardPos && u.unitType !== 'worker') assignUnitPath(u, u.guardPos.x, u.guardPos.z);
    else stopMoving(u);
    switchUnitAnim(u, 'idle');
  };

  const sendUnitToDeliver = (u: GameUnit, kind: ResourceKind, amount: number) => {
    clearUnitTargets(u);
    u.carryingKind = kind;
    u.carryingAmount = amount;
    const dropPos = kind === 'wood' ? getNearestLumberDropoff(u) : baseOf(u.team).keepDropoffPos;
    const ox = ((u.id % 3) - 1) * 1.3;
    const spot = nav.resolveReachable(u.pos.x, u.pos.z, dropPos.x + ox, dropPos.z, DROPOFF_REACH);
    if (!spot) {
      // No way home from here: wait with the cargo instead of delivering from afar
      u.task = 'idle';
      stopMoving(u);
      syncCarriedVisuals(u);
      switchUnitAnim(u, 'idle');
      return;
    }
    u.task = 'carrying';
    syncCarriedVisuals(u);
    assignUnitPath(u, spot.x, spot.z);
    switchUnitAnim(u, 'walk');
  };

  // The assign* functions below return false, leaving the unit untouched, if the target can't be reached
  const assignUnitToTree = (u: GameUnit, tree: HarvestableTree): boolean => {
    const spot = treeStandPoint(u, tree);
    if (!spot) return false;
    clearUnitTargets(u);
    u.targetTree = tree;
    treeManager.claimTree(tree, u.id);
    u.task = 'to_tree';
    syncCarriedVisuals(u);
    assignUnitPath(u, spot.x, spot.z);
    switchUnitAnim(u, 'walk');
    return true;
  };

  const assignUnitToStone = (u: GameUnit, stone: StoneQuarryNode): boolean => {
    const spot = stoneStandPoint(u, stone);
    if (!spot) return false;
    clearUnitTargets(u);
    u.targetStone = stone;
    u.miningHits = 0;
    u.task = 'to_stone';
    syncCarriedVisuals(u);
    assignUnitPath(u, spot.x, spot.z);
    switchUnitAnim(u, 'walk');
    return true;
  };

  const assignUnitToGold = (u: GameUnit, mine: GoldMineNode): boolean => {
    const spot = mineStandPoint(u, mine);
    if (!spot) return false;
    clearUnitTargets(u);
    u.targetMine = mine;
    u.miningHits = 0;
    u.task = 'to_gold';
    syncCarriedVisuals(u);
    assignUnitPath(u, spot.x, spot.z);
    switchUnitAnim(u, 'walk');
    return true;
  };

  const assignUnitToBuildSite = (u: GameUnit, site: ConstructionSite): boolean => {
    const spot = siteStandPoint(u, site);
    if (!spot) return false;
    clearUnitTargets(u);
    u.carryingKind = null;
    u.carryingAmount = 0;
    u.targetSite = site;
    u.task = 'to_build';
    syncCarriedVisuals(u);
    assignUnitPath(u, spot.x, spot.z);
    switchUnitAnim(u, 'walk');
    return true;
  };

  // The chase itself is pathed in update(), since the foe moves
  const assignUnitAttackUnit = (u: GameUnit, enemy: GameUnit) => {
    clearUnitTargets(u);
    u.carryingKind = null;
    u.targetEnemyUnit = enemy;
    u.task = 'attack_unit';
    syncCarriedVisuals(u);
  };

  const assignUnitAttackBuilding = (u: GameUnit, bldg: EnemyBuilding): boolean => {
    const inRange = isInBuildingRange(u, bldg);
    const spot = inRange ? null : buildingStandPoint(u, bldg);
    if (!inRange && !spot) return false;
    clearUnitTargets(u);
    u.carryingKind = null;
    u.targetEnemyBuilding = bldg;
    u.task = 'attack_building';
    syncCarriedVisuals(u);
    if (spot) assignUnitPath(u, spot.x, spot.z);
    else stopMoving(u);
    return true;
  };

  const findNearestAttackableBuilding = (u: GameUnit, maxDist: number) =>
    enemyBuildings.findNearestAlive(u.pos.x, u.pos.z, maxDist, (b) => b.team !== u.team && (isInBuildingRange(u, b) || buildingStandPoint(u, b) !== null));

  const assignNextByRole = (u: GameUnit, role: ResourceKind) => {
    if (u.unitType !== 'worker') {
      u.task = 'idle';
      switchUnitAnim(u, 'idle');
      return;
    }
    const { lumberDropoffPos } = baseOf(u.team);
    if (role === 'wood') {
      const unitY = map.getTerrainHeight(u.pos.x, u.pos.z);
      const canReach = (t: HarvestableTree) => treeStandPoint(u, t) !== null;
      const t =
        treeManager.findNearestStandingTree(u.pos.x, u.pos.z, u.id, 3.2, unitY, false, canReach) ??
        treeManager.findNearestStandingTree(lumberDropoffPos.x, lumberDropoffPos.z, u.id, 4.5, unitY, false, canReach);
      if (t && assignUnitToTree(u, t)) return;
    } else if (role === 'stone') {
      const s = economyNodes.findNearestStone(u.pos.x, u.pos.z, Infinity, (n) => stoneStandPoint(u, n) !== null);
      if (s && assignUnitToStone(u, s)) return;
    } else if (role === 'gold') {
      const m = economyNodes.findNearestGoldMine(u.pos.x, u.pos.z, Infinity, (n) => mineStandPoint(u, n) !== null);
      if (m && assignUnitToGold(u, m)) return;
    }
    u.task = 'idle';
    syncCarriedVisuals(u);
    switchUnitAnim(u, 'idle');
  };

  const assignInitialRoles = () => {
    for (const u of units) {
      if (u.unitType === 'worker') assignNextByRole(u, u.initialRole);
    }
    refreshSelectionRings();
  };

  const findNearestEnemyUnit = (
    fromX: number,
    fromZ: number,
    team: UnitTeam,
    maxDist: number,
    accept?: (foe: GameUnit) => boolean
  ): GameUnit | null => {
    let best: GameUnit | null = null;
    let bestSq = maxDist * maxDist;
    for (const u of units) {
      if (!u.alive || u.team === team) continue;
      const dx = u.pos.x - fromX;
      const dz = u.pos.z - fromZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq && (!accept || accept(u))) {
        bestSq = dSq;
        best = u;
      }
    }
    return best;
  };

  const findFoeToEngage = (u: GameUnit, maxDist: number) =>
    findNearestEnemyUnit(u.pos.x, u.pos.z, u.team, maxDist, (foe) => canEngage(u, foe));

  const assignWorkerToBuild = (site: ConstructionSite) => {
    const workers = units.filter(
      (u) => u.alive && u.team === 'blue' && u.unitType === 'worker' && siteStandPoint(u, site) !== null
    );
    const selectedWorkers = workers.filter((u) => u.selected);
    const pool = selectedWorkers.length > 0 ? selectedWorkers : workers;
    if (pool.length === 0) return;

    let best = pool[0];
    let bestD = Infinity;
    for (const w of pool) {
      const d = Math.hypot(w.pos.x - site.x, w.pos.z - site.z) + (w.task === 'building' ? 25 : 0);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    assignUnitToBuildSite(best, site);
  };

  const setMode = (mode: WorkerCommandMode) => {
    activeMode = mode;
    const targets = getSelectedBlueUnits();
    for (const u of targets) {
      if (mode === 'idle' || u.unitType !== 'worker') {
        clearUnitTargets(u);
        u.task = 'idle';
        u.guardPos = null;
        stopMoving(u);
        syncCarriedVisuals(u);
        switchUnitAnim(u, 'idle');
      } else if (u.carryingKind === mode) {
        sendUnitToDeliver(u, u.carryingKind, u.carryingAmount || RESOURCE_PER_TRIP);
      } else {
        u.carryingKind = null;
        u.carryingAmount = 0;
        assignNextByRole(u, mode);
      }
    }
  };

  const selectAll = () => {
    for (const u of units) {
      if (u.alive && u.team === 'blue') u.selected = true;
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const selectArmy = () => {
    const soldiers = units.filter((u) => u.alive && u.team === 'blue' && u.unitType !== 'worker');
    if (soldiers.length === 0) return;
    for (const u of units) {
      if (u.team === 'blue') u.selected = u.alive && u.unitType !== 'worker';
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const tmpProj = new THREE.Vector3();
  const selectInScreenRect = (
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ): number => {
    const inside: GameUnit[] = [];
    for (const u of units) {
      if (!u.alive || u.team !== 'blue') continue;
      tmpProj.set(u.pos.x, u.pos.y + 1.1, u.pos.z).project(camera);
      if (tmpProj.z > 1) continue;
      const sx = (tmpProj.x * 0.5 + 0.5) * viewportW;
      const sy = (-tmpProj.y * 0.5 + 0.5) * viewportH;
      if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
        inside.push(u);
      }
    }
    if (inside.length === 0) return 0;

    // Classic Warcraft III ergonomics: if both soldiers and workers are dragged, select all soldiers first if desired;
    // selecting everyone inside the green box feels direct & intuitive!
    const insideSet = new Set(inside);
    for (const u of units) {
      if (u.team === 'blue') u.selected = insideSet.has(u);
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
    return inside.length;
  };

  const spawnUnit = (unitType: UnitType, x: number, z: number, team: UnitTeam = 'blue') => {
    const jitterX = (Math.random() - 0.5) * 2.2;
    const jitterZ = (Math.random() - 0.5) * 2.2;
    // Never spawn on ground that is cut off from the base (barracks can stand next to a cliff)
    const { keepDropoffPos } = baseOf(team);
    const spot = nav.resolveReachable(keepDropoffPos.x, keepDropoffPos.z, x + jitterX, z + jitterZ) ?? { x, z };
    const u = createUnitInstance(unitType, spot.x, spot.z, 0.6, team, 'wood');
    if (team === 'blue') {
      if (unitType === 'worker') {
        u.selected = false;
        assignNextByRole(u, 'wood');
      } else {
        for (const other of units) {
          if (other.team === 'blue' && other.unitType === 'worker') other.selected = false;
        }
        u.selected = true;
        orderMove(u, spot.x + 3.0, spot.z + 2.5);
      }
    } else if (unitType === 'worker') {
      assignNextByRole(u, 'wood');
    }
    refreshSelectionRings();
  };

  const commandOrSelectAt = (
    x: number,
    z: number,
    forceCommand = false,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number }
  ) => {
    const clampedX = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, x));
    const clampedZ = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, z));
    const ty = Math.max(WATER_Y + 0.1, map.getTerrainHeight(clampedX, clampedZ));

    // 1. Left-click directly on a friendly Blue unit -> select it!
    if (!forceCommand) {
      let clickedUnit: GameUnit | null = null;
      let bestDist = 1.85 * scaleMultiplier;
      for (const u of units) {
        if (!u.alive || u.team !== 'blue') continue;
        const d = Math.hypot(u.pos.x - clampedX, u.pos.z - clampedZ);
        if (d < bestDist) {
          bestDist = d;
          clickedUnit = u;
        }
      }
      if (clickedUnit) {
        for (const u of units) {
          if (u.team === 'blue') u.selected = u === clickedUnit;
        }
        refreshSelectionRings();
        soundManager.playUI('selectUnit');
        return;
      }
    }

    const targets = getSelectedBlueUnits();
    if (targets.length === 0) return;

    // 2. Clicked an ENEMY RED UNIT -> Attack order!
    const clickedEnemy = findNearestEnemyUnit(
      clampedX,
      clampedZ,
      'blue',
      2.6 * scaleMultiplier,
      (foe) => !fowQuery || fowQuery(foe.pos.x, foe.pos.z).visible > 0.35 // Same limit as when they are drawn
    );
    if (clickedEnemy) {
      pingMat.color.set('#ef4444');
      pingRing.position.set(clickedEnemy.pos.x, clickedEnemy.pos.y + 0.25, clickedEnemy.pos.z);
      pingTimer = 0.65;
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        u.guardPos = null; // Explicit order: hold the ground where the fight ends
        assignUnitAttackUnit(u, clickedEnemy);
      }
      return;
    }

    // 3. Clicked a DESTRUCTIBLE RED ENEMY BUILDING -> Siege Attack order!
    const clickedBuilding = enemyBuildings.findAtPoint(
      clampedX,
      clampedZ,
      1.8,
      (b) => b.team === 'red' && !b.hidden && (!fowQuery || fowQuery(b.x, b.z).explored > 0.35) // Buildings stay known once explored
    );
    if (clickedBuilding) {
      pingMat.color.set('#ef4444');
      pingRing.position.set(clickedBuilding.x, clickedBuilding.y + 0.25, clickedBuilding.z);
      pingTimer = 0.65;
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        if (assignUnitAttackBuilding(u, clickedBuilding)) u.guardPos = null;
        else orderMove(u, clickedBuilding.x, clickedBuilding.z);
      }
      return;
    }

    const workers = targets.filter((u) => u.unitType === 'worker');

    // 4. Clicked an incomplete Construction Site -> send workers to finish building!
    const nearSite = bases.blue.construction.findNearestIncompleteSite(clampedX, clampedZ);
    if (nearSite && workers.length > 0 && Math.hypot(nearSite.x - clampedX, nearSite.z - clampedZ) < 4.5) {
      pingMat.color.set('#facc15');
      pingRing.position.set(nearSite.x, nearSite.y + 0.25, nearSite.z);
      pingTimer = 0.65;
      soundManager.playUI('orderMove');
      for (const w of workers) {
        if (!assignUnitToBuildSite(w, nearSite)) orderMove(w, nearSite.x, nearSite.z);
      }
      return;
    }

    // 5. Worker resource clicks (Gold / Stone / Wood)
    if (workers.length > 0) {
      const nearMine = economyNodes.findNearestGoldMine(clampedX, clampedZ, 6.5);
      if (nearMine) {
        pingMat.color.set('#facc15');
        pingRing.position.set(nearMine.x, nearMine.y + 0.25, nearMine.z);
        pingTimer = 0.65;
        soundManager.playUI('orderMove');
        activeMode = 'gold';
        for (const u of workers) {
          if (u.carryingKind === 'gold') sendUnitToDeliver(u, 'gold', u.carryingAmount || RESOURCE_PER_TRIP);
          else {
            u.carryingKind = null;
            if (!assignUnitToGold(u, nearMine)) orderMove(u, nearMine.entranceX, nearMine.entranceZ);
          }
        }
        return;
      }

      const nearStone = economyNodes.findNearestStone(clampedX, clampedZ, 4.8);
      if (nearStone) {
        pingMat.color.set('#cbd5e1');
        pingRing.position.set(nearStone.x, nearStone.y + 0.25, nearStone.z);
        pingTimer = 0.65;
        soundManager.playUI('orderMove');
        activeMode = 'stone';
        for (const u of workers) {
          if (u.carryingKind === 'stone') sendUnitToDeliver(u, 'stone', u.carryingAmount || RESOURCE_PER_TRIP);
          else {
            u.carryingKind = null;
            if (!assignUnitToStone(u, nearStone)) orderMove(u, nearStone.x, nearStone.z);
          }
        }
        return;
      }

      const clickedTree = treeManager.findNearestStandingTree(clampedX, clampedZ, -1, 8.0, ty, true);
      if (clickedTree && Math.hypot(clickedTree.x - clampedX, clickedTree.z - clampedZ) < 4.2) {
        pingMat.color.set('#fbbf24');
        pingRing.position.set(clickedTree.x, clickedTree.y + 0.25, clickedTree.z);
        pingTimer = 0.65;
        soundManager.playUI('orderMove');
        activeMode = 'wood';
        for (let i = 0; i < workers.length; i++) {
          const u = workers[i];
          if (u.carryingKind === 'wood') {
            sendUnitToDeliver(u, 'wood', u.carryingAmount || RESOURCE_PER_TRIP);
            continue;
          }
          u.carryingKind = null;
          const t =
            i === 0
              ? clickedTree
              : treeManager.findNearestStandingTree(clickedTree.x, clickedTree.z, u.id, 6.0, clickedTree.y, false) ??
                clickedTree;
          if (!assignUnitToTree(u, t)) orderMove(u, t.x, t.z);
        }
        return;
      }
    }

    // 6. Open ground -> Hex A* Move order in clean non-overlapping RTS formation!
    pingMat.color.set('#6ee7b7');
    pingRing.position.set(clampedX, ty + 0.18, clampedZ);
    pingTimer = 0.65;
    soundManager.playUI('orderMove');
    const spacing = Math.max(2.15, getUnitRadius() * 2.55);
    const cols = Math.ceil(Math.sqrt(targets.length));
    const rows = Math.ceil(targets.length / cols);
    for (let i = 0; i < targets.length; i++) {
      const u = targets[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const ox = targets.length === 1 ? 0 : (col - (cols - 1) * 0.5) * spacing;
      const oz = targets.length === 1 ? 0 : (row - (rows - 1) * 0.5) * spacing;
      const fx = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedX + ox));
      const fz = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedZ + oz));
      orderMove(u, fx, fz);
    }
  };

  const resetStart = () => {
    for (const u of units) {
      if (!u.alive) continue;
      clearUnitTargets(u);
      u.selected = u.team === 'blue' && u.unitType === 'worker';
      u.pos.copy(u.startPos);
      u.moveTarget.copy(u.startPos);
      u.pathQueue = [];
      u.guardPos = { x: u.startPos.x, z: u.startPos.z };
      u.yaw = u.startYaw;
      u.carryingKind = null;
      u.carryingAmount = 0;
      u.task = 'idle';
      u.root.position.copy(u.pos);
      u.root.rotation.y = u.yaw;
      syncCarriedVisuals(u);
      switchUnitAnim(u, 'idle');
    }
    assignInitialRoles();
  };

  assignInitialRoles();

  const removeUnit = (u: GameUnit) => {
    u.mixer.stopAllAction();
    u.mixer.uncacheRoot(u.charObj);
    u.charObj.traverse((obj) => (obj as THREE.SkinnedMesh).skeleton?.dispose());
    u.selectionRingMat.dispose();
    group.remove(u.root);
  };

  // Work done by enemies in the fog must not be heard or seen
  const workSound = (u: GameUnit, ...args: Parameters<typeof soundManager.playAt>) => {
    if (u.root.visible) soundManager.playAt(...args);
  };
  const workChips = (u: GameUnit, ...args: Parameters<typeof spawnImpactChips>) => {
    if (u.root.visible) spawnImpactChips(...args);
  };

  const faceToward = (u: GameUnit, tx: number, tz: number, dt: number) => {
    const targetYaw = Math.atan2(tx - u.pos.x, tz - u.pos.z);
    const diff = ((targetYaw - u.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
    const shortest = diff < -Math.PI ? diff + Math.PI * 2 : diff;
    u.yaw += shortest * Math.min(1, dt * 12);
  };

  const moveUnitStep = (u: GameUnit, tx: number, tz: number, spd: number, dt: number) => {
    const dx = tx - u.pos.x;
    const dz = tz - u.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return;
    const step = Math.min(dist, spd * dt);
    const nx = u.pos.x + (dx / dist) * step;
    const nz = u.pos.z + (dz / dist) * step;
    const currentlyDry = nav.isDryGround(u.pos.x, u.pos.z);
    if (!currentlyDry || nav.isDryGround(nx, nz)) {
      u.pos.x = nx;
      u.pos.z = nz;
    } else if (nav.isDryGround(nx, u.pos.z)) {
      u.pos.x = nx;
    } else if (nav.isDryGround(u.pos.x, nz)) {
      u.pos.z = nz;
    }
    faceToward(u, tx, tz, dt);
  };

  // Walks the current path; returns false once its end is reached
  const followPath = (u: GameUnit, spd: number, dt: number): boolean => {
    const popDist = u.pathQueue.length > 0 ? 1.35 : 0.42;
    if (Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) > popDist) {
      moveUnitStep(u, u.moveTarget.x, u.moveTarget.z, spd, dt);
      return true;
    }
    const next = u.pathQueue.shift();
    if (!next) return false;
    u.moveTarget.set(next.x, Math.max(WATER_Y + 0.1, map.getTerrainHeight(next.x, next.z)), next.z);
    return true;
  };

  const chaseUnit = (u: GameUnit, foe: GameUnit, dt: number) => {
    u.repathTimer -= dt;
    const foeMoved = Math.hypot(foe.pos.x - u.chaseGoal.x, foe.pos.z - u.chaseGoal.z) > 1.5;
    if (u.chasedUnit !== foe || (foeMoved && u.repathTimer <= 0)) {
      assignUnitPath(u, foe.pos.x, foe.pos.z);
      u.chasedUnit = foe;
      u.chaseGoal = { x: foe.pos.x, z: foe.pos.z };
      u.repathTimer = 0.4;
    }
    switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
    if (followPath(u, u.unitType === 'worker' ? WALK_SPEED : SOLDIER_SPEED, dt)) return;
    // End of the path but still out of range: the foe has moved, or stands where we can't get at it
    if (canEngage(u, foe)) u.chasedUnit = null;
    else endCombat(u);
  };

  return {
    group,
    getPositions() {
      return units.filter((u) => u.alive && u.team === 'blue').map((u) => u.pos);
    },
    getUnitCount() {
      return units.filter((u) => u.alive && u.team === 'blue').length;
    },
    getArmyCount() {
      return units.filter((u) => u.alive && u.team === 'blue' && u.unitType !== 'worker').length;
    },
    getFoodUsed(team = 'blue') {
      let total = 0;
      for (const u of units) {
        if (u.alive && u.team === team) total += u.foodCost;
      }
      return total;
    },
    getSelectedCount() {
      return units.filter((u) => u.alive && u.team === 'blue' && u.selected).length;
    },
    getPrimaryPosition() {
      const sel = units.find((u) => u.alive && u.team === 'blue' && u.selected);
      return (sel ?? units.find((u) => u.alive && u.team === 'blue'))?.pos ?? bases.blue.keepDropoffPos;
    },
    getPrimaryYaw() {
      const sel = units.find((u) => u.alive && u.team === 'blue' && u.selected);
      return (sel ?? units.find((u) => u.alive && u.team === 'blue'))?.yaw ?? 0;
    },
    getMode() {
      return activeMode;
    },
    setMode,
    setUnitScaleMultiplier(mult: number) {
      scaleMultiplier = mult;
      for (const u of units) {
        const typeBoost = u.unitType === 'knight' ? 1.08 : 1.0;
        u.charObj.scale.setScalar(BASE_UNIT_SCALE * scaleMultiplier * typeBoost);
      }
    },
    selectAll,
    selectArmy,
    selectInScreenRect,
    spawnUnit,
    assignWorkerToBuild,
    commandOrSelectAt,
    getHpBars(fowQuery) {
      const bars: HpBarDescriptor[] = [];
      for (const u of units) {
        if (!u.alive) continue;
        if (u.team === 'red' && fowQuery && fowQuery(u.pos.x, u.pos.z).visible < 0.35) continue;
        const show =
          u.hp < u.maxHp ||
          u.team === 'red' ||
          u.task === 'attack_unit' ||
          u.task === 'attack_building';
        if (!show) continue;
        bars.push({
          id: `u_${u.id}`,
          x: u.pos.x,
          y: u.pos.y + 2.6 * scaleMultiplier,
          z: u.pos.z,
          hp: u.hp,
          maxHp: u.maxHp,
          isEnemy: u.team === 'red',
          isBuilding: false,
        });
      }
      for (const b of enemyBuildings.buildings) {
        if (b.destroyed || b.hidden) continue;
        if (fowQuery && fowQuery(b.x, b.z).visible < 0.35) continue;
        if (b.hp < b.maxHp || b.isKeep) {
          bars.push({
            id: `b_${b.id}`,
            x: b.x,
            y: b.y + (b.isKeep ? 11.5 : 7.5),
            z: b.z,
            hp: b.hp,
            maxHp: b.maxHp,
            isEnemy: b.team === 'red',
            isBuilding: true,
          });
        }
      }
      return bars;
    },
    getTeamUnits(team) {
      return units.filter((u) => u.alive && u.team === team);
    },
    orderMove,
    orderAttackUnit: assignUnitAttackUnit,
    orderBuild: assignUnitToBuildSite,
    orderGather(u, kind) {
      u.initialRole = kind;
      if (u.carryingKind) sendUnitToDeliver(u, u.carryingKind, u.carryingAmount || RESOURCE_PER_TRIP);
      else assignNextByRole(u, kind);
      return u.task !== 'idle';
    },
    isStandingIdle(u) {
      return (
        u.task === 'idle' &&
        u.pathQueue.length === 0 &&
        Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) < 1.0
      );
    },
    resetStart,
    update(dt: number, elapsed: number, fowQuery) {
      const showHalo =
        sharedUniforms.uFogOfWarEnabled.value > 0.5 && sharedUniforms.uFogOfWarHexMode.value < 0.5;
      const chopDur = assets.chopClip.duration || 1.0;
      const pickDur = assets.pickaxeClip.duration || 1.0;
      const hammerDur = assets.hammerClip.duration || 1.0;

      // 1. Guard towers of both teams fire arrows at nearby enemies!
      for (const b of enemyBuildings.buildings) {
        if (b.destroyed || !b.isTower || b.towerCooldown > 0) continue;
        const target = findNearestEnemyUnit(b.x, b.z, b.team, 19.5);
        if (target) {
          b.towerCooldown = 1.45;
          spawnArrow(
            new THREE.Vector3(b.x, b.y + 7.2, b.z),
            new THREE.Vector3(target.pos.x, target.pos.y + 1.4, target.pos.z),
            12,
            b.team,
            target,
            null
          );
        }
      }

      // 2. Update all units (Blue + Red)
      for (let i = units.length - 1; i >= 0; i--) {
        if (!units[i].alive && units[i].deathTimer <= 0) {
          removeUnit(units[i]);
          units.splice(i, 1);
        }
      }
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        u.mixer.update(dt);

        if (!u.alive) {
          u.deathTimer -= dt;
          if (u.deathTimer <= 0) {
            u.root.visible = false;
          } else if (u.deathTimer < 0.8) {
            u.root.position.y -= dt * 1.4;
          }
          continue;
        }

        // Strict Fog of War visibility for enemy Red units!
        if (u.team === 'red') {
          const vis = fowQuery ? fowQuery(u.pos.x, u.pos.z).visible : 1.0;
          u.root.visible = vis > 0.35;
        }

        if (u.attackCooldown > 0) u.attackCooldown = Math.max(0, u.attackCooldown - dt);

        // Auto-aggro for idle soldiers & Red defenders!
        if (u.task === 'idle' && u.unitType !== 'worker') {
          const aggroRange = u.team === 'red' ? 16.5 : 15.0;
          const nearEnemy = findFoeToEngage(u, aggroRange);
          if (nearEnemy) {
            assignUnitAttackUnit(u, nearEnemy);
          } else {
            const nearBldg = findNearestAttackableBuilding(u, 14.5);
            if (nearBldg) assignUnitAttackBuilding(u, nearBldg);
          }
        }

        // Combat vs Enemy Unit
        if (u.task === 'attack_unit') {
          const foe = u.targetEnemyUnit;
          if (!foe || !foe.alive) {
            u.targetEnemyUnit = null;
            const nextFoe = findFoeToEngage(u, 16.5);
            const nextBldg =
              !nextFoe && u.unitType !== 'worker'
                ? findNearestAttackableBuilding(u, 16.0)
                : null;
            if (nextFoe) u.targetEnemyUnit = nextFoe;
            else if (!nextBldg || !assignUnitAttackBuilding(u, nextBldg)) endCombat(u);
          } else {
            const dist = Math.hypot(foe.pos.x - u.pos.x, foe.pos.z - u.pos.z);
            if (dist > u.attackRange) {
              chaseUnit(u, foe, dt);
            } else {
              faceToward(u, foe.pos.x, foe.pos.z, dt);
              switchUnitAnim(u, u.unitType === 'archer' ? 'bow' : 'melee');
              if (u.attackCooldown <= 0) {
                u.attackCooldown = u.attackInterval;
                if (u.unitType === 'archer') {
                  spawnArrow(
                    new THREE.Vector3(u.pos.x, u.pos.y + 1.8 * scaleMultiplier * 0.75, u.pos.z),
                    new THREE.Vector3(foe.pos.x, foe.pos.y + 1.3, foe.pos.z),
                    u.attackDamage,
                    u.team,
                    foe,
                    null
                  );
                } else {
                  soundManager.playAt('meleeSwing', u.pos.x, u.pos.z);
                  applyDamageToUnit(foe, u.attackDamage, 'melee');
                }
              }
            }
          }
        } else if (u.task === 'attack_building') {
          // Siege vs Destructible Enemy Building!
          const b = u.targetEnemyBuilding;
          if (!b || b.destroyed) {
            u.targetEnemyBuilding = null;
            const nextFoe = findFoeToEngage(u, 16.0);
            const nextB = nextFoe ? null : findNearestAttackableBuilding(u, 18.0);
            if (nextFoe) assignUnitAttackUnit(u, nextFoe);
            else if (!nextB || !assignUnitAttackBuilding(u, nextB)) endCombat(u);
          } else {
            if (!isInBuildingRange(u, b)) {
              switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
              if (!followPath(u, u.unitType === 'worker' ? WALK_SPEED : SOLDIER_SPEED, dt)) endCombat(u);
            } else {
              faceToward(u, b.x, b.z, dt);
              switchUnitAnim(u, u.unitType === 'archer' ? 'bow' : 'melee');
              if (u.attackCooldown <= 0) {
                u.attackCooldown = u.attackInterval;
                if (u.unitType === 'archer') {
                  spawnArrow(
                    new THREE.Vector3(u.pos.x, u.pos.y + 1.6, u.pos.z),
                    new THREE.Vector3(b.x, b.y + 2.8, b.z),
                    u.attackDamage,
                    u.team,
                    null,
                    b
                  );
                } else {
                  soundManager.playAt('meleeSwing', u.pos.x, u.pos.z);
                  applyDamageToBuilding(b, u.attackDamage, 'melee');
                }
              }
            }
          }
        } else if (u.task === 'picking_up') {
          u.pickupTimer -= dt;
          if (u.pendingLog) faceToward(u, u.pendingLog.x, u.pendingLog.z, dt);
          if (u.pickupTimer <= 0) {
            if (u.pendingLog) treeManager.pickupLog(u.pendingLog);
            sendUnitToDeliver(u, 'wood', RESOURCE_PER_TRIP);
          }
        } else {
          const dx = u.moveTarget.x - u.pos.x;
          const dz = u.moveTarget.z - u.pos.z;
          const dist = Math.hypot(dx, dz);
          const unitRadNow = getUnitRadius();

          // Generous arrival radius prevents units from orbiting shared waypoints, dropoffs or resource spots!
          let arriveDist = u.pathQueue.length > 0 ? 1.35 : 0.44;
          let withinWorkReach = false;
          if (u.pathQueue.length === 0) {
            if (u.task === 'carrying') {
              arriveDist = 2.25;
            } else if (u.task === 'to_gold' && u.targetMine) {
              arriveDist = 1.2;
              withinWorkReach =
                Math.hypot(u.targetMine.entranceX - u.pos.x, u.targetMine.entranceZ - u.pos.z) <= 2.65 ||
                Math.hypot(u.targetMine.x - u.pos.x, u.targetMine.z - u.pos.z) <= 4.9;
            } else if (u.task === 'to_stone' && u.targetStone) {
              arriveDist = 1.1;
              withinWorkReach =
                Math.hypot(u.targetStone.x - u.pos.x, u.targetStone.z - u.pos.z) <= 1.35 + unitRadNow + 0.95;
            } else if (u.task === 'to_tree' && u.targetTree) {
              arriveDist = 0.95;
              withinWorkReach =
                Math.hypot(u.targetTree.x - u.pos.x, u.targetTree.z - u.pos.z) <= 0.72 + unitRadNow + 0.85;
            } else if (u.task === 'to_build' && u.targetSite) {
              arriveDist = 1.2;
              withinWorkReach =
                Math.hypot(u.targetSite.x - u.pos.x, u.targetSite.z - u.pos.z) <= 1.85 + unitRadNow + 1.0;
            }
          }

          const shouldMove = dist > arriveDist && !withinWorkReach;
          if (shouldMove) {
            // Track progress so no unit ever orbits or wedges endlessly!
            if (dist < u.lastProgressDist - 0.06) {
              u.lastProgressDist = dist;
              u.stuckTimer = Math.max(0, u.stuckTimer - dt * 2.0);
            } else {
              u.stuckTimer += dt;
            }

            if (u.task === 'walk' && u.pathQueue.length === 0 && u.stuckTimer > 0.35 && dist < unitRadNow * 5.0) {
              stopMoving(u);
              u.task = 'idle';
              switchUnitAnim(u, 'idle');
            } else if (u.task === 'carrying' && u.stuckTimer > 0.55 && dist < 4.2) {
              // Close enough to dropoff while another worker is right there: deliver cleanly!
              stopMoving(u);
            } else if (u.stuckTimer > 0.7 && u.pathQueue.length > 0 && dist < 3.0) {
              // Skip crowded intermediate hex center
              const nextPt = u.pathQueue.shift()!;
              u.stuckTimer = 0;
              u.lastProgressDist = Infinity;
              u.moveTarget.set(
                nextPt.x,
                Math.max(WATER_Y + 0.1, map.getTerrainHeight(nextPt.x, nextPt.z)),
                nextPt.z
              );
            } else if (
              u.stuckTimer > 0.85 &&
              (u.task === 'to_tree' || u.task === 'to_stone' || u.task === 'to_gold' || u.task === 'to_build')
            ) {
              // Repick an unoccupied angle around the resource/site!
              u.stuckTimer = 0;
              u.lastProgressDist = Infinity;
              if (u.task === 'to_tree' && u.targetTree) {
                const alt = treeStandPoint(u, u.targetTree);
                if (alt) assignUnitPath(u, alt.x, alt.z);
              } else if (u.task === 'to_stone' && u.targetStone) {
                const alt = stoneStandPoint(u, u.targetStone);
                if (alt) assignUnitPath(u, alt.x, alt.z);
              } else if (u.task === 'to_gold' && u.targetMine) {
                const alt = mineStandPoint(u, u.targetMine);
                if (alt) assignUnitPath(u, alt.x, alt.z);
              } else if (u.task === 'to_build' && u.targetSite) {
                const alt = siteStandPoint(u, u.targetSite);
                if (alt) assignUnitPath(u, alt.x, alt.z);
              }
            } else {
              switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
              const spd =
                u.unitType !== 'worker' ? SOLDIER_SPEED : u.carryingKind ? CARRY_SPEED : WALK_SPEED;
              moveUnitStep(u, u.moveTarget.x, u.moveTarget.z, spd, dt);

              // Soldiers walking past an enemy auto-engage if very close (< 9m)!
              if (u.task === 'walk' && u.unitType !== 'worker') {
                const bumpEnemy = findFoeToEngage(u, 8.5);
                if (bumpEnemy) assignUnitAttackUnit(u, bumpEnemy);
              }
            }
          } else if (u.pathQueue.length > 0) {
            const nextPt = u.pathQueue.shift()!;
            u.stuckTimer = 0;
            u.lastProgressDist = Infinity;
            u.moveTarget.set(
              nextPt.x,
              Math.max(WATER_Y + 0.1, map.getTerrainHeight(nextPt.x, nextPt.z)),
              nextPt.z
            );
          } else if (u.task === 'to_build' || u.task === 'building') {
            if (!u.targetSite || u.targetSite.completed || u.targetSite.destroyed) {
              u.targetSite = null;
              assignNextByRole(u, u.initialRole);
            } else {
              u.task = 'building';
              syncCarriedVisuals(u);
              switchUnitAnim(u, 'hammer');
              faceToward(u, u.targetSite.x, u.targetSite.z, dt);

              const normTime = (u.actions.hammer.time % hammerDur) / hammerDur;
              if (u.lastSwingNormTime < 0.45 && normTime >= 0.45) {
                workSound(u, 'hammer', u.targetSite.x, u.targetSite.z);
                workChips(u, 
                  'wood',
                  (u.pos.x + u.targetSite.x) * 0.5,
                  u.targetSite.y + 0.4,
                  (u.pos.z + u.targetSite.z) * 0.5,
                  5
                );
              }
              u.lastSwingNormTime = normTime;

              const done = baseOf(u.team).construction.advanceConstruction(u.targetSite, dt);
              if (done) {
                u.targetSite = null;
                assignNextByRole(u, u.initialRole);
              }
            }
          } else if (u.task === 'carrying' && u.carryingKind) {
            const deliveredKind = u.carryingKind;
            const deliveredAmt = u.carryingAmount || RESOURCE_PER_TRIP;
            const dropPos =
              deliveredKind === 'wood' ? getNearestLumberDropoff(u) : baseOf(u.team).keepDropoffPos;
            u.carryingKind = null;
            u.carryingAmount = 0;
            onDeliverResource?.(
              deliveredKind,
              deliveredAmt,
              new THREE.Vector3(dropPos.x, dropPos.y + 3.4, dropPos.z),
              u.team
            );
            assignNextByRole(u, deliveredKind);
          } else if (u.task === 'to_tree' || u.task === 'chopping') {
            if (!u.targetTree || u.targetTree.state !== 'standing') {
              assignNextByRole(u, 'wood');
            } else {
              u.task = 'chopping';
              syncCarriedVisuals(u);
              switchUnitAnim(u, 'chop');
              faceToward(u, u.targetTree.x, u.targetTree.z, dt);

              const normTime = (u.actions.chop.time % chopDur) / chopDur;
              if (u.lastSwingNormTime < 0.42 && normTime >= 0.42) {
                const tx = u.targetTree.x;
                const tz = u.targetTree.z;
                const swingX = tx - u.pos.x;
                const swingZ = tz - u.pos.z;
                const res = treeManager.hitTree(u.targetTree, swingX, swingZ);
                workSound(u, 'chop', tx, tz);
                workChips(u, 
                  'wood',
                  (u.pos.x + tx) * 0.5,
                  u.targetTree.y,
                  (u.pos.z + tz) * 0.5,
                  res.felled ? 9 : 5
                );
                if (res.felled && res.log) {
                  workSound(u, 'treeCreak', tx, tz);
                  window.setTimeout(() => workSound(u, 'treeThud', tx, tz), 380);
                  u.targetTree = null;
                  u.pendingLog = res.log;
                  u.pickupTimer = 0.62;
                  u.task = 'picking_up';
                  switchUnitAnim(u, 'pickup');
                }
              }
              u.lastSwingNormTime = normTime;
            }
          } else if (u.task === 'to_stone' || u.task === 'mining_stone') {
            if (!u.targetStone || u.targetStone.remaining <= 0) {
              assignNextByRole(u, 'stone');
            } else {
              u.task = 'mining_stone';
              syncCarriedVisuals(u);
              switchUnitAnim(u, 'pickaxe');
              faceToward(u, u.targetStone.x, u.targetStone.z, dt);

              const normTime = (u.actions.pickaxe.time % pickDur) / pickDur;
              if (u.lastSwingNormTime < 0.45 && normTime >= 0.45) {
                u.miningHits++;
                workSound(u, 'mine', u.targetStone.x, u.targetStone.z);
                workChips(u, 
                  'stone',
                  (u.pos.x + u.targetStone.x) * 0.5,
                  u.targetStone.y,
                  (u.pos.z + u.targetStone.z) * 0.5,
                  6
                );
                if (u.miningHits >= 4) {
                  const res = economyNodes.hitStone(u.targetStone, RESOURCE_PER_TRIP);
                  u.miningHits = 0;
                  if (res.harvested > 0) sendUnitToDeliver(u, 'stone', res.harvested);
                  else assignNextByRole(u, 'stone');
                }
              }
              u.lastSwingNormTime = normTime;
            }
          } else if (u.task === 'to_gold' || u.task === 'mining_gold') {
            if (!u.targetMine || u.targetMine.remaining <= 0) {
              assignNextByRole(u, 'gold');
            } else {
              u.task = 'mining_gold';
              syncCarriedVisuals(u);
              switchUnitAnim(u, 'pickaxe');
              faceToward(u, u.targetMine.x, u.targetMine.z, dt);

              const normTime = (u.actions.pickaxe.time % pickDur) / pickDur;
              if (u.lastSwingNormTime < 0.45 && normTime >= 0.45) {
                u.miningHits++;
                workSound(u, 'mine', u.targetMine.x, u.targetMine.z);
                workChips(u, 
                  'gold',
                  (u.pos.x + u.targetMine.x) * 0.5,
                  u.targetMine.y,
                  (u.pos.z + u.targetMine.z) * 0.5,
                  6
                );
                if (u.miningHits >= 3) {
                  const res = economyNodes.mineGold(u.targetMine, RESOURCE_PER_TRIP);
                  u.miningHits = 0;
                  if (res.harvested > 0) sendUnitToDeliver(u, 'gold', res.harvested);
                  else assignNextByRole(u, 'gold');
                }
              }
              u.lastSwingNormTime = normTime;
            }
          } else {
            u.task = 'idle';
            syncCarriedVisuals(u);
            switchUnitAnim(u, 'idle');
          }
        }
      }

      // 2.5. Hitbox Collision & Separation Solver (Unit-vs-Unit + Buildings + Trees + Rocks)
      const unitR = getUnitRadius();
      const minUnitDist = unitR * 2.02;
      const minUnitDistSq = minUnitDist * minUnitDist;
      const isAnchored = (u: GameUnit) =>
        u.task === 'chopping' ||
        u.task === 'mining_stone' ||
        u.task === 'mining_gold' ||
        u.task === 'building' ||
        u.task === 'picking_up';
      const isMoving = (u: GameUnit) =>
        u.pathQueue.length > 0 || Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) > 0.32;

      const tryApplyPush = (u: GameUnit, dx: number, dz: number, forceOut = false) => {
        const nx = Math.max(-map.halfMap + 3.5, Math.min(map.halfMap - 3.5, u.pos.x + dx));
        const nz = Math.max(-map.halfMap + 3.5, Math.min(map.halfMap - 3.5, u.pos.z + dz));
        if (!nav.isDryGround(nx, nz)) return;
        if (forceOut || nav.isWalkablePoint(nx, nz, u.pos.y)) {
          u.pos.x = nx;
          u.pos.z = nz;
        }
      };

      // Pass A: Unit-vs-Unit circle hitbox separation (3 iterations, zero whirlpool spin!)
      for (let iter = 0; iter < 3; iter++) {
        for (let i = 0; i < units.length; i++) {
          const u = units[i];
          if (!u.alive) continue;
          for (let j = i + 1; j < units.length; j++) {
            const v = units[j];
            if (!v.alive) continue;
            let dx = v.pos.x - u.pos.x;
            let dz = v.pos.z - u.pos.z;
            const dSq = dx * dx + dz * dz;
            if (dSq >= minUnitDistSq) continue;

            let dist = Math.sqrt(dSq);
            if (dist < 0.001) {
              const ang = ((u.id * 7 + v.id * 13) % 12) * (Math.PI / 6);
              dx = Math.cos(ang);
              dz = Math.sin(ang);
              dist = 1.0;
            }
            const nx = dx / dist;
            const nz = dz / dist;
            const overlap = (minUnitDist - dist) * 0.85;

            const aU = isAnchored(u);
            const aV = isAnchored(v);
            const mU = isMoving(u);
            const mV = isMoving(v);

            let wU = 0.5;
            let wV = 0.5;
            if (aU && !aV) {
              wU = 0.12;
              wV = 0.88;
            } else if (!aU && aV) {
              wU = 0.88;
              wV = 0.12;
            } else if (!mU && mV) {
              wU = 0.22;
              wV = 0.78;
            } else if (mU && !mV) {
              wU = 0.78;
              wV = 0.22;
            }

            tryApplyPush(u, -nx * overlap * wU, -nz * overlap * wU);
            tryApplyPush(v, nx * overlap * wV, nz * overlap * wV);

            // Only sidestep if units are walking in genuinely OPPOSITE directions (never spin same-goal clusters!)
            if (iter === 0 && mU && mV) {
              const ux = u.moveTarget.x - u.pos.x;
              const uz = u.moveTarget.z - u.pos.z;
              const vx = v.moveTarget.x - v.pos.x;
              const vz = v.moveTarget.z - v.pos.z;
              const uLen = Math.hypot(ux, uz) || 1;
              const vLen = Math.hypot(vx, vz) || 1;
              const headOnDot = (ux * vx + uz * vz) / (uLen * vLen);
              if (headOnDot < -0.35) {
                const side = overlap * 0.18;
                // Deterministic right-hand passing relative to each unit's own forward direction
                tryApplyPush(u, (-uz / uLen) * side, (ux / uLen) * side);
                tryApplyPush(v, (-vz / vLen) * side, (vx / vLen) * side);
              }
            }

            // Classic Warcraft III group arrival: settle cleanly next to an idle buddy at destination
            if (iter === 0) {
              if (
                u.task === 'walk' &&
                u.pathQueue.length === 0 &&
                !mV &&
                Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) < minUnitDist * 1.8
              ) {
                stopMoving(u);
                u.task = 'idle';
                switchUnitAnim(u, 'idle');
              }
              if (
                v.task === 'walk' &&
                v.pathQueue.length === 0 &&
                !mU &&
                Math.hypot(v.moveTarget.x - v.pos.x, v.moveTarget.z - v.pos.z) < minUnitDist * 1.8
              ) {
                stopMoving(v);
                v.task = 'idle';
                switchUnitAnim(v, 'idle');
              }
            }
          }
        }
      }

      // Pass B: Solid Obstacle Hitboxes (Buildings, Construction Sites, Stone Quarries, Standing Trees)
      const sites = allSites();
      const pushOutFromCircle = (u: GameUnit, ox: number, oz: number, obsR: number) => {
        const minD = obsR + unitR;
        const dx = u.pos.x - ox;
        const dz = u.pos.z - oz;
        if (Math.abs(dx) >= minD || Math.abs(dz) >= minD) return;
        const dSq = dx * dx + dz * dz;
        if (dSq >= minD * minD) return;

        let dist = Math.sqrt(dSq);
        let nx = 1;
        let nz = 0;
        if (dist > 0.001) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          const ang = (u.id % 8) * (Math.PI / 4);
          nx = Math.cos(ang);
          nz = Math.sin(ang);
        }
        const push = minD - dist + 0.01;
        // Always push out of a solid building even if current spot was slightly inside blocked hex
        tryApplyPush(u, nx * push, nz * push, true);

        // Smooth corner slide toward moveTarget so units glide cleanly around houses!
        if (isMoving(u)) {
          const gx = u.moveTarget.x - u.pos.x;
          const gz = u.moveTarget.z - u.pos.z;
          const tx = -nz;
          const tz = nx;
          const dir = gx * tx + gz * tz >= 0 ? 1 : -1;
          const slide = Math.min(0.18, push * 0.55);
          tryApplyPush(u, tx * dir * slide, tz * dir * slide);
        }
      };

      for (let iter = 0; iter < 2; iter++) {
        for (let i = 0; i < units.length; i++) {
          const u = units[i];
          if (!u.alive) continue;

          // 1. Map buildings (Keeps, Towers, Mills, Barracks, Houses, Gold Mines, Ruins)
          for (let c = 0; c < staticColliders.length; c++) {
            const col = staticColliders[c];
            pushOutFromCircle(u, col.x, col.z, col.radius);
          }

          // 2. Player-constructed buildings & scaffolding
          for (let s = 0; s < sites.length; s++) {
            const site = sites[s];
            pushOutFromCircle(u, site.x, site.z, 1.85);
          }

          // 3. Stone quarry boulders
          for (let s = 0; s < economyNodes.stoneNodes.length; s++) {
            const st = economyNodes.stoneNodes[s];
            if (st.remaining > 0) pushOutFromCircle(u, st.x, st.z, 1.35);
          }

          // 4. Standing trees
          for (let t = 0; t < treeManager.trees.length; t++) {
            const tr = treeManager.trees[t];
            if (tr.state === 'standing') pushOutFromCircle(u, tr.x, tr.z, 0.68);
          }
        }
      }

      // Sync final resolved positions, heights & visual rings to 3D scene
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!u.alive) continue;
        const groundY = Math.max(WATER_Y + 0.08, map.getTerrainHeight(u.pos.x, u.pos.z));
        u.pos.y += (groundY - u.pos.y) * Math.min(1, dt * 14);
        u.root.position.copy(u.pos);
        u.root.rotation.y = u.yaw;

        u.selectionRing.scale.setScalar(
          scaleMultiplier * (1.0 + Math.sin(elapsed * 4.5 + i) * 0.045)
        );
        u.visionRing.visible = u.team === 'blue' && showHalo;
      }

      // 3. Simulate arcing 3D arrows!
      const nextArrowPos = new THREE.Vector3();
      for (let i = arrows.length - 1; i >= 0; i--) {
        const a = arrows[i];
        a.elapsed += dt;
        const t = Math.min(1, a.elapsed / a.duration);

        // Track moving target slightly
        if (a.targetUnit && a.targetUnit.alive) {
          a.end.set(a.targetUnit.pos.x, a.targetUnit.pos.y + 1.3, a.targetUnit.pos.z);
        }

        const posAt = (uT: number, out: THREE.Vector3) => {
          out.lerpVectors(a.start, a.end, uT);
          out.y += Math.sin(uT * Math.PI) * a.arcHeight;
        };
        posAt(t, a.mesh.position);
        posAt(Math.min(1, t + 0.05), nextArrowPos);
        a.mesh.lookAt(nextArrowPos);

        if (t >= 1) {
          group.remove(a.mesh);
          arrows.splice(i, 1);
          if (a.targetUnit && a.targetUnit.alive) {
            applyDamageToUnit(a.targetUnit, a.damage, 'arrow');
          } else if (a.targetBuilding && !a.targetBuilding.destroyed) {
            applyDamageToBuilding(a.targetBuilding, a.damage, 'arrow');
          } else {
            soundManager.playAt('arrowHit', a.end.x, a.end.z, 0.7);
          }
        }
      }

      if (pingTimer > 0) {
        pingTimer = Math.max(0, pingTimer - dt);
        const t = 1 - pingTimer / 0.65;
        pingRing.visible = true;
        pingRing.scale.setScalar(0.55 + t * 2.1);
        pingMat.opacity = (1 - t) * 0.9;
      } else {
        pingRing.visible = false;
      }

      for (let i = 0; i < chips.length; i++) {
        const c = chips[i];
        if (c.life <= 0) continue;
        c.life -= dt;
        if (c.life <= 0) {
          c.mesh.visible = false;
          continue;
        }
        c.vel.y -= 11.5 * dt;
        c.mesh.position.addScaledVector(c.vel, dt);
        c.mesh.rotation.x += c.rotVel.x * dt;
        c.mesh.rotation.y += c.rotVel.y * dt;
        c.mesh.rotation.z += c.rotVel.z * dt;
        c.mesh.scale.setScalar(Math.max(0.01, (c.life / c.maxLife) * 0.95));
      }
    },
  };
}
