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
 * Computer opponent for the red team. It pays the same prices, has the same food limit and training
 * times and gathers with the same workers as the player. What it knows without scouting is where the player's buildings are, and when
 * the player has no soldiers left.
 */
export interface AiPlayer {
  addResource: (kind: ResourceKind, amount: number) => void;
  addFoodCapacity: (amount: number) => void;
  update: (dt: number) => void;
  getStatus: () => AiStatus;
}

export interface AiStatus {
  phase: 'gather' | 'attack';
  resources: Record<ResourceKind, number>;
  foodCapacity: number;
  wavesLaunched: number;
  waveSize: number;
}

const THINK_INTERVAL = 0.75;
const FIRST_ATTACK_TIME = 210;
const REGROUP_TIME = 45; // Pause between a finished attack and the next one
const FIRST_WAVE_SIZE = 5;
const WAVE_GROWTH = 2;
const MAX_WAVE_SIZE = 16;
const FINISHING_WAVE_SIZE = 8; // Enough to get past towers when the player has no soldiers left
const EARLY_WORKERS = 8; // Before the barracks stands
const MAX_WORKERS = 12;
const MAX_FOOD = 48;
const MAX_TOWERS = 2;
const MAX_PRIESTS = 2;
const SOLDIERS_PER_PRIEST = 4;
const EXPAND_GOLD = 260; // Income is outgrowing the training buildings: build one more
const MAX_TRAINING_BUILDINGS = 2; // Of each kind
const BASE_THREAT_RANGE = 26;

type Point = { x: number; z: number };

const isSoldier = (u: GameUnit) => u.unitType !== 'worker' && u.unitType !== 'priest';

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
  startFoodCapacity: number
): AiPlayer {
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
  let nextAttackAt = FIRST_ATTACK_TIME;
  let wavesLaunched = 0;
  let wave = new Set<GameUnit>();
  let launchSize = 0;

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
      .filter((u) => !u.targetSite)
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
    if (foodCapacity < MAX_FOOD && foodUsed() + 3 > foodCapacity) return 'farm';
    if (hasBarracks && soldiers.length >= 2 && liveSites('archeryrange').length === 0) return 'archeryrange';
    if (hasBarracks && resources.gold > EXPAND_GOLD) {
      const fewest = (['barracks', 'archeryrange'] as const).reduce((a, b) =>
        liveSites(b).length < liveSites(a).length ? b : a
      );
      if (liveSites(fewest).length < MAX_TRAINING_BUILDINGS) return fewest;
    }
    if (hasCompleted('archeryrange') && soldiers.length >= SOLDIERS_PER_PRIEST && liveSites('church').length === 0) return 'church';
    if (hasBarracks && soldiers.length >= 4 && liveSites('tower').length < MAX_TOWERS) return 'tower';
    return null;
  };

  const manageBuildings = (workers: GameUnit[], wanted: BuildingKind | null) => {
    const unfinished = liveSites().filter((s) => !s.completed);
    for (const site of unfinished) {
      if (!workers.some((u) => u.targetSite === site)) sendBuilder(workers, site);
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
  const manageWorkers = (workers: GameUnit[], wanted: BuildingKind | null) => {
    const gatherers = workers.filter((u) => !u.targetSite);
    const stoneGoal = wanted ? Math.max(40, BUILDING_BLUEPRINTS[wanted].stoneCost) : 40;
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

  const manageTraining = (workers: GameUnit[], army: GameUnit[], wanted: BuildingKind | null) => {
    // One order at a time per building, so that no gold is tied up in a queue
    const idle = training.getQueues().filter((q) => q.count === 0);
    const hasBarracks = hasCompleted('barracks');
    // A bigger workforce first, then workers and soldiers side by side
    const workerGoal = !hasBarracks ? EARLY_WORKERS : Math.min(MAX_WORKERS, EARLY_WORKERS + Math.floor(army.length / 2));
    const keepQueue = idle.find((q) => q.unitType === 'worker');
    if (keepQueue && workers.length < workerGoal) training.enqueue(keepQueue.building);

    // Never spend the wood that an essential building is waiting for
    const reserved = wanted && wanted !== 'tower' && wanted !== 'church' ? BUILDING_BLUEPRINTS[wanted].woodCost : 0;
    const count = (type: UnitType) =>
      army.filter((u) => u.unitType === type).length +
      training.getQueues().reduce((n, q) => n + (q.unitType === type ? q.count : 0), 0);
    const priestQueue = idle.find((q) => q.unitType === 'priest');
    const priestGoal = Math.min(MAX_PRIESTS, Math.floor((count('knight') + count('archer')) / SOLDIERS_PER_PRIEST));
    if (priestQueue && count('priest') < priestGoal) training.enqueue(priestQueue.building);
    const soldiers = idle
      .filter((q) => q.unitType === 'knight' || q.unitType === 'archer')
      .sort((a, b) => count(a.unitType) - count(b.unitType));
    for (const { unitType, building } of soldiers) {
      const other: UnitType = unitType === 'knight' ? 'archer' : 'knight';
      const canMakeOther = hasCompleted(other === 'knight' ? 'barracks' : 'archeryrange');
      if (canMakeOther && count(unitType) > count(other) + 1) continue; // Keep the army mixed
      if (resources.wood - UNIT_COSTS[unitType].wood >= reserved) training.enqueue(building);
    }
  };

  // ---------------------------------------------------------------- Army
  const strength = (list: GameUnit[]) =>
    list.reduce((sum, u) => sum + Math.sqrt(u.hp * (u.attackDamage / u.attackInterval)), 0);

  const centerOf = (list: GameUnit[]): Point => ({
    x: list.reduce((s, u) => s + u.pos.x, 0) / list.length,
    z: list.reduce((s, u) => s + u.pos.z, 0) / list.length,
  });

  /** Attack-move in a loose ring, so that the group doesn't fight over one spot. */
  const sendTo = (group: GameUnit[], goal: Point, spread: number) => {
    group.forEach((u, i) => {
      const ang = (i / group.length) * Math.PI * 2;
      const x = goal.x + Math.cos(ang) * spread;
      const z = goal.z + Math.sin(ang) * spread;
      const spot = nav.resolveReachable(u.pos.x, u.pos.z, x, z);
      if (spot) units.orderMove(u, spot.x, spot.z);
    });
  };

  /** Priests keep to the soldiers they belong to, on the side away from `front`. */
  const escort = (priests: GameUnit[], soldiers: GameUnit[], front: Point) => {
    const center = centerOf(soldiers);
    const d = dist(center, front) || 1;
    const behind = { x: center.x + ((center.x - front.x) / d) * 5, z: center.z + ((center.z - front.z) / d) * 5 };
    sendTo(priests.filter((u) => units.isStandingIdle(u) && dist(u.pos, center) > 9), behind, 1.5);
  };

  const findThreat = (foes: GameUnit[], own: GameUnit[]): GameUnit | null => {
    const ownBuildings = buildings.buildings.filter((b) => b.team === team && !b.destroyed);
    const threats = foes.filter(
      (f) =>
        ownBuildings.some((b) => dist(b, f.pos) < BASE_THREAT_RANGE) ||
        own.some((u) => u.unitType === 'worker' && dist(u.pos, f.pos) < 12)
    );
    const soldiers = threats.filter(isSoldier);
    return nearest(keep, soldiers.length > 0 ? soldiers : threats, (f) => f.pos);
  };

  const attackTarget = (from: Point): EnemyBuilding | null => nearest(from, foeBuildings(), (b) => b);

  const endAttack = () => {
    wave = new Set();
    nextAttackAt = clock + REGROUP_TIME;
  };

  const manageAttack = (foes: GameUnit[]) => {
    const group = [...wave].filter((u) => u.alive);
    wave = new Set(group);
    const soldiers = group.filter(isSoldier);
    if (soldiers.length === 0) {
      sendTo(group, rally, 4);
      return endAttack();
    }

    const center = centerOf(soldiers);
    const target = attackTarget(center);
    if (!target) return endAttack();

    // Outmatched: save what is left for the next wave
    const defenders = foes.filter((f) => isSoldier(f) && dist(f.pos, center) < 30);
    if (soldiers.length <= launchSize * 0.6 && strength(group) < strength(defenders) * 0.5) {
      sendTo(group, rally, 4);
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
    escort(group.filter((u) => u.unitType === 'priest'), soldiers, target);
  };

  const manageArmy = (army: GameUnit[], own: GameUnit[]) => {
    const foes = units.getFoes(team);
    if (wave.size > 0) manageAttack(foes);

    const reserve = army.filter((u) => !wave.has(u));
    if (reserve.length === 0) return;
    const soldiers = reserve.filter(isSoldier);
    const priests = reserve.filter((u) => u.unitType === 'priest');

    const threat = findThreat(foes, own);
    if (threat) {
      if (soldiers.length > 0) escort(priests, soldiers, threat.pos);
      for (const u of soldiers) {
        const busy = u.task === 'attack_unit' && u.targetEnemyUnit?.alive;
        if (!busy && nav.isReachable(u.pos.x, u.pos.z, threat.pos.x, threat.pos.z)) units.orderAttackUnit(u, threat);
      }
      return;
    }

    // Don't drag out a won game by gathering a full wave against somebody who can't fight back
    const undefended = wavesLaunched > 0 && !foes.some(isSoldier);
    const maxSize = undefended ? FINISHING_WAVE_SIZE : MAX_WAVE_SIZE;
    const wantedSize = Math.min(maxSize, FIRST_WAVE_SIZE + wavesLaunched * WAVE_GROWTH);
    // A stalled economy must not mean eternal peace: attack with less if it takes too long
    const patience = Math.max(0, clock - nextAttackAt - 60) / 30;
    const ready = clock >= nextAttackAt && soldiers.length >= Math.max(3, wantedSize - patience);
    if (wave.size === 0 && ready) {
      const target = attackTarget(rally);
      if (!target) return;
      wave = new Set(reserve);
      launchSize = soldiers.length;
      wavesLaunched++;
      sendTo(soldiers, target, target.radius + 4);
      escort(priests, soldiers, target);
      return;
    }

    sendTo(
      reserve.filter((u) => units.isStandingIdle(u) && dist(u.pos, rally) > 12),
      rally,
      4
    );
  };

  return {
    addResource(kind, amount) {
      resources[kind] += amount;
    },
    addFoodCapacity(amount) {
      foodCapacity += amount;
    },
    update(dt) {
      clock += dt;
      training.update(dt);
      thinkTimer -= dt;
      if (thinkTimer > 0) return;
      thinkTimer = THINK_INTERVAL;

      const own = units.getTeamUnits(team);
      const workers = own.filter((u) => u.unitType === 'worker');
      const army = own.filter((u) => u.unitType !== 'worker' && !u.garrison);
      const wanted = nextBuilding(workers, army.filter(isSoldier));
      manageBuildings(workers, wanted);
      manageWorkers(workers, wanted);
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
      };
    },
  };
}
