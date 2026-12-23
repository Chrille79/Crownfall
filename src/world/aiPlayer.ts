import { BUILDING_BLUEPRINTS, type BuildingKind, type ConstructionSite } from './construction';
import type { EnemyBuilding, EnemyBuildingsManager } from './enemyBuildings';
import { createTrainingSystem } from './training';
import {
  STARTING_RESOURCES,
  UNIT_COSTS,
  type GameUnit,
  type UnitSystem,
  type ResourceKind,
  type TeamBase,
  type UnitTeam,
  type UnitType,
} from './units/types';
import type { HexNavigation, WorldMapData } from './worldMap';

/**
 * Computer opponent. It pays the same prices, has the same food limit and training times and gathers
 * with the same workers as the player; only on hard does it get more out of what it gathers. What it
 * knows without scouting is where all buildings are, and roughly how well defended every rival is.
 */
export interface AiPlayer {
  addResource: (kind: ResourceKind, amount: number) => void;
  addFoodCapacity: (amount: number) => void;
  update: (dt: number) => void;
  getStatus: () => AiStatus;
}

/** Who every computer player is attacking, so that they don't all pick the same rival. */
export type AttackPlans = Map<UnitTeam, UnitTeam>;

export interface AiStatus {
  phase: 'gather' | 'attack';
  resources: Record<ResourceKind, number>;
  foodCapacity: number;
  wavesLaunched: number;
  waveSize: number;
  target: UnitTeam | null;
}

/** How well the computer plays. */
interface AiSkill {
  income: number; // What it gets out of everything it brings home; 1 is the same as the player
  thinkInterval: number; // Seconds between decisions
  firstAttackTime: number;
  regroupTime: number; // Pause between a finished attack and the next one
  attacksWithAll: boolean; // Otherwise only the planned wave leaves, the rest stay at home
  firstWaveSize: number;
  waveGrowth: number;
  maxWaveSize: number;
  earlyWorkers: number; // Before the barracks stands
  maxWorkers: number;
  maxFood: number;
  maxTowers: number;
  maxTowerLevel: number;
  maxTrainingBuildings: number; // Of each kind
  builders: number; // On the same site
  maxPriests: number;
  maxCatapults: number;
  misjudgement: number; // How wrong it can be about a rival's defence; 0.5 is up to 50 % off
  focus: number; // Above 1 it mostly takes the best target, below 1 it is more of a lottery
  gangingUp: number; // Appeal of a rival that somebody else is already attacking; 1 makes no difference
  defendsHome: boolean; // Calls an attack off when the base is in danger
}

export type Difficulty = 'easy' | 'normal' | 'hard';

const SKILLS: Record<Difficulty, AiSkill> = {
  easy: {
    income: 1,
    maxTrainingBuildings: 2,
    builders: 1,
    thinkInterval: 2,
    firstAttackTime: 420,
    regroupTime: 100,
    attacksWithAll: false,
    firstWaveSize: 4,
    waveGrowth: 2,
    maxWaveSize: 12,
    earlyWorkers: 6,
    maxWorkers: 8,
    maxFood: 28,
    maxTowers: 1,
    maxTowerLevel: 2,
    maxPriests: 0,
    maxCatapults: 0,
    misjudgement: 0.8,
    focus: 0.6,
    gangingUp: 0.1,
    defendsHome: false,
  },
  normal: {
    income: 1,
    maxTrainingBuildings: 2,
    builders: 2,
    thinkInterval: 0.75,
    firstAttackTime: 210,
    regroupTime: 45,
    attacksWithAll: true,
    firstWaveSize: 5,
    waveGrowth: 2,
    maxWaveSize: 16,
    earlyWorkers: 8,
    maxWorkers: 12,
    maxFood: 48,
    maxTowers: 2,
    maxTowerLevel: 3,
    maxPriests: 2,
    maxCatapults: 2,
    misjudgement: 0.4,
    focus: 1,
    gangingUp: 0.2,
    defendsHome: true,
  },
  hard: {
    income: 1.5,
    maxTrainingBuildings: 3,
    builders: 2,
    thinkInterval: 0.5,
    firstAttackTime: 210,
    regroupTime: 30,
    attacksWithAll: true,
    firstWaveSize: 6,
    waveGrowth: 3,
    maxWaveSize: 26,
    earlyWorkers: 8,
    maxWorkers: 18,
    maxFood: 72,
    maxTowers: 3,
    maxTowerLevel: 3,
    maxPriests: 4,
    maxCatapults: 3,
    misjudgement: 0.1,
    focus: 1.5,
    gangingUp: 0.45,
    defendsHome: true,
  },
};

const FINISHING_WAVE_SIZE = 8; // Enough to get past towers when the player has no soldiers left
const SOLDIERS_PER_PRIEST = 4;
const SOLDIERS_PER_CATAPULT = 5;
const REPAIR_BELOW = 0.8; // Part of its hit points
const HOME_RANGE = 45; // Repairs and clears ruins this far from the keep
const SIEGE_RANGE = 34; // Catapults this close to a building are, or will soon be, shooting at it
const EXPAND_GOLD = 260; // Income is outgrowing the training buildings: build one more
const BASE_THREAT_RANGE = 26;
const RAID_SIZE = 3; // Fewer than this are left to the towers and the next recruits
const TOWER_WORTH = 1; // Soldiers per level
const GRUDGE = 1.7; // Extra appeal of whoever attacked this team last
const SAME_AGAIN = 0.6; // Appeal of the rival that was attacked the last time

type Point = { x: number; z: number };

const isSoldier = (u: GameUnit) => u.unitType === 'knight' || u.unitType === 'archer';
const isCatapult = (u: GameUnit) => u.unitType === 'catapult';

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

const nearest = <T,>(from: Point, list: T[], pos: (t: T) => Point, maxDist = Infinity): T | null => {
  let best: T | null = null;
  let bestDist = maxDist;
  for (const item of list) {
    const d = dist(from, pos(item));
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
};

export function createAiPlayer(
  team: UnitTeam,
  map: WorldMapData,
  nav: HexNavigation,
  units: UnitSystem,
  buildings: EnemyBuildingsManager,
  base: TeamBase,
  startFoodCapacity: number,
  difficulty: Difficulty,
  plans: AttackPlans
): AiPlayer {
  const skill = SKILLS[difficulty];
  const { construction } = base;
  const keep: Point = base.keepDropoffPos;
  const resources = { ...STARTING_RESOURCES };
  let foodCapacity = startFoodCapacity;

  const training = createTrainingSystem({
    team,
    buildings,
    units,
    resources,
    getFoodCapacity: () => foodCapacity,
  });
  const foodUsed = () => units.getFoodUsed(team) + training.getReservedFood();

  let clock = 0;
  let thinkTimer = 0;
  let nextAttackAt = skill.firstAttackTime;
  let wavesLaunched = 0;
  let wave = new Set<GameUnit>();
  let launchSize = 0;
  let rival: UnitTeam | null = null; // Who the current or next attack is for
  let lastRival: UnitTeam | null = null;
  let grudge: UnitTeam | null = null;

  const foeBuildings = () => buildings.buildings.filter((b) => b.team !== team && !b.destroyed);

  // Soldiers assemble in front of the keep, on the side facing the closest foe
  const rally: Point = (() => {
    const foeKeeps = foeBuildings().filter((b) => b.isKeep);
    const target = nearest(keep, foeKeeps, (b) => b) ?? { x: 0, z: 0 };
    const d = dist(keep, target) || 1;
    const x = keep.x + ((target.x - keep.x) / d) * 26;
    const z = keep.z + ((target.z - keep.z) / d) * 26;
    return nav.resolveReachable(keep.x, keep.z, x, z) ?? keep;
  })();

  const liveSites = (kind?: BuildingKind) =>
    construction.getSites().filter((s) => !s.destroyed && (!kind || s.kind === kind));

  const hasCompleted = (kind: BuildingKind) => liveSites(kind).some((s) => s.completed);

  const canAffordBuilding = (kind: BuildingKind) =>
    resources.wood >= BUILDING_BLUEPRINTS[kind].woodCost && resources.stone >= BUILDING_BLUEPRINTS[kind].stoneCost;

  // ---------------------------------------------------------------- Building
  const findBuildSpot = (kind: BuildingKind) => {
    // Towers guard the approach, everything else is tucked in around the keep
    const anchor = kind === 'tower' ? rally : keep;
    const routes = workRoutes();
    let best: { q: number; r: number } | null = null;
    let bestScore = Infinity;
    for (const cell of map.hexCells) {
      const p = { x: cell.cx, z: cell.cz };
      const fromKeep = dist(p, keep);
      if (fromKeep < 11 || fromKeep > 38) continue;
      // Keep them away from the front
      const score = dist(p, anchor) + (kind === 'tower' ? 0 : Math.max(0, 24 - dist(p, rally)) * 0.8);
      if (score >= bestScore) continue;
      if (dist(p, rally) < 6 || routes.some((r) => distToSegment(p, r, keep) < 5)) continue;
      if (!construction.canPlaceAt(cell.q, cell.r)) continue;
      // Leave room around it so that it never seals off a passage
      let open = 0;
      for (let e = 0; e < 6; e++) {
        const nb = map.getHexNeighbor(cell, e);
        if (nb && nav.isReachable(keep.x, keep.z, nb.cx, nb.cz)) open++;
      }
      if (open < 5) continue;
      bestScore = score;
      best = { q: cell.q, r: cell.r };
    }
    return best;
  };

  const distToSegment = (p: Point, a: Point, b: Point) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
  };

  // Paths between the keep and its nearby resources must stay free of buildings
  const workRoutes = (): Point[] =>
    units
      .getTeamUnits(team)
      .filter((u) => u.targetMine && dist(u.targetMine, keep) < 40)
      .map((u) => ({ x: u.targetMine!.entranceX, z: u.targetMine!.entranceZ }));

  const sendBuilder = (workers: GameUnit[], site: ConstructionSite) => {
    const byDistance = workers
      .filter((u) => !u.targetSite && u.task !== 'repair')
      .sort((a, b) => dist(a.pos, site) + (a.carryingKind ? 15 : 0) - dist(b.pos, site) - (b.carryingKind ? 15 : 0));
    for (const u of byDistance) {
      if (units.orderBuild(u, site)) return;
    }
  };

  /** The building to save up for right now, or null if nothing is needed. */
  const nextBuilding = (workers: GameUnit[], soldiers: GameUnit[]): BuildingKind | null => {
    if (base.lumberMill?.destroyed && liveSites('lumbermill').length === 0) return 'lumbermill';
    const hasBarracks = liveSites('barracks').length > 0;
    if (!hasBarracks && workers.length >= 6) return 'barracks';
    if (foodCapacity < skill.maxFood && foodUsed() + 3 > foodCapacity) return 'farm';
    if (hasBarracks && soldiers.length >= 2 && liveSites('archeryrange').length === 0) return 'archeryrange';
    if (hasBarracks && resources.gold > EXPAND_GOLD) {
      const fewest = (['barracks', 'archeryrange'] as const).reduce((a, b) =>
        liveSites(b).length < liveSites(a).length ? b : a
      );
      if (liveSites(fewest).length < skill.maxTrainingBuildings) return fewest;
    }
    if (skill.maxPriests > 0 && hasCompleted('archeryrange') && soldiers.length >= SOLDIERS_PER_PRIEST && liveSites('church').length === 0) return 'church';
    if (skill.maxCatapults > 0 && training.isUnlocked('catapult') && soldiers.length >= 4 && liveSites('smithy').length === 0) return 'smithy';
    if (hasBarracks && soldiers.length >= 4 && liveSites('tower').length < skill.maxTowers) return 'tower';
    return null;
  };

  /** The tower to improve once nothing has to be built, the weakest first. */
  const nextTowerUpgrade = (soldiers: GameUnit[]): EnemyBuilding | null => {
    const towers = buildings.buildings.filter((b) => b.team === team && b.isTower && !b.destroyed);
    if (soldiers.length < 4 || towers.some((b) => b.upgradeProgress !== null)) return null;
    const open = towers.filter((b) => b.towerLevel < skill.maxTowerLevel && buildings.nextTowerUpgrade(b));
    return open.sort((a, b) => a.towerLevel - b.towerLevel)[0] ?? null;
  };

  const manageTowers = (tower: EnemyBuilding | null) => {
    const cost = tower && buildings.nextTowerUpgrade(tower);
    // The gold is for soldiers first
    if (!cost || resources.wood < cost.wood || resources.stone < cost.stone || resources.gold < cost.gold + UNIT_COSTS.knight.gold) return;
    resources.wood -= cost.wood;
    resources.stone -= cost.stone;
    resources.gold -= cost.gold;
    buildings.startTowerUpgrade(tower);
  };

  const manageBuildings = (workers: GameUnit[], wanted: BuildingKind | null) => {
    const unfinished = liveSites().filter((s) => !s.completed);
    for (const site of unfinished) {
      if (workers.filter((u) => u.targetSite === site).length < skill.builders) sendBuilder(workers, site);
    }
    if (!wanted || unfinished.length > 0 || workers.length === 0 || !canAffordBuilding(wanted)) return;
    const spot = findBuildSpot(wanted);
    const site = spot && construction.placeAt(wanted, spot.q, spot.r);
    if (!site) return;
    const bp = BUILDING_BLUEPRINTS[wanted];
    resources.wood -= bp.woodCost;
    resources.stone -= bp.stoneCost;
    nav.addObstacle(site.x, site.z, 1.95);
    sendBuilder(workers, site);
  };

  // ---------------------------------------------------------------- Economy
  const manageWorkers = (workers: GameUnit[], wanted: BuildingKind | null, tower: EnemyBuilding | null) => {
    const gatherers = workers.filter((u) => !u.targetSite && u.task !== 'repair');
    const towerStone = (tower && buildings.nextTowerUpgrade(tower)?.stone) ?? 0;
    const stoneGoal = Math.max(40, wanted ? BUILDING_BLUEPRINTS[wanted].stoneCost : towerStone);
    const stone = resources.stone < stoneGoal && gatherers.length >= 4 ? 1 : 0;
    const rest = gatherers.length - stone;
    // Gold pays for units, so it gets the larger share unless one of the stockpiles runs away
    let goldShare = 0.58;
    if (resources.wood > resources.gold + 120) goldShare = 0.8;
    else if (resources.gold > resources.wood + 200) goldShare = 0.35;
    const gold = Math.round(rest * goldShare);
    const goal: Record<ResourceKind, number> = { stone, gold, wood: rest - gold };
    const count: Record<ResourceKind, number> = { stone: 0, gold: 0, wood: 0 };
    for (const u of gatherers) count[u.initialRole]++;

    // At most one worker changes job per decision, and never one with its arms full
    const short = (['stone', 'gold', 'wood'] as const).find((k) => count[k] < goal[k]);
    const spare = short && gatherers.find((u) => !u.carryingKind && count[u.initialRole] > goal[u.initialRole]);
    if (short && spare) units.orderGather(spare, short);

    // Anyone out of work: same job first, then whatever is left on the map
    for (const u of gatherers) {
      if (!units.isStandingIdle(u) || units.orderGather(u, u.initialRole)) continue;
      const other = (['gold', 'wood', 'stone'] as const).filter((k) => k !== u.initialRole);
      other.some((k) => units.orderGather(u, k));
    }
  };

  /** Catapults that have come home damaged get one worker each, and so does what is broken at home. */
  const manageRepairs = (workers: GameUnit[], army: GameUnit[]) => {
    for (const catapult of army) {
      if (!isCatapult(catapult) || wave.has(catapult) || catapult.hp > catapult.maxHp * REPAIR_BELOW) continue;
      if (dist(catapult.pos, keep) > HOME_RANGE || workers.some((u) => u.targetPatient === catapult)) continue;
      const helper = nearest(
        catapult.pos,
        workers.filter((u) => !u.targetSite && !u.carryingKind && u.task !== 'repair'),
        (u) => u.pos
      );
      if (helper) units.orderRepair(helper, catapult);
    }

    // One worker for each damaged building and ruin at home, but not in the middle of a fight
    const foes = units.getFoes(team);
    let busy = workers.filter((u) => u.task === 'repair').length;
    for (const b of buildings.buildings) {
      if (busy >= workers.length / 3) return;
      if (b.team !== team || dist(b, keep) > HOME_RANGE || workers.some((u) => u.targetRepair === b)) continue;
      if (b.destroyed ? !b.ruinMesh : b.hp > b.maxHp * REPAIR_BELOW) continue;
      if (foes.some((f) => dist(f.pos, b) < BASE_THREAT_RANGE)) continue;
      const helper = nearest(b, workers.filter((u) => !u.targetSite && !u.carryingKind && u.task !== 'repair'), (u) => u.pos);
      if (helper && units.orderRepairBuilding(helper, b)) busy++;
    }
  };

  const manageTraining = (workers: GameUnit[], army: GameUnit[], wanted: BuildingKind | null) => {
    // One order at a time per building, so that no gold is tied up in a queue
    const idle = training.getQueues().filter((q) => q.items.length === 0);
    const hasBarracks = hasCompleted('barracks');
    // A bigger workforce first, then workers and soldiers side by side
    const workerGoal = !hasBarracks ? skill.earlyWorkers : Math.min(skill.maxWorkers, skill.earlyWorkers + Math.floor(army.length / 2));
    const keepQueue = idle.find((q) => q.building.trains.includes('worker'));
    if (keepQueue && workers.length < workerGoal) training.enqueue(keepQueue.building, 'worker');

    // Never spend the wood that an essential building is waiting for
    const reserved = wanted && wanted !== 'tower' && wanted !== 'church' ? BUILDING_BLUEPRINTS[wanted].woodCost : 0;
    const count = (type: UnitType) =>
      army.filter((u) => u.unitType === type).length +
      training.getQueues().reduce((n, q) => n + q.items.filter((item) => item === type).length, 0);
    const priestQueue = idle.find((q) => q.building.trains.includes('priest'));
    const priestGoal = Math.min(skill.maxPriests, Math.floor((count('knight') + count('archer')) / SOLDIERS_PER_PRIEST));
    if (priestQueue && count('priest') < priestGoal) training.enqueue(priestQueue.building, 'priest');

    // A catapult has to be saved up for, so the other soldiers wait. Not when an essential building waits for wood
    const catapultGoal = Math.min(skill.maxCatapults, Math.floor((count('knight') + count('archer')) / SOLDIERS_PER_CATAPULT));
    const smithy = idle.find((q) => q.building.trains.includes('catapult'));
    if (reserved === 0 && smithy && training.isUnlocked('catapult') && count('catapult') < catapultGoal) {
      if (!training.enqueue(smithy.building, 'catapult')) return;
    }
    const soldiers = idle
      .flatMap(({ building }) =>
        building.trains.filter((t) => t === 'knight' || t === 'archer').map((unitType) => ({ unitType, building }))
      )
      .sort((a, b) => count(a.unitType) - count(b.unitType));
    // Leave room for catapults and priests, or the soldiers have eaten it all by the time those can be made.
    // Only the ones that wait in a queue without food yet still need it
    const foodToSave = (type: UnitType, max: number) => {
      const fed =
        army.filter((u) => u.unitType === type).length +
        training.getQueues().filter((q) => q.started && q.items[0] === type).length;
      return Math.max(0, max - fed) * UNIT_COSTS[type].food;
    };
    for (const { unitType, building } of soldiers) {
      const saved = foodToSave('catapult', skill.maxCatapults) + foodToSave('priest', skill.maxPriests);
      if (foodUsed() + UNIT_COSTS[unitType].food > skill.maxFood - saved) continue;
      const other: UnitType = unitType === 'knight' ? 'archer' : 'knight';
      const canMakeOther = hasCompleted(other === 'knight' ? 'barracks' : 'archeryrange');
      if (canMakeOther && count(unitType) > count(other) + 1) continue; // Keep the army mixed
      if (resources.wood - UNIT_COSTS[unitType].wood >= reserved) training.enqueue(building, unitType);
    }
  };

  // ---------------------------------------------------------------- Army
  const strength = (list: GameUnit[]) =>
    list.reduce((sum, u) => sum + Math.sqrt(u.hp * (u.attackDamage / u.attackInterval)), 0);

  const centerOf = (list: GameUnit[]): Point => ({
    x: list.reduce((s, u) => s + u.pos.x, 0) / list.length,
    z: list.reduce((s, u) => s + u.pos.z, 0) / list.length,
  });

  /** Send them to a loose ring, so that the group doesn't fight over one spot. Fleeing units don't stop to fight. */
  const sendTo = (group: GameUnit[], goal: Point, spread: number, flee = false) => {
    group.forEach((u, i) => {
      const ang = (i / group.length) * Math.PI * 2;
      const x = goal.x + Math.cos(ang) * spread;
      const z = goal.z + Math.sin(ang) * spread;
      const spot = nav.resolveReachable(u.pos.x, u.pos.z, x, z);
      if (!spot) return;
      if (flee || u.unitType === 'priest') units.orderMove(u, spot.x, spot.z);
      else units.orderAttackMove(u, spot.x, spot.z);
    });
  };

  /** Priests keep to the soldiers they belong to, on the side away from `front`. */
  const escort = (priests: GameUnit[], soldiers: GameUnit[], front: Point) => {
    const center = centerOf(soldiers);
    const d = dist(center, front) || 1;
    const behind = { x: center.x + ((center.x - front.x) / d) * 5, z: center.z + ((center.z - front.z) / d) * 5 };
    sendTo(priests.filter((u) => units.isStandingIdle(u) && dist(u.pos, center) > 9), behind, 1.5);
  };

  /** Foes at the base or by the workers. */
  const findThreats = (foes: GameUnit[], own: GameUnit[]): GameUnit[] => {
    const ownBuildings = buildings.buildings.filter((b) => b.team === team && !b.destroyed);
    const threats = foes.filter(
      (f) =>
        ownBuildings.some((b) => dist(b, f.pos) < (isCatapult(f) ? SIEGE_RANGE : BASE_THREAT_RANGE)) ||
        own.some((u) => u.unitType === 'worker' && dist(u.pos, f.pos) < 12)
    );
    const armed = threats.filter((f) => isSoldier(f) || isCatapult(f));
    return armed.length > 0 ? armed : threats;
  };

  /** Rivals that are still in the game. */
  const getRivals = (): UnitTeam[] => {
    const standing = foeBuildings();
    const keeps = standing.filter((b) => b.isKeep);
    return [...new Set((keeps.length > 0 ? keeps : standing).map((b) => b.team))];
  };

  const attackTarget = (from: Point): EnemyBuilding | null =>
    nearest(from, foeBuildings().filter((b) => b.team === rival), (b) => b);

  /**
   * Close and weak rivals are the most tempting, but it stays a draw of lots: nobody should be able to
   * count on being left alone, or on being the target every time.
   */
  const chooseRival = (soldiers: GameUnit[]): UnitTeam | null => {
    const rivals = getRivals();
    if (rivals.length <= 1) return rivals[0] ?? null;
    const standing = foeBuildings();
    const own = strength(soldiers) || 1;
    const perSoldier = own / Math.max(1, soldiers.length);
    const distances = rivals.map((team) => dist(keep, nearest(keep, standing.filter((b) => b.team === team), (b) => b)!));
    const closest = Math.max(1, Math.min(...distances));

    const appeal = rivals.map((team, i) => {
      const towers = standing.filter((b) => b.team === team && b.isTower).reduce((sum, b) => sum + b.towerLevel, 0);
      const guess = 1 + (Math.random() * 2 - 1) * skill.misjudgement;
      const defence = (strength(units.getTeamUnits(team).filter(isSoldier)) + towers * TOWER_WORTH * perSoldier) * guess;
      let score = (closest / distances[i]) ** 2 / (0.7 + defence / own) ** 1.5;
      if (team === grudge) score *= GRUDGE;
      if (team === lastRival) score *= SAME_AGAIN;
      for (const [, target] of plans) if (target === team) score *= skill.gangingUp;
      return score ** skill.focus;
    });
    let draw = Math.random() * appeal.reduce((a, b) => a + b, 0);
    return rivals.find((_, i) => (draw -= appeal[i]) <= 0) ?? rivals[0];
  };

  const setRival = (next: UnitTeam | null) => {
    rival = next;
    if (next) plans.set(team, next);
    else plans.delete(team);
  };

  const endAttack = () => {
    wave = new Set();
    if (rival) lastRival = rival;
    setRival(null);
    nextAttackAt = clock + skill.regroupTime;
  };

  const manageAttack = (foes: GameUnit[]) => {
    const group = [...wave].filter((u) => u.alive);
    wave = new Set(group);
    const soldiers = group.filter(isSoldier);
    if (soldiers.length === 0) {
      sendTo(group, rally, 4, true);
      return endAttack();
    }

    const center = centerOf(soldiers);
    if (!rival || !getRivals().includes(rival)) {
      // Beaten, by this team or somebody else. On to the next one if there is enough left to do it with
      if (soldiers.length < Math.max(3, launchSize * 0.6)) {
        sendTo(group, rally, 4);
        return endAttack();
      }
      lastRival = rival;
      setRival(null);
      setRival(chooseRival(soldiers));
    }
    const target = attackTarget(center);
    if (!target) return endAttack();

    // Outmatched: save what is left for the next wave
    const defenders = foes.filter((f) => isSoldier(f) && dist(f.pos, center) < 30);
    if (soldiers.length <= launchSize * 0.6 && strength(group) < strength(defenders) * 0.5) {
      sendTo(group, rally, 4, true);
      return endAttack();
    }

    const enemyPriests = foes.filter((f) => f.unitType === 'priest');
    for (const u of soldiers) {
      // Soldiers in the face come before walls
      if (u.task === 'attack_building') {
        const foe = nearest(u.pos, defenders, (f) => f.pos, 10);
        if (foe && nav.isReachable(u.pos.x, u.pos.z, foe.pos.x, foe.pos.z)) units.orderAttackUnit(u, foe);
      }
      // Archers pick off priests first, but don't run past the front line for it
      if (u.unitType === 'archer' && u.task === 'attack_unit' && u.targetEnemyUnit?.unitType !== 'priest') {
        const priest = nearest(u.pos, enemyPriests, (f) => f.pos, u.attackRange);
        if (priest) units.orderAttackUnit(u, priest);
      }
    }
    // Whoever has nothing left to fight moves on together
    sendTo(soldiers.filter(units.isStandingIdle), target, target.radius + 4);
    // Catapults follow at their own pace and stop as soon as something is within range
    sendTo(group.filter((u) => isCatapult(u) && units.isStandingIdle(u)), target, target.radius + 8);
    escort(group.filter((u) => u.unitType === 'priest'), soldiers, target);
  };

  const manageArmy = (army: GameUnit[], own: GameUnit[]) => {
    const foes = units.getFoes(team);
    const threats = findThreats(foes, own);
    const threat = nearest(keep, threats, (f) => f.pos);
    if (threat && (isSoldier(threat) || isCatapult(threat))) grudge = threat.team;

    // An attack is not worth losing the base for, unless it has already arrived
    if (threat && wave.size > 0 && skill.defendsHome) {
      const away = [...wave].filter((u) => u.alive && isSoldier(u));
      const atHome = own.filter((u) => isSoldier(u) && !wave.has(u) && dist(u.pos, keep) < 45);
      const arrived = away.length > 0 && foeBuildings().some((b) => dist(b, centerOf(away)) < BASE_THREAT_RANGE);
      const raiders = threats.filter(isSoldier);
      if (!arrived && raiders.length >= RAID_SIZE && strength(raiders) > strength(atHome)) {
        sendTo([...wave].filter((u) => u.alive), threat.pos, 3);
        endAttack();
      }
    }
    if (wave.size > 0) manageAttack(foes);

    const reserve = army.filter((u) => !wave.has(u));
    if (reserve.length === 0) return;
    const soldiers = reserve.filter(isSoldier);
    const priests = reserve.filter((u) => u.unitType === 'priest');
    const catapults = reserve.filter(isCatapult);

    if (threat) {
      if (soldiers.length > 0) escort(priests, soldiers, threat.pos);
      for (const u of soldiers) {
        const busy = u.task === 'attack_unit' && u.targetEnemyUnit?.alive;
        if (!busy && nav.isReachable(u.pos.x, u.pos.z, threat.pos.x, threat.pos.z)) units.orderAttackUnit(u, threat);
      }
      return;
    }

    if (wave.size > 0) return sendReserveHome(reserve);
    const due = clock >= nextAttackAt;
    if (due && soldiers.length > 0 && (!rival || !getRivals().includes(rival))) setRival(chooseRival(soldiers));

    // Don't drag out a won game by gathering a full wave against somebody who can't fight back
    const undefended = wavesLaunched > 0 && !foes.some((f) => f.team === rival && isSoldier(f));
    const maxSize = undefended ? Math.min(FINISHING_WAVE_SIZE, skill.maxWaveSize) : skill.maxWaveSize;
    const wantedSize = Math.min(maxSize, skill.firstWaveSize + wavesLaunched * skill.waveGrowth);
    // A stalled economy must not mean eternal peace: attack with less if it takes too long
    const patience = Math.max(0, clock - nextAttackAt - 60) / 30;
    const ready = due && soldiers.length >= Math.max(3, wantedSize - patience);
    if (ready) {
      const target = attackTarget(rally);
      if (!target) return;
      const attackers = skill.attacksWithAll ? soldiers : soldiers.slice(0, wantedSize);
      wave = new Set([...attackers, ...priests, ...catapults]);
      launchSize = attackers.length;
      wavesLaunched++;
      sendTo(attackers, target, target.radius + 4);
      sendTo(catapults, target, target.radius + 8);
      escort(priests, attackers, target);
      return;
    }
    sendReserveHome(reserve);
  };

  const sendReserveHome = (reserve: GameUnit[]) =>
    sendTo(
      reserve.filter((u) => units.isStandingIdle(u) && dist(u.pos, rally) > 12),
      rally,
      4
    );

  return {
    addResource(kind, amount) {
      resources[kind] += Math.round(amount * skill.income);
    },
    addFoodCapacity(amount) {
      foodCapacity += amount;
    },
    update(dt) {
      clock += dt;
      training.update(dt);
      thinkTimer -= dt;
      if (thinkTimer > 0) return;
      thinkTimer = skill.thinkInterval;

      const own = units.getTeamUnits(team);
      const workers = own.filter((u) => u.unitType === 'worker');
      const army = own.filter((u) => u.unitType !== 'worker' && !u.garrison);
      const wanted = nextBuilding(workers, army.filter(isSoldier));
      manageBuildings(workers, wanted);
      const tower = wanted ? null : nextTowerUpgrade(army.filter(isSoldier));
      manageTowers(tower);
      manageRepairs(workers, army);
      manageWorkers(workers, wanted, tower);
      manageTraining(workers, army, wanted);
      manageArmy(army, own);
    },
    getStatus() {
      return {
        phase: wave.size > 0 ? 'attack' : 'gather',
        resources: { ...resources },
        foodCapacity,
        wavesLaunched,
        waveSize: wave.size,
        target: rival,
      };
    },
  };
}
