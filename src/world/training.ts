import type { EnemyBuilding, EnemyBuildingsManager } from './enemyBuildings';
import { MAX_TRAINING_QUEUE } from './gameRules';
import { type ResourceKind, UNIT_COSTS, type UnitSystem, type UnitTeam, type UnitType } from './units/types';

/** What a building is training. Every building trains one kind of unit, so the queue is just a number. */
export interface TrainingQueue {
  building: EnemyBuilding;
  unitType: UnitType;
  count: number; // Including the one in training
  progress: number; // 0..1 for the first one
  started: boolean; // The first one has its food reserved and is making progress
}

/** The training queues of one team. The player and the AI go by the same rules. */
export interface TrainingSystem {
  /** All buildings that can train right now, with their queues. */
  getQueues: () => TrainingQueue[];
  /** Adds one unit to the building's queue and pays for it. False if it's full or too expensive. */
  enqueue: (building: EnemyBuilding) => boolean;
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
  onTrained?: (queue: TrainingQueue) => void;
}

export function createTrainingSystem(deps: TrainingDeps): TrainingSystem {
  const { team, buildings, units, resources } = deps;
  const queues = new Map<EnemyBuilding, TrainingQueue>();

  const queueOf = (building: EnemyBuilding): TrainingQueue | null => {
    if (building.team !== team || building.destroyed || !building.trains) return null;
    let queue = queues.get(building);
    if (!queue) {
      queue = { building, unitType: building.trains, count: 0, progress: 0, started: false };
      queues.set(building, queue);
    }
    return queue;
  };

  const refund = (unitType: UnitType, count: number) => {
    resources.gold += UNIT_COSTS[unitType].gold * count;
    resources.wood += UNIT_COSTS[unitType].wood * count;
  };

  const getReservedFood = () => {
    let food = 0;
    for (const q of queues.values()) if (q.started) food += UNIT_COSTS[q.unitType].food;
    return food;
  };

  return {
    getReservedFood,
    getQueues() {
      return buildings.buildings.flatMap((b) => queueOf(b) ?? []);
    },
    enqueue(building) {
      const queue = queueOf(building);
      if (!queue || queue.count >= MAX_TRAINING_QUEUE) return false;
      const cost = UNIT_COSTS[queue.unitType];
      if (resources.gold < cost.gold || resources.wood < cost.wood) return false;
      resources.gold -= cost.gold;
      resources.wood -= cost.wood;
      queue.count++;
      deps.onChanged?.();
      return true;
    },
    cancel(building, index) {
      const queue = queues.get(building);
      if (!queue || index < 0 || index >= queue.count) return;
      queue.count--;
      if (index === 0) {
        queue.progress = 0;
        queue.started = false;
      }
      refund(queue.unitType, 1);
      deps.onChanged?.();
    },
    update(dt) {
      let changed = false;
      for (const queue of queues.values()) {
        if (queue.building.destroyed) {
          refund(queue.unitType, queue.count);
          queues.delete(queue.building);
          changed = true;
          continue;
        }
        if (queue.count === 0) continue;
        const cost = UNIT_COSTS[queue.unitType];
        if (!queue.started) {
          if (units.getFoodUsed(team) + getReservedFood() + cost.food > deps.getFoodCapacity()) continue;
          queue.started = true;
          changed = true;
        }
        queue.progress += dt / cost.trainSeconds;
        if (queue.progress < 1) continue;
        queue.count--;
        queue.progress = 0;
        queue.started = false;
        units.spawnUnit(queue.unitType, queue.building);
        deps.onTrained?.(queue);
        changed = true;
      }
      if (changed) deps.onChanged?.();
    },
  };
}
