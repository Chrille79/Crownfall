import * as THREE from 'three';
import { soundManager } from '../../audio/soundManager';
import type { ConstructionSite } from '../construction';
import type { EnemyBuilding } from '../enemyBuildings';
import type { GoldMineNode, StoneQuarryNode } from '../economyNodes';
import type { HarvestableTree } from '../treeManager';
import { FOREST_BLOCK_TREE_COUNT } from '../worldMap';
import { PLAYER_TEAM } from '../teams';
import type { UnitEffects } from './effects';
import type { UnitMovement } from './movement';
import type { UnitSelection } from './selection';
import type { GameUnit, ResourceKind } from './types';
import type { UnitFactory } from './unitFactory';
import { CHOP_STAND_DIST, DROPOFF_REACH, RESOURCE_PER_TRIP, WALK_SPEED, type UnitWorld } from './world';

export type UnitGathering = ReturnType<typeof createUnitGathering>;

const TEAMWORK = 0.7; // Building speed grows with the number of builders to this power
const REPAIR_SPEED = 8; // Hit points per second for one worker
const BUILDING_REPAIR_SPEED = 15;
const REPAIR_REACH = 2.1; // Times the unit radius, on top of the space between them
const REPAIR_LOOK_RANGE = 15; // How far a worker without a job looks for something to repair

/** Everything workers do: wood, stone, gold, deliveries and construction. */
export function createUnitGathering(
  world: UnitWorld,
  { switchUnitAnim, syncCarriedVisuals }: UnitFactory,
  { spawnImpactChips }: UnitEffects,
  { refreshSelectionRings }: UnitSelection,
  { assignUnitPath, clearUnitTargets, faceToward, findStandPoint, followPath, stopMoving }: UnitMovement
) {
  const { assets, baseOf, economyNodes, enemyBuildings, getUnitRadius, map, nav, treeManager, units, onDeliverResource } = world;
  const chopDur = assets.chopClip.duration || 1.0;
  const pickDur = assets.pickaxeClip.duration || 1.0;
  const hammerDur = assets.hammerClip.duration || 1.0;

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

  const treeStandPoint = (u: GameUnit, t: HarvestableTree) => {
    const tightDist = Math.max(CHOP_STAND_DIST, 0.72 + getUnitRadius() + 0.12);
    const spot = findStandPoint(u, t.x, t.z, tightDist, 12);
    if (spot) return spot;
    // Allow chopping outer trees of a dense (>=3) blocked forest hex from an adjacent passable hex!
    if (nav.getTreeCountAt(t.x, t.z) >= FOREST_BLOCK_TREE_COUNT) {
      return findStandPoint(u, t.x, t.z, 2.6, 12);
    }
    return null;
  };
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

  /** Everybody selected helps out, except those busy on another site while others are free. */
  const assignSelectedToBuild = (site: ConstructionSite) => {
    const workers = units.filter((u) => u.alive && u.team === PLAYER_TEAM && u.unitType === 'worker' && u.selected);
    const free = workers.filter((u) => !u.targetSite);
    for (const u of free.length > 0 ? free : workers) assignUnitToBuildSite(u, site);
  };

  /** Makes `kind` the worker's standing job. */
  const orderGather = (u: GameUnit, kind: ResourceKind): boolean => {
    u.initialRole = kind;
    if (u.carryingKind) sendUnitToDeliver(u, u.carryingKind, u.carryingAmount || RESOURCE_PER_TRIP);
    else assignNextByRole(u, kind);
    return u.task !== 'idle';
  };

  /** Tries another free angle around the thing a worker is stuck on its way to. */
  const repickStandPoint = (u: GameUnit) => {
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
  };

  // Work done by enemies in the fog must not be heard or seen
  const workSound = (u: GameUnit, ...args: Parameters<typeof soundManager.playAt>) => {
    if (u.root.visible) soundManager.playAt(...args);
  };

  const workChips = (u: GameUnit, ...args: Parameters<typeof spawnImpactChips>) => {
    if (u.root.visible) spawnImpactChips(...args);
  };

  const pickUpLog = (u: GameUnit, dt: number) => {
    u.pickupTimer -= dt;
    if (u.pendingLog) faceToward(u, u.pendingLog.x, u.pendingLog.z, dt);
    if (u.pickupTimer <= 0) {
      if (u.pendingLog) treeManager.pickupLog(u.pendingLog);
      sendUnitToDeliver(u, 'wood', RESOURCE_PER_TRIP);
    }
  };

  // ---- Repairing catapults and buildings, and clearing ruins away
  const needsRepair = (o: GameUnit) => o.alive && o.unitType === 'catapult' && o.hp < o.maxHp;
  const distance = (a: GameUnit, b: GameUnit) => Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);

  const beginRepair = (u: GameUnit) => {
    // Whoever has come along with the army must not walk all the way home afterwards
    if (u.task !== 'repair') u.resumeWork = u.task !== 'idle' && u.task !== 'walk';
    clearUnitTargets(u);
    u.attackMoveGoal = null;
    u.carryingKind = null;
    u.carryingAmount = 0;
    u.task = 'repair';
    stopMoving(u);
    syncCarriedVisuals(u);
  };

  const orderRepair = (u: GameUnit, catapult: GameUnit): boolean => {
    if (catapult.team !== u.team || !needsRepair(catapult)) return false;
    if (!nav.isReachable(u.pos.x, u.pos.z, catapult.pos.x, catapult.pos.z)) return false;
    beginRepair(u);
    u.targetPatient = catapult;
    return true;
  };

  const isUnfinished = (b: EnemyBuilding) =>
    baseOf(b.team).construction.getSites().some((s) => s.building === b && !s.completed);

  /** Anybody's ruin can be cleared away, but only the team's own buildings are repaired. */
  const needsWork = (b: EnemyBuilding, team: GameUnit['team']) =>
    b.destroyed ? b.ruinMesh !== null : b.team === team && b.hp < b.maxHp && !isUnfinished(b);
  const distanceTo = (u: GameUnit, b: EnemyBuilding) => Math.hypot(u.pos.x - b.x, u.pos.z - b.z);
  const isAtBuilding = (u: GameUnit, b: EnemyBuilding) => distanceTo(u, b) <= b.radius + getUnitRadius() + 1.55;

  const orderRepairBuilding = (u: GameUnit, b: EnemyBuilding): boolean => {
    if (!needsWork(b, u.team)) return false;
    const spot = findStandPoint(u, b.x, b.z, b.radius + getUnitRadius() + 0.65, 16);
    if (!spot && !isAtBuilding(u, b)) return false;
    beginRepair(u);
    u.targetRepair = b;
    if (spot) assignUnitPath(u, spot.x, spot.z);
    return true;
  };

  const lookForRepair = (u: GameUnit): boolean => {
    let best: GameUnit | null = null;
    let bestDist = REPAIR_LOOK_RANGE;
    for (const o of units) {
      if (o.team !== u.team || !needsRepair(o)) continue;
      const d = distance(u, o);
      if (d >= bestDist) continue;
      bestDist = d;
      best = o;
    }
    if (best && orderRepair(u, best)) return true;
    // Whatever is damaged comes before the team's own ruins
    const inReach = enemyBuildings.buildings
      .filter((b) => b.team === u.team && distanceTo(u, b) - b.radius < REPAIR_LOOK_RANGE && needsWork(b, u.team))
      .sort((a, b) => Number(a.destroyed) - Number(b.destroyed) || distanceTo(u, a) - distanceTo(u, b));
    return inReach.some((b) => orderRepairBuilding(u, b));
  };

  const endRepair = (u: GameUnit) => {
    if (lookForRepair(u)) return;
    clearUnitTargets(u);
    if (u.resumeWork) return assignNextByRole(u, u.initialRole);
    u.task = 'idle';
    stopMoving(u);
    syncCarriedVisuals(u);
    switchUnitAnim(u, 'idle');
  };

  const isAtRepair = (u: GameUnit, catapult: GameUnit) =>
    distance(u, catapult) <= getUnitRadius() * (1.01 * 2.9 + REPAIR_REACH);

  const swingHammer = (u: GameUnit, x: number, y: number, z: number, chips: 'wood' | 'stone') => {
    switchUnitAnim(u, 'hammer');
    const normTime = (u.actions.hammer.time % hammerDur) / hammerDur;
    if (u.lastSwingNormTime < 0.45 && normTime >= 0.45) {
      workSound(u, 'hammer', x, z);
      workChips(u, chips, (u.pos.x + x) * 0.5, y + 0.4, (u.pos.z + z) * 0.5, 4);
    }
    u.lastSwingNormTime = normTime;
  };

  const repairBuilding = (u: GameUnit, b: EnemyBuilding, dt: number) => {
    if (!needsWork(b, u.team)) return endRepair(u);
    if (!isAtBuilding(u, b)) {
      switchUnitAnim(u, 'walk');
      if (!followPath(u, WALK_SPEED, dt)) endRepair(u);
      return;
    }
    stopMoving(u);
    faceToward(u, b.x, b.z, dt);
    swingHammer(u, b.x, b.y, b.z, b.destroyed ? 'stone' : 'wood');
    const helpers = units.filter((o) => o.alive && o.task === 'repair' && o.targetRepair === b && isAtBuilding(o, b)).length;
    const workDt = dt * Math.pow(helpers, TEAMWORK - 1);
    if (b.destroyed) enemyBuildings.clearRuin(b, workDt, u.team);
    else b.hp = Math.min(b.maxHp, b.hp + BUILDING_REPAIR_SPEED * workDt);
  };

  const repair = (u: GameUnit, dt: number) => {
    if (u.targetRepair) return repairBuilding(u, u.targetRepair, dt);
    const catapult = u.targetPatient;
    if (!catapult || !needsRepair(catapult)) return endRepair(u);
    if (!isAtRepair(u, catapult)) {
      u.repathTimer -= dt;
      const moved = Math.hypot(catapult.pos.x - u.chaseGoal.x, catapult.pos.z - u.chaseGoal.z) > 1.5;
      if (u.chasedUnit !== catapult || (moved && u.repathTimer <= 0)) {
        assignUnitPath(u, catapult.pos.x, catapult.pos.z);
        u.chasedUnit = catapult;
        u.chaseGoal = { x: catapult.pos.x, z: catapult.pos.z };
        u.repathTimer = 0.4;
      }
      switchUnitAnim(u, 'walk');
      if (followPath(u, WALK_SPEED, dt)) return;
      if (nav.isReachable(u.pos.x, u.pos.z, catapult.pos.x, catapult.pos.z)) u.chasedUnit = null;
      else endRepair(u);
      return;
    }

    if (u.chasedUnit) {
      u.chasedUnit = null;
      stopMoving(u);
    }
    faceToward(u, catapult.pos.x, catapult.pos.z, dt);
    swingHammer(u, catapult.pos.x, catapult.pos.y, catapult.pos.z, 'wood');
    const helpers = units.filter((o) => o.alive && o.task === 'repair' && o.targetPatient === catapult && isAtRepair(o, catapult)).length;
    catapult.hp = Math.min(catapult.maxHp, catapult.hp + REPAIR_SPEED * dt * Math.pow(helpers, TEAMWORK - 1));
  };

  /** One frame of work for a unit that has arrived where it was going. */
  const work = (u: GameUnit, dt: number) => {
    if (u.task === 'to_build' || u.task === 'building') {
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

        const { targetSite } = u;
        const builders = units.filter((o) => o.alive && o.task === 'building' && o.targetSite === targetSite).length;
        // Together they are faster, but get in each other's way: two build 1.6 times as fast, five 3 times
        const share = Math.pow(builders, TEAMWORK) / builders;
        const done = baseOf(u.team).construction.advanceConstruction(targetSite, dt * share);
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
  };

  const canReachTree = (u: GameUnit, tree: HarvestableTree) => treeStandPoint(u, tree) !== null;

  return {
    sendUnitToDeliver,
    canReachTree,
    assignUnitToTree,
    assignUnitToStone,
    assignUnitToGold,
    assignUnitToBuildSite,
    assignNextByRole,
    assignInitialRoles,
    assignSelectedToBuild,
    orderGather,
    repickStandPoint,
    pickUpLog,
    orderRepair,
    orderRepairBuilding,
    lookForRepair,
    repair,
    work,
  };
}
