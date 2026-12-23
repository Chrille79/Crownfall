import type { EnemyBuilding, EnemyBuildingsManager } from './enemyBuildings';
import { CATAPULT_TOWER_LEVEL, MAX_TRAINING_QUEUE } from './gameRules';
import { type ResourceKind, UNIT_COSTS, type UnitSystem, type UnitTeam, type UnitType } from './units/types';

/** What a building is training. */
export interface TrainingQueue {
  building: EnemyBuilding;
  items: UnitType[]; // The first one is in training
  progress: number; // 0..1 for the first one
  started: boolean; // The first one has its food reserved and is making progress
}

/** The training queues of one team. The player and the AI go by the same rules. */
export interface TrainingSystem {
  /** All buildings that can train right now, with their queues. */
  getQueues: () => TrainingQueue[];
  /** False for what the team has yet to earn. */
  isUnlocked: (unitType: UnitType) => boolean;
  /** Adds one unit to the building's queue and pays for it. False if it can't be done. */
  enqueue: (building: EnemyBuilding, unitType: UnitType) => boolean;
  /** Removes the unit at `index` (0 is the one in training) and pays it back. */
  cancel: (building: EnemyBuilding, index: number) => void;
  /** Food taken by units in training. */
  getReservedFood: () => number;
  update: (dt: number) => void;
}

interface TrainingDeps {
  team: UnitTeam;
  buildings: EnemyBuildingsManager;
  units: UnitSystem;
  resources: Record<ResourceKind, number>; // Paid from and refunded to
  getFoodCapacity: () => number;
  onChanged?: () => void;
  onTrained?: (unitType: UnitType, building: EnemyBuilding) => void;
}

export function createTrainingSystem(deps: TrainingDeps): TrainingSystem {
  const { team, buildings, units, resources } = deps;
  const queues = new Map<EnemyBuilding, TrainingQueue>();

  const queueOf = (building: EnemyBuilding): TrainingQueue | null => {
    if (building.team !== team || building.destroyed || building.trains.length === 0) return null;
    let queue = queues.get(building);
    if (!queue) {
      queue = { building, items: [], progress: 0, started: false };
      queues.set(building, queue);
    }
    return queue;
  };

  const refund = (unitType: UnitType) => {
    resources.gold += UNIT_COSTS[unitType].gold;
    resources.wood += UNIT_COSTS[unitType].wood;
  };

  const isUnlocked = (unitType: UnitType) =>
    unitType !== 'catapult' ||
    buildings.buildings.some((b) => b.team === team && b.isTower && !b.destroyed && b.towerLevel >= CATAPULT_TOWER_LEVEL);

  const getReservedFood = () => {
    let food = 0;
    for (const q of queues.values()) if (q.started) food += UNIT_COSTS[q.items[0]].food;
    return food;
  };

  return {
    isUnlocked,
    getReservedFood,
    getQueues() {
      return buildings.buildings.flatMap((b) => queueOf(b) ?? []);
    },
    enqueue(building, unitType) {
      const queue = queueOf(building);
      if (!queue || queue.items.length >= MAX_TRAINING_QUEUE) return false;
      if (!building.trains.includes(unitType) || !isUnlocked(unitType)) return false;
      const cost = UNIT_COSTS[unitType];
      if (resources.gold < cost.gold || resources.wood < cost.wood) return false;
      resources.gold -= cost.gold;
      resources.wood -= cost.wood;
      queue.items.push(unitType);
      deps.onChanged?.();
      return true;
    },
    cancel(building, index) {
      const queue = queues.get(building);
      if (!queue || index < 0 || index >= queue.items.length) return;
      const [cancelled] = queue.items.splice(index, 1);
      if (index === 0) {
        queue.progress = 0;
        queue.started = false;
      }
      refund(cancelled);
      deps.onChanged?.();
    },
    update(dt) {
      let changed = false;
      for (const queue of queues.values()) {
        if (queue.building.destroyed) {
          queue.items.forEach(refund);
          queues.delete(queue.building);
          changed = true;
          continue;
        }
        if (queue.items.length === 0) continue;
        const cost = UNIT_COSTS[queue.items[0]];
        if (!queue.started) {
          if (units.getFoodUsed(team) + getReservedFood() + cost.food > deps.getFoodCapacity()) continue;
          queue.started = true;
          changed = true;
        }
        queue.progress += dt / cost.trainSeconds;
        if (queue.progress < 1) continue;
        const unitType = queue.items.shift()!;
        queue.progress = 0;
        queue.started = false;
        units.spawnUnit(unitType, queue.building);
        deps.onTrained?.(unitType, queue.building);
        changed = true;
      }
      if (changed) deps.onChanged?.();
    },
  };
}
