import * as THREE from 'three';
import { soundManager } from '../../audio/soundManager';
import type { EnemyBuilding } from '../enemyBuildings';
import type { UnitEffects } from './effects';
import type { UnitMovement } from './movement';
import type { UnitSelection } from './selection';
import type { GameUnit, UnitTeam } from './types';
import type { UnitFactory } from './unitFactory';
import { SOLDIER_SPEED, WALK_SPEED, type UnitWorld } from './world';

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

export type UnitCombat = ReturnType<typeof createUnitCombat>;

/** Targeting, melee, arrows, guard towers and damage. */
export function createUnitCombat(
  world: UnitWorld,
  { enhanceHierarchy, switchUnitAnim, syncCarriedVisuals }: UnitFactory,
  { spawnImpactChips }: UnitEffects,
  { refreshSelectionRings }: UnitSelection,
  { assignUnitPath, clearUnitTargets, faceToward, findStandPoint, followPath, stopMoving }: UnitMovement
) {
  const { assets, enemyBuildings, getUnitRadius, group, nav, treeManager, units } = world;
  const { onAttacked, onBuildingDestroyed, onUnitKilled } = world;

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

  // Fight is over: soldiers resume their move order / guard post, everyone else stays put
  const endCombat = (u: GameUnit) => {
    clearUnitTargets(u);
    u.task = 'idle';
    if (u.guardPos && u.unitType !== 'worker') assignUnitPath(u, u.guardPos.x, u.guardPos.z);
    else stopMoving(u);
    switchUnitAnim(u, 'idle');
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

  /** Idle soldiers pick a fight with whatever hostile comes close. */
  const lookForFight = (u: GameUnit) => {
    const aggroRange = u.team === 'red' ? 16.5 : 15.0;
    const nearEnemy = findFoeToEngage(u, aggroRange);
    if (nearEnemy) {
      assignUnitAttackUnit(u, nearEnemy);
    } else {
      const nearBldg = findNearestAttackableBuilding(u, 14.5);
      if (nearBldg) assignUnitAttackBuilding(u, nearBldg);
    }
  };

  const fightUnit = (u: GameUnit, dt: number) => {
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
                new THREE.Vector3(u.pos.x, u.pos.y + 1.8 * world.scaleMultiplier * 0.75, u.pos.z),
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
  };

  const fightBuilding = (u: GameUnit, dt: number) => {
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
  };

  const updateTowers = () => {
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
  };

  const updateArrows = (dt: number) => {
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
  };

  return {
    assignUnitAttackUnit,
    assignUnitAttackBuilding,
    findNearestEnemyUnit,
    findFoeToEngage,
    lookForFight,
    fightUnit,
    fightBuilding,
    updateTowers,
    updateArrows,
  };
}
