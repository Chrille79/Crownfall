import { soundManager } from '../../audio/soundManager';
import { WATER_Y } from '../mapData';
import { PLAYER_TEAM } from '../teams';
import type { EnemyBuilding } from '../enemyBuildings';
import type { UnitCombat } from './combat';
import type { UnitEffects } from './effects';
import type { UnitGathering } from './gathering';
import type { UnitHealing } from './healing';
import type { UnitMovement } from './movement';
import type { UnitSelection } from './selection';
import type { FowQuery, GameUnit, WorkerCommandMode } from './types';
import type { UnitFactory } from './unitFactory';
import { RESOURCE_PER_TRIP, type UnitWorld } from './world';

/** The player's orders: clicks on the map and the worker mode buttons. */
export function createUnitCommands(
  world: UnitWorld,
  { switchUnitAnim, syncCarriedVisuals }: UnitFactory,
  { showPing }: UnitEffects,
  { getSelectedUnits, refreshSelectionRings }: UnitSelection,
  { clearUnitTargets, orderAttackMove, orderMove, stopMoving }: UnitMovement,
  { assignUnitAttackBuilding, assignUnitAttackUnit, findNearestEnemyUnit }: UnitCombat,
  {
    assignNextByRole,
    assignUnitToBuildSite,
    assignUnitToGold,
    assignUnitToStone,
    assignUnitToTree,
    canReachTree,
    orderRepair,
    orderRepairBuilding,
    sendUnitToDeliver,
  }: UnitGathering,
  { orderHeal }: UnitHealing
) {
  const { baseOf, economyNodes, enemyBuildings, getUnitRadius, map, treeManager, units } = world;

  let activeMode: WorkerCommandMode = 'wood';

  const setMode = (mode: WorkerCommandMode) => {
    activeMode = mode;
    const targets = getSelectedUnits();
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

  // Priests don't fight: they come along and stay a few steps behind
  const followToFight = (u: GameUnit, x: number, z: number) => {
    const d = Math.hypot(u.pos.x - x, u.pos.z - z);
    const back = Math.min(d, 10) / (d || 1);
    orderMove(u, x + (u.pos.x - x) * back, z + (u.pos.z - z) * back);
  };

  /** The selected workers repair the damaged catapult that was clicked. Returns those who do. */
  const repairAt = (x: number, z: number, targets: GameUnit[]): GameUnit[] => {
    const reach = 2.4 * world.scaleMultiplier;
    const distTo = (u: GameUnit) => Math.hypot(u.pos.x - x, u.pos.z - z);
    const catapult = units
      .filter((u) => u.alive && u.team === PLAYER_TEAM && u.unitType === 'catapult' && u.hp < u.maxHp && distTo(u) < reach)
      .sort((a, b) => distTo(a) - distTo(b))[0];
    if (!catapult || findNearestEnemyUnit(x, z, PLAYER_TEAM, distTo(catapult))) return [];
    const helpers = targets.filter((u) => u.unitType === 'worker' && orderRepair(u, catapult));
    if (helpers.length > 0) showPing('#facc15', catapult.pos.x, catapult.pos.y + 0.25, catapult.pos.z);
    return helpers;
  };

  /** The player's damaged building or anybody's ruin at a point on the ground. */
  const findInNeed = (x: number, z: number, fowQuery?: FowQuery): EnemyBuilding | null =>
    enemyBuildings.buildings
      .filter((b) => (b.destroyed ? b.ruinMesh !== null && (!fowQuery || fowQuery(b.x, b.z).explored > 0.35) : b.team === PLAYER_TEAM && b.hp < b.maxHp))
      .filter((b) => Math.hypot(b.x - x, b.z - z) <= b.radius + 0.4)
      .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0] ?? null;

  /** The closest selected priest treats the wounded friend that was clicked. Returns that priest. */
  const healAt = (x: number, z: number, targets: GameUnit[]): GameUnit | null => {
    const priests = targets.filter((u) => u.unitType === 'priest');
    if (priests.length === 0) return null;
    const reach = 2.05 * world.scaleMultiplier;
    const distTo = (u: GameUnit) => Math.hypot(u.pos.x - x, u.pos.z - z);
    const patient = units
      .filter((u) => u.alive && u.team === PLAYER_TEAM && u.unitType !== 'catapult' && u.hp < u.maxHp && distTo(u) < reach)
      .sort((a, b) => distTo(a) - distTo(b))[0];
    // In the middle of a fight the click may be meant for the foe
    if (!patient || findNearestEnemyUnit(x, z, PLAYER_TEAM, distTo(patient))) return null;
    const healer = priests.sort((a, b) => distTo(a) - distTo(b)).find((u) => orderHeal(u, patient));
    if (healer) showPing('#4ade80', patient.pos.x, patient.pos.y + 0.25, patient.pos.z);
    return healer ?? null;
  };

  const commandOrSelectAt = (
    x: number,
    z: number,
    forceCommand = false,
    fowQuery?: FowQuery,
    pointedAt: EnemyBuilding | null = null
  ) => {
    const clampedX = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, x));
    const clampedZ = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, z));
    const ty = Math.max(WATER_Y + 0.1, map.getTerrainHeight(clampedX, clampedZ));

    // 1. Left-click directly on a friendly unit -> select it!
    if (!forceCommand) {
      let clickedUnit: GameUnit | null = null;
      let bestDist = 1.85 * world.scaleMultiplier;
      for (const u of units) {
        if (!u.alive || u.team !== PLAYER_TEAM) continue;
        const d = Math.hypot(u.pos.x - clampedX, u.pos.z - clampedZ);
        if (d < bestDist) {
          bestDist = d;
          clickedUnit = u;
        }
      }
      if (clickedUnit) {
        for (const u of units) {
          if (u.team === PLAYER_TEAM) u.selected = u === clickedUnit;
        }
        refreshSelectionRings();
        soundManager.playUI('selectUnit');
        return;
      }
    }

    let targets = getSelectedUnits();
    if (targets.length === 0) return;

    const repairers = repairAt(clampedX, clampedZ, targets);
    if (repairers.length > 0) {
      targets = targets.filter((u) => !repairers.includes(u));
      if (targets.length === 0) {
        soundManager.playUI('orderMove');
        return;
      }
    }

    const healer = healAt(clampedX, clampedZ, targets);
    if (healer) {
      targets = targets.filter((u) => u !== healer);
      if (targets.length === 0) {
        soundManager.playUI('orderMove');
        return;
      }
    }

    // 2. Clicked an enemy unit -> Attack order!
    const clickedEnemy = findNearestEnemyUnit(
      clampedX,
      clampedZ,
      PLAYER_TEAM,
      2.6 * world.scaleMultiplier,
      (foe) => !fowQuery || fowQuery(foe.pos.x, foe.pos.z).visible > 0.35 // Same limit as when they are drawn
    );
    if (clickedEnemy) {
      showPing('#ef4444', clickedEnemy.pos.x, clickedEnemy.pos.y + 0.25, clickedEnemy.pos.z);
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        u.guardPos = null; // Explicit order: hold the ground where the fight ends
        if (u.unitType === 'priest') followToFight(u, clickedEnemy.pos.x, clickedEnemy.pos.z);
        else assignUnitAttackUnit(u, clickedEnemy);
      }
      return;
    }

    // 3. Clicked a destructible enemy building -> Siege Attack order!
    const clickedBuilding = enemyBuildings.findAtPoint(
      clampedX,
      clampedZ,
      1.8,
      (b) => b.team !== PLAYER_TEAM && !b.hidden && (!fowQuery || fowQuery(b.x, b.z).explored > 0.35) // Buildings stay known once explored
    );
    if (clickedBuilding) {
      showPing('#ef4444', clickedBuilding.x, clickedBuilding.y + 0.25, clickedBuilding.z);
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        if (u.unitType === 'priest') followToFight(u, clickedBuilding.x, clickedBuilding.z);
        else if (assignUnitAttackBuilding(u, clickedBuilding)) u.guardPos = null;
        else orderMove(u, clickedBuilding.x, clickedBuilding.z);
      }
      return;
    }

    // Clicked a damaged building or a ruin -> the workers take care of it, everybody else goes there
    const inNeed = pointedAt ?? findInNeed(clampedX, clampedZ, fowQuery);
    const menders = inNeed ? targets.filter((u) => u.unitType === 'worker' && orderRepairBuilding(u, inNeed)) : [];
    if (inNeed && menders.length > 0) {
      showPing('#facc15', inNeed.x, inNeed.y + 0.25, inNeed.z);
      targets = targets.filter((u) => !menders.includes(u));
      if (targets.length === 0) {
        soundManager.playUI('orderMove');
        return;
      }
    }

    const workers = targets.filter((u) => u.unitType === 'worker');

    // 4. Clicked an incomplete Construction Site -> send workers to finish building!
    const nearSite = baseOf(PLAYER_TEAM).construction.findNearestIncompleteSite(clampedX, clampedZ);
    if (nearSite && workers.length > 0 && Math.hypot(nearSite.x - clampedX, nearSite.z - clampedZ) < 4.5) {
      showPing('#facc15', nearSite.x, nearSite.y + 0.25, nearSite.z);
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
        showPing('#facc15', nearMine.x, nearMine.y + 0.25, nearMine.z);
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
        showPing('#cbd5e1', nearStone.x, nearStone.y + 0.25, nearStone.z);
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
        showPing('#fbbf24', clickedTree.x, clickedTree.y + 0.25, clickedTree.z);
        soundManager.playUI('orderMove');
        activeMode = 'wood';
        for (let i = 0; i < workers.length; i++) {
          const u = workers[i];
          if (u.carryingKind === 'wood') {
            sendUnitToDeliver(u, 'wood', u.carryingAmount || RESOURCE_PER_TRIP);
            continue;
          }
          u.carryingKind = null;
          const canReach = (cand: { state: string } & Parameters<typeof canReachTree>[1]) => canReachTree(u, cand);
          const t =
            i === 0 && canReachTree(u, clickedTree)
              ? clickedTree
              : treeManager.findNearestStandingTree(
                  clickedTree.x,
                  clickedTree.z,
                  u.id,
                  6.0,
                  clickedTree.y,
                  false,
                  canReach
                ) ??
                treeManager.findNearestStandingTree(
                  clickedTree.x,
                  clickedTree.z,
                  u.id,
                  6.0,
                  clickedTree.y,
                  true,
                  canReach
                ) ??
                clickedTree;
          if (!assignUnitToTree(u, t)) orderMove(u, t.x, t.z);
        }
        return;
      }
    }

    // 6. Open ground -> Hex A* Move order in clean non-overlapping RTS formation!
    issueFormationMove(targets, clampedX, clampedZ, false);
  };

  const issueFormationMove = (
    targets: GameUnit[],
    clampedX: number,
    clampedZ: number,
    isAttackMove: boolean
  ) => {
    const ty = Math.max(WATER_Y + 0.1, map.getTerrainHeight(clampedX, clampedZ));
    showPing(isAttackMove ? '#ef4444' : '#6ee7b7', clampedX, ty + 0.18, clampedZ);
    soundManager.playUI(isAttackMove ? 'orderAttack' : 'orderMove');
    const spacing = Math.max(2.15, getUnitRadius() * 2.55);
    const cols = Math.ceil(Math.sqrt(targets.length));
    const rows = Math.ceil(targets.length / cols);
    const slots = targets.map((_, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const ox = targets.length === 1 ? 0 : (col - (cols - 1) * 0.5) * spacing;
      const oz = targets.length === 1 ? 0 : (row - (rows - 1) * 0.5) * spacing;
      const fx = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedX + ox));
      const fz = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedZ + oz));
      return { x: fx, z: fz };
    });
    // Priests, and catapults behind them, get the places nearest to where the group comes from
    const rank = (u: GameUnit) => (u.unitType === 'catapult' ? 2 : u.unitType === 'priest' ? 1 : 0);
    const fromX = targets.reduce((s, u) => s + u.pos.x, 0) / targets.length;
    const fromZ = targets.reduce((s, u) => s + u.pos.z, 0) / targets.length;
    if (targets.some((u) => rank(u) > 0)) {
      slots.sort((a, b) => Math.hypot(b.x - fromX, b.z - fromZ) - Math.hypot(a.x - fromX, a.z - fromZ));
      targets.sort((a, b) => rank(a) - rank(b));
    }
    targets.forEach((u, i) => {
      if (isAttackMove && u.unitType !== 'priest') orderAttackMove(u, slots[i].x, slots[i].z);
      else orderMove(u, slots[i].x, slots[i].z);
    });
  };

  /** Attack-Move (A + click): fight any enemy unit or building encountered on the way to (x, z). */
  const orderAttackMoveAt = (x: number, z: number, fowQuery?: FowQuery) => {
    const targets = getSelectedUnits();
    if (targets.length === 0) return;
    const clampedX = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, x));
    const clampedZ = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, z));

    const clickedEnemy = findNearestEnemyUnit(
      clampedX,
      clampedZ,
      PLAYER_TEAM,
      2.8 * world.scaleMultiplier,
      (foe) => !fowQuery || fowQuery(foe.pos.x, foe.pos.z).visible > 0.35
    );
    if (clickedEnemy) {
      showPing('#ef4444', clickedEnemy.pos.x, clickedEnemy.pos.y + 0.25, clickedEnemy.pos.z);
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        u.attackMoveGoal = null;
        u.guardPos = null;
        if (u.unitType === 'priest') followToFight(u, clickedEnemy.pos.x, clickedEnemy.pos.z);
        else assignUnitAttackUnit(u, clickedEnemy);
      }
      return;
    }

    const clickedBuilding = enemyBuildings.findAtPoint(
      clampedX,
      clampedZ,
      1.8,
      (b) => b.team !== PLAYER_TEAM && !b.hidden && (!fowQuery || fowQuery(b.x, b.z).explored > 0.35)
    );
    if (clickedBuilding) {
      showPing('#ef4444', clickedBuilding.x, clickedBuilding.y + 0.25, clickedBuilding.z);
      soundManager.playUI('orderAttack');
      for (const u of targets) {
        u.attackMoveGoal = null;
        if (u.unitType === 'priest') followToFight(u, clickedBuilding.x, clickedBuilding.z);
        else if (assignUnitAttackBuilding(u, clickedBuilding)) u.guardPos = null;
        else orderAttackMove(u, clickedBuilding.x, clickedBuilding.z);
      }
      return;
    }

    issueFormationMove(targets, clampedX, clampedZ, true);
  };

  /** Dispatches a newly trained unit to its building's rally point (auto-gathers for workers!). */
  const dispatchRallyOrder = (u: GameUnit, x: number, z: number) => {
    const clampedX = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, x));
    const clampedZ = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, z));
    if (u.unitType === 'worker') {
      const nearSite = baseOf(u.team).construction.findNearestIncompleteSite(clampedX, clampedZ);
      if (nearSite && Math.hypot(nearSite.x - clampedX, nearSite.z - clampedZ) < 4.5) {
        if (assignUnitToBuildSite(u, nearSite)) return;
      }
      const nearMine = economyNodes.findNearestGoldMine(clampedX, clampedZ, 6.5);
      if (nearMine && assignUnitToGold(u, nearMine)) return;
      const nearStone = economyNodes.findNearestStone(clampedX, clampedZ, 4.8);
      if (nearStone && assignUnitToStone(u, nearStone)) return;
      const ty = Math.max(WATER_Y + 0.1, map.getTerrainHeight(clampedX, clampedZ));
      const nearTree = treeManager.findNearestStandingTree(
        clampedX,
        clampedZ,
        u.id,
        8.0,
        ty,
        false,
        (cand) => canReachTree(u, cand)
      );
      if (nearTree && Math.hypot(nearTree.x - clampedX, nearTree.z - clampedZ) < 5.5) {
        if (assignUnitToTree(u, nearTree)) return;
      }
      orderMove(u, clampedX, clampedZ);
      return;
    }
    const jx = (Math.random() - 0.5) * 2.8;
    const jz = (Math.random() - 0.5) * 2.8;
    const gx = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedX + jx));
    const gz = Math.max(-map.halfMap + 4, Math.min(map.halfMap - 4, clampedZ + jz));
    orderMove(u, gx, gz);
  };

  return { getMode: () => activeMode, setMode, commandOrSelectAt, orderAttackMoveAt, dispatchRallyOrder };
}
