import { WATER_Y } from '../mapData';
import { FOREST_BLOCK_TREE_COUNT } from '../worldMap';
import type { GameUnit } from './types';
import type { UnitFactory } from './unitFactory';
import type { UnitWorld } from './world';

export type UnitMovement = ReturnType<typeof createUnitMovement>;

/** Paths, walking and picking a free spot to stand on. */
export function createUnitMovement(world: UnitWorld, { switchUnitAnim, syncCarriedVisuals }: UnitFactory) {
  const { allSites, getUnitRadius, map, nav, staticColliders, treeManager, units } = world;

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

  const clearUnitTargets = (u: GameUnit) => {
    treeManager.releaseClaim(u.id);
    u.targetTree = null;
    u.targetStone = null;
    u.targetMine = null;
    u.targetSite = null;
    u.targetEnemyUnit = null;
    u.targetEnemyBuilding = null;
    u.targetPatient = null;
    u.targetRepair = null;
    u.healOrdered = false;
    u.pendingLog = null;
    u.chasedUnit = null;
  };

  const orderMove = (u: GameUnit, x: number, z: number) => {
    clearUnitTargets(u);
    u.attackMoveGoal = null;
    u.task = 'walk';
    u.guardPos = { x, z };
    syncCarriedVisuals(u);
    assignUnitPath(u, x, z);
    switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
  };

  const orderAttackMove = (u: GameUnit, x: number, z: number) => {
    clearUnitTargets(u);
    u.attackMoveGoal = { x, z };
    u.task = 'walk';
    u.guardPos = { x, z };
    syncCarriedVisuals(u);
    assignUnitPath(u, x, z);
    switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
  };

  const faceToward = (u: GameUnit, tx: number, tz: number, dt: number) => {
    const targetYaw = Math.atan2(tx - u.pos.x, tz - u.pos.z);
    const diff = ((targetYaw - u.yaw + Math.PI) % (Math.PI * 2)) - Math.PI;
    const shortest = diff < -Math.PI ? diff + Math.PI * 2 : diff;
    u.yaw += shortest * Math.min(1, dt * (u.unitType === 'catapult' ? 4 : 12));
  };

  const moveUnitStep = (u: GameUnit, tx: number, tz: number, spd: number, dt: number) => {
    const dx = tx - u.pos.x;
    const dz = tz - u.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return;
    const effSpd = spd * nav.getSpeedMultiplierAt(u.pos.x, u.pos.z);
    const step = Math.min(dist, effSpd * dt);
    const nx = u.pos.x + (dx / dist) * step;
    const nz = u.pos.z + (dz / dist) * step;
    const currentlyDry = nav.isDryGround(u.pos.x, u.pos.z);
    const currentlyDense = nav.getTreeCountAt(u.pos.x, u.pos.z) >= FOREST_BLOCK_TREE_COUNT;
    const canEnter = (x: number, z: number) =>
      (!currentlyDry || nav.isDryGround(x, z)) &&
      (currentlyDense || nav.getTreeCountAt(x, z) < FOREST_BLOCK_TREE_COUNT);
    if (canEnter(nx, nz)) {
      u.pos.x = nx;
      u.pos.z = nz;
    } else if (canEnter(nx, u.pos.z)) {
      u.pos.x = nx;
    } else if (canEnter(u.pos.x, nz)) {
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

  const isStandingIdle = (u: GameUnit) =>
    u.task === 'idle' &&
    u.pathQueue.length === 0 &&
    Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) < 1.0;

  return {
    assignUnitPath,
    stopMoving,
    findStandPoint,
    clearUnitTargets,
    orderMove,
    orderAttackMove,
    faceToward,
    moveUnitStep,
    followPath,
    isStandingIdle,
  };
}
