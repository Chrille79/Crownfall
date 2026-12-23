import * as THREE from 'three';
import type { EnemyBuilding } from '../enemyBuildings';
import { WATER_Y } from '../mapData';
import { PLAYER_TEAM, TEAMS } from '../teams';
import { loadCharacterAssets } from './assets';
import { createUnitBehavior } from './behavior';
import { createCollisionSolver } from './collisions';
import { createUnitCombat } from './combat';
import { createUnitCommands } from './commands';
import { createUnitEffects } from './effects';
import { createUnitGathering } from './gathering';
import { createUnitHealing } from './healing';
import { createUnitMovement } from './movement';
import { createUnitSelection } from './selection';
import type { FowQuery, HpBarDescriptor, UnitSystem, UnitTeam, UnitType } from './types';
import { createUnitFactory } from './unitFactory';
import { BASE_UNIT_SCALE, createUnitWorld, type UnitSystemDeps } from './world';

/** Units out of sight move their limbs only every so many frames. Work and blows still follow the animation. */
const HIDDEN_ANIMATION_INTERVAL = 3;

/** All workers and soldiers of all teams. The modules in this folder each own one part of their behaviour. */
export async function buildUnitSystem(deps: UnitSystemDeps): Promise<UnitSystem> {
  const { bases, enemyBuildings, map, nav, sharedUniforms } = deps;
  const assets = await loadCharacterAssets();

  const group = new THREE.Group();
  group.name = `GameUnits_${map.id}`;

  const world = createUnitWorld(deps, assets, group);
  const { baseOf, units } = world;
  const effects = createUnitEffects(world);
  const factory = createUnitFactory(world);
  const selection = createUnitSelection(world);
  const movement = createUnitMovement(world, factory);
  const combat = createUnitCombat(world, factory, effects, selection, movement);
  const gathering = createUnitGathering(world, factory, effects, selection, movement);
  const healing = createUnitHealing(world, factory, effects, movement);
  const commands = createUnitCommands(world, factory, effects, selection, movement, combat, gathering, healing);
  const updateUnit = createUnitBehavior(world, factory, movement, combat, gathering, healing);
  const resolveCollisions = createCollisionSolver(world, factory, movement);

  const { createUnitInstance, removeUnit, switchUnitAnim, syncCarriedVisuals } = factory;
  const { refreshSelectionRings } = selection;
  const { clearUnitTargets, orderMove } = movement;
  const { assignInitialRoles } = gathering;

  const spawnWorkers = (team: UnitTeam) => {
    if (!bases.has(team)) return;
    for (const sp of map.workerSpawns) {
      if (sp.team === team) createUnitInstance('worker', sp.x, sp.z, sp.yaw, team, sp.role ?? 'wood');
    }
  };
  spawnWorkers(PLAYER_TEAM);
  for (const sp of map.garrisonSpawns) {
    createUnitInstance(sp.unitType, sp.x, sp.z, sp.yaw, sp.team, 'wood', true);
  }
  for (const team of TEAMS) if (team !== PLAYER_TEAM) spawnWorkers(team);

  /** Rows in front of the building, nearest first and from the middle outwards. */
  const findAssemblySpot = (b: EnemyBuilding, doorDist: number) => {
    const { keepDropoffPos: home } = baseOf(b.team);
    const yaw = b.mesh.rotation.y;
    for (let row = 0; row < 6; row++) {
      for (const col of [0, 1, -1, 2, -2, 3, -3]) {
        const ahead = doorDist + 2.2 + row * 1.9;
        const side = col * 1.9;
        const x = b.x + Math.sin(yaw) * ahead + Math.cos(yaw) * side;
        const z = b.z + Math.cos(yaw) * ahead - Math.sin(yaw) * side;
        if (!nav.isWalkablePoint(x, z, b.y) || !nav.isReachable(home.x, home.z, x, z)) continue;
        const taken = units.some((u) => u.alive && Math.hypot(u.moveTarget.x - x, u.moveTarget.z - z) < 1.5);
        if (!taken) return { x, z };
      }
    }
    return null;
  };

  const spawnUnit = (unitType: UnitType, b: EnemyBuilding) => {
    const { keepDropoffPos: home } = baseOf(b.team);
    const yaw = b.mesh.rotation.y;
    const doorDist = b.radius + 0.6;
    const doorX = b.x + Math.sin(yaw) * doorDist;
    const doorZ = b.z + Math.cos(yaw) * doorDist;
    // Never come out on ground that is cut off from the base (the building can stand next to a cliff)
    const door = nav.resolveReachable(home.x, home.z, doorX, doorZ) ?? { x: doorX, z: doorZ };
    const spot = findAssemblySpot(b, doorDist);
    const u = createUnitInstance(unitType, door.x, door.z, yaw, b.team, 'wood');
    u.selected = false;
    if (b.rallyPoint) commands.dispatchRallyOrder(u, b.rallyPoint.x, b.rallyPoint.z);
    else if (spot) orderMove(u, spot.x, spot.z);
    refreshSelectionRings();
  };

  const resetStart = () => {
    for (const u of units) {
      if (!u.alive) continue;
      clearUnitTargets(u);
      u.selected = u.team === PLAYER_TEAM && u.unitType === 'worker';
      u.pos.copy(u.startPos);
      u.moveTarget.copy(u.startPos);
      u.pathQueue = [];
      u.guardPos = { x: u.startPos.x, z: u.startPos.z };
      u.yaw = u.startYaw;
      u.carryingKind = null;
      u.carryingAmount = 0;
      u.task = 'idle';
      u.root.position.copy(u.pos);
      u.root.rotation.y = u.yaw;
      syncCarriedVisuals(u);
      switchUnitAnim(u, 'idle');
    }
    assignInitialRoles();
  };

  assignInitialRoles();

  return {
    group,
    getPositions() {
      return units.filter((u) => u.alive && u.team === PLAYER_TEAM).map((u) => u.pos);
    },
    getUnitCount() {
      return units.filter((u) => u.alive && u.team === PLAYER_TEAM).length;
    },
    getArmyCount() {
      return units.filter((u) => u.alive && u.team === PLAYER_TEAM && u.unitType !== 'worker').length;
    },
    getFoodUsed(team = PLAYER_TEAM) {
      let total = 0;
      for (const u of units) {
        if (u.alive && u.team === team) total += u.foodCost;
      }
      return total;
    },
    getSelectedCount() {
      return units.filter((u) => u.alive && u.team === PLAYER_TEAM && u.selected).length;
    },
    getSelectedUnits: selection.getSelectedUnits,
    getPrimaryPosition() {
      const sel = units.find((u) => u.alive && u.team === PLAYER_TEAM && u.selected);
      return (sel ?? units.find((u) => u.alive && u.team === PLAYER_TEAM))?.pos ?? baseOf(PLAYER_TEAM).keepDropoffPos;
    },
    getPrimaryYaw() {
      const sel = units.find((u) => u.alive && u.team === PLAYER_TEAM && u.selected);
      return (sel ?? units.find((u) => u.alive && u.team === PLAYER_TEAM))?.yaw ?? 0;
    },
    getMode: commands.getMode,
    setMode: commands.setMode,
    setUnitScaleMultiplier(mult: number) {
      world.scaleMultiplier = mult;
      for (const u of units) {
        const typeBoost = u.unitType === 'knight' ? 1.08 : 1.0;
        u.charObj.scale.setScalar(BASE_UNIT_SCALE * world.scaleMultiplier * typeBoost);
      }
    },
    selectAll: selection.selectAll,
    selectArmy: selection.selectArmy,
    clearSelection: selection.clearSelection,
    selectOnly: selection.selectOnly,
    selectUnitSet: selection.selectUnitSet,
    selectUnitAt: selection.selectUnitAt,
    findUnitOnScreen: selection.findUnitOnScreen,
    selectInScreenRect: selection.selectInScreenRect,
    spawnUnit,
    assignSelectedToBuild: gathering.assignSelectedToBuild,
    orderAttackMoveAt: commands.orderAttackMoveAt,
    commandOrSelectAt: commands.commandOrSelectAt,
    getHpBars(fowQuery) {
      const bars: HpBarDescriptor[] = [];
      for (const u of units) {
        if (!u.alive) continue;
        if (u.team !== PLAYER_TEAM && fowQuery && fowQuery(u.pos.x, u.pos.z).visible < 0.35) continue;
        const show =
          u.hp < u.maxHp ||
          u.team !== PLAYER_TEAM ||
          u.task === 'attack_unit' ||
          u.task === 'attack_building';
        if (!show) continue;
        bars.push({
          id: `u_${u.id}`,
          x: u.pos.x,
          y: u.pos.y + 2.6 * world.scaleMultiplier,
          z: u.pos.z,
          hp: u.hp,
          maxHp: u.maxHp,
          isEnemy: u.team !== PLAYER_TEAM,
          isBuilding: false,
        });
      }
      for (const b of enemyBuildings.buildings) {
        if (b.destroyed || b.hidden) continue;
        if (fowQuery && fowQuery(b.x, b.z).visible < 0.35) continue;
        if (b.hp < b.maxHp || b.isKeep) {
          bars.push({
            id: `b_${b.id}`,
            x: b.x,
            y: b.y + (b.isKeep ? 11.5 : 7.5),
            z: b.z,
            hp: b.hp,
            maxHp: b.maxHp,
            isEnemy: b.team !== PLAYER_TEAM,
            isBuilding: true,
          });
        }
      }
      return bars;
    },
    getTeamUnits(team) {
      return units.filter((u) => u.alive && u.team === team);
    },
    getFoes(team) {
      return units.filter((u) => u.alive && u.team !== team);
    },
    orderMove: movement.orderMove,
    orderAttackMove: movement.orderAttackMove,
    orderAttackUnit: combat.assignUnitAttackUnit,
    orderBuild: gathering.assignUnitToBuildSite,
    orderRepair: gathering.orderRepair,
    orderRepairBuilding: gathering.orderRepairBuilding,
    orderGather: gathering.orderGather,
    isStandingIdle: movement.isStandingIdle,
    resetStart,
    update: (() => {
      let frame = 0;
      const frustum = new THREE.Frustum();
      const projScreenMatrix = new THREE.Matrix4();
      const cullSphere = new THREE.Sphere(new THREE.Vector3(), 9.0);

      return (dt: number, elapsed: number, fowQuery?: FowQuery, camera?: THREE.Camera) => {
        const showHalo =
          sharedUniforms.uFogOfWarEnabled.value > 0.5 && sharedUniforms.uFogOfWarHexMode.value < 0.5;

        if (camera) {
          camera.updateMatrixWorld();
          projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          frustum.setFromProjectionMatrix(projScreenMatrix);
        }

        world.fowQuery = fowQuery;
        combat.updateTowers();
        frame++;

        for (let i = units.length - 1; i >= 0; i--) {
          if (!units[i].alive && units[i].deathTimer <= 0) {
            removeUnit(units[i]);
            units.splice(i, 1);
          }
        }
        for (let i = 0; i < units.length; i++) {
          const u = units[i];
          u.animationLag += dt;
          if (u.root.visible || (frame + u.id) % HIDDEN_ANIMATION_INTERVAL === 0) {
            u.mixer.update(u.animationLag);
            u.animationLag = 0;
          }

          if (!u.alive) {
            u.deathTimer -= dt;
            if (u.deathTimer <= 0) {
              u.root.visible = false;
            } else if (u.deathTimer < 0.8) {
              u.root.position.y -= dt * 1.4;
            }
            continue;
          }

          updateUnit(u, dt);
        }

        resolveCollisions();

        // Sync final resolved positions, heights, frustum/FoW visibility & rings to 3D scene
        for (let i = 0; i < units.length; i++) {
          const u = units[i];
          if (!u.alive) continue;
          const groundY = Math.max(WATER_Y + 0.08, map.getTerrainHeight(u.pos.x, u.pos.z));
          u.pos.y += (groundY - u.pos.y) * Math.min(1, dt * 14);
          u.root.position.copy(u.pos);
          u.root.rotation.y = u.yaw;

          // Cull off-screen units (saves 7-9 skinned-mesh draw calls + shadow passes per off-screen unit!)
          let visible = true;
          if (u.team !== PLAYER_TEAM && fowQuery && fowQuery(u.pos.x, u.pos.z).visible <= 0.35) {
            visible = false;
          } else if (camera) {
            cullSphere.center.copy(u.pos);
            visible = frustum.intersectsSphere(cullSphere);
          }
          u.root.visible = visible;

          if (visible) {
            if (u.hitFlashTimer > 0) {
              u.hitFlashTimer = Math.max(0, u.hitFlashTimer - dt);
              const baseSc = BASE_UNIT_SCALE * world.scaleMultiplier * (u.unitType === 'knight' ? 1.08 : 1.0);
              const punch = u.hitFlashTimer / 0.15;
              u.charObj.scale.set(
                baseSc * (1 + punch * 0.14),
                baseSc * (1 - punch * 0.08),
                baseSc * (1 + punch * 0.14)
              );
            }
            u.selectionRing.scale.setScalar(
              world.scaleMultiplier * (u.unitType === 'catapult' ? 1.75 : 1.0) * (1.0 + Math.sin(elapsed * 4.5 + i) * 0.045)
            );
            u.visionRing.visible = u.team === PLAYER_TEAM && showHalo;
          }
        }

        combat.updateArrows(dt);
        effects.update(dt);
      };
    })(),
  };
}
