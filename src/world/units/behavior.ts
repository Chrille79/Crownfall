import { WATER_Y } from '../mapData';
import { FOREST_BLOCK_TREE_COUNT } from '../worldMap';
import type { UnitCombat } from './combat';
import type { UnitGathering } from './gathering';
import type { UnitHealing } from './healing';
import type { UnitMovement } from './movement';
import type { GameUnit } from './types';
import type { UnitFactory } from './unitFactory';
import { CARRY_SPEED, marchSpeed, type UnitWorld } from './world';

/** Decides what a living unit does this frame, based on its task. Returns the per-unit update. */
export function createUnitBehavior(
  world: UnitWorld,
  { switchUnitAnim }: UnitFactory,
  { isStandingIdle, moveUnitStep, stopMoving }: UnitMovement,
  {
    assignUnitAttackBuilding,
    assignUnitAttackUnit,
    fightBuilding,
    fightUnit,
    findFoeToEngage,
    findNearestAttackableBuilding,
    lookForFight,
    lookForSiegeTarget,
  }: UnitCombat,
  { lookForRepair, pickUpLog, repair, repickStandPoint, work }: UnitGathering,
  { heal, holdBehindFight, lookForPatient }: UnitHealing
) {
  const { getUnitRadius, map, nav } = world;

  /** Walks towards the current destination. Returns false once the unit has arrived. */
  const travel = (u: GameUnit, dt: number): boolean => {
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
        const denseEdgeBonus = nav.getTreeCountAt(u.targetTree.x, u.targetTree.z) >= FOREST_BLOCK_TREE_COUNT ? 0.55 : 0;
        withinWorkReach =
          Math.hypot(u.targetTree.x - u.pos.x, u.targetTree.z - u.pos.z) <= 0.72 + unitRadNow + 0.85 + denseEdgeBonus;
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
        u.attackMoveGoal = null;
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
        repickStandPoint(u);
      } else {
        switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
        moveUnitStep(u, u.moveTarget.x, u.moveTarget.z, u.carryingKind ? CARRY_SPEED : marchSpeed(u), dt);

        // Attack-Move aggressively engages all enemies & buildings along the route; normal walk only reacts at close bump range!
        if (u.task === 'walk' && u.unitType === 'catapult') {
          if (u.attackMoveGoal) lookForSiegeTarget(u);
        } else if (u.task === 'walk' && u.unitType !== 'priest') {
          if (u.attackMoveGoal) {
            const foe = findFoeToEngage(u, 17.5);
            if (foe) {
              assignUnitAttackUnit(u, foe);
            } else if (u.unitType !== 'worker') {
              const bldg = findNearestAttackableBuilding(u, 15.5);
              if (bldg) assignUnitAttackBuilding(u, bldg);
            }
          } else if (u.unitType !== 'worker') {
            const bumpEnemy = findFoeToEngage(u, 5.5);
            if (bumpEnemy) assignUnitAttackUnit(u, bumpEnemy);
          }
        }
      }
      return true;
    }
    if (u.pathQueue.length > 0) {
      const nextPt = u.pathQueue.shift()!;
      u.stuckTimer = 0;
      u.lastProgressDist = Infinity;
      u.moveTarget.set(
        nextPt.x,
        Math.max(WATER_Y + 0.1, map.getTerrainHeight(nextPt.x, nextPt.z)),
        nextPt.z
      );
      return true;
    }
    if (u.task === 'walk') u.attackMoveGoal = null;
    return false;
  };

  return (u: GameUnit, dt: number) => {
    if (u.attackCooldown > 0) u.attackCooldown = Math.max(0, u.attackCooldown - dt);

    if (u.unitType === 'priest') {
      if (u.task === 'idle') lookForPatient(u);
      if (u.task === 'heal') return heal(u, dt);
      if (u.task === 'walk' && holdBehindFight(u)) return;
    }

    if (u.unitType === 'worker') {
      if (isStandingIdle(u) && (u.repathTimer -= dt) <= 0) {
        u.repathTimer = 0.5;
        lookForRepair(u);
      }
      if (u.task === 'repair') return repair(u, dt);
    }

    // Auto-aggro for idle soldiers & Red defenders!
    if (u.task === 'idle' && u.unitType !== 'worker' && u.unitType !== 'priest') lookForFight(u);

    if (u.task === 'attack_unit') fightUnit(u, dt);
    else if (u.task === 'attack_building') fightBuilding(u, dt);
    else if (u.task === 'picking_up') pickUpLog(u, dt);
    else if (!travel(u, dt)) work(u, dt);
  };
}
