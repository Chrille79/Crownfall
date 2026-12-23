import * as THREE from 'three';
import { soundManager } from '../../audio/soundManager';
import type { EnemyBuilding } from '../enemyBuildings';
import { TOWER_LEVELS } from '../gameRules';
import { PLAYER_TEAM } from '../teams';
import {
  CATAPULT_BUILDING_DAMAGE,
  CATAPULT_MIN_RANGE,
  CATAPULT_RELEASE_TIME,
  CATAPULT_SCALE,
  CATAPULT_SPLASH_RADIUS,
  CATAPULT_STONE,
} from './catapult';
import type { UnitEffects } from './effects';
import type { UnitMovement } from './movement';
import type { UnitSelection } from './selection';
import type { GameUnit, UnitTeam } from './types';
import type { UnitFactory } from './unitFactory';
import { BASE_UNIT_SCALE, marchSpeed, type UnitWorld } from './world';

interface ArrowProjectile {
  mesh: THREE.Object3D;
  trailMeshes: THREE.Mesh[];
  start: THREE.Vector3;
  end: THREE.Vector3;
  elapsed: number;
  duration: number;
  arcHeight: number;
  damage: number;
  attackerTeam: UnitTeam;
  targetUnit: GameUnit | null;
  targetBuilding: EnemyBuilding | null;
  isStone: boolean; // From a catapult: lands where it was aimed and hits everybody there
}

export type UnitCombat = ReturnType<typeof createUnitCombat>;

/** Targeting, melee, arrows, guard towers and damage. */
export function createUnitCombat(
  world: UnitWorld,
  { enhanceHierarchy, switchUnitAnim, syncCarriedVisuals }: UnitFactory,
  { spawnImpactChips, spawnHitFlash, spawnSlashArc }: UnitEffects,
  { refreshSelectionRings }: UnitSelection,
  { assignUnitPath, clearUnitTargets, faceToward, findStandPoint, followPath, stopMoving }: UnitMovement
) {
  const { assets, bank, enemyBuildings, getUnitRadius, group, nav, treeManager, units } = world;
  const { onAttacked, onBuildingDestroyed, onUnitKilled } = world;

  // Shared tapered glowing arrow-trail streak geometry & team-tinted additive materials
  const trailGeom = new THREE.CylinderGeometry(0.022, 0.082, 0.72, 5);
  trailGeom.rotateX(Math.PI / 2);
  const trailMatOwn = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#fff2b8'),
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const trailMatFoe = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ff9b42'),
    transparent: true,
    opacity: 0.74,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });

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
    enhanceHierarchy(arrowMesh, undefined, { unitType: 'archer', faction: attackerTeam });
    arrowMesh.scale.setScalar(1.6);
    arrowMesh.position.copy(from);
    group.add(arrowMesh);

    const trailMat = attackerTeam === PLAYER_TEAM ? trailMatOwn : trailMatFoe;
    const trailMeshes: THREE.Mesh[] = [];
    const trailScales = [1.0, 0.72, 0.44];
    for (let k = 0; k < trailScales.length; k++) {
      const seg = new THREE.Mesh(trailGeom, trailMat);
      seg.position.copy(from);
      seg.scale.set(trailScales[k], trailScales[k], trailScales[k] * 1.15);
      seg.renderOrder = 8;
      group.add(seg);
      trailMeshes.push(seg);
    }

    const dist = from.distanceTo(to);
    const duration = Math.max(0.18, Math.min(0.85, dist / 28));
    soundManager.playAt('bowShoot', from.x, from.z);
    arrows.push({
      mesh: arrowMesh,
      trailMeshes,
      start: from.clone(),
      end: to.clone(),
      elapsed: 0,
      duration,
      arcHeight: Math.min(5.2, 0.8 + dist * 0.14),
      damage,
      attackerTeam,
      targetUnit,
      targetBuilding,
      isStone: false,
    });
  };

  const throwStone = (u: GameUnit, to: THREE.Vector3, targetBuilding: EnemyBuilding | null) => {
    const size = world.scaleMultiplier;
    const from = new THREE.Vector3(u.pos.x, u.pos.y + 3 * size, u.pos.z);
    const stone = bank.clone(CATAPULT_STONE);
    stone.scale.setScalar(CATAPULT_SCALE * BASE_UNIT_SCALE * size);
    stone.position.copy(from);
    stone.visible = false;
    group.add(stone);
    soundManager.playAt('catapultFire', from.x, from.z);
    const dist = from.distanceTo(to);
    arrows.push({
      mesh: stone,
      trailMeshes: [],
      start: from,
      end: to,
      elapsed: -CATAPULT_RELEASE_TIME,
      duration: Math.max(0.6, dist / 19),
      arcHeight: 2 + dist * 0.28,
      damage: u.attackDamage,
      attackerTeam: u.team,
      targetUnit: null,
      targetBuilding,
      isStone: true,
    });
  };

  const applyDamageToUnit = (target: GameUnit, damage: number, by: UnitTeam, source: 'melee' | 'arrow' = 'melee') => {
    if (!target.alive) return;
    onAttacked?.(target.team, target.pos.x, target.pos.z);
    target.hp = Math.max(0, target.hp - damage);
    target.hitFlashTimer = 0.15;
    if (target.root.visible) {
      spawnHitFlash(
        target.pos.x,
        target.pos.y + 1.45,
        target.pos.z,
        source === 'arrow' ? '#fff3b8' : '#ffd8a8',
        source === 'arrow' ? 0.95 : 1.15
      );
      spawnImpactChips(target.unitType === 'catapult' ? 'wood' : 'blood', target.pos.x, target.pos.y, target.pos.z, 4, 0.75);
      spawnImpactChips('spark', target.pos.x, target.pos.y + 0.3, target.pos.z, 3, 0.85);
    }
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
      soundManager.playAt(target.unitType === 'catapult' ? 'treeThud' : 'unitDeath', target.pos.x, target.pos.z);

      onUnitKilled?.(target.team, 25, new THREE.Vector3(target.pos.x, target.pos.y + 2.8, target.pos.z), by);
      refreshSelectionRings();
    }
  };

  const applyDamageToBuilding = (b: EnemyBuilding, damage: number, by: UnitTeam, source: 'melee' | 'arrow' = 'melee') => {
    if (b.destroyed) return;
    onAttacked?.(b.team, b.x, b.z);
    const res = enemyBuildings.damageBuilding(b, damage);
    if (!b.hidden) {
      spawnHitFlash(
        b.x + (Math.random() - 0.5) * b.radius * 0.6,
        b.y + 2.2,
        b.z + (Math.random() - 0.5) * b.radius * 0.6,
        res.destroyedNow ? '#ff9d3b' : '#ffe49e',
        res.destroyedNow ? 2.6 : 1.4
      );
    }
    spawnImpactChips(
      res.destroyedNow ? 'fire' : 'stone',
      b.x,
      b.y + 1.5,
      b.z,
      res.destroyedNow ? 18 : 5,
      res.destroyedNow ? 1.85 : 1.0
    );
    if (!res.destroyedNow && !b.hidden) {
      spawnImpactChips('spark', b.x, b.y + 1.8, b.z, 3, 1.1);
    }
    if (res.destroyedNow) {
      soundManager.playAt('buildingDestroyed', b.x, b.z);
      window.setTimeout(() => soundManager.playAt('treeCreak', b.x, b.z, 0.9), 180);
      onBuildingDestroyed?.(b, by);
    } else {
      soundManager.playAt(source === 'arrow' ? 'arrowHit' : 'siegeHit', b.x, b.z);
    }
  };

  const isRanged = (u: GameUnit) => u.unitType === 'archer' || u.unitType === 'catapult';

  const buildingStandPoint = (u: GameUnit, b: EnemyBuilding) =>
    (isRanged(u) ? findStandPoint(u, b.x, b.z, Math.max(8, u.attackRange - 2.0), 12) : null) ??
    findStandPoint(u, b.x, b.z, b.radius + getUnitRadius() + 0.65, 12);

  const buildingAttackRange = (u: GameUnit, b: EnemyBuilding) =>
    isRanged(u) ? u.attackRange : b.radius + getUnitRadius() + 1.55;

  const isInBuildingRange = (u: GameUnit, b: EnemyBuilding) =>
    Math.hypot(b.x - u.pos.x, b.z - u.pos.z) <= buildingAttackRange(u, b);

  const canEngage = (u: GameUnit, foe: GameUnit) =>
    Math.hypot(foe.pos.x - u.pos.x, foe.pos.z - u.pos.z) <= u.attackRange ||
    nav.isReachable(u.pos.x, u.pos.z, foe.pos.x, foe.pos.z);

  // Fight is over: resume Attack-Move march if active, else return to guard post or stay put
  const endCombat = (u: GameUnit) => {
    clearUnitTargets(u);
    if (u.attackMoveGoal) {
      u.task = 'walk';
      assignUnitPath(u, u.attackMoveGoal.x, u.attackMoveGoal.z);
      switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
      return;
    }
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

  /** What a catapult can hit from where it stands: towers first, then other buildings, then units. */
  const lookForSiegeTarget = (u: GameUnit): boolean => {
    const seen = (x: number, z: number, kind: 'explored' | 'visible') =>
      u.team !== PLAYER_TEAM || !world.fowQuery || world.fowQuery(x, z)[kind] > 0.35;
    const findBuilding = (towers: boolean) =>
      enemyBuildings.findNearestAlive(
        u.pos.x,
        u.pos.z,
        u.attackRange,
        (b) => b.team !== u.team && b.isTower === towers && !b.hidden && seen(b.x, b.z, 'explored')
      );
    const building = findBuilding(true) ?? findBuilding(false);
    const foe = building
      ? null
      : findNearestEnemyUnit(
          u.pos.x,
          u.pos.z,
          u.team,
          u.attackRange,
          (f) => Math.hypot(f.pos.x - u.pos.x, f.pos.z - u.pos.z) >= CATAPULT_MIN_RANGE && seen(f.pos.x, f.pos.z, 'visible')
        );
    if (!building && !foe) return false;
    u.guardPos ??= { x: u.pos.x, z: u.pos.z };
    if (building) return assignUnitAttackBuilding(u, building);
    assignUnitAttackUnit(u, foe!);
    return true;
  };

  const aimCatapult = (u: GameUnit, target: THREE.Vector3, building: EnemyBuilding | null, dt: number) => {
    faceToward(u, target.x, target.z, dt);
    if (u.activeAnim === 'run') switchUnitAnim(u, 'idle');
    const off = Math.atan2(target.x - u.pos.x, target.z - u.pos.z) - u.yaw;
    if (u.attackCooldown > 0 || Math.cos(off) < 0.98) return;
    u.attackCooldown = u.attackInterval;
    switchUnitAnim(u, 'bow');
    u.actions.bow.reset().play();
    throwStone(u, target, building);
  };

  const fightUnitWithCatapult = (u: GameUnit, foe: GameUnit | null, dt: number) => {
    const dist = foe?.alive ? Math.hypot(foe.pos.x - u.pos.x, foe.pos.z - u.pos.z) : Infinity;
    if (foe?.alive && dist > u.attackRange && !u.guardPos) return chaseUnit(u, foe, dt); // By order of the player
    if (dist >= CATAPULT_MIN_RANGE && dist <= u.attackRange) return aimCatapult(u, foe!.pos.clone(), null, dt);
    if (lookForSiegeTarget(u)) return;
    if (dist > u.attackRange) endCombat(u);
    else if (u.activeAnim === 'run') switchUnitAnim(u, 'idle'); // Too close: it can only wait for help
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
    if (followPath(u, marchSpeed(u), dt)) return;
    // End of the path but still out of range: the foe has moved, or stands where we can't get at it
    if (canEngage(u, foe)) u.chasedUnit = null;
    else endCombat(u);
  };

  /** Idle soldiers pick a fight with whatever hostile comes close. */
  const lookForFight = (u: GameUnit) => {
    if (u.unitType === 'catapult') {
      lookForSiegeTarget(u);
      return;
    }
    const aggroRange = u.team !== PLAYER_TEAM ? 16.5 : 15.0;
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
      if (u.unitType === 'catapult') return fightUnitWithCatapult(u, foe, dt);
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
              if (u.root.visible) {
                spawnSlashArc(u.pos.x, u.pos.y, u.pos.z, u.yaw, u.team === PLAYER_TEAM ? '#e6f6ff' : '#ffd4a3');
              }
              applyDamageToUnit(foe, u.attackDamage, u.team, 'melee');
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
        if (u.unitType === 'catapult') {
          if (!lookForSiegeTarget(u)) endCombat(u);
          return;
        }
        const nextFoe = findFoeToEngage(u, 16.0);
        const nextB = nextFoe ? null : findNearestAttackableBuilding(u, 18.0);
        if (nextFoe) assignUnitAttackUnit(u, nextFoe);
        else if (!nextB || !assignUnitAttackBuilding(u, nextB)) endCombat(u);
      } else {
        if (!isInBuildingRange(u, b)) {
          switchUnitAnim(u, u.unitType === 'worker' ? 'walk' : 'run');
          if (!followPath(u, marchSpeed(u), dt)) endCombat(u);
        } else if (u.unitType === 'catapult') {
          aimCatapult(u, new THREE.Vector3(b.x, b.y + 2.2, b.z), b, dt);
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
              if (u.root.visible) {
                spawnSlashArc(u.pos.x, u.pos.y, u.pos.z, u.yaw, u.team === PLAYER_TEAM ? '#e6f6ff' : '#ffd4a3');
              }
              applyDamageToBuilding(b, u.attackDamage, u.team, 'melee');
            }
          }
        }
      }
  };

  const updateTowers = () => {
    for (const b of enemyBuildings.buildings) {
      if (b.destroyed || !b.isTower || b.towerCooldown > 0) continue;
      const { range, interval, damage, shotHeight } = TOWER_LEVELS[b.towerLevel - 1];
      const target = findNearestEnemyUnit(b.x, b.z, b.team, range);
      if (target) {
        b.towerCooldown = interval;
        spawnArrow(
          new THREE.Vector3(b.x, b.y + shotHeight, b.z),
          new THREE.Vector3(target.pos.x, target.pos.y + 1.4, target.pos.z),
          damage,
          b.team,
          target,
          null
        );
      }
    }
  };

  const landStone = ({ end, attackerTeam, damage, targetBuilding }: ArrowProjectile) => {
    spawnImpactChips('stone', end.x, end.y - 1, end.z, 14, 1.5);
    if (targetBuilding && !targetBuilding.destroyed) {
      applyDamageToBuilding(targetBuilding, CATAPULT_BUILDING_DAMAGE, attackerTeam, 'melee');
    } else {
      soundManager.playAt('siegeHit', end.x, end.z);
    }
    const splash = CATAPULT_SPLASH_RADIUS + (targetBuilding?.radius ?? 0) * 0.5;
    for (const u of units) {
      if (!u.alive || u.team === attackerTeam || Math.hypot(u.pos.x - end.x, u.pos.z - end.z) > splash) continue;
      applyDamageToUnit(u, damage, attackerTeam, 'melee');
    }
  };

  const updateArrows = (dt: number) => {
    const nextArrowPos = new THREE.Vector3();
    const trailPos = new THREE.Vector3();
    const trailLook = new THREE.Vector3();
    for (let i = arrows.length - 1; i >= 0; i--) {
      const a = arrows[i];
      a.elapsed += dt;
      if (a.elapsed < 0) continue; // The arm of the catapult is on its way up
      a.mesh.visible = true;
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

      // Analytical curved glowing streak trailing smoothly behind the arrow along its arc
      for (let k = 0; k < a.trailMeshes.length; k++) {
        const seg = a.trailMeshes[k];
        const lagT = t - (k + 1) * 0.048;
        if (lagT <= 0.01) {
          seg.visible = false;
        } else {
          seg.visible = true;
          posAt(lagT, trailPos);
          posAt(Math.min(1, lagT + 0.04), trailLook);
          seg.position.copy(trailPos);
          seg.lookAt(trailLook);
        }
      }

      if (t >= 1) {
        group.remove(a.mesh);
        for (let k = 0; k < a.trailMeshes.length; k++) group.remove(a.trailMeshes[k]);
        arrows.splice(i, 1);
        if (a.isStone) {
          landStone(a);
        } else if (a.targetUnit && a.targetUnit.alive) {
          applyDamageToUnit(a.targetUnit, a.damage, a.attackerTeam, 'arrow');
        } else if (a.targetBuilding && !a.targetBuilding.destroyed) {
          applyDamageToBuilding(a.targetBuilding, a.damage, a.attackerTeam, 'arrow');
        } else {
          soundManager.playAt('arrowHit', a.end.x, a.end.z, 0.7);
        }
      }
    }
  };

  return {
    assignUnitAttackUnit,
    assignUnitAttackBuilding,
    findNearestAttackableBuilding,
    findNearestEnemyUnit,
    findFoeToEngage,
    lookForFight,
    lookForSiegeTarget,
    fightUnit,
    fightBuilding,
    updateTowers,
    updateArrows,
  };
}
